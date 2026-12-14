function instrument() {
  const stats=window.probe={streams:0,delivered:0,gaps:0,maxAck:0,starts:0,ends:0,stopped:0,events:[],maxGapMs:0,playbackGaps:0};
  function note(kind,value) {
    if(kind==='gap' && stats.events.length<30) stats.events.push([kind,Date.now(),document.hidden,Math.round(value)]);
    if(kind==='visibility') stats.visibilityChanges=(stats.visibilityChanges??0)+1;
  }
  document.addEventListener('visibilitychange',()=>note('visibility',0));
  // Worklet sequence accounting cannot see an audio device clock that stops.
  // Measure both clocks independently relative to their own first callback.
  function clock(ctx,key) {
    const wall=performance.now(),audio=ctx.currentTime;
    const info=stats[key]={changes:0};
    ctx.addEventListener('statechange',()=>info.changes++);
    return ()=>{
      info.wallMs=Math.round(performance.now()-wall);
      info.audioMs=Math.round((ctx.currentTime-audio)*1000);
      info.lagMs=info.wallMs-info.audioMs;
    };
  }
  const devices=navigator.mediaDevices, get=devices.getUserMedia.bind(devices);
  devices.getUserMedia=async options=>{stats.streams++; return get(options);};
  window.AudioWorkletNode=class extends AudioWorkletNode {
    constructor(ctx,name,options) {
      super(ctx,name,options);
      if(name!=='voice-capture') return;
      let seq=-1,received,read;
      this.port.addEventListener('message',({data})=>{
        if(data.report) {if(data.final) stats.final=data; return;}
        (read??=clock(ctx,'inputClock'))();
        received=performance.now();
        stats.delivered++;
        stats.gaps+=data.seq-seq-1;
        seq=data.seq;
      });
      const post=this.port.postMessage.bind(this.port);
      this.port.postMessage=m=>{
        if(m==='ready' && received!==undefined) stats.maxAck=Math.max(stats.maxAck,performance.now()-received);
        post(m);
      };
    }
  };
  const create=AudioContext.prototype.createBufferSource;
  let end,read;
  AudioContext.prototype.createBufferSource=function() {
    const source=create.call(this);
    const stop=source.stop.bind(source);
    source.stop=(...args)=>{stats.stopped++;return stop(...args);};
    const start=source.start.bind(source);
    source.start=(time,...args)=>{
      (read??=clock(this,'outputClock'))();
      stats.starts++;
      const gap=end===undefined?0:(time-end)*1000;
      if(gap>0.001) {stats.playbackGaps++; note('gap',gap);}
      stats.maxGapMs=Math.max(stats.maxGapMs,gap);
      end=time+source.buffer.duration;
      window.probeTailMs=()=>Math.round((end-this.currentTime)*1000);
      return start(time,...args);
    };
    source.addEventListener('ended',()=>stats.ends++);
    return source;
  };
}
module.exports=instrument;
