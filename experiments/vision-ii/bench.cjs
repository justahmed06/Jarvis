// Offline integrated stress. Production builds are imported without editing them.
'use strict';
const {app,webContents,powerMonitor,BaseWindow} = require('electron');
const {monitorEventLoopDelay}=require('node:perf_hooks');
const {setTimeout:wait}=require('node:timers/promises');
const {mkdtempSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {Awareness}=require('./awareness.cjs');
const {fixture,unlocked}=require('./fixture.cjs');
const {WindowProtection}=require('../../dist/desktop-main/window-protection.cjs');
const quiet=process.argv.includes('--inactive');
const mode=process.argv.find(x=>['baseline','surface','wgc'].includes(x));
if(!mode) throw Error('Select baseline, surface or wgc');
const seconds=process.argv.includes('--short')?15:185;
const p95=xs=>xs.slice().sort((a,b)=>a-b)[Math.ceil(xs.length*.95)-1]??null;
const mean=xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
app.setPath('userData',mkdtempSync(join(tmpdir(),'jarvis-awareness-')));
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const config={model:'gemini-smoke',key:'fixture',voice:'Charon',personality:'',captions:true};
require('../../dist/desktop-main/live-config.cjs').readLiveConfig=()=>config;
const live=require('../../dist/desktop-main/live-session.cjs');
const transport={connects:0,closes:0,mic:0,images:0};
let receive,voice,lastMic;
live.LiveVoiceSession=class extends live.LiveVoiceSession {
  constructor(_cfg,emit){
    super(config,emit,async(_key,{callbacks})=>{
      transport.connects++;
      receive=callbacks.onmessage;
      receive({setupComplete:{}});
      return {sendRealtimeInput(input){
        if(input.audio){ transport.mic++; lastMic=performance.now(); }
        if(input.video) transport.images++;
      },close(){transport.closes++;}};
    });
    voice=this;
  }
};
require('../../dist/desktop-main/main.cjs');
async function until(fn) {
  for(let i=0;i<200;i++) { const value=await fn(); if(value) return value; await wait(50); }
  throw Error('deadline');
}
async function main() {
  const wc=await until(()=>webContents.getAllWebContents().find(c=>c.getURL()==='jarvis://desktop/index.html'&&!c.isLoading()));
  await until(()=>BaseWindow.getAllWindows().some(h=>h.isVisible()&&!h.isMinimized()));
  const pid=wc.getOSProcessId();
  const run=code=>wc.executeJavaScript(code,true);
  const click=name=>run('Array.from(document.querySelectorAll("button")).find(b=>b.textContent.trim()==='+JSON.stringify(name)+').click()');
  await until(()=>run('Array.from(document.querySelectorAll("button")).some(b=>b.textContent.trim()==="Start voice")'));
  await run('('+require('./instrument.cjs').toString()+')()');
  await click('Start voice');
  await until(()=>transport.mic>1);
  const session=voice.snapshot().id;
  const hosts=BaseWindow.getAllWindows();
  if(quiet) {
    // Fixture-only: avoid pulling keyboard focus out of the owner's application
    // on each return. No overrides to visibility, lock or media policy.
    const command=hosts.find(h=>h.isVisible());
    command.setBounds({x:10,y:10,width:460,height:420});
    command.show=()=>command.showInactive();
  }
  const events=[];
  for(const h of hosts) h.on('minimize',()=>events.push(['minimize',Date.now(),hosts.indexOf(h),powerMonitor.getSystemIdleTime()]));
  const revokeHidden=()=>{if(!hosts.some(h=>!h.isDestroyed()&&h.isVisible()&&!h.isMinimized())) ctl.stop('hidden');};
  const f=await fixture(mode==='wgc');
  if(quiet && mode==='wgc') f.win.setPosition(12,12);
  const protection=new WindowProtection();
  const times=[],cpu=[],memory=[],moves=[],ages=[];
  let active=0,transfers=0,errors=0,updates=0,misses=0;
  const native=mode==='wgc'?await require('./native.cjs').open(f):null;
  const capture=async()=>{
    const t=performance.now();
    const result=await (native?native.capture():f.capture());
    times.push(performance.now()-t);
    return result;
  };
  const ctl=new Awareness({
    state:()=>({session:voice.snapshot().provider==='live'?voice.snapshot().id:0,
      source:'synthetic',identity:f.valid()?f.identity:null,revision:1,unlocked:unlocked(),
      visible:hosts.some(h=>!h.isDestroyed()&&h.isVisible()&&!h.isMinimized()),
      protected:hosts.every(h=>!h.isDestroyed()&&h.isContentProtected())}),
    pressure:()=>performance.now()-lastMic>120,
    capture,send:(id,bytes)=>voice.shareImage(id,bytes),
    release:()=>{if(ctl.reason!=='stop') console.log('revoked',JSON.stringify({...ctl.state(),identity:!!ctl.state().identity})); native?.close(); protection.restore();}
  });
  for(const event of ['lock-screen','suspend']) powerMonitor.on(event,()=>ctl.stop(event));
  for(const h of hosts) for(const event of ['hide','minimize']) h.on(event,revokeHidden);
  f.win.on('closed',()=>ctl.stop('closed'));
  await f.paint('READY');
  if(mode!=='baseline') {
    protection.enable(hosts);
    await wait(300);
    if(ctl.reason) throw Error("preflight revoked");
    const preview=await Promise.race([capture(),wait(5000).then(()=>{throw Error('preview timeout');})]);
    preview.discard?.();
    if(ctl.reason || !preview.small.length || !ctl.start(ctl.offer(1,true))) throw Error('fixture unavailable '+JSON.stringify({...ctl.state(),identity:!!ctl.state().identity,desktop:powerMonitor.getSystemIdleState(1)}));
    times.length=0;
  }
  const gpu=[];
  const pids=app.getAppMetrics().map(p=>p.pid).concat(native?[native.pid]:[]);
  const sampler=require('node:child_process').spawn('powershell.exe',[
    '-NoProfile','-NonInteractive','-Command',
    '& ./experiments/vision-ii/gpu.ps1 -Targets '+pids.join(',')
  ],{windowsHide:true,stdio:['ignore','pipe','inherit']});
  sampler.on('error',()=>{});
  require('node:readline').createInterface({input:sampler.stdout}).on('line',value=>{
    if(/^\d+$/.test(value)) gpu.push(Number(value)/1000);
  });
  app.once('will-quit',()=>sampler.kill());
  const latency=monitorEventLoopDelay({resolution:5});
  latency.enable();
  let lastTick=performance.now(),captureLoopMax=0;
  const watch=setInterval(()=>{
    const now=performance.now();
    if(ctl.busy || lastTick<lastEnd) captureLoopMax=Math.max(captureLoopMax,now-lastTick);
    lastTick=now;
  },5);
  let lastEnd=0;
  const start=performance.now();
  const elapsed=()=>performance.now()-start;
  const part={inlineData:{mimeType:'audio/pcm;rate=24000',data:Buffer.alloc(960).toString('base64')}};
  const count=seconds*50;
  let delivered=0;
  const playback=setInterval(()=>{
    const due=Math.min(count,12+Math.floor(elapsed()/20));
    if(due>delivered) receive({serverContent:{modelTurn:{parts:Array(due-delivered).fill(part)}}});
    delivered=due;
    if(due===count) {clearInterval(playback);receive({serverContent:{turnComplete:true}});}
  },10);
  const metrics=setInterval(()=>{
    const data=app.getAppMetrics();
    cpu.push(data.reduce((n,r)=>n+r.cpu.percentCPUUsage,0));
    memory.push(data.reduce((n,r)=>n+r.memory.workingSetSize,0)/1024);
  },1000);
  const rounds=seconds===15?2:20;
  const switching=(async()=>{
    for(let i=1;i<=2*rounds;i++){
      await wait(Math.max(0,i*seconds*1000/(2*rounds+1)-elapsed()));
      if(ctl.reason) break;
      const t=performance.now();
      const next=i%2?'companion':'command';
      await run('jarvisDesktop.setPresentation("'+next+'")');
      const result=await run('jarvisDesktop.getCockpit()');
      if(result.mode!==next || result.voice.id!==session || wc.getOSProcessId()!==pid) throw Error('transfer');
      moves.push(performance.now()-t);
      transfers++;
    }
  })().catch(()=>{errors++;});
  for(let i=0;elapsed()<(seconds-1)*1000;i++) {
    if(ctl.reason) break;
    const changed=i<12 || i>30;
    const t=performance.now();
    if(changed) {
      await f.paint(i<12?'ALPHA':i%2?'BRAVO':'DELTA',1000+((i*137)%8999));
      updates++;
    }
    const prev=transport.images;
    if(mode!=='baseline'){
      await ctl.tick(i>30);
      lastEnd=performance.now();
      if(!ctl.live) break;
      if(changed) {
        if(transport.images>prev) ages.push(performance.now()-t);
        else misses++;
      }
    }
    active++;
    await wait(Math.max(0,(i+1)*1100-elapsed()));
  }
  await switching;
  if(ctl.reason) clearInterval(playback);
  else await until(()=>delivered===count);
  // Measure the old fixed stop point, then wait for actual Web Audio completion.
  // Never count scheduled-but-cancelled buffers as successful playback.
  await wait(600);
  const drain=await run('({atOldStop:probe.ends,tailMs:window.probeTailMs?.()})');
  const drainStarted=performance.now();
  while(!ctl.reason && performance.now()-drainStarted<2500 && await run('probe.ends')<count) await wait(25);
  drain.extraMs=performance.now()-drainStarted;
  sampler.kill();
  clearInterval(watch);
  clearInterval(metrics);
  latency.disable();
  const reason=ctl.reason;
  const wasLive=voice.snapshot().id===session && voice.snapshot().provider==='live' && !transport.closes;
  const stop=performance.now();
  ctl.stop();
  const stopMs=reason?null:performance.now()-stop;
  const elapsedMs=elapsed();
  await click('Stop');
  const trace=await until(()=>run('window.probe.final && window.probe')).catch(()=>run('window.probe'));
  const resources=native?.resources??[];
  const workerMiB=resources.length?mean(resources.map(r=>r[2])):0;
  const workerCPU=resources.length>1 ? 100*(resources.at(-1)[1]-resources[0][1])/
    (resources.at(-1)[0]-resources[0][0])/require('node:os').cpus().length:0;
  const report={mode,quiet,elapsedMs,drain,events,captureLoopMax,workerMiB,workerCPU,gpuMean:gpu.length?mean(gpu):null,gpuSamples:gpu.length,seconds,active,updates,misses,reason,wasLive,transfers,errors,transport,trace,frames:ctl.stats,
    captureP95:p95(times),changeP95:p95(ages),switchP95:p95(moves),maxLoop:latency.max/1e6,
    cpuMean:mean(cpu),workingSetMean:mean(memory),workingSetPeak:Math.max(...memory),stopMs};
  const pass=wasLive && active>0 && !reason && !errors && transfers===2*rounds && !ctl.broken &&
    trace.streams===1 && transport.connects===1 && !trace.playbackGaps && trace.starts===count && trace.ends===count && trace.stopped===0 &&
    !!trace.final && !trace.gaps && !trace.final.dropped && !trace.final.flushed && trace.final.produced===trace.delivered &&
    trace.delivered===transport.mic && (mode==='baseline'||(transport.images>0&&report.captureP95<=1500&&
    report.changeP95<=2000 && misses<=updates*.1 && stopMs<=150 && (ctl.stats.minSpacing??1000)>=1000)) && captureLoopMax<=120 && report.maxLoop<=120;
  console.log('VISION-II '+JSON.stringify({...report,pass}));
  app.exit(pass?0:1);
}
setTimeout(()=>app.exit(2),(seconds+50)*1000);
app.whenReady().then(main).catch(e=>{console.error('Experiment failed',e.message.slice(0,220),e.stack.split('\n')[1]);app.exit(2);});
