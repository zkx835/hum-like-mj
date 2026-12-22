// WAV blobs are shared by duplicate clips. AudioBuffer and waveform data are
// derived once per blob and disappear when the last reference is released.
const takeCache=new WeakMap();
function cacheTake(blob,buffer){
  const x=buffer.getChannelData(0), peaks=new Float32Array(Math.min(800,x.length));
  for(let i=0;i<x.length;i++){
    const bin=Math.floor(i*peaks.length/x.length);
    peaks[bin]=Math.max(peaks[bin],Math.abs(x[i]));
  }
  takeCache.set(blob,{buffer,peaks});
}
function recordBlob(buffer){
  const blob=new Blob([encodeWav(buffer.getChannelData(0),buffer.sampleRate,true)],{type:'audio/wav'});
  cacheTake(blob,buffer);
  return blob;
}
async function unpackTakes(p){
  const used=new Set(p.tracks.flatMap(t=>t.clips.map(c=>c.take)).filter(Boolean));
  const audio=Object.create(null);
  for(const id of used){
    let blob=p.audio?.[id];
    if(typeof blob==='string'){
      const bytes=Uint8Array.from(atob(blob),c=>c.charCodeAt(0));
      blob=new Blob([bytes],{type:'audio/wav'});
    }
    if(!(blob instanceof Blob))throw Error('缺少人声素材');
    if(!takeCache.has(blob)){
      const bytes=await blob.arrayBuffer(), v=new DataView(bytes);
      if(bytes.byteLength<46)throw Error('录音格式错误');
      const float=v.getUint16(20,true)===3, width=float?4:2;
      if(v.getUint32(0)!==0x52494646 || v.getUint32(8)!==0x57415645 ||
        v.getUint32(36)!==0x64617461 || (!float && v.getUint16(20,true)!==1) || v.getUint16(22,true)!==1 ||
        v.getUint16(34,true)!==width*8 || v.getUint32(40,true)!==bytes.byteLength-44 || (bytes.byteLength-44)%width)throw Error('录音格式错误');
      const buffer=new AudioBuffer({numberOfChannels:1,length:(bytes.byteLength-44)/width,sampleRate:v.getUint32(24,true)});
      const samples=buffer.getChannelData(0);
      if(float){
        const pcm=new Float32Array(bytes,44);
        if(!pcm.every(Number.isFinite))throw Error('录音采样错误');
        samples.set(pcm);
      }else for(let i=0;i<samples.length;i++)samples[i]=v.getInt16(44+2*i,true)/32768;
      cacheTake(blob,buffer);
    }
    audio[id]=blob;
  }
  p.audio=audio;
  return p;
}
function pruneTakes(p){
  if(!p.audio)return;
  const used=new Set(p.tracks.flatMap(t=>t.clips.map(c=>c.take)));
  for(const id of Object.keys(p.audio))if(!used.has(id))delete p.audio[id];
}
async function portableProject(p){
  const copy=structuredClone(p);
  for(const [id,blob] of Object.entries(copy.audio||{})){
    copy.audio[id]=await new Promise((resolve,reject)=>{
      const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(blob);
    });
  }
  return copy;
}
let workspaceDb;
function database(){
  if(!workspaceDb)workspaceDb=new Promise((resolve,reject)=>{
    const req=indexedDB.open('hum-like-mj.workspace',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('workspace');
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
  });
  return workspaceDb;
}
async function readWorkspace(){
  const db=await database();
  return new Promise((resolve,reject)=>{
    const req=db.transaction('workspace').objectStore('workspace').get('current');
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
  });
}
async function writeWorkspace(p){
  const db=await database();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('workspace','readwrite');
    tx.objectStore('workspace').put(p,'current');
    tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
  });
}
