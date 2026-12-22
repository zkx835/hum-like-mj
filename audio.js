/* Local analysis for monophonic humming and percussive syllables. */
// Learn a recurring quiet spectrum and subtract it only from the analysis copy.
// Overlapping windows preserve a soft voice whose harmonics rise above a fan.
function reduceRoomNoise(samples) {
  const size=256, hop=size/2, levels=[];
  for(let pos=0;pos+size<=samples.length;pos+=size){
    let power=0;
    for(let j=0;j<size;j++)power+=samples[pos+j]**2;
    levels.push({pos,power:power/size});
  }
  if(levels.length<15)return;
  levels.sort((a,b)=>a.power-b.power);
  const floor=levels[Math.floor(levels.length*.12)].power;
  if(floor<1e-9 || levels[Math.floor(levels.length*.95)].power<floor*6)return;
  const quiet=levels.filter(f=>f.power>=floor*.65 && f.power<=floor*1.5);
  if(quiet.length<5)return;

  const window=new Float64Array(size),cos=new Float64Array(hop),sin=new Float64Array(hop);
  const reverse=new Uint8Array(size),re=new Float64Array(size),im=new Float64Array(size);
  for(let j=0;j<size;j++){
    window[j]=Math.sin(Math.PI*(j+.5)/size)**2;
    reverse[j]=(reverse[j>>1]>>1)|((j&1)*hop);
    if(j<hop){cos[j]=Math.cos(2*Math.PI*j/size);sin[j]=Math.sin(2*Math.PI*j/size);}
  }
  function transform(inverse){
    for(let j=0;j<size;j++){
      const k=reverse[j];
      if(j<k){[re[j],re[k]]=[re[k],re[j]];[im[j],im[k]]=[im[k],im[j]];}
    }
    for(let width=2;width<=size;width*=2){
      const half=width/2,stride=size/width;
      for(let start=0;start<size;start+=width)for(let j=0;j<half;j++){
        const a=start+j,b=a+half,k=j*stride,s=inverse?sin[k]:-sin[k];
        const r=re[b]*cos[k]-im[b]*s,i=re[b]*s+im[b]*cos[k];
        re[b]=re[a]-r;im[b]=im[a]-i;re[a]+=r;im[a]+=i;
      }
    }
  }
  function spectrum(pos){
    for(let j=0;j<size;j++){re[j]=(samples[pos+j]||0)*window[j];im[j]=0;}
    transform(false);
  }
  const noise=new Float64Array(hop+1), times=Math.min(quiet.length,32);
  for(let i=0;i<times;i++){
    spectrum(quiet[Math.round(i*(quiet.length-1)/(times-1))].pos);
    for(let k=0;k<=hop;k++)noise[k]+=(re[k]**2+im[k]**2)/times;
  }
  // A quiet sung note can also be steady. Require the quiet spectrum to
  // persist at a similar level beneath louder sounds before treating it as noise.
  const total=noise.reduce((sum,value)=>sum+value,0);
  let matches=0;
  for(let i=0;i<12;i++){
    spectrum(levels[Math.floor((.80+.18*i/11)*(levels.length-1))].pos);
    let shared=0;
    for(let k=0;k<=hop;k++){
      const power=re[k]**2+im[k]**2;
      if(power>=noise[k]*.12 && power<=noise[k]*6)shared+=noise[k];
    }
    if(shared>total*.42)matches++;
  }
  if(matches<4)return;
  const clean=new Float32Array(samples.length);
  for(let pos=-hop;pos<samples.length;pos+=hop){
    spectrum(pos);
    for(let k=0;k<=hop;k++){
      const power=re[k]**2+im[k]**2;
      const gain=Math.max(0,1-1.8*noise[k]/Math.max(1e-20,power));
      re[k]*=gain;im[k]*=gain;
      if(k>0 && k<hop){re[size-k]*=gain;im[size-k]*=gain;}
    }
    transform(true);
    for(let j=Math.max(0,-pos);j<Math.min(size,clean.length-pos);j++)clean[pos+j]+=window[j]*re[j]/size;
  }
  for(let j=0;j<hop;j++){
    const norm=window[j]**2+window[j+hop]**2;
    for(let i=j;i<clean.length;i+=hop)clean[i]/=norm;
  }
  samples.set(clean);
  const residual=quiet.map(({pos})=>{
    let power=0;
    for(let j=0;j<size;j++)power+=clean[pos+j]**2;
    return Math.sqrt(power/size);
  }).sort((a,b)=>a-b);
  return Math.min(Math.sqrt(floor)*.35,residual[Math.floor(residual.length*.9)]*1.6);
}

function transcribe(input, rate, drums = false, captureCurve = false) {
  const notes = [];
  const target = 8000;
  const count = Math.floor(input.length * target / rate);
  const x = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const a = Math.floor(i * rate / target);
    const b = Math.min(input.length, Math.max(a + 1, Math.floor((i + 1) * rate / target)));
    let sum = 0;
    for (let j = a; j < b; j++) sum += input[j];
    x[i] = sum / (b - a);
  }
  // Put the analysis copy on a common scale before applying absolute gates.
  // Keep the original recording intact for vocal playback and reanalysis.
  let peak=0;
  for(const value of x)peak=Math.max(peak,Math.abs(value));
  if(peak>0){
    const scale=.5/peak;
    for(let i=0;i<count;i++)x[i]*=scale;
  }
  const hop = 80;
  const size = drums ? 160 : 256;
  const fast = drums ? null : makePitchDetector(256);
  const slow = drums ? null : makePitchDetector(512);
  let padded, residualFloor=0;
  if (!drums) {
    residualFloor=reduceRoomNoise(x)||0;
    padded = new Float32Array(count+512);
    let dc=0, low=0, smooth=0;
    for(let i=0;i<x.length;i++){
      dc+=.018*(x[i]-dc);
      low+=.56*(x[i]-dc-low);smooth+=.56*(low-smooth);padded[i+256]=smooth;
    }
    fast.clarityThreshold=.90;slow.clarityThreshold=.90;
  }
  const frames = [];
  let previous = 0, floor = 0, lastHit = -1;
  for (let pos = 0; drums ? pos+size<=count : pos<count; pos += hop) {
    let energy = 0, crossings = 0;
    const frameStart=drums?pos:Math.max(0,pos-hop/2);
    const frameEnd=Math.min(count,drums?pos+size:pos+hop/2);
    for (let j = frameStart; j < frameEnd; j++) {
      const v = x[j];
      energy += v * v;
      if (j>frameStart && (v > 0) !== (x[j-1] > 0)) crossings++;
    }
    const rms = Math.sqrt(energy / (frameEnd-frameStart));
    const time = pos / target;
    const velocity = Math.min(1, Math.sqrt(rms) * 1.65);
    if (drums) {
      if (rms > Math.max(.007, floor * 1.65, previous * 1.12) && time - lastHit > .075) {
        notes.push({t:time, d:.14, p:crossings > 50 ? 42 : crossings > 18 ? 38 : 36, v:velocity});
        lastHit = time;
      } else if (notes.length && time - lastHit < .045) {
        const hit = notes[notes.length - 1];
        hit.v = Math.max(hit.v, velocity);
        if (crossings > 50) hit.p = 42;
        else if (crossings > 18 && hit.p === 36) hit.p = 38;
      }
      floor = floor * .84 + rms * .16;
      previous = rms;
      continue;
    }
    const candidates=[];
    if(rms>Math.max(.00004,residualFloor)){
      for(const [detector,width] of [[fast,256],[slow,512]]){
        const begin=pos+256-width/2;
        const [hz,clarity]=detector.findPitch(padded.subarray(begin,begin+width),target);
        if(hz>=50 && hz<=1400 && clarity>=.55){
          candidates.push({p:69+12*Math.log2(hz/440),q:clarity,wide:width===512});
        }
      }
    }
    frames.push({candidates,pitch:null,guide:null,velocity,rms});
  }
  if (drums) return captureCurve ? {notes} : notes;
  // Select between two centered estimates over each voiced run. A single
  // ambiguous frame shouldn't send a sustained vowel to another octave.
  for(let i=0;i<frames.length;){
    if(!frames[i].candidates.length){i++;continue;}
    const start=i;
    while(i<frames.length && frames[i].candidates.length){
      const last=i>start?frames[i-1].candidates:[];
      for(const c of frames[i].candidates){
        let best=Infinity,previous=0;
        for(let k=0;k<last.length;k++){
          const delta=Math.abs(last[k].p-c.p);
          const cost=last[k].cost+Math.min(2.2,delta*.18);
          if(cost<best){best=cost;previous=k;}
        }
        c.cost=(last.length?best:0)+(1-c.q)*2+(c.wide?.04:0);c.previous=previous;
      }
      i++;
    }
    const tail=frames[i-1].candidates;
    let key=tail.length===2 && tail[1].cost<tail[0].cost?1:0;
    for(let j=i-1;j>=start;j--){
      const c=frames[j].candidates[key];key=c.previous;
      frames[j].guide=c.p;frames[j].clarity=c.q;
      if(c.q>=.76)frames[j].pitch=c.p;
    }
  }
  // Bridge brief losses of periodicity within a tone. Sustained silence
  // still marks a new attack, even when both sides have the same pitch.
  for (let i = 1; i < frames.length;) {
    if (frames[i].pitch !== null) { i++; continue; }
    const start = i;
    let quietest = Infinity;
    while (i < frames.length && frames[i].pitch === null) {
      quietest = Math.min(quietest, frames[i++].rms);
    }
    const left = frames[start-1].pitch, right = frames[i]?.pitch;
    const gap = i-start;
    if (left == null || right == null || Math.abs(left-right)>1.5 || gap>(quietest>.00025 ? 8 : 2)) continue;
    for (let j=0;j<gap;j++) frames[start+j].pitch = left+(right-left)*(j+1)/(gap+1);
  }

  function emitPhrase(start,end) {
    const count = end-start;
    if (count<5) return;
    const candidates = new Set();
    for (let i=start;i<end;i++) candidates.add(Math.round(frames[i].pitch));
    const keys = Array.from(candidates);
    const costs = new Float64Array(keys.length);
    // For a switch all destination keys share the same cheapest predecessor.
    const switched = new Uint8Array(count*keys.length);
    const bestAt = new Uint8Array(count);
    let best=0;
    for (let step=0;step<count;step++) {
      const changeCost = costs[best]+2.8;
      bestAt[step]=best;
      for (let k=0;k<keys.length;k++) {
        if (costs[k]>changeCost) { costs[k]=changeCost; switched[step*keys.length+k]=1; }
        const error = frames[start+step].pitch-keys[k];
        costs[k]+=Math.min(4,error*error);
      }
      for(let k=0;k<keys.length;k++) if(costs[k]<costs[best]) best=k;
    }
    const labels = new Uint8Array(count);
    for(let i=count-1;i>=0;i--) {
      labels[i]=keys[best];
      if(switched[i*keys.length+best]) best=bestAt[i];
    }
    for(let i=0;i<count;) {
      const first=i, pitch=labels[i];
      let velocity=0;
      while(i<count && labels[i]===pitch) velocity=Math.max(velocity,frames[start+i++].velocity);
      const t = Math.max(0,(start+first)*.01-.005);
      const until = start+i===frames.length ? input.length/rate : (start+i)*.01-.005;
      notes.push({t,d:until-t,p:pitch,v:velocity});
    }
  }
  for(let i=0;i<frames.length;) {
    if(frames[i].pitch===null){i++;continue;}
    const start=i;
    while(i<frames.length && frames[i].pitch!==null)i++;
    emitPhrase(start,i);
  }
  if(!captureCurve) return notes;
  // Keep an independent performance curve. Note boundaries are useful for
  // display, but should never retrigger the instrument during a held vowel.
  const levels = frames.filter(f=>f.guide!==null).map(f=>f.rms).sort((a,b)=>a-b);
  if(levels.length<5)return {notes};
  const reference=Math.max(.0002,levels[Math.floor(levels.length*.85)]);
  const anchors=[];
  for(let i=0;i<frames.length;i++) {
    const f=frames[i];
    if(f.guide===null || f.clarity<.68)continue;
    if(f.rms<reference*.022 && (f.clarity<.90 || f.rms<residualFloor*2))continue;
    const neighbors=frames.slice(Math.max(0,i-2),i+3).map(f=>f.guide).filter(Number.isFinite).sort((a,b)=>a-b);
    if(neighbors.length>=3)anchors.push({i,p:neighbors[neighbors.length>>1]});
  }
  if(anchors.length<3)return {notes};
  const curve=[], pitchGaps=[];
  let next=0;
  const length=input.length/rate, points=Math.max(2,Math.ceil(length/.02)+1);
  for(let j=0;j<points;j++){
    const center=j*length/(points-1);
    const i=Math.min(frames.length-1,Math.round(center/.01));
    while(next<anchors.length-1 && anchors[next].i<i)next++;
    const right=anchors[next],left=anchors[Math.max(0,next-1)];
    const nearest=Math.min(Math.abs(i-left.i),Math.abs(i-right.i));
    const blend=Math.max(0,Math.min(1,(i-left.i)/Math.max(1,right.i-left.i)));
    const p=left.p+(right.p-left.p)*blend;
    const relative=Math.max(0,((frames[i].rms-residualFloor)/reference-.014)/.986);
    const support=Math.min(1,Math.max(0,(12-nearest)/7));
    const quietTone=frames[i].clarity>=.90 && frames[i].rms>residualFloor*2;
    const gain=Math.min(1,Math.max(quietTone?.06:0,Math.sqrt(relative)*.85))*support;
    curve.push(Math.round(p*100),Math.round(gain*255));
    // Retain which interior estimates came from interpolation, so bow playback
    // can inspect the actual approach and landing instead of trusting a ramp.
    if(left.i<i && i<right.i && right.i-left.i>=5){
      const last=pitchGaps.length-1;
      if(last>=0 && pitchGaps[last]===j)pitchGaps[last]=j+1;
      else pitchGaps.push(j,j+1);
    }
  }
  return {notes,curve,pitchGaps};
}

const voices = {
  grand: {name:'原声钢琴',short:'PIANO',struck:true,color:'#796348',fill:'#ebdecc'},
  guitar: {name:'木吉他',short:'GUITAR',struck:true,color:'#9c653d',fill:'#efd7bf'},
  piano: {name:'电钢琴', short:'KEYS', color:'#c49a3d', fill:'#f7df9b'},
  bass: {name:'电贝斯', short:'BASS', struck:true, color:'#438068', fill:'#c0dfca'},
  drums: {name:'鼓组', short:'DRUMS', color:'#b96648', fill:'#f3c5ae'},
  flute: {name:'长笛', short:'FLUTE', color:'#4f889c', fill:'#c1dfeb'},
  ensemble: {name:'电影弦乐合奏',short:'STRINGS',bow:'ensemble',color:'#675287',fill:'#e1d7f4'},
  strings: {name:'小提琴',short:'VIOLIN',bow:'violin',color:'#83729f',fill:'#dcd2ec'},
  viola: {name:'中提琴',short:'VIOLA',bow:'viola',color:'#846a82',fill:'#e3cfde'},
  cello: {name:'大提琴',short:'CELLO',bow:'cello',color:'#936b50',fill:'#edd8c4'},
  contrabass: {name:'低音提琴',short:'DBASS',bow:'contrabass',color:'#65774d',fill:'#d7dfbd'},
  vocal: {name:'原声（人声）',short:'VOCAL',color:'#a55070',fill:'#f2d1df'}
};

function makeBus(ctx) {
  const bus = ctx.createDynamicsCompressor();
  bus.longSources = new Set();
  bus.threshold.value = -12;
  bus.ratio.value = 6;
  bus.connect(ctx.destination);
  return bus;
}

const noiseCache = new WeakMap();
function sound(ctx, bus, voice, note, when, length, volume, offset = 0) {
  const gain = ctx.createGain();
  gain.connect(bus);
  const freq = 440 * 2 ** ((note.p-69)/12);
  const osc = ctx.createOscillator();
  const drum = voice === 'drums';
  const attack = voice === 'flute' ? .025 : .006;
  const release = drum ? .03 : .06;
  const velocity = Math.max(.0002, volume * note.v * (drum ? .43 : .32));
  const end = when + Math.max(.015, length);
  gain.gain.setValueAtTime(.0001, when);
  const hit = when + Math.min(attack, length * .45);
  gain.gain.exponentialRampToValueAtTime(velocity, hit);
  const sustain = voice === 'piano' ? .34 + .66*Math.exp(-2*(length+offset)) : drum ? .04 : .78;
  gain.gain.exponentialRampToValueAtTime(Math.max(.0001, velocity*sustain), end);
  gain.gain.exponentialRampToValueAtTime(.0001, end + release);
  if (drum && note.p !== 36) {
    if (!noiseCache.has(ctx)) {
      const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * .4), ctx.sampleRate);
      const data = buffer.getChannelData(0);
      let seed = 77;
      for (let i=0; i<data.length; i++) { seed = (Math.imul(1664525,seed)+1013904223)>>>0; data[i] = seed / 2147483648 - 1; }
      noiseCache.set(ctx, buffer);
    }
    const noise = ctx.createBufferSource(), filter = ctx.createBiquadFilter();
    noise.buffer = noiseCache.get(ctx); noise.loop = true;
    filter.type = 'highpass'; filter.frequency.value = note.p === 42 ? 4800 : 800;
    noise.connect(filter).connect(gain);
    noise.start(when); noise.stop(end + release);
    noise.onended = () => { noise.disconnect(); filter.disconnect(); gain.disconnect(); };
    return;
  }
  osc.frequency.setValueAtTime(drum ? 135 : freq, when);
  if (drum) osc.frequency.exponentialRampToValueAtTime(43,end);
  osc.type = voice === 'piano' ? 'triangle' : 'sine';
  const tone = ctx.createBiquadFilter();
  tone.type='lowpass'; tone.frequency.value = 5600;
  osc.connect(tone).connect(gain);
  osc.start(when); osc.stop(end + release);
  osc.onended = () => { osc.disconnect(); tone.disconnect(); gain.disconnect(); };
}

function performanceNotes(clip, voice) {
  if (!clip.legato || voice==='drums') return clip.notes;
  const notes=[];
  for (const n of [...clip.notes].sort((a,b)=>a.t-b.t)) {
    const prev=notes.at(-1);
    if (prev) {
      const gap=n.t-(prev.t+prev.d);
      // Stored clips only contain note events, so this edit is optional.
      // Only touch tiny gaps. Keep overlaps, longer rests and clip edges.
      if (gap>=-1e-6 && gap<=.075) {
        if (prev.p===n.p) {
          prev.d=n.t+n.d-prev.t;
          prev.v=Math.max(prev.v,n.v);
          continue;
        }
        prev.d=n.t-prev.t;
      }
    }
    notes.push({...n});
  }
  return notes;
}

// Remove isolated pitch estimates inside voiced runs. Read adjacent frames
// from the full take so seeking and exporting follow the same melody.
function stableCents(curve, frame) {
  const i=2*frame, center=curve[i];
  if(i<2 || i+3>=curve.length || Math.min(curve[i-1],curve[i+1],curve[i+3])<10)return center;
  const left=curve[i-2], right=curve[i+2];
  const median=Math.max(Math.min(left,right),Math.min(center,Math.max(left,right)));
  if(Math.abs(left-right)<100 && Math.abs(center-median)>150)return median;
  // Smooth mild tracking flutter without rounding off note changes.
  if(Math.max(Math.abs(center-left),Math.abs(center-right))<65)return (left+2*center+right)/4;
  return center;
}

// Continuous frequency and amplitude automation for each take.
// Both realtime and offline rendering use the same curves, including seeking.
function repairBowContour(curve,pitchGaps=[]) {
  const out=Float32Array.from(curve), count=curve.length/2;
  const missing=new Uint8Array(count);
  for(let k=0;k<pitchGaps.length;k+=2)missing.fill(1,pitchGaps[k],pitchGaps[k+1]);
  for(let j=0;j<count;j++)if(curve[2*j+1]<4)missing[j]=1;
  function slopeAt(frame,dir){
    const far=frame+2*dir;
    if(far<0 || far>=count || missing[frame+dir] || missing[far])return 0;
    const d1=(curve[2*(frame+dir)]-curve[2*frame])*dir;
    const d2=(curve[2*far]-curve[2*(frame+dir)])*dir;
    return d1*d2>0 ? (d1+d2)/2 : 0;
  }
  for(let j=0;j<count;){
    if(!missing[j]){j++;continue;}
    const start=j;
    while(j<count && missing[j])j++;
    const left=start-1,right=j,n=right-start;
    if(left<0 || right===count)continue;
    if(n>6){for(let k=start;k<right;k++)out[k*2+1]=0;continue;}
    const a=curve[2*left],b=curve[2*right],delta=b-a;
    const va=curve[2*left+1],vb=curve[2*right+1];
    // A deliberate release and new attack provide better rest evidence than
    // missing pitch alone. Preserve that articulation even in a short gap.
    const release=left>=2 && va<.50*curve[2*(left-2)+1];
    const attack=right+2<count && vb<.50*curve[2*(right+2)+1];
    if(release && attack){for(let k=start;k<right;k++)out[k*2+1]=0;continue;}
    const approach=slopeAt(left,-1),landing=slopeAt(right,1);
    const expected=delta/(n+1);
    const glide=Math.abs(delta)<55 || (Math.abs(expected)>2 &&
      approach/expected>.22 && landing/expected>.22 &&
      approach/expected<3 && landing/expected<3);
    for(let k=start;k<right;k++){
      const mix=(k-left)/(n+1);
      out[2*k]=glide?a+delta*mix:(mix<.5?a:b);
      out[2*k+1]=va+(vb-va)*mix;
    }
  }
  // A brief excursion that returns to an established pitch is an ornament.
  // Look for a stable return as well as a stable onset before reducing it.
  for(let j=3;j<count-3;j++){
    const root=out[2*(j-1)];
    if(Math.abs(out[2*j]-root)<40 || Math.abs(out[2*(j-2)]-root)>20 ||
       Math.abs(out[2*(j-3)]-root)>20 || !out[2*(j-2)+1])continue;
    let end=j;
    while(end<count-1 && end-j<5 && out[2*end+1] && Math.abs(out[2*end]-root)>28)end++;
    if(end===j || end-j>4 || end>=count-1 || !out[2*end+1] || !out[2*end+3] ||
       Math.abs(out[2*end]-root)>28 || Math.abs(out[2*end+2]-root)>28)continue;
    for(let k=j;k<end;k++)out[2*k]=root+.4*(out[2*k]-root);
    j=end;
  }
  return out;
}

function shapeBowPhrase(curve,pitchGaps) {
  curve=repairBowContour(curve,pitchGaps);
  const shaped=new Float32Array(curve.length);
  let inputPower=0, outputPower=0;
  for(let i=0;i<curve.length;i+=2){
    const center=stableCents(curve,i/2), level=curve[i+1];
    shaped[i]=center;
    if(!level)continue;
    let pitchSum=center*6,pitchWeight=6,levelSum=level*6,levelWeight=6;
    for(const direction of [-1,1]){
      for(let step=1;step<=5;step++){
        const j=i+direction*step*2;
        if(j<0 || j>=curve.length || !curve[j+1])break;
        const w=6-step;
        levelSum+=w*curve[j+1];levelWeight+=w;
        const pitch=stableCents(curve,j/2);
        const closeness=Math.max(0,1-Math.abs(pitch-center)/95);
        pitchSum+=w*closeness*pitch;pitchWeight+=w*closeness;
      }
    }
    const settled=i>=4 && curve[i-3]>0 && curve[i-1]>0 &&
      Math.abs(curve[i]-curve[i-2])<12 && Math.abs(curve[i]-curve[i-4])<12;
    shaped[i]=settled ? center : pitchSum/pitchWeight;
    shaped[i+1]=.20*level+.80*levelSum/levelWeight;
    inputPower+=level*level;outputPower+=shaped[i+1]**2;
  }
  const gain=outputPower?Math.sqrt(inputPower/outputPower):1;
  for(let i=1;i<curve.length;i+=2)shaped[i]=Math.min(255,shaped[i]*gain);
  return shaped;
}

const instrumentVelocity=.75;
function playCurve(ctx,bus,voice,curve,when,length,volume,offset,fullLength,style,pitchGaps,fixedLevel) {
  const shaped=voices[voice].bow && style!=='original';
  if(shaped)curve=shapeBowPhrase(curve,pitchGaps);
  // Use level changes for breath detection first. Only rests and pitch
  // survive into the performance, including clips saved by earlier versions.
  if(fixedLevel){
    if(!shaped)curve=Float32Array.from(curve);
    for(let i=1;i<curve.length;i+=2)curve[i]=curve[i]>0?255*instrumentVelocity:0;
  }
  const size=curve.length/2, points=Math.max(2,Math.ceil(length/.02)+1);
  const freq=new Float32Array(points), amp=new Float32Array(points);
  for(let i=0;i<points;i++) {
    const time=offset+length*i/(points-1);
    const index=Math.min(size-1,time/fullLength*(size-1));
    const k=Math.floor(index), b=Math.min(size-1,k+1), f=index-k;
    const cents=shaped ? curve[k*2]*(1-f)+curve[b*2]*f : stableCents(curve,k)*(1-f)+stableCents(curve,b)*f;
    freq[i]=440*2**((cents/100-69)/12);
    amp[i]=.34*volume*(curve[k*2+1]*(1-f)+curve[b*2+1]*f)/255;
  }
  if(voices[voice].bow){
    const instrument=voices[voice].bow;
    if(!shaped){playBows(ctx,bus,instrument,freq,amp,when,length,offset,style,volume);return;}
    const dt=length/(points-1);
    let start=0;
    function stroke(first,last){
      if(last<=first)return;
      const duration=(last-first)*dt;
      // Shape a whole breath, keeping quick notes inside the same arc.
      if(duration>.38){
        for(let j=first;j<=last;j++){
          const t=(j-first)*dt;
          const rise=Math.min(1,(t+(first===0?offset:0))/.32);
          const fall=Math.min(1,(duration-t)/.32);
          amp[j]*=(.80+.20*rise)*(.53+.47*Math.sin(fall*Math.PI/2));
        }
      }
      // At a clear pitch step, let the previous string ring briefly while
      // starting the next pitch inside the sustain portion of its recording.
      let begin=first;
      for(let j=first+1;j<=last;j++){
        const step=Math.abs(1200*Math.log2(freq[j]/freq[j-1]));
        if(step<95 || j-begin<4 || last-j<3 || !amp[j-1] || !amp[j])continue;
        const pitches=freq.slice(begin,j+1);
        pitches[pitches.length-1]=freq[j-1];
        playBows(ctx,bus,instrument,pitches,amp.subarray(begin,j+1),
          when+begin*dt,(j-begin)*dt,begin===first?(first?0:offset):.65,style,volume);
        begin=j;
      }
      playBows(ctx,bus,instrument,freq.subarray(begin,last+1),amp.subarray(begin,last+1),
        when+begin*dt,(last-begin)*dt,begin===first?(first?0:offset):.65,style,volume);
    }
    for(let i=0;i<points;){
      if(amp[i]>0){i++;continue;}
      const rest=i;
      while(i<points && amp[i]===0)i++;
      if((i-rest)*dt>=.10){stroke(start,rest);start=i-1;}
    }
    stroke(start,points-1);
    return;
  }
  const osc=ctx.createOscillator(), gain=ctx.createGain(), edges=ctx.createGain();
  const harmonics={piano:[0,1,.27,.42,.07,.1],flute:[0,1,.09,.06]};
  const imag=Float32Array.from(harmonics[voice]);
  osc.setPeriodicWave(ctx.createPeriodicWave(new Float32Array(imag.length),imag));
  osc.frequency.setValueCurveAtTime(freq,when,length);
  gain.gain.setValueCurveAtTime(amp,when,length);
  const fade=Math.min(.009,length/3);
  edges.gain.setValueAtTime(0,when);
  edges.gain.linearRampToValueAtTime(1,when+fade);
  edges.gain.setValueAtTime(1,when+length-fade);
  edges.gain.linearRampToValueAtTime(0,when+length);
  osc.connect(gain).connect(edges).connect(bus); osc.start(when);osc.stop(when+length);
  bus.longSources.add(osc);
  osc.onended=()=>{bus.longSources.delete(osc);osc.disconnect();gain.disconnect();edges.disconnect();};
}

const bowBuffers=new WeakMap();
const bowRelease=.30;
const bowTail=.94, hallTail=2.15;
function mixTail(events){
  if(events.some(e=>e.voice==='ensemble'))return hallTail;
  if(events.some(e=>voices[e.voice].bow))return bowTail;
  return events.some(e=>voices[e.voice].struck)?bowRelease+.02:.08;
}
function stringRoom(ctx,bus,hall=false){
  const key=hall?'ensembleHall':'strings';
  if(bus[key])return bus[key];
  const tone=ctx.createBiquadFilter();
  tone.type='highshelf';tone.frequency.value=2450;tone.gain.value=-4.5;
  tone.connect(bus);
  // Repeatable, short diffuse reflections for both live and offline mixes.
  const room=ctx.createConvolver(),wet=ctx.createGain();
  const impulse=ctx.createBuffer(1,Math.ceil((hall?1.85:bowTail)*ctx.sampleRate),ctx.sampleRate);
  const data=impulse.getChannelData(0);
  let seed=92847,energy=0;
  for(let i=Math.ceil(.024*ctx.sampleRate);i<data.length;i++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    data[i]=(seed/2147483648-1)*Math.exp(-(hall?3.7:7)*i/ctx.sampleRate);
    energy+=data[i]**2;
  }
  room.normalize=false;room.buffer=impulse;
  wet.gain.value=(hall?.31:.17)/Math.sqrt(energy);
  tone.connect(room).connect(wet).connect(bus);
  tone.longSources=bus.longSources;
  bus[key]=tone;
  return tone;
}
function playBows(ctx,bus,instrument,freq,level,when,length,offset,style,volume=1){
  if(instrument==='ensemble'){
    const hall=stringRoom(ctx,bus,true);
    // Keep one register plan across the take, including seeks and new bows.
    const lead=style?.lead??1;
    const parts=[
      [bowSamples.violinOriginal,lead,.69,0],
      [bowSamples.viola,lead,.39,.012],
      [bowSamples.celloWarm,lead/2,.50,.021],
      [bowSamples.contrabassWarm,lead/4,.26,.034]
    ];
    for(const [bank,ratio,weight,delay] of parts){
      const pitches=Float32Array.from(freq,f=>f*ratio);
      const levels=Float32Array.from(level,v=>v*weight);
      playBowBank(ctx,hall,bank,pitches,levels,when+delay,length,offset,true);
    }
    return;
  }
  if(style!=='original')bus=stringRoom(ctx,bus);
  if(instrument==='violin' && style!=='original' && style!=='phrase'){
    const soft=new Float32Array(level.length),full=new Float32Array(level.length);
    for(let i=0;i<level.length;i++){
      const dynamic=level[i]/Math.max(.00001,.34*volume);
      // Keep ordinary humming on the quieter solo take. Reserve the
      // projecting forte recording for an intentional swell.
      const x=Math.min(1,Math.max(0,(dynamic-.78)/.35));
      const blend=x*x*(3-2*x);
      soft[i]=level[i]*Math.sqrt(1-blend);full[i]=level[i]*Math.sqrt(blend);
    }
    playBowBank(ctx,bus,bowSamples.violin,freq,soft,when,length,offset);
    playBowBank(ctx,bus,bowSamples.violinFull,freq,full,when,length,offset);
    return;
  }
  const bank=instrument==='violin'?bowSamples.violinOriginal:
    bowSamples[style==='original'?instrument:instrument+'Warm'];
  playBowBank(ctx,bus,bank,freq,level,when,length,offset);
}
function playBowBank(ctx,bus,bank,freq,level,when,length,offset,ensemble=false){
  let buffers=bowBuffers.get(bank);
  if(!buffers){
    buffers=bank.map(sample=>{
      const binary=atob(sample.pcm),buf=ctx.createBuffer(1,binary.length/2,sample.rate);
      const x=buf.getChannelData(0);
      for(let i=0;i<x.length;i++){
        const word=binary.charCodeAt(i*2)+256*binary.charCodeAt(i*2+1);
        x[i]=(word<32768?word:word-65536)/32768;
      }
      return buf;
    });
    bowBuffers.set(bank,buffers);
  }
  const end=when+length;
  for(let k=0;k<bank.length;k++){
    const sample=bank[k],rate=new Float32Array(freq.length),amp=new Float32Array(freq.length);
    let audible=false;
    for(let j=0;j<freq.length;j++){
      const f=freq[j],neighbor=f<sample.hz?k-1:k+1;
      const x=neighbor<0 || neighbor>=bank.length ? 0 : Math.min(1,Math.log(f/sample.hz)/Math.log(bank[neighbor].hz/sample.hz));
      // The recordings already contain section vibrato. Blend only around
      // register boundaries to avoid two detuned sections beating on held notes.
      const blend=Math.min(1,Math.max(0,(x-.38)/.24));
      const weight=1-blend*blend*(3-2*blend);
      rate[j]=f/sample.hz; amp[j]=3.2*level[j]*weight;
      if(amp[j]>.00001)audible=true;
    }
    if(!audible)continue;
    const source=ctx.createBufferSource(),gain=ctx.createGain(),envelope=ctx.createGain();
    source.buffer=buffers[k];source.loop=true;source.loopStart=sample.loopStart;source.loopEnd=source.buffer.duration;
    source.playbackRate.setValueCurveAtTime(rate,when,length);
    gain.gain.setValueCurveAtTime(amp,when,length);
    const attack=Math.min(offset>0?.041:ensemble?.14:.075,length/2);
    const release=ensemble?Math.min(.62,length*.45+.18):bowRelease;
    envelope.gain.setValueAtTime(0,when);envelope.gain.linearRampToValueAtTime(1,when+attack);
    envelope.gain.setValueAtTime(1,end);envelope.gain.exponentialRampToValueAtTime(.001,end+release);
    source.connect(gain).connect(envelope).connect(bus);
    const elapsed=offset*rate[0],bufEnd=source.buffer.duration;
    const seek=elapsed<bufEnd?elapsed:sample.loopStart+(elapsed-bufEnd)%(bufEnd-sample.loopStart);
    source.start(when,seek);source.stop(end+release);bus.longSources.add(source);
    source.onended=()=>{bus.longSources.delete(source);source.disconnect();gain.disconnect();envelope.disconnect();};
  }
}

const keyBuffers=new WeakMap();
function playKey(ctx,bus,e,when,length,offset){
  const bank=keySamples[e.voice],note=e.n;
  const sample=bank.reduce((best,s)=>Math.abs(s.p-note.p)<Math.abs(best.p-note.p)?s:best);
  let buffer=keyBuffers.get(sample);
  if(!buffer){
    const bytes=Uint8Array.from(atob(sample.pcm),c=>c.charCodeAt(0));
    const pcm=new DataView(bytes.buffer);
    buffer=ctx.createBuffer(1,bytes.length/2,22050);
    const x=buffer.getChannelData(0);
    for(let i=0;i<x.length;i++)x[i]=pcm.getInt16(2*i,true)/32768;
    keyBuffers.set(sample,buffer);
  }
  const rate=2**((note.p-sample.p)/12);
  if(offset*rate>=buffer.duration)return;
  const source=ctx.createBufferSource(),gain=ctx.createGain();
  const level=e.volume*note.v*.78;
  const release={grand:.20,guitar:.13,bass:.065}[e.voice];
  gain.gain.setValueAtTime(0,when);
  gain.gain.linearRampToValueAtTime(level,when+Math.min(length/2,.004));
  gain.gain.setValueAtTime(level,when+length);
  gain.gain.linearRampToValueAtTime(0,when+length+release);
  source.buffer=buffer;source.playbackRate.value=rate;
  source.connect(gain).connect(bus);source.start(when,offset*rate);source.stop(when+length+release);
  bus.longSources.add(source);
  source.onended=()=>{bus.longSources.delete(source);source.disconnect();gain.disconnect();};
}

function playEvent(ctx,bus,e,when,length,offset=0) {
  if(e.buffer){
    const source=ctx.createBufferSource(), gain=ctx.createGain();
    source.buffer=e.buffer;gain.gain.value=e.volume;
    source.connect(gain).connect(bus);
    source.start(when,offset,length);bus.longSources.add(source);
    source.onended=()=>{bus.longSources.delete(source);source.disconnect();gain.disconnect();};
  } else if(voices[e.voice].struck)playKey(ctx,bus,e,when,length,offset);
  else if(e.curve)playCurve(ctx,bus,e.voice,e.curve,when,length,e.volume,offset,e.n.d,e.bowStyle,e.pitchGaps,e.fixedLevel);
  else if(voices[e.voice].bow){
    const hz=440*2**((e.n.p-69)/12),level=.34*e.n.v*e.volume;
    playBows(ctx,bus,voices[e.voice].bow,[hz,hz],[level,level],when,length,offset,e.bowStyle,e.volume);
  }else sound(ctx,bus,e.voice,e.n,when,length,e.volume,offset);
}

function ensembleRegister(clip){
  const pitches=[];
  if(clip.curve && clip.follow!==false){
    for(let i=0;i<clip.curve.length;i+=2)if(clip.curve[i+1]>10)pitches.push(clip.curve[i]/100);
  }
  if(!pitches.length)for(const note of clip.notes)pitches.push(note.p);
  pitches.sort((a,b)=>a-b);
  const middle=pitches[Math.floor(pitches.length/2)]??65;
  return {lead:2**Math.round((65-middle)/12)};
}

function mixEvents(tracks,audio={}) {
  const events = [];
  for (const track of tracks) if (!track.mute && track.volume > 0) {
    for (const clip of track.clips) {
      const bowStyle=track.voice==='ensemble'?ensembleRegister(clip):clip.bowStyle;
      if(track.voice==='vocal'){
        const buffer=takeCache.get(audio[clip.take])?.buffer;
        if(buffer)events.push({t:clip.start,n:{d:Math.min(clip.length,buffer.duration)},buffer,voice:track.voice,volume:track.volume});
      }else if(voices[track.voice].struck && !clip.notes.length && clip.curve){
        const dt=clip.length/(clip.curve.length/2-1);
        let previous=null;
        for(let i=0;i<clip.curve.length-2;i+=2){
          const p=Math.round(clip.curve[i]/100);
          if(!clip.curve[i+1]){previous=null;continue;}
          if(previous && previous.p===p){previous.d+=dt;continue;}
          previous={p,v:instrumentVelocity,d:dt};events.push({t:clip.start+i/2*dt,n:previous,voice:track.voice,volume:track.volume});
        }
      }else if(clip.curve && !voices[track.voice].struck && track.voice!=='drums' && clip.follow!==false) {
        events.push({t:clip.start,n:{d:clip.length},curve:clip.curve,voice:track.voice,volume:track.volume,bowStyle,pitchGaps:clip.pitchGaps,fixedLevel:true});
      } else for (const n of performanceNotes(clip,track.voice)) {
        events.push({t:clip.start+n.t,n:{...n,v:instrumentVelocity},voice:track.voice,volume:track.volume,bowStyle});
      }
    }
  }
  return events.sort((a,b)=>a.t-b.t);
}

function encodeWav(samples, rate, float=false) {
  const width=float?4:2;
  const buffer = new ArrayBuffer(44 + samples.length*width), view = new DataView(buffer);
  function tag(pos,s) { for (let i=0;i<s.length;i++) view.setUint8(pos+i,s.charCodeAt(i)); }
  tag(0,'RIFF'); view.setUint32(4,36+samples.length*width,true); tag(8,'WAVE'); tag(12,'fmt ');
  view.setUint32(16,16,true); view.setUint16(20,float?3:1,true); view.setUint16(22,1,true);
  view.setUint32(24,rate,true); view.setUint32(28,rate*width,true); view.setUint16(32,width,true);
  view.setUint16(34,width*8,true); tag(36,'data'); view.setUint32(40,samples.length*width,true);
  if(float)new Float32Array(buffer,44).set(samples);
  else for (let i=0;i<samples.length;i++) {const v=Math.max(-1,Math.min(1,samples[i])); view.setInt16(44+i*2,v*(v<0?32768:32767),true);}
  return buffer;
}
