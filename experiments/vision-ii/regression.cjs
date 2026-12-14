const {test} = require('node:test');
const assert = require('node:assert/strict');
const {Awareness, LIMIT, WIDTH, HEIGHT} = require('./awareness.cjs');
function lab(extra={}) {
  const v={session:1,source:'window',identity:'fixture',unlocked:true,visible:true,protected:true,revision:1};
  const x = {t:0, sends:[], v, level:32, busy:false};
  x.frame = () => {
    const small=Buffer.alloc(WIDTH*HEIGHT*4,32);
    small.fill(255,0,40);
    small.fill(x.level,100,116);
    return {small,source:v.source,identity:v.identity, encode:()=>Buffer.from([255,216,255,217])};
  };
  x.a = new Awareness({state:()=>v,pressure:()=>x.busy,now:()=>x.t,capture:()=>x.frame(),
    send:()=>{ x.sends.push(x.t); return true; },...extra});
  x.start=()=>x.a.start(x.a.offer(v.revision,true));
  x.tick=async(t,speech=false)=>{ x.t=t; await x.a.tick(speech); };
  return x;
}
test('review must draw, match revision, be current, and authorize once',()=>{
  const {a,v,start}=lab();
  assert.equal(a.offer(1,false),undefined);
  const first=a.offer(1,true);
  v.revision++;
  assert.equal(a.start(first),false);
  assert.equal(a.offer(1,true),undefined);
  const second=a.offer(2,true);
  assert.equal(a.start(second),true);
  assert.equal(a.start(second),false);
  a.stop();
  assert.equal(a.start(second),false);
  v.manual=true;
  assert.equal(start(),false);
});
test('expired preview cannot start',()=>{
  const x=lab(), key=x.a.offer(1,true);
  x.t=60_000;
  assert.equal(x.a.start(key),false);
});
for (const [field,bad] of Object.entries({visible:false,protected:false,source:'other',identity:'replacement',unlocked:undefined,session:2,manual:true})) {
  test('revoke pending encode on '+field,async()=>{
    let resolve;
    const x=lab({capture:()=>({...x.frame(),encode:()=>new Promise(r=>{resolve=r;})})});
    x.start();
    const tick=x.tick(0);
    await Promise.resolve();
    const previous=x.v[field];
    x.v[field]=bad;
    resolve(Buffer.from([255,216,255,217]));
    await tick;
    x.v[field]=previous;
    await x.tick(2000);
    assert.equal(x.a.live,undefined);
    assert.deepEqual(x.sends,[]);
  });
}
test('Stop during capture holds native lease until settled and cancels late pixels',async()=>{
  let done;
  const x=lab({capture:()=>new Promise(r=>{done=r;})});
  x.start();
  const pending=x.tick(0);
  await x.tick(1500);
  assert.equal(x.a.stats.busy,1);
  x.a.stop();
  assert.equal(x.start(),false);
  done(x.frame());
  await pending;
  assert.equal(x.start(),true);
  assert.deepEqual(x.sends,[]);
});
test('timeout revokes, does not free a hung backend',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let finish;
  const x=lab({capture:()=>new Promise(r=>{finish=r;})});
  x.start();
  const pending=x.tick(0);
  t.mock.timers.tick(5000);
  assert.equal(x.a.reason,'timeout');
  assert.equal(x.start(),false);
  finish(x.frame());
  await pending;
  assert.equal(x.sends.length,0);
});
test('static backoff, speech wake, gradual localized change against last submitted fingerprint',async()=>{
  const x=lab();
  x.start();
  for(let i=0;i<=30;i++) await x.tick(i*1000);
  assert.equal(x.sends.length,1);
  const samples=x.a.stats.samples;
  await x.tick(31000);
  assert.equal(x.a.stats.samples,samples);
  x.level+=8;
  await x.tick(32000,true);
  x.level+=8;
  await x.tick(33000,true);
  assert.deepEqual(x.sends,[0,33000]);
});
test('rate and congestion never cause replay or catch-up',async()=>{
  const x=lab();
  x.start();
  await x.tick(0);
  x.level=100;
  await x.tick(999,true);
  x.busy=true;
  await x.tick(1000);
  x.busy=false;
  await x.tick(2000);
  assert.deepEqual(x.sends,[0,2000]);
  assert.equal(x.a.stats.pressure,1);
});
test('oversized retry bounded, stale, blank and mismatched source discarded',async()=>{
  for(const mode of ['oversize','stale','blank','identity']) {
    let encodes=0;
    const x=lab({capture:()=>{
      const f=x.frame();
      if(mode==='identity') f.identity='other';
      if(mode==='blank') f.small.fill(0);
      if(mode==='stale') x.t+=2001;
      if(mode==='oversize') f.encode=()=>{encodes++;return Buffer.alloc(LIMIT+1);};
      return f;
    }});
    x.start();
    await x.tick(0);
    assert.equal(x.sends.length,0);
    if(mode==='oversize') assert.equal(encodes,2);
  }
});
test('failed protection restoration denies subsequent sharing',()=>{
  const x=lab({release(){throw Error();}});
  x.start();
  x.a.stop();
  assert.equal(x.start(),false);
});
test('manual limiter refusal does not advance the fingerprint',async()=>{
  let n=0;
  const x=lab({send:()=> ++n===1?'rate-limited':true});
  x.start();
  await x.tick(0);
  await x.tick(1000);
  assert.equal(n,2);
  assert.equal(x.a.stats.submitted,1);
});
test('latency accumulation limits transport rate across sharing grants',async()=>{
  const x=lab({capture:()=>{x.t+=x.t===0?400:0;return x.frame();}});
  x.start();
  await x.tick(0);
  x.a.stop();
  x.start();
  await x.tick(1000);
  await x.tick(2000);
  assert.deepEqual(x.sends,[400,2000]);
});
test('pressure appears during encoding, then clears without retaining obsolete pixels',async()=>{
  const jpeg=Buffer.from([255,216,255,217]);
  const x=lab({capture:()=>({...x.frame(),encode:()=>{x.busy=true;return jpeg;}})});
  x.start();
  await x.tick(0);
  assert.equal(x.a.stats.pressure,1);
  assert.deepEqual(x.sends,[]);
  assert.deepEqual(jpeg,Buffer.alloc(4));
  assert.equal(x.a.previous,undefined);
});
test('unchanged input discards worker bitmap without encoding it',async()=>{
  let encodes=0,discards=0;
  const x=lab({capture:()=>({...x.frame(),discard:()=>discards++,encode:()=>{encodes++;return Buffer.from([255,216,255,217]);}})});
  x.start();
  for(let i=0;i<10;i++) await x.tick(i*1000,true);
  assert.equal(encodes,1);
  assert.equal(discards,10);
  x.a.stop();
  assert.equal(x.a.previous,undefined);
});
test('session-preserving host switch and mute keep visual authorization',async()=>{
  const x=lab();
  x.start();
  await x.tick(0);
  x.v.mode='companion';
  x.v.muted=true;
  x.v.revision++;
  x.level=200;
  await x.tick(1000);
  assert.deepEqual(x.sends,[0,1000]);
});
test('transport failure stops visual work with no automatic reconnect',async()=>{
  const x=lab({send:()=>false});
  x.start();
  await x.tick(0);
  await x.tick(1000);
  assert.equal(x.a.reason,'transport');
  assert.equal(x.a.stats.samples,1);
});
test('capture exception restores protection once and never updates the reference image',async()=>{
  let calls=0;
  const x=lab({capture:()=>{throw Error('timeout');},release:()=>calls++});
  x.start();
  await x.tick(0);
  x.a.stop();
  assert.equal(calls,1);
  assert.equal(x.a.previous,undefined);
  assert.deepEqual(x.sends,[]);
});
const {guard}=require('./provider-guard.cjs');
for(const event of [{code:429},{error:{code:429}},{error:{status:'RESOURCE_EXHAUSTED'}},
  {message:'status 429 synthetic test'},{reason:'quota failure synthetic test'}]) {
  test('first provider error revokes once and preserves only sanitized quota evidence',()=>{
    const summary={};
    let stops=0;
    const fail=guard(summary,()=>stops++);
    fail(event);
    fail({code:1000,reason:'synthetic close'});
    assert.equal(stops,1);
    assert.equal(summary.cause,'quota');
    assert.equal(JSON.stringify(summary).includes('synthetic'),false);
  });
}
test('ordinary provider failure is not mislabeled quota exhaustion',()=>{
  const summary={};
  guard(summary,()=>{})({code:1011,reason:'internal synthetic failure'});
  assert.deepEqual(summary,{code:1011,cause:'provider'});
});
test('truthy preview values and coercible session ids cannot authorize',()=>{
  const x=lab();
  assert.equal(x.a.offer(1,'yes'),undefined);
  x.v.session='1';
  assert.equal(x.start(),false);
});
test('synchronous work past the watchdog deadline also revokes authorization',async()=>{
  const x=lab({capture:()=>{x.t=5000;return x.frame();}});
  x.start();
  await x.tick(0);
  assert.equal(x.a.reason,'timeout');
  assert.equal(x.a.live,undefined);
  assert.equal(x.sends.length,0);
});
test('failed disposal closes the source and disallows a replacement',async()=>{
  const x=lab({capture:()=>({...x.frame(),discard(){throw Error('worker');}})});
  x.start();
  await x.tick(0);
  assert.equal(x.a.reason,'disposal');
  assert.equal(x.start(),false);
});
