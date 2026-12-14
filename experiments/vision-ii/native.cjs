'use strict';
const {spawn}=require('node:child_process');
const {join}=require('node:path');
const {unlocked}=require('./fixture.cjs');
const {WIDTH,HEIGHT}=require('./awareness.cjs');

function open(f) {
  if(!f.valid() || !unlocked()) throw Error('source unavailable');
  const hwnd=f.win.getNativeWindowHandle().readBigUInt64LE();
  const child=spawn(join(__dirname,'../../dist/fixture-wgc.exe'),[String(hwnd)],{
    windowsHide:true, stdio:['pipe','pipe','inherit'],env:{SystemRoot:process.env.SystemRoot}
  });
  let pending, closed=false, data=Buffer.alloc(0);
  function close(){
    if(closed) return;
    closed=true;
    if(pending) pending.reject(Error('native unavailable'));
    pending=null;
    data.fill(0);
    child.stdin.end();
    child.kill();
  }
  child.once('exit',close);
  child.once('error',close);
  child.stdin.on('error',close);
  child.stdout.on('error',close);
  child.stdout.on('data',chunk=>{
    if(!pending || closed || data.length+chunk.length>1024*1024+4) return close();
    data=Buffer.concat([data,chunk]);
    if(data.length<4) return;
    const length=data.readUInt32LE();
    if(length>1024*1024 || !length || data.length>length+4) return close();
    if(data.length===length+4) {
      const {resolve}=pending;
      pending=null;
      const bytes=data.subarray(4);
      data=Buffer.alloc(0);
      resolve(bytes);
    }
  });
  function request(command) {
    if(closed || pending || !unlocked() || !f.valid()) throw Error('invalid frame request');
    return new Promise((resolve,reject)=>{
      pending={resolve,reject};
      child.stdin.write(command+'\n');
    });
  }
  const resources=[];
  return {close,resources, pid:child.pid,async capture(){
    const packet=await request('sample');
    const small=packet.subarray(16);
    if(small.length!==WIDTH*HEIGHT*4) {close(); throw Error('native sample size');}
    resources.push([performance.now(),packet.readDoubleLE(0),packet.readDoubleLE(8)]);
    return {small,source:'synthetic',identity:f.identity, encode:q=>request(String(q)),
      discard:()=>{if(!closed) child.stdin.write('discard\n');}};
  }};
}
module.exports={open};
