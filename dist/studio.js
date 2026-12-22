'use strict';
const $ = id => document.getElementById(id);
const unit = 72, storageKey = 'hum-like-mj.project.v1';
const icons = {ensemble:'♫',piano:'♬',bass:'♩',drums:'◉',flute:'♪',strings:'♫',viola:'♫',cello:'♫',contrabass:'♫',vocal:'♩'};
const uid = () => crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2);
const makeTrack = voice => ({id:uid(), voice, volume:.78, mute:false, clips:[]});
const makeClip = (name,start,length,notes) => ({id:uid(),name,start,length,notes});
function example() {
  const tracks = ['piano','bass','drums'].map(makeTrack);
  const melody = [[0,64,.48],[.56,67,.27],[.94,69,.63],[1.85,67,.35],[2.25,64,.48],[3,62,.56]];
  function phrase(items,shift=0) {return items.map(([t,p,d],i)=>({t,p:p+shift,d,v:i%3===0?.85:.68}));}
  tracks[0].clips.push(makeClip('晨光 · 主旋律',0,3.75,phrase(melody)),makeClip('晨光 · 变奏',4,3.75,phrase(melody,3)));
  tracks[1].clips.push(makeClip('低音进行',0,7.8,phrase([[0,45,.8],[1,45,.45],[2,48,.8],[3,43,.7],[4,48,.9],[5,48,.5],[6,43,.9],[7,40,.7]])));
  for (const start of [0,4]) {
    const hits = Array.from({length:16},(_,i)=>({t:i/4,d:.11,p:i%4===0?36:i%4===2?38:42,v:i%2?.34:.78}));
    tracks[2].clips.push(makeClip(start?'后半段鼓点':'基础鼓点',start,4,hits));
  }
  return {version:1,name:'晨光 · 示例编曲',tracks};
}
function validProject(p) {
  const num = n => Number.isFinite(n) && n>=0;
  const ids = new Set();
  function unique(id) {if(typeof id!=='string'||!id||ids.has(id)) return false; ids.add(id);return true;}
  return p?.version===1 && typeof p.name==='string' && Array.isArray(p.tracks) && p.tracks.length>0 &&
    p.tracks.every(t=>t && unique(t.id) && Object.hasOwn(voices,t.voice) && num(t.volume) && t.volume<=1 && typeof t.mute==='boolean' &&
    Array.isArray(t.clips) && t.clips.every(c=>c && unique(c.id) && typeof c.name==='string' && num(c.start) && num(c.length) && c.length>0 &&
    (c.take===undefined || (typeof c.take==='string' && p.audio && Object.hasOwn(p.audio,c.take))) &&
    (c.pitchGaps===undefined || (Array.isArray(c.curve) && Array.isArray(c.pitchGaps) && c.pitchGaps.length%2===0 &&
      c.pitchGaps.every((v,i,a)=>Number.isInteger(v) && v>=0 && v<=c.curve.length/2 && (!i || v>a[i-1])))) &&
    (c.curve===undefined || (Array.isArray(c.curve) && c.curve.length>=4 && c.curve.length===2*(Math.ceil(c.length/.02)+1) &&
      c.curve.every((v,i)=>Number.isInteger(v) && v>=0 && v<=(i%2 ? 255 : 12700)))) &&
    Array.isArray(c.notes) && c.notes.every(n=>n && num(n.t) && num(n.d) && n.d>0 && n.t+n.d<=c.length+.001 && Number.isInteger(n.p) && n.p>=0 && n.p<=127 && num(n.v) && n.v<=1)));
}
let project=example(), initial='点击时间线选择录音位置，或先播放示例听听。';
try {const saved=localStorage.getItem(storageKey); if(saved){const p=JSON.parse(saved); if(validProject(p)){project=p;initial='已打开上次保存在此浏览器的编曲。';}}}catch{}
let selected=project.tracks[0].id, clipId=null, cursor=0, ctx=null, playback=null, recording=null, busy=false;
let viewSeconds=12, raf=0;
let captureReady=false;
let previewBus=null, previewTimer=0;
const track = () => project.tracks.find(t=>t.id===selected);
const clip = () => track().clips.find(c=>c.id===clipId);
function duration() {let end=0;for(const t of project.tracks)for(const c of t.clips)end=Math.max(end,c.start+c.length);return end;}
function fmt(s,decimal=false) {const t=Math.floor(s);return [Math.floor(t/60),t%60].map(n=>String(n).padStart(2,'0')).join(':')+(decimal?'.'+Math.floor((s-t)*10):'');}
function status(msg){$('status').textContent=msg;}
let saveRevision=0;
async function save(){
  const revision=++saveRevision;
  pruneTakes(project);
  try{
    await writeWorkspace(project);
    if(revision===saveRevision)$('saveState').textContent='已保存到此浏览器';
  }catch{
    if(revision===saveRevision)$('saveState').textContent='自动保存失败，请在「工程文件」中保存副本';
  }
}
function node(tag,cls,label){const e=document.createElement(tag);if(cls)e.className=cls;if(label!==undefined)e.textContent=label;return e;}
function btn(label,fn,cls){const b=node('button',cls,label);b.onclick=fn;return b;}
function stop(reset=false) {
  if(previewBus){
    clearTimeout(previewTimer);
    for(const source of previewBus.longSources)source.stop();
    previewBus.disconnect();previewBus=null;
  }
  if(playback){
    clearInterval(playback.timer);
    for(const source of playback.bus.longSources)source.stop();
    playback.bus.disconnect();cursor=Math.min(playback.end,Math.max(0,ctx.currentTime-playback.zero));playback=null;
  }
  if(reset)cursor=0;
  $('play').innerHTML='<span>▶</span> 播放';position();
}
function position() {
  $('time').textContent=fmt(cursor,true);
  const head=$('head');if(head)head.style.left='calc(var(--rail) + '+cursor*unit+'px)';
}
function audioContext(){if(!ctx)ctx=new AudioContext();return ctx;}
function previewPhrase(context,bus,voice,start){
  if(voice==='ensemble'){
    const curve=[],length=8;
    const melody=[[0,62],[1.1,65],[2,69],[3.55,67],[4.3,65],[5,64],[5.85,62]];
    let note=0;
    for(let i=0;i<=400;i++){
      const t=i*.02;
      if(note+1<melody.length && t>=melody[note+1][0])note++;
      const swell=.51+.38*Math.sin(Math.PI*t/length);
      curve.push(melody[note][1]*100,Math.round(255*swell*Math.min(1,t/.26,(length-t)/.76)));
    }
    playEvent(context,bus,{voice,curve,n:{d:length},volume:.84},start,length);
    return;
  }
  if(voices[voice].struck){
    const phrase=voice==='bass'
      ? [[0,40,.61,.84],[.67,40,.21,.62],[1,43,.38,.75],[1.5,45,.27,.8],[1.88,40,1.15,.86]]
      : [[0,60,.52,.7],[.55,64,.4,.65],[1,67,.6,.83],[1.7,64,.98,.64]];
    for(const [t,p,d,v] of phrase)
      playEvent(context,bus,{voice,n:{p,v},volume:.8},start+t,d);
    return;
  }
  const root={strings:69,viola:62,cello:55,contrabass:43}[voice];
  const length=2.96,curve=[];
  for(let i=0;i<=148;i++){
    const t=i*.02,interval=t<.86?0:t<1.48?3:7;
    const swell=.51+.30*Math.sin(Math.PI*t/length);
    curve.push((root+interval)*100,Math.round(255*swell*Math.min(1,t/.06,(length-t)/.22)));
  }
  playEvent(context,bus,{voice,curve,n:{d:length},volume:.8},start,length);
}
async function previewTimbre(voice){
  stop();
  try{
    await audioContext().resume();previewBus=makeBus(ctx);
    previewPhrase(ctx,previewBus,voice,ctx.currentTime+.025);
    previewTimer=setTimeout(()=>{if(previewBus){previewBus.disconnect();previewBus=null;}},voice==='ensemble'?10300:4050);
  }catch{stop();status('音色试听失败，请再次点击试听。');}
}
function startMix(start,when,tracks=project.tracks,end=duration(),raw=null) {
  const events=raw ? [] : mixEvents(tracks,project.audio), bus=makeBus(ctx);
  if(raw){
    const source=ctx.createBufferSource();source.buffer=raw;source.connect(bus);source.start(when);
    bus.longSources.add(source);source.onended=()=>{bus.longSources.delete(source);source.disconnect();};
  }
  const tail=mixTail(events);
  const state={zero:when-start,end,bus,timer:0};playback=state;
  let index=0;
  function schedule(){
    const now=ctx.currentTime, until=now-state.zero+.5;
    while(index<events.length && events[index].t<until) {
      const e=events[index++], begin=state.zero+e.t, actual=Math.max(when,begin,now);
      const remaining=begin+e.n.d-actual;
      if(remaining>.008)playEvent(ctx,bus,e,actual,remaining,actual-begin);
    }
    if(!recording && now>=state.zero+end+tail)stop();
  }
  state.timer=setInterval(schedule,65);schedule();
  if(playback)$('play').textContent='Ⅱ 暂停';
}
async function audition(t,c,raw=null) {
  stop();
  try {
    await audioContext().resume();cursor=c.start;
    startMix(c.start,ctx.currentTime+.035,[{...t,mute:false,clips:[c]}],c.start+c.length,raw);animate();
  } catch {status('试听失败，请再次点击试听。');}
}
async function play(){
  if(busy||recording)return;
  if(playback){stop();return;}
  if(!duration()){status('先录一段哼唱或导入音频。');return;}
  try{await audioContext().resume();if(cursor>=duration()-.01)cursor=0;startMix(cursor,ctx.currentTime+.035);animate();}catch{status('无法启动音频，请在浏览器中打开并再次播放。');}
}
function drawScope(data) {
  const c=$('scope'), g=c.getContext('2d'), w=c.width,h=c.height;
  g.clearRect(0,0,w,h);g.strokeStyle='#315447';g.lineWidth=1;g.beginPath();
  for(let i=0;i<w;i+=26){g.moveTo(i,0);g.lineTo(i,h);}
  for(let i=h/6;i<h;i+=h/3){g.moveTo(0,i);g.lineTo(w,i);}g.stroke();
  g.strokeStyle='#bcd89f';g.lineWidth=2;g.beginPath();let power=0;
  for(let i=0;i<w;i++){const v=data?data[Math.floor(i*data.length/w)]:0;power+=v*v;const y=h/2-v*h*.85;if(i)g.lineTo(i,y);else g.moveTo(i,y);}g.stroke();
  $('levelText').textContent=data?Math.max(-60,Math.round(10*Math.log10(power/w+1e-10)))+' dB':'待机';
}
function animate(){
  cancelAnimationFrame(raf);
  if(recording){cursor=recording.start+Math.max(0,ctx.currentTime-recording.when);recording.meter.getFloatTimeDomainData(recording.wave);drawScope(recording.wave);}
  else if(playback)cursor=Math.min(playback.end,Math.max(0,ctx.currentTime-playback.zero));
  position();if(recording||playback)raf=requestAnimationFrame(animate);
}
function diagram(canvas,c,voiceKey) {
  const voice=voices[voiceKey], notes=performanceNotes(c,voiceKey);
  const w=canvas.width=Math.max(1,Math.min(1500,Math.ceil(c.length*unit*1.5))), h=canvas.height=34, g=canvas.getContext('2d');
  if(voiceKey==='vocal'){
    const peaks=takeCache.get(project.audio?.[c.take])?.peaks;
    if(peaks){
      const peak=Math.max(.01,...peaks);
      g.fillStyle=voice.color;
      for(let x=0;x<w;x++){
        const a=Math.max(1,peaks[Math.floor(x*peaks.length/w)]/peak*(h-3));
        g.fillRect(x,(h-a)/2,1,a);
      }
    }
    return;
  }
  if(c.curve && c.follow!==false && voiceKey!=='drums' && (!voice.struck || !c.notes.length)){
    let low=12700, high=0;
    for(let i=0;i<c.curve.length;i+=2)if(c.curve[i+1]>10){low=Math.min(low,c.curve[i]);high=Math.max(high,c.curve[i]);}
    g.strokeStyle=voice.color;g.lineWidth=3;g.beginPath();
    let pen=false;
    for(let i=0;i<c.curve.length;i+=2){
      if(c.curve[i+1]<=10){pen=false;continue;}
      const x=w*i/(c.curve.length-2),y=4+(high-c.curve[i])/Math.max(100,high-low)*(h-8);
      if(pen)g.lineTo(x,y);else g.moveTo(x,y);pen=true;
    }
    g.stroke();return;
  }
  let lo=127,hi=0;for(const n of notes){lo=Math.min(lo,n.p);hi=Math.max(hi,n.p);}
  g.fillStyle=voice.color;
  for(const n of notes){const y=hi===lo?h/2:(hi-n.p)/(hi-lo)*(h-8)+2;g.fillRect(w*n.t/c.length,y,Math.max(2,w*n.d/c.length-1),5);}
}
function selectAt(t,time,id=null) {
  if(busy||recording)return;stop();selected=t.id;clipId=id;cursor=Math.round(Math.max(0,time)*100)/100;render();
}
function dragClip(e,t,c) {
  if(recording||busy || e.button!==0)return;
  e.preventDefault();e.stopPropagation();stop();
  const b=e.currentTarget, x=e.clientX, start=c.start, sc=$('scroll'), oldScroll=sc.scrollLeft;
  b.setPointerCapture(e.pointerId);
  let moved=false, at=start;
  b.onpointermove=ev=>{
    if(Math.abs(ev.clientX-x)>4)moved=true;
    if(!moved)return;
    const rect=sc.getBoundingClientRect();
    if(ev.clientX>rect.right-24)sc.scrollLeft+=12;
    else if(ev.clientX<rect.left+100)sc.scrollLeft-=12;
    at=Math.max(0,Math.round((start+(ev.clientX-x+sc.scrollLeft-oldScroll)/unit)*20)/20);
    b.style.left=at*unit+'px';
  };
  b.onpointerup=()=>{b.onpointermove=null;b.onpointerup=null;b.onpointercancel=null;c.start=at;if(moved)save();selectAt(t,at,c.id);};
  b.onpointercancel=()=>{b.onpointermove=null;b.onpointerup=null;render();};
}
function inspector(){
  const panel=$('inspector');panel.replaceChildren();const t=track(), c=clip();
  const field=(name,control)=>{const label=node('label','',name);label.append(control);panel.append(label);};
  const sel=node('select');for(const [k,v] of Object.entries(voices)){const o=node('option','',v.name);o.value=k;sel.append(o);}sel.value=t.voice;
  sel.onchange=async()=>{
    stop();const next=sel.value;
    if(next==='vocal' && t.clips.some(c=>!c.take)){
      status('这条音轨含有未保存原声的旧片段。请添加一条音轨，选择「原声（人声）」再录音。');
      sel.value=t.voice;return;
    }
    busy=true;lock();
    try{
      const drums=next==='drums';
      const pending=t.clips.filter(c=>c.vocalInput && next!=='vocal' && c.analysis!==(drums?'drums':'melody'));
      if(pending.length)status('正在将人声转换成所选乐器…');
      const converted=[];
      for(const c of pending){
        const raw=takeCache.get(project.audio[c.take]).buffer;
        const result=await detect(raw.getChannelData(0).slice(),raw.sampleRate,drums);
        if(!result.notes.length && !result.curve)throw Error();
        converted.push([c,result,raw.duration]);
      }
      for(const [c,result,length] of converted){
        c.analysis=drums?'drums':'melody';c.notes=result.notes;c.curve=result.curve;c.pitchGaps=result.pitchGaps;
        const last=c.notes.at(-1);c.length=result.curve?length:Math.max(length,last ? last.t+last.d : 0);
      }
      t.voice=next;save();status('已选择'+voices[next].name+'。');
    }catch{status('这段原声没有识别出可演奏的音符或鼓点，已保留原音色。');}
    finally{busy=false;render();}
  };field('音色',sel);
  if(voices[t.voice].bow || voices[t.voice].struck)panel.append(btn('试听音色',()=>previewTimbre(t.voice)));
  const vol=node('input');vol.type='range';vol.min=0;vol.max=1;vol.step=.01;vol.value=t.volume;
  vol.oninput=()=>{if(playback)stop();t.volume=Number(vol.value);save();};field('音量',vol);
  if(c){
    panel.append(node('span','divider'));const at=node('input');at.type='number';at.min=0;at.step=.05;at.value=c.start;
    at.onchange=()=>{const n=at.valueAsNumber;if(!Number.isFinite(n)||n<0){at.value=c.start;return;}stop();c.start=n;cursor=n;save();render();};field('起点（秒）',at);
    if(c.curve && !voices[t.voice].struck && t.voice!=='drums' && t.voice!=='vocal' && c.notes.length){
      const follow=node('input');follow.type='checkbox';follow.checked=c.follow!==false;
      follow.onchange=()=>{stop();c.follow=follow.checked;cursor=c.start;save();render();};
      field('跟随哼唱',follow);
    }
    if(t.voice!=='drums' && t.voice!=='vocal' && (!c.curve || c.follow===false)) {
      const legato=node('input');legato.type='checkbox';legato.checked=c.legato===true;
      legato.title='接上很短的空隙，合并相邻同音。可随时关闭。';
      legato.onchange=()=>{stop();c.legato=legato.checked;cursor=c.start;save();render();};
      field('连贯演奏',legato);
    }
    if(t.voice!=='ensemble' && voices[t.voice].bow && c.curve && c.follow!==false){
      const style=node('select');
      const options=t.voice==='strings'
        ? [['layered','柔和长弓 · 独奏小提琴'],['phrase','柔和长弓 · 合奏小提琴'],['original','原版演奏']]
        : [['phrase','柔和长弓'],['original','原版演奏']];
      for(const [value,label] of options){const o=node('option','',label);o.value=value;style.append(o);}
      style.value=options.some(([key])=>key===c.bowStyle)?c.bowStyle:options[0][0];
      style.onchange=()=>{c.bowStyle=style.value;save();audition(t,c);};
      field('演奏方式',style);
    }
    panel.append(btn('试听片段',()=>audition(t,c)));
    const raw=takeCache.get(project.audio?.[c.take])?.buffer;
    if(raw && t.voice!=='vocal')panel.append(btn('对照原声',()=>audition(t,c,raw)));
    if(raw && t.voice!=='vocal' && t.voice!=='drums')panel.append(btn('重新识别',async()=>{
      stop();busy=true;lock();status('正在根据保留的原声重新识别…');
      try{
        const {notes,curve,pitchGaps}=await detect(raw.getChannelData(0).slice(),raw.sampleRate,false);
        if(!notes.length && !curve){status('没有找到清晰旋律，已保留原片段。');return;}
        c.notes=notes;c.curve=curve;c.pitchGaps=pitchGaps;c.analysis='melody';c.length=raw.duration;
        cursor=c.start;await save();status('已更新音高。点「试听片段」或「对照原声」比较。');
      }catch{status('重新识别失败，请重试。');}finally{busy=false;render();}
    }));
    panel.append(btn('复制片段',()=>{stop();const copy={...c,id:uid(),start:c.start+c.length,notes:c.notes.map(n=>({...n}))};t.clips.push(copy);clipId=copy.id;cursor=copy.start;save();render();}),
    btn('删除片段',async()=>{if(await confirmAction('删除片段','删除「'+c.name+'」？')){stop();t.clips=t.clips.filter(x=>x!==c);clipId=null;save();render();}}));
  }else panel.append(btn('删除音轨',async()=>{if(await confirmAction('删除音轨','删除这条音轨及其中的所有片段？')){stop();project.tracks=project.tracks.filter(x=>x!==t);if(!project.tracks.length)project.tracks.push(makeTrack('piano'));selected=project.tracks[0].id;save();render();}}));
}
function render(){
  const area=$('timeline');area.replaceChildren();
  const end=duration();viewSeconds=Math.ceil(Math.max(12,end+3,cursor+2,($('scroll').clientWidth-100)/unit));
  const width=viewSeconds*unit;area.style.width='calc(var(--rail) + '+width+'px)';
  const ruler=node('div','row ruler');ruler.append(node('div','rail','音轨 / 秒'));const ticks=node('div','lane');
  // Only draw ruler labels within a window around the visible viewport.
  function markTicks(){ticks.replaceChildren();const first=Math.max(0,Math.floor($('scroll').scrollLeft/unit)-2),last=Math.min(viewSeconds,first+Math.ceil($('scroll').clientWidth/unit)+5);for(let s=first;s<last;s++){const tick=node('span','tick',fmt(s));tick.style.left=s*unit+'px';ticks.append(tick);}}
  markTicks();$('scroll').onscroll=markTicks;ticks.onclick=e=>selectAt(track(),(e.clientX-ticks.getBoundingClientRect().left)/unit);
  ruler.append(ticks);area.append(ruler);
  for(const t of project.tracks){
    const v=voices[t.voice], row=node('div','row'+(selected===t.id?' sel':'')), rail=node('div','rail'), lane=node('div','lane');
    const selector=btn('',()=>selectAt(t,cursor),'railBtn');selector.setAttribute('aria-label','选择'+v.name+'音轨');
    const badge=node('span','badge',icons[t.voice]);badge.style.background=v.fill;
    const name=node('span');name.append(node('strong','',v.name),node('small','',v.short));selector.append(badge,name);
    const mute=btn('M',()=>{stop();t.mute=!t.mute;save();render();},'mute'+(t.mute?' on':''));
    mute.title=t.mute?'取消静音':'静音';mute.setAttribute('aria-label',v.name+mute.title);mute.setAttribute('aria-pressed',t.mute);
    rail.append(selector,mute);row.append(rail,lane);area.append(row);
    lane.onclick=e=>{if(e.target===lane)selectAt(t,(e.clientX-lane.getBoundingClientRect().left)/unit);};
    for(const c of t.clips){
      const b=node('button','clip'+(clipId===c.id?' selected':''));b.style.left=c.start*unit+'px';b.style.width=Math.max(c.length*unit,8)+'px';
      b.style.setProperty('--fill',v.fill);b.style.setProperty('--edge',v.color);b.style.opacity=t.mute?.5:1;
      b.title=c.name+' · '+fmt(c.start,true)+' · 拖动可移动';b.append(node('b','',c.name));
      const canvas=node('canvas');b.append(canvas);diagram(canvas,c,t.voice);b.onpointerdown=e=>dragClip(e,t,c);b.onclick=e=>{if(e.detail===0)selectAt(t,c.start,c.id);};lane.append(b);
    }
  }
  const head=node('div','playhead');head.id='head';area.append(head);position();inspector();
  $('projectName').textContent=project.name;$('total').textContent=fmt(end,true);
  $('stats').textContent=project.tracks.length+' 条音轨 · '+project.tracks.reduce((a,t)=>a+t.clips.length,0)+' 个片段';
  $('recTitle').textContent=track().voice==='vocal'?(recording?'正在录制人声':'录一段人声'):recording?'正在录制'+voices[track().voice].name:'录一段'+voices[track().voice].name+(track().voice==='drums'?'鼓点':'旋律');
  lock();
}
function lock(){
  const locked=busy||!!recording;
  for(const id of ['projects','export','addTrack','play','rewind','listen','importAudio'])$(id).disabled=locked;
  for(const el of document.querySelectorAll('#timeline button,#inspector button,#inspector select,#inspector input'))el.disabled=locked;
  $('record').disabled=busy;$('record').classList.toggle('active',!!recording);$('recText').textContent=recording?(track().voice==='vocal'?'停止录音':'停止并转换'):'开始录音';
}
function confirmAction(title,msg){
  $('dlgTitle').textContent=title;$('dlgText').textContent=msg;
  const d=$('dialog');d.returnValue='cancel';d.showModal();return new Promise(resolve=>d.addEventListener('close',()=>resolve(d.returnValue==='ok'),{once:true}));
}
async function detect(samples,rate,drums){
  const source=[makePitchDetector,reduceRoomNoise,transcribe].map(fn=>fn.toString()).join('\n')+'\nonmessage=e=>postMessage(transcribe(...e.data))';
  const url=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
  let worker;
  try{
    worker=new Worker(url);
    return await new Promise((resolve,reject)=>{worker.onmessage=e=>resolve(e.data);worker.onerror=reject;worker.postMessage([samples,rate,drums,true],[samples.buffer]);});
  }finally{worker?.terminate();URL.revokeObjectURL(url);}
}
async function analyze(samples,rate,t,start){
    if(!samples.length){status('没有采集到音频，请检查输入设备。');return;}
    const length=samples.length/rate, vocal=t.voice==='vocal';
    const buffer=audioContext().createBuffer(1,samples.length,rate);buffer.copyToChannel(samples,0);
    status(vocal?'正在保存人声…':'正在本地识别'+(t.voice==='drums'?'鼓点…':'旋律…'));
    const {notes,curve,pitchGaps}=vocal ? {notes:[]} : await detect(samples,rate,t.voice==='drums');
    if(!vocal && !notes.length && !curve){status('没有识别到清晰的'+(t.voice==='drums'?'鼓点，请分开轻重音再试。':'旋律，请检查输入电平并重试。'));return;}
    const last=notes.at(-1);
    const c=makeClip(voices[t.voice].name+' · 片段 '+(t.clips.length+1),start,curve?length:Math.max(length,last ? last.t+last.d : 0),notes);
    if(curve){c.curve=curve;c.pitchGaps=pitchGaps;}
    c.take=uid();(project.audio??={})[c.take]=recordBlob(buffer);
    if(vocal)c.vocalInput=true;
    t.clips.push(c);selected=t.id;clipId=c.id;cursor=start;await save();
    status(vocal?'已录入人声。点「试听片段」听原声，点「播放」听合奏。':'已录入。点「试听片段」听这条乐器，点「对照原声」听本次输入。');
}
// Runs on the audio rendering thread, independently of DOM work and painting.
function registerCaptureProcessor() {
  class HumCapture extends AudioWorkletProcessor {
    constructor(){
      super();this.block=new Float32Array(4096);this.used=0;this.active=true;
      this.port.onmessage=()=>{this.active=false;this.flush();this.port.postMessage('finished');};
    }
    flush(){
      if(!this.used)return;
      const data=this.block.subarray(0,this.used);
      this.port.postMessage(data,[data.buffer]);this.block=new Float32Array(4096);this.used=0;
    }
    process(inputs){
      const input=inputs[0]?.[0];
      if(this.active && input){
        for(let i=0;i<input.length;){
          const n=Math.min(input.length-i,this.block.length-this.used);
          this.block.set(input.subarray(i,i+n),this.used);i+=n;this.used+=n;
          if(this.used===this.block.length)this.flush();
        }
      }
      return this.active;
    }
  }
  registerProcessor('hum-capture',HumCapture);
}
async function captureNode(r){
  if(ctx.audioWorklet) {
    try{
      if(!captureReady){
        const url=URL.createObjectURL(new Blob(['('+registerCaptureProcessor.toString()+')()'],{type:'text/javascript'}));
        try{await ctx.audioWorklet.addModule(url);captureReady=true;}finally{URL.revokeObjectURL(url);}
      }
      const processor=new AudioWorkletNode(ctx,'hum-capture',{channelCount:1,channelCountMode:'explicit'});
      let finish;
      processor.port.onmessage=({data})=>{if(data==='finished')finish?.();else r.blocks.push(data);};
      r.drain=()=>new Promise(resolve=>{const timer=setTimeout(resolve,450);finish=()=>{clearTimeout(timer);resolve();};processor.port.postMessage('stop');});
      return processor;
    }catch{/* Browsers without usable worklet support use buffered PCM capture. */}
  }
  const processor=ctx.createScriptProcessor(4096,1,1);
  processor.onaudioprocess=e=>{if(recording===r)r.blocks.push(e.inputBuffer.getChannelData(0).slice());};
  return processor;
}
function releaseInput(r){r.processor?.port?.close();for(const n of [r.source,r.processor,r.silent,r.meter])n?.disconnect();r.stream?.getTracks().forEach(t=>t.stop());}
async function record(){
  if(busy)return;
  if(recording){
    const r=recording;recording=null;busy=true;stop();cursor=r.start;
    lock();drawScope();await r.drain?.();releaseInput(r);
    try{const length=r.blocks.reduce((a,b)=>a+b.length,0),samples=new Float32Array(length);let offset=0;for(const b of r.blocks){samples.set(b,offset);offset+=b.length;}await analyze(samples,ctx.sampleRate,r.track,r.start);}
    catch{status('录音转换失败，请重试或导入一段 WAV 音频。');}
    finally{busy=false;render();}return;
  }
  stop();busy=true;lock();status('请允许浏览器使用麦克风。');const r={start:cursor,track:track(),blocks:[]};
  try{
    if(!navigator.mediaDevices?.getUserMedia)throw new Error('mic-unavailable');
    await audioContext().resume();r.stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:{ideal:1},sampleRate:{ideal:ctx.sampleRate},sampleSize:{ideal:24},echoCancellation:false,noiseSuppression:false,autoGainControl:false,voiceIsolation:false}});
    r.source=ctx.createMediaStreamSource(r.stream);r.processor=await captureNode(r);r.silent=ctx.createGain();r.silent.gain.value=0;
    r.meter=ctx.createAnalyser();r.meter.fftSize=1024;r.wave=new Float32Array(1024);
    r.source.connect(r.meter);r.source.connect(r.processor).connect(r.silent).connect(ctx.destination);
    r.when=ctx.currentTime;recording=r;
    if($('listen').checked && duration()>cursor)startMix(cursor,r.when);
    status('正在录音。边听边录时，戴耳机可避免伴奏串入麦克风。');animate();
  }catch(e){releaseInput(r);recording=null;status(e.name==='NotAllowedError'?'麦克风权限未开启。允许录音后重试，或点击「导入音频」。':'未能打开麦克风。请检查输入设备，或点击「导入音频」。');}
  finally{busy=false;render();}
}
function download(blob,name){const url=URL.createObjectURL(blob),a=node('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);}
async function bounce(){
  const events=mixEvents(project.tracks,project.audio);if(!events.length){status('请先加入可播放的片段，并确认音轨已取消静音。');return;}
  stop();busy=true;lock();status('正在本地混音并导出 WAV…');
  try{const rate=44100,tail=mixTail(events),offline=new OfflineAudioContext(1,Math.ceil((duration()+tail)*rate),rate),bus=makeBus(offline);
    for(const e of events)playEvent(offline,bus,e,e.t,e.n.d);
    const result=await offline.startRendering();download(new Blob([encodeWav(result.getChannelData(0),rate)],{type:'audio/wav'}),project.name+'.wav');status('WAV 已生成，可以在浏览器下载中找到。');
  }catch{status('导出失败，可能超出设备内存。请先保存工程文件。');}finally{busy=false;lock();}
}
function swap(p){stop(true);project=p;selected=p.tracks[0].id;clipId=null;$('scroll').scrollLeft=0;save();render();}
$('newProject').onclick=async()=>{if(await confirmAction('新建空白编曲','当前工作区将被替换。要留一份可编辑的副本，可先保存工程文件。')){swap({version:1,name:'我的编曲',tracks:[makeTrack('piano')]});status('已新建编曲，可以开始哼唱。');}};
$('demo').onclick=async()=>{if(await confirmAction('打开示例编曲','当前工作区将被示例替换。需要保留时，请先保存工程文件。')){swap(example());status('示例已打开。');}};
$('backup').onclick=async()=>{try{const p=await portableProject(project);download(new Blob([JSON.stringify(p)],{type:'application/json'}),p.name+'.hum.json');}catch{status('工程文件生成失败，请重试。');}};
$('restore').onclick=()=>$('projectFile').click();
$('projectFile').onchange=async e=>{const f=e.target.files[0];e.target.value='';if(!f)return;
  try{const p=JSON.parse(await f.text());if(!validProject(p))throw Error();await unpackTakes(p);if(await confirmAction('打开工程文件','用「'+p.name+'」替换当前工作区？')){swap(p);status('已恢复工程。');}}catch{status('无法读取这个工程，请选择本工具保存的 .hum.json 文件。');}};
$('projects').onclick=e=>{e.stopPropagation();$('menu').hidden=!$('menu').hidden;};document.addEventListener('click',()=>$('menu').hidden=true);
document.addEventListener('keydown',e=>{if(e.key==='Escape')$('menu').hidden=true;});
$('addTrack').onclick=()=>{stop();const t=makeTrack('piano');project.tracks.push(t);selected=t.id;clipId=null;save();render();$('scroll').scrollTop=$('scroll').scrollHeight;status('新音轨已选中。在下方选择音色，点击时间线设置录音起点。');};
$('play').onclick=play;$('rewind').onclick=()=>stop(true);$('record').onclick=record;$('export').onclick=bounce;
$('importAudio').onclick=()=>$('audioFile').click();
$('audioFile').onchange=async e=>{const f=e.target.files[0];e.target.value='';if(!f)return;stop();busy=true;lock();status('正在读取音频…');const start=cursor,t=track();
  try{const buf=await audioContext().decodeAudioData(await f.arrayBuffer()),samples=new Float32Array(buf.length);
    for(let c=0;c<buf.numberOfChannels;c++){const data=buf.getChannelData(c);for(let i=0;i<samples.length;i++)samples[i]+=data[i]/buf.numberOfChannels;}
    await analyze(samples,buf.sampleRate,t,start);
  }catch{status('无法转换该音频，请尝试单人清唱的 WAV、MP3 或 M4A 文件。');}finally{busy=false;render();}};
const workspaceReady=(async()=>{
  busy=true;drawScope();render();
  try{
    const p=await readWorkspace();
    if(p && validProject(p)){
      project=await unpackTakes(p);selected=project.tracks[0].id;initial='已打开上次保存在此浏览器的编曲。';
    }
  }catch{initial='浏览器工程存储未能打开。请使用工程文件保存及恢复编曲。';}
  busy=false;status(initial);render();
})();
