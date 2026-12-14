const {app,powerMonitor}=require('electron');
const {unlocked}=require('./fixture.cjs');
const {fixture}=require('./fixture.cjs');
const {open}=require('./native.cjs');
const {Awareness,changed,fingerprint}=require('./awareness.cjs');
const {mkdtempSync,readdirSync,readFileSync,statSync}=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
// Limit scans strictly to this disposable profile. Never inspect system TEMP.
const root=mkdtempSync(join(tmpdir(),'jarvis-native-fixture-'));
app.setPath('userData',root);
app.setPath('temp',root);
process.env.TEMP=process.env.TMP=root;
const signatures=[];
function scan(dir=root,result={checked:0,skipped:0,hits:0}) {
  for(const entry of readdirSync(dir,{withFileTypes:true})) {
    const path=join(dir,entry.name);
    if(entry.isSymbolicLink()) {result.skipped++;continue;}
    try {
      if(entry.isDirectory()) {scan(path,result);continue;}
      if(!entry.isFile() || statSync(path).size>16*1024*1024) {result.skipped++;continue;}
      const bytes=readFileSync(path);
      result.checked++;
      if(signatures.some(sample=>bytes.includes(sample))) result.hits++;
    } catch {result.skipped++;}
  }
  return result;
}
async function loseSource(f,child) {
  let submitted=0, closed=false, encoded=false;
  const controller=new Awareness({
    state:()=>({session:1,source:'synthetic',identity:f.valid()?f.identity:null,revision:1,
      visible:f.valid(),protected:true,unlocked:unlocked()}),
    pressure:()=>false,
    capture:async()=>{
      const image=await child.capture();
      return {...image,encode:async q=>{
        const jpeg=await image.encode(q);
        encoded=true;
        // Reproduce a native close after the bytes arrive but before submission.
        f.win.destroy();
        return jpeg;
      }};
    },
    send:()=>{submitted++;return true;},
    release:()=>child.close()
  });
  f.win.once('closed',()=>{closed=true;controller.stop('closed');});
  powerMonitor.once('lock-screen',()=>controller.stop('lock'));
  const token=controller.offer(1,true);
  if(!controller.start(token)) throw Error('fixture unavailable');
  await controller.tick();
  return encoded && closed && !controller.live && !controller.start(token) && !submitted;
}
app.on('window-all-closed',()=>{});
async function main(){
  const f=await fixture(true);
  await f.paint('EAGLE',1000);
  const child=open(f);
  let localChanges=0,duplicates=0,previous;
  const times=[];
  try {
    for(let i=0;i<21;i++){
      if(i%2) await f.paint('EAGLE',1001+((i-1)/2));
      const t=performance.now();
      const frame=await child.capture();
      const fp=fingerprint(frame.small);
      if(i%2 && changed(previous,fp)) localChanges++;
      if(i && !(i%2) && !changed(previous,fp)) duplicates++;
      const jpeg=await frame.encode(78);
      if(jpeg.length>256*1024 || jpeg[0]!==255 || jpeg[1]!==216) throw Error('encoding');
      const mid=jpeg.length>>1;
      signatures.push(Buffer.from(jpeg.subarray(mid,mid+64)));
      jpeg.fill(0);
      frame.discard();
      times.push(performance.now()-t);
      previous=fp;
    }
    const p95=times.sort((a,b)=>a-b)[19];
    const during=scan();
    const closureDenied=await loseSource(f,child);
    await new Promise(resolve=>setTimeout(resolve,350));
    const after=scan();
    console.log('NATIVE '+JSON.stringify({localChanges,duplicates,p95,closureDenied,during,after}));
    return localChanges>=9 && duplicates===10 && p95<=1500 && closureDenied &&
      during.checked>0 && after.checked>0 && !during.hits && !after.hits;
  } finally { child.close(); if(!f.win.isDestroyed()) f.win.destroy(); for(const bytes of signatures) bytes.fill(0); }
}
setTimeout(()=>app.exit(2),30000);
app.whenReady().then(main).then(ok=>app.exit(ok?0:1)).catch(e=>{console.error('Native fixture failed',e.message);app.exit(2);});
