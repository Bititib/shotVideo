import * as T from 'three'
import {plan} from './plan.js'
export function mount(window,RECORDS,url) {
const document=window.document
const requestAnimationFrame=window.requestAnimationFrame.bind(window)
const addEventListener=window.addEventListener.bind(window)
let {innerWidth,innerHeight,devicePixelRatio}=window
addEventListener('resize',()=>{ innerWidth=window.innerWidth;innerHeight=window.innerHeight })
const {seats,p,q,step,rise,speed}=plan(RECORDS)
const $=id=>document.getElementById(id),movie=$('movie')
const ends=[...new Set([2,5,...(RECORDS[0].endpoints||[]),...RECORDS.flatMap(v=>v.tail?.map(r=>r.end)||[])])].sort((a,b)=>a-b)
const full=ends.length>2
const curve=ends.map(end=>({end,count:seats.filter(v=>v.when>end).length}))
$('scope').textContent=full?'全片分段模拟 · 未经真实数据校准':'仅前 5 秒 · 未经真实数据校准'
$('method').textContent=full?'前 5 秒后仅对仍在场的画像进行双向推理。时间轴上的金点代表推理节点。节点之间的离场时间是动画模拟，不能当成逐秒实测数据。':'本记录只有 2 秒和 5 秒数据，之后未做预测。'
const pct=n=>(n*100).toFixed(2)+'%',clamp=(x,a=0,b=1)=>Math.min(b,Math.max(a,x))
const smooth=x=>clamp(x)**2*(3-2*clamp(x)),pi=Math.PI
let closed=false;let renderer
try{renderer=new T.WebGLRenderer({antialias:true,powerPreference:'high-performance',alpha:false})}
catch(e){$('loader').textContent='需要 WebGL 2。请用 Chrome 或 Edge 开启硬件加速后打开。';throw e}
$('room').append(renderer.domElement)
const scene=new T.Scene(),camera=new T.PerspectiveCamera(48,1,.1,160)
scene.background=new T.Color(0x081323)
scene.fog=new T.FogExp2(0x0a1628,.008)
scene.add(new T.HemisphereLight(0xfff2df,0x849dcc,1.88))
function light(x,y,z,col,power){
 const l=new T.DirectionalLight(col,power);l.position.set(x,y,z);scene.add(l)
}
light(-4,6,-7,0xffe2a4,2.1);light(6,3,2,0x8dbfff,.75)
const cube=new T.BoxGeometry(),ball=new T.SphereGeometry(1,10,7),capsule=new T.SphereGeometry(1,7,4)
const matte=new T.MeshLambertMaterial(),emissive=new T.MeshBasicMaterial({fog:false})
const paint=new T.Color(),obj=new T.Object3D(),batch=new Map(),empty=new T.Matrix4().makeScale(0,0,0)
function stamp(g,m,x,y,z,w,h,d,color,rx=0,ry=0,rz=0){
 const key=g.uuid+m.uuid
 if(!batch.has(key))batch.set(key,{g,m,items:[]})
 obj.position.set(x,y,z);obj.rotation.set(rx,ry,rz);obj.scale.set(w,h,d);obj.updateMatrix()
 batch.get(key).items.push([obj.matrix.clone(),color])
}
function box(x,y,z,w,h,d,col,glow=false,rot=0){stamp(cube,glow?emissive:matte,x,y,z,w,h,d,col,0,0,rot)}
function inst(g,m,n){
 const mesh=new T.InstancedMesh(g,m,n)
 mesh.frustumCulled=false;scene.add(mesh);return mesh
}
const wall=0x111929,edge=0x343f52,gold=0xffd596
box(0,10,-6,42,30,.5,wall)
box(0,6.6,36,42,5.4,.5,wall)
box(0,-.22,-2,42,.35,10,0x142034)
box(0,5.73,34,42,.31,6,0x101c33)

for(const side of [-1,1]){
 box(side*20,10,14,.35,30,46,0x0b1322)
 for(let i=0;i<15;i++){
   const z=-5+i*2.95
   box(side*19.7,12,z,.55,24,2.65,i%2?0x132033:0x18243e)
   box(side*19.31,12,z-1.29,.14,24,.15,0x334459)
   box(side*19.21,12,z-1.29,.035,17,.038,i%3===1?0xffd9a2:0x566078,true)
   if(i%3===1){
    box(side*19.24,11,z,.36,4,.49,0x896341)
    box(side*19,11,z,.19,3.8,.3,0xffdb9d,true)
   }
 }
 for(let j=0;j<5;j++){
   box(side*(15.2+j*.81),11,-5.52,.26,17-j*1.4,.3,0x54473e)
   box(side*(15.2+j*.81),11,-5.33,.056,17-j*1.4,.03,j%2?0xb28853:0xfed696,true)
 }
 for(const yy of [7.8,8.1,19.6,20.1])box(19.04*side,yy,15,.12,.04,43,0xa28056,true)
}
for(let r=0;r<20;r++){
 const z=2+r*step,y=r*rise
 box(0,y-.25,z-.06,39,.5,step+.01,r%2?0x192439:0x172034)
 for(let i=0;i<6;i++){
   const x=7*(i-2.5)
   box(x,y+.012,z-.05,1.9,.02,step,0x26374c)
   for(const dir of [-1,1]){
    box(x+dir*.78,y+.035,z-.48,.055,.03,.65,gold,true)
    box(x+dir*.73,y-.083,z-.863,.34,.052,.025,0xffbb69,true)
   }
 }
}
for(const z of [-5.62,35.72])for(let i=0;i<6;i++){
 const x=(i-2.5)*7,y=z<0?0:5.89
 box(x,y+1.48,z,2.36,2.96,.12,0x02060d,true)
 for(const dir of [-1,1])box(x+dir*1.18,y+1.48,z+.16,.038,2.96,.04,0x7ea7b1,true)
 box(x,y+2.98,z+.16,2.39,.04,.04,0x7ea7b1,true)
 box(x,y+3.18,z+.17,.74,.13,.04,0x66d9be,true)
}
const W=28.6,H=13.6,Y=10.55
box(0,Y,-5.48,W+.84,H+.87,.38,0x263550)
box(0,Y,-5.26,W+.19,H+.19,.1,0xe8c78a,true)
box(0,Y,-5.18,W+.11,H+.11,.1,0x020911,true)
for(const v of seats){
 const {x,y,z}=v
 box(x,y+.28,z,.59,.56,.54,0x091222)
 box(x,y+.53,z,.84,.18,.69,0x293a55)
 box(x,y+.79,z+.30,.82,.68,.20,0x263854)
 stamp(capsule,matte,x,y+1.09,z+.30,.415,.15,.103,0x304665)
 box(x,y+.83,z+.416,.69,.42,.036,0x14233c)
 for(const j of [-1,1])box(x+.447*j,y+.678,z,.085,.125,.72,0x38485a)
}
for(const {g,m,items} of batch.values()){
 const mesh=inst(g,m,items.length)
 items.forEach(([mat,color],i)=>{mesh.setMatrixAt(i,mat);mesh.setColorAt(i,paint.setHex(color))})
}
batch.clear()
function texture(w,h){
 const c=document.createElement('canvas');c.width=w;c.height=h
 const t=new T.CanvasTexture(c);t.colorSpace=T.SRGBColorSpace;t.minFilter=T.LinearFilter;t.generateMipmaps=false
 return [c.getContext('2d'),t]
}
function panel(w,h,x,y,z,map,more={}){
 const o=new T.Mesh(new T.PlaneGeometry(w,h),new T.MeshBasicMaterial({map,fog:false,...more}));o.position.set(x,y,z);scene.add(o);return o
}
const [gc,glowMap]=texture(128,128),grad=gc.createRadialGradient(64,64,0,64,64,64)
grad.addColorStop(0,'#fff');grad.addColorStop(.26,'#ffffff65');grad.addColorStop(1,'#ffffff00')
gc.fillStyle=grad;gc.fillRect(0,0,128,128)
panel(48,25,0,Y,-5.53,glowMap,{color:0x638bbf,transparent:true,blending:T.AdditiveBlending,depthWrite:false})
const [c,tex]=texture(2100,1000)
panel(W,H,0,Y,-5.1,tex)
const screenW=H*9/16
const film=new T.VideoTexture(movie);film.colorSpace=T.SRGBColorSpace
const projection=panel(screenW,H,0,Y,-5.04,film)
let rnd=1249
function rand(){return (rnd=Math.imul(16807,rnd)>>>0)/4294967296}
const stars=Array.from({length:800},()=>[rand()*2100,rand()*1000,rand()**4*3+.55,rand()])
function display(n,time){
 const bg=c.createLinearGradient(0,0,2100,1000)
 bg.addColorStop(0,'#101b33');bg.addColorStop(.5,'#243551');bg.addColorStop(1,'#11182a')
 c.fillStyle=bg;c.fillRect(0,0,2100,1000)
 for(const [x,y,r,a] of stars){c.fillStyle='rgba(218,231,255,'+(a*.74)+')';c.fillRect(x,y,r,r)}
 function label(txt,x,y,size,color,weight=500){
  c.textAlign='center';c.fillStyle=color;c.font=weight+' '+size+'px "Microsoft YaHei",Arial,sans-serif';c.fillText(txt,x,y)
 }
 for(const [x,title,num,col] of [[380,'仍 在 观 看',n,'#ffe1a4'],[1720,'已 划 走',500-n,'#8de4da']]){
  label(title,x,348,50,'#e1e7f4')
  label(num,x,598,238,col,700)
  c.fillStyle='#ffffff29';c.fillRect(x-208,670,416,7)
  c.fillStyle=col;c.fillRect(x-208,670,416*num/500,7)
  label((num/5).toFixed(1)+'%',x,780,52,col,600)
 }
 label('A I   /   S C R E E N   0 1',380,126,28,'#a1b3cf')
 label(time===0?'00  S   /   入场':time+'  S   /   '+(time===ends.at(-1)?(full?'片尾':'截止'):'观看'),1720,126,30,'#a1b3cf')
 label('模拟观众  ·  500 席',380,917,32,'#bac9da')
 label(full?'全片分段模拟':'仅前 5 秒预测',1720,917,32,'#bac9da')
 tex.needsUpdate=true
}
const dustGeom=new T.BufferGeometry(),dustPos=[]
for(let i=0;i<1200;i++)dustPos.push(rand()*38-19,rand()*19+1,rand()*36-4)
dustGeom.setAttribute('position',new T.Float32BufferAttribute(dustPos,3))
const dust=new T.Points(dustGeom,new T.PointsMaterial({color:0xffe7bc,size:.055,transparent:true,opacity:.58,depthWrite:false,map:glowMap}));scene.add(dust)
const heads=inst(ball,matte,500),body=inst(capsule,matte,500),legs=inst(capsule,matte,1000),arms=inst(capsule,matte,1000),eyes=inst(capsule,matte,1000)
const halo=inst(new T.PlaneGeometry(),new T.MeshBasicMaterial({map:glowMap,blending:T.AdditiveBlending,transparent:true,depthWrite:false,opacity:.38}),500)
const leds=inst(cube,emissive,500)
function put(mesh,i,x,y,z,w,h,d,angle=0,yaw=0,tilt=0){
 obj.position.set(x,y,z);obj.rotation.set(angle,yaw,tilt,'YXZ');obj.scale.set(w,h,d);obj.updateMatrix();mesh.setMatrixAt(i,obj.matrix)
}
for(let i=0;i<500;i++){
 const v=seats[i],tint=[0xdf9761,0x86a9c4,0xca765b,0xe2b265,0x8d8db9,0x67b7b1][v.id%6]
 body.setColorAt(i,paint.setHex(tint))
 for(const j of [0,1]){
  legs.setColorAt(2*i+j,paint.setHex(0x29364b))
  arms.setColorAt(2*i+j,paint.setHex(tint))
  eyes.setColorAt(2*i+j,paint.setHex(0x36252a))
 }
 put(leds,i,v.x,v.y+1.03,v.z+.418,.50,.036,.026)
}
const shadow=inst(new T.PlaneGeometry(),new T.MeshBasicMaterial({map:glowMap,transparent:true,opacity:.85,color:0x000000,depthWrite:false}),500)
const dynamic=[heads,body,legs,arms,eyes,halo,shadow]
let checkpoint=-1,shownSecond=-1
function act(time,force=false){
 const n=seats.reduce((sum,v)=>sum+Number(v.when>time),0)
 const current=movie.ended?ends.at(-1):Math.min(time,ends.at(-1))
 const cp=current===ends.at(-1)?current:Math.floor(current)
 const changed=checkpoint!==n||force
 if(changed||cp!==shownSecond){
  checkpoint=n
  shownSecond=cp
  $('gone').textContent=500-n
  $('state').textContent=cp===0?'全员入座 · 500 人':(full&&current===ends.at(-1)?'片尾':!full&&cp>=5?'仅前 5 秒':'第 '+cp+' 秒')+' · '+n+' 人在看'
  display(n,cp)
 }
 let moving=false
 for(let i=0;i<500;i++){
  const v=seats[i],leaving=time>=v.when
  if(changed){
   leds.setColorAt(i,paint.setHex(leaving?0x243649:0xffda86))
   heads.setColorAt(i,paint.setHex(leaving?0x8d9ab2:0xffce78))
   halo.setColorAt(i,paint.setHex(0xffbc48))
  }
  if(!force&&!leaving&&!v.walking)continue
  if(leaving&&time>=v.exit){
   if(v.hidden)continue
   for(const m of dynamic){
    if(m.count===1000){m.setMatrixAt(i*2,empty);m.setMatrixAt(i*2+1,empty)}else m.setMatrixAt(i,empty)
   }
   v.hidden=true;v.walking=true;moving=true;continue
  }
  v.walking=leaving;v.hidden=false
  let {x,y,z,scale:k,phase}=v,yaw=.06*Math.sin(phase),up=0,swing=0,bob=0
  if(leaving){
   moving=true
   const dt=time-v.depart
   up=smooth(dt/.55)
   const side=smooth((dt-.24)/.54),turn=smooth((time-v.merge+.135)/.27)
   yaw=-v.dir*(side+v.dz*turn)*pi/2
   const dist=Math.max(0,time-v.merge)*speed
   x+=v.dir*Math.min(Math.abs(v.lane-x),Math.max(0,dt-.82)*speed)
   z+=-.73*smooth((dt-.18)/.60)+dist*v.dz
   y+=v.dz*rise*clamp(dist/step,0,v.dz===1?19-v.r:v.r)
   swing=Math.sin(dt*11+phase)*.57*smooth((dt-.45)/.38)
   bob=Math.abs(swing)*.092
  }
  const sin=Math.sin(yaw),cos=Math.cos(yaw)
  put(shadow,i,x,y+.056,z,1.62,1.33,1,-pi/2)
  const hip=y+.63+.22*up+bob,head=hip+.74*k,lean=Math.sin(up*pi)*.18
  put(body,i,x-sin*lean*.6,hip+.27*k,z-cos*lean*.6,.31,.39*k,.19, -lean,yaw)
  put(heads,i,x-sin*lean,head,z-cos*lean,.257*k,.274*k,.252*k,0,yaw)
  if(!leaving)put(halo,i,x,head,z+.27,1.27,1.27,1)
  else halo.setMatrixAt(i,empty)
  for(let j=0;j<2;j++){
   const sign=j?1:-1,u=i*2+j,sl=sign*swing
   const oa=sign*.295,oz=-.04+Math.sin(sl)*.22
   put(arms,u,x+cos*oa+sin*oz,hip+.175,z-sin*oa+cos*oz,.077,.29,.08,sl,yaw,.11*sign)
   const stride=-Math.sin(sl)*.36-(1-up)*.17
   put(legs,u,x+cos*sign*.137+sin*stride,hip-.405+Math.abs(sl)*.07,z-sin*sign*.137+cos*stride,.105,.446,.113,sl,yaw)
   const e=sign*.09*k,f=-.235*k-lean
   put(eyes,u,x+cos*e+sin*f,head+.01,z-sin*e+cos*f,.027,.045,.026,0,yaw)
  }
 }
 if(moving||force)for(const m of dynamic)m.instanceMatrix.needsUpdate=true
 if(changed)for(const m of [leds,heads,halo])m.instanceColor.needsUpdate=true
 dust.position.y=.14*Math.sin(time*.6)
}
let mode='wide',dx=0,dy=0,zoom=1,dirty=true,from=null,transition=0,drag=null,moved=false
const cams={wide:[0,16.7,35.25,0,7.6,10,49],above:[0,44,23,0,3,16.5,55],side:[15,12.2,28,-3,6.3,9.5,63]}
function tour(t){
 const keys=[[0,cams.wide],[1.3,cams.wide],[4.8,[9,14.6,32,-2,6.6,10,55]],[7.9,cams.side],[12.6,[0,36,28,0,4,15,57]],[15.2,[0,39,27,0,4,15,56]],[19.5,cams.wide]]
 for(let i=1;i<keys.length;i++)if(t<keys[i][0]){
   const [a,u]=keys[i-1],[b,v]=keys[i],f=smooth((t-a)/(b-a))
   return u.map((k,j)=>T.MathUtils.lerp(k,v[j],f))
 }
 return cams.wide
}
cams.tour=cams.wide
function position(now){
 const vals=mode==='tour'?[...tour(movie.currentTime)]:[...cams[mode]]
 const ratio=innerWidth/innerHeight
 if(ratio<1.13){
   if(mode==='wide')vals.splice(0,7,0,19,35,0,8,12,70)
   if(mode==='above')vals[6]=Math.min(103,68/ratio)
   if(mode==='side')vals[6]=78
 }
 if(from){
   const f=smooth((now-transition)/720)
   for(let i=0;i<7;i++)vals[i]=T.MathUtils.lerp(from[i],vals[i],f)
   if(f>=1)from=null
 }
 const [x,y,z,tx,ty,tz,fov]=vals
 camera.fov=fov/zoom;camera.aspect=ratio;camera.updateProjectionMatrix()
 camera.position.set(x+dx,y+dy,z)
 camera.lookAt(tx-dx*.1,ty,tz)
 camera.updateMatrixWorld()
}
function setCam(m){
 from=[...cams[mode]];transition=performance.now();mode=m;dx=dy=0;zoom=1;dirty=true
 for(const name of Object.keys(cams))$(name).classList.toggle('on',name===mode)
}
for(const name of Object.keys(cams))$(name).onclick=()=>setCam(name)
function resize(){
 renderer.setPixelRatio(Math.min(devicePixelRatio,1.6,Math.sqrt(2350000/(innerWidth*innerHeight))))
 renderer.setSize(innerWidth,innerHeight,false);dirty=true
}
addEventListener('resize',resize);resize()
const icon=path=>'<svg viewBox="0 0 24 24">'+path+'</svg>'
function playButton(){
 $('play').innerHTML=movie.paused?icon('<path d="M6 3v18l15-9z" fill="currentColor"/>')+'<span>'+(movie.ended?'重播':'播放')+'</span>':icon('<path d="M8 5v14M16 5v14" stroke-width="4"/>')+'<span>暂停</span>'
 $('play').setAttribute('aria-label',movie.paused?'播放':'暂停')
 $('start').hidden=!(movie.paused&&movie.currentTime<.01)
 $('sound').innerHTML=icon('<path d="M3 9h4l5-4v14l-5-4H3z"/>'+(movie.muted?'<path d="m16 9 6 6m0-6-6 6"/>':'<path d="M16 8q4 4 0 8M19 5q7 7 0 14"/>'))
}
function hint(msg){
 $('hint').textContent=msg;$('hint').style.display='block';clearTimeout(hint.timer);hint.timer=setTimeout(()=>$('hint').style.display='none',2600)
}
function play(){movie.play().catch(e=>{if(e.name!=='AbortError')hint('请点击播放以启动原片')})}
function toggle(){if(movie.paused)play();else movie.pause()}
$('sound').onclick=()=>{movie.muted=!movie.muted;playButton()}
$('start').onclick=$('play').onclick=toggle
$('reset').onclick=()=>{jump(0);play()}
const curveBox=$('curveBox')
function openCurve(show){
 curveBox.hidden=!show
 $('retention').setAttribute('aria-expanded',String(show))
 if(show){$('info').classList.remove('show');$('seat').classList.remove('show')}
}
$('retention').onclick=()=>openCurve(curveBox.hidden)
curveBox.innerHTML='<strong>模拟留存 · 500 人</strong><p>点击节点暂停查看。'+(full?'节点之间为动画模拟。':'旧记录仅覆盖前 5 秒。')+'</p>'
for(const {end,count} of curve){
 const btn=document.createElement('button')
 btn.innerHTML='<span>'+Number(end.toFixed(2))+' 秒</span><i><b style="width:'+count/5+'%"></b></i><span>'+count+' 人</span><span>'+(count/5).toFixed(1)+'%</span>'
 btn.onclick=()=>{movie.pause();jump(end);openCurve(false)}
 curveBox.append(btn)
}
addEventListener('keydown',e=>{if(e.key==='Escape')openCurve(false)})
$('about').onclick=()=>{openCurve(false);$('info').classList.toggle('show');$('seat').classList.remove('show')}
$('seat').onclick=()=>$('seat').classList.remove('show')
$('r2').textContent=pct(1-p);$('r5').textContent=pct(q)
$('speed').onclick=()=>{
 const rates=[1,1.5,2,.5,.75];movie.playbackRate=rates[(rates.indexOf(movie.playbackRate)+1)%rates.length];$('speed').textContent=movie.playbackRate+'×'
}
$('full').onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen()}catch{hint('当前窗口不支持全屏，请在浏览器打开')}}
const ts=t=>String(Math.floor(t/60)).padStart(2,'0')+':'+String(Math.floor(t%60)).padStart(2,'0')
function jump(t){movie.currentTime=clamp(t,0,movie.duration||5);dirty=true;playButton()}
$('seek').oninput=e=>jump(+e.target.value)
for(const t of [2,5])$('j'+t).onclick=()=>{jump(t);play()}
movie.onloadedmetadata=()=>{
 const ratio=movie.videoWidth/movie.videoHeight
 projection.scale.set(Math.min(1,ratio*16/9),Math.min(1,9/16/ratio),1)
 $('seek').max=movie.duration;$('dur').textContent='/ '+ts(movie.duration)
 for(const el of document.querySelectorAll('.late-pin'))el.remove()
 for(const point of curve.slice(2)){
   const pin=document.createElement('i')
   pin.className='pin late-pin'
   pin.style.left=Math.min(99.8,point.end/movie.duration*100)+'%'
   $('track').append(pin)
 }
 $('seek').onpointermove=e=>{
   const rect=$('seek').getBoundingClientRect()
   const t=clamp((e.clientX-rect.left)/rect.width)*movie.duration
   const point=curve.reduce((a,b)=>Math.abs(a.end-t)<Math.abs(b.end-t)?a:b)
   $('seek').title=point.end+' 秒 · 模拟剩余 '+point.count+' 人（'+(point.count/5).toFixed(1)+'%）'
 }
 for(const t of [2,5])$('mark'+t).style.left=t/movie.duration*100+'%'
}
if(movie.readyState>=1)movie.onloadedmetadata()
movie.onloadeddata=movie.onseeked=()=>{film.needsUpdate=true;dirty=true;playButton()}
movie.onpause=movie.onplay=movie.onended=()=>{dirty=true;playButton()}
movie.onerror=()=>{$('loader').textContent='原片未能解码，请使用支持该格式的浏览器'}
playButton()
addEventListener('keydown',e=>{
 if(e.key==='Escape'){for(const id of ['info','seat'])$(id).classList.remove('show')}
 if(e.code==='Space'){e.preventDefault();toggle()}
 if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();jump(movie.currentTime+(e.key==='ArrowLeft'?-1:1))}
})
const canvas=renderer.domElement
canvas.onpointerdown=e=>{drag=[e.clientX,e.clientY,dx,dy];moved=false;canvas.setPointerCapture(e.pointerId)}
canvas.onpointermove=e=>{
 if(!drag)return
 const mx=e.clientX-drag[0],my=e.clientY-drag[1]
 if(Math.hypot(mx,my)<5&&!moved)return
 moved=true;dx=clamp(drag[2]-mx*.035,-16.8-cams[mode][0],16.8-cams[mode][0]);dy=clamp(drag[3]+my*.035,-5,6);dirty=true
}
canvas.onpointercancel=()=>drag=null
canvas.onpointerup=e=>{
 drag=null;if(moved)return
 $('info').classList.remove('show')
 let best=null,dist=23
 for(const v of seats){
  const loc=new T.Vector3(v.x,v.y+1.14,v.z).project(camera)
  const d=Math.hypot((loc.x+1)*innerWidth/2-e.clientX,(1-loc.y)*innerHeight/2-e.clientY)
  if(loc.z<1&&d<dist){best=v;dist=d}
 }
 if(!best){$('seat').classList.remove('show');return}
 const v=best
 $('seat').innerHTML='<strong>观众 '+v.id+' · 第 '+(v.r+1)+' 排 '+(v.c+1)+' 座</strong><br>'+[v.interest,v.style,v.pace].join(' · ')+'<br>2 秒留存概率　'+pct(v.p)+'<br>5 秒留存概率　'+pct(v.p*v.q)+'<br>本次动画　'+(v.when===Infinity?(full?'模拟完播':'留到第 5 秒'):v.when.toFixed(1)+' 秒划走（模拟）')+'<br><small>点击卡片关闭</small>'
 $('seat').classList.add('show')
}
canvas.onwheel=e=>{e.preventDefault();zoom=clamp(zoom-e.deltaY*.00065,.86,1.8);dirty=true}
let last=-1,ready=false,endedAt=0
const lastExit=Math.max(5,...seats.map(v=>v.exit||0))
function render(now){
 const t=movie.currentTime
 if(closed)return
 if(!movie.ended)endedAt=0
 else if(!endedAt)endedAt=now
 const clock=endedAt?Math.max(t,Math.min(lastExit,t+(now-endedAt)/1000)):t
 if(dirty||from||clock!==last){
  position(now);act(clock,last<0||clock<last||dirty);last=clock
  $('start').hidden=!(movie.paused&&t<.01)
  $('seek').value=t;$('elapsed').textContent=ts(t);$('fill').style.width=100*t/(movie.duration||5)+'%'
  renderer.render(scene,camera);dirty=false
  if(!ready&&movie.readyState>=2){ready=true;$('loader').classList.add('off')}
 }
 if(!closed) requestAnimationFrame(render)
}
if(!closed) requestAnimationFrame(render)


movie.src=url
return ()=>{closed=true;movie.pause();movie.removeAttribute('src');movie.load();renderer.dispose();renderer.forceContextLoss()}
}
