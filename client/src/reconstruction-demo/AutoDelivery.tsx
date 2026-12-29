import React, { useEffect, useRef, useState } from 'react';
import { Check, Download, FileArchive, Loader2, Save, UploadCloud, Scissors, AlertCircle, Copy, ImagePlus, Clapperboard, Maximize2, X } from 'lucide-react';
import { MOBILE_IMAGE_ACCEPT, normalizeImageFile } from '../utils/imageNormalization';
import './automatic.css';

type Model = { id:string; name:string; real?:boolean; rate?:number; billingType?:string };
type Reference = {tag:string;description:string;dataUrl:string};
type Director = {brief:string;bindings:string;images:Reference[]};
const emptyDirector:Director={brief:'',bindings:'',images:[]};
const maxImages=8;
function cost(model?:Model) {
  if(model?.billingType==='local-provider') return '使用本地配置的外部接口，费用以服务商为准。HTTP 链接将明文传输。';
  if(model?.billingType==='per_call') return model.rate==null?'费用按模型单次调用价格结算。':'每次 ¥'+model.rate+'。';
  return '每次按 2 万输入、4 千输出 token 估算预扣，按实际规则结算。';
}

// 630 kB leaves room for the data URL prefix and base64 expansion (850,000 characters).
async function referenceJpeg(file:File) {
  const {dataUrl}=await normalizeImageFile(file,{
    browserOnly:true,outputType:'image/jpeg',maxDimension:1536,maxOutputBytes:630000,quality:0.9,
  });
  return dataUrl;
}

function directorFields(d:Director):Record<string,string> {
  if(!d.brief && !d.bindings && !d.images.length)return {};
  const value=JSON.stringify(d);
  if(value.length<=900000)return {director:value};
  // Single multipart fields must fit under 1 MiB. The bulk of these strings is ASCII JPEG data.
  const fields:Record<string,string>={};
  let i=0;
  for(let start=0;start<value.length;){
    let end=start+800000;
    if(/[\uD800-\uDBFF]/.test(value.charAt(end-1)))end--;
    fields['director'+i++]=value.slice(start,end);
    start=end;
  }
  return fields;
}

function referenceProblem(images:Reference[]) {
  const tags=images.map(image=>image.tag);
  if(tags.some(tag=>tag.startsWith('@视频')))return '请用其他标签，@视频 由原片占用';
  if(tags.some(tag=>!/^@[\p{Script=Han}A-Za-z0-9_-]+$/u.test(tag)))return '标签须以 @ 开头，后接中文、字母、数字、下划线或短横线';
  if(new Set(tags).size!==tags.length)return '每张参考图需要不同的 @ 标签';
  if(images.some(image=>!image.description.trim()))return '请逐张填写参考图的用途';
  return '';
}

function DirectorInputs({value,onChange,loading,onLoading,disabled}:{
  value:Director;onChange:(v:Director)=>void;loading:boolean;onLoading:(v:boolean)=>void;disabled:boolean;
}) {
  const fileInput=useRef<HTMLInputElement>(null);
  const [error,setError]=useState('');
  const {images}=value;
  const problem=referenceProblem(images);
  const update=(i:number,patch:Partial<Reference>)=>onChange({...value,images:images.map((item,n)=>n===i?{...item,...patch}:item)});
  async function add(files:File[]) {
    if(!files.length || disabled || loading)return;
    if(files.length+images.length>maxImages){setError('最多添加 8 张参考图，还可以选择 '+(maxImages-images.length)+' 张');return;}
    setError('');onLoading(true);
    try {
      const next=[...images];
      for(const file of files){
        let n=1;
        while(next.some(img=>img.tag==='@图'+n))n++;
        next.push({tag:'@图'+n,description:'',dataUrl:await referenceJpeg(file)});
      }
      onChange({...value,images:next});
    } catch(e){setError('本次选图未添加。'+(e as Error).message);}
    finally {onLoading(false);}
  }
  return <fieldset className="ad-direction" disabled={disabled || loading}>
    <label>导演改编要求<textarea rows={3} maxLength={12000} value={value.brief}
      onChange={e=>onChange({...value,brief:e.target.value})} placeholder="例如，保留原声对白，把开场改成低机位跟拍，主角始终穿红外套"/></label>
    <label>素材绑定说明<textarea rows={2} maxLength={12000} value={value.bindings}
      onChange={e=>onChange({...value,bindings:e.target.value})} placeholder="例如，@主角 只参考脸型，@产品 用于包装和商标特写"/></label>
    <div className="ad-image-head">
      <input ref={fileInput} type="file" aria-label="选择参考图" accept={MOBILE_IMAGE_ACCEPT} hidden multiple
        onChange={e=>{void add(Array.from(e.target.files||[]));e.target.value='';}}/>
      <button type="button" disabled={images.length>=maxImages} onClick={()=>fileInput.current?.click()}>
        <ImagePlus size={16}/>添加参考图</button>
      <small role="status">{loading?'正在压缩图片…':images.length+' / '+maxImages+' 张'}</small>
    </div>
    {images.map(({tag,description,dataUrl},i)=><div key={i} className="ad-image" >
      <img src={dataUrl} alt={'参考图 '+(i+1)}/>
      <input aria-label={'参考图 '+(i+1)+' 标签'} maxLength={32} value={tag} placeholder="@标签" onChange={e=>update(i,{tag:e.target.value})}/>
      <input aria-label={'参考图 '+(i+1)+' 用途'} maxLength={1000} value={description} placeholder="用途，如固定女主的发型与服装" onChange={e=>update(i,{description:e.target.value})}/>
      <button type="button" aria-label={'移除参考图 '+(i+1)} onClick={()=>{setError('');onChange({...value,images:images.filter((_,n)=>n!==i)});}}><X size={16}/></button>
    </div>)}
    {(error||problem) && <span role="alert">{error||problem}</span>}
    <small>{images.length?'请为每张图填写唯一的 @ 标签与用途。图片会在本机转为 JPEG，随精修请求发送给模型。':'未添加参考图。只填 @ 标签时，模型只能读取文字说明。'}</small>
  </fieldset>;
}

type Props = { models:Model[]; submit:(file:File, fields:Record<string,string>)=>void; busy:boolean };
export function AutoImport({models,submit,busy}:Props) {
  const picker=useRef<HTMLInputElement>(null);
  const [selection,setSelection]=useState('');
  const [file,setFile]=useState<File>();
  const operation=useRef('');
  const [url,setUrl]=useState('');
  const [goal,setGoal]=useState('30');
  const [limit,setLimit]=useState('60');
  const [language,setLanguage]=useState('auto');
  const [consent,setConsent]=useState('');
  const [message,setMessage]=useState('');
  const [director,setDirector]=useState(emptyDirector);
  const [processing,setProcessing]=useState(false);
  const channels=models.filter(m=>m.real);
  const model=selection || channels.find(m=>m.id==='gemini-auto')?.id || channels.find(m=>/gemini/i.test(m.id))?.id || 'mock-local';
  const chosen=channels.find(m=>m.id===model);
  const paid=model!=='mock-local';
  const times=[goal,limit].every(s=>Number(s)>=1 && Number(s)<=600);
  const valid=!busy && !processing && !!file && times && (!paid || !!chosen && consent===model && !referenceProblem(director.images));
  useEffect(()=>{
    if(!file) {setUrl('');return;}
    const preview=URL.createObjectURL(file);
    setUrl(preview);
    return ()=>URL.revokeObjectURL(preview);
  },[file]);
  function choose(next?:File){
    if(!next || busy)return;
    if(!next.size || (next.type && !next.type.startsWith('video/'))){setMessage('请选取非空视频文件');return;}
    operation.current=crypto.randomUUID();
    setFile(next);setMessage('');setConsent('');
  }
  return <div className="ad-import ad-launch">
    <div className="ad-pick" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();choose(e.dataTransfer.files[0]);}}>
      <input hidden type="file" ref={picker} accept="video/*" onChange={e=>{choose(e.target.files?.[0]);e.target.value='';}}/>
      {file ? <>
        {url && <video controls playsInline preload="metadata" src={url} aria-label="原片预览"/>}
        <div className="ad-file"><b>{file.name}</b><span>{(file.size/1048576).toFixed(1)} MB</span>
          <button type="button" onClick={()=>picker.current?.click()}>更换原片</button></div>
      </> : <button className="ad-target" type="button" onClick={()=>picker.current?.click()}>
        <UploadCloud size={38} strokeWidth={1.5}/>
        <strong>拖入一条完整视频</strong>
        <span>或点击此处选择原片</span>
        <small>先在本机预览，确认后再上传</small>
      </button>}
      {message && <p role="alert">{message}</p>}
    </div>
    <div className="ad-options">
      <strong>分析设置</strong>
      <div className="ad-form">
        <label>分析模型<select value={model} disabled={busy||processing} onChange={e=>{setSelection(e.target.value);setConsent('');}}>
          <option value="mock-local">本机检测 · 免费</option>
          {channels.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
        </select></label>
        <label>原声语言<select value={language} disabled={busy} onChange={e=>{setLanguage(e.target.value);setConsent('');}}>
          <option value="auto">自动识别</option><option value="zh">中文</option><option value="en">英语</option><option value="ja">日语</option>
        </select></label>
        <label>参考段长（秒）<input type="number" min="1" max="600" value={goal} disabled={busy} onChange={e=>{setGoal(e.target.value);setConsent('');}} /></label>
        <label>生成上限（秒）<input type="number" min="1" max="600" value={limit} disabled={busy} onChange={e=>{setLimit(e.target.value);setConsent('');}} /></label>
      </div>
      {!times && <p role="alert">两项时长均需在 1 到 600 秒之间</p>}
      <p>参考段长用于选择剧情切点。生成上限只影响导演稿，原片保留原速。</p>
      {paid ? <>
        <details className="ad-brief">
          <summary>导演改编与参考图 <small>{referenceProblem(director.images)?'请完善参考图':director.images.length?director.images.length+' 张':director.brief||director.bindings?'已填写':'选填'}</small></summary>
          <DirectorInputs value={director} onChange={value=>{setDirector(value);setConsent('');}}
            disabled={busy} loading={processing} onLoading={value=>{setProcessing(value);if(value)setConsent('');}}/>
        </details>
        <div className="ad-bill">
          <p>音画分批发送。每批分析、画面复核（每批最多一次）、全片分段与每批导演精修分别计费。{cost(chosen)}</p>
          <label><input type="checkbox" disabled={busy||processing} checked={consent===model} onChange={e=>setConsent(e.target.checked?model:'')} />
            确认发送音画{director.images.length?'、改编要求和 '+director.images.length+' 张参考图':'和改编要求'}并按上述规则计费</label>
        </div>
      </> : <p className="ad-bill">本机检测镜头与停顿，可用时提取对白。人物识别、剧情理解和提示词精修需选择可读取视频的模型。</p>}
      <button className="btn-primary-action" type="button" disabled={!valid}
        onClick={()=>{if(file && valid)submit(file,{automatic:'true',operationId:operation.current,goal,limit,analysisModel:model,language,...(paid?directorFields(director):{})});}}>
        {busy?<Loader2 className="spin" size={18}/>:<Scissors size={18}/>}{busy?'正在处理原片':'上传并开始拉片'}
      </button>
    </div>
  </div>;
}

type Line = {id:string;start:number;end:number;text:string;original:string;kind:string;speaker:string;source:string;review:boolean;shotIds:string[]};
type Shot = {id:string;title:string;characters:string[];action?:string;audio?:string;start:number;end:number;evidence:string;stateIn:string;stateOut:string};
type Part = {title:string;first:number;last:number;start:number;end:number;firstFrame:number;endFrame:number;target:number;
  method:string;reason:string;timeline?:{id:string}[];previous?:string;next?:string;errors:string[];risks:string[];text:string;bindings?:string;manualBindings?:string;
  writing?:{mode?:string;shots?:{id:string;description:string;sound?:string;beats?:{start:number;end:number;action:string}[]}[];geminiIds?:string[]};directorGuide?:{text:string};product?:string;locked?:boolean;check:{frames:number};conflict?:string};
type Doc = { characters:{id:string;name:string;appearance:string;aliases?:string[];identityEvidence?:string}[];version:number;mode:string;parts:Part[];lines:Line[];shots:Shot[];settings:{limit:number};media:{duration:number;vfr:boolean;count:number};
  director?:{brief:string;bindings:string;images:Omit<Reference,'dataUrl'>[]};directorGuide?:unknown;
  coverage:{start:number;end:number;source:string;reason:string;speech:string;shots:number;lines:number}[];
  summary?:string;screenText:{start:number;text:string}[];stages:{phase:string;status:string}[] };
type Action = Record<string,unknown>;
const sec=(v:number)=>Number(v.toFixed(3))+'s';
const num=(i:number)=>String(i).padStart(2,'0');
const stamp=(v:number)=>num(Math.floor(v/60))+':'+(v%60).toFixed(3).padStart(6,'0');
const filename=(i:number)=>'Part'+num(i+1);
function saveText(text:string,name:string){
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob(['\uFEFF',text],{type:'text/plain;charset=utf-8'}));a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}

type DirectorJob = {
  status:'idle'|'queued'|'running'|'completed'|'needs_review'|'result_error'|'failed';
  id?:string;modelId?:string;version?:number;index?:number;progressMessage?:string;progressPercent?:number;error?:string;
};
function running(job?:DirectorJob){return job?.status==='queued' || job?.status==='running';}
function RewritePanel({doc,index,models,restarting,disabled,onCancel,onStart}:{
  doc:Doc;index:number;models:Model[];restarting:boolean;disabled:boolean;onCancel:()=>void;onStart:(payload:Action)=>void;
}) {
  const current=doc.parts[index];
  const available=doc.parts.filter(p=>!p.locked);
  const channels=models.filter(m=>m.real);
  const [all,setAll]=useState(!!current.locked);
  const [strategy,setStrategy]=useState('auto');
  const [selection,setSelection]=useState('');
  const [consent,setConsent]=useState(false);
  const [loading,setLoading]=useState(false);
  const [director,setDirector]=useState<Director>({brief:doc.director?.brief||'',bindings:doc.director?.bindings||'',images:[]});
  const [requestKey]=useState(()=>crypto.randomUUID());
  const model=channels.find(m=>m.id===selection) || channels.find(m=>m.id==='gemini-auto') ||
    channels.find(m=>/gemini/i.test(m.id)) || channels[0];
  const scope=all?available:[current];
  const shots=scope.reduce((sum,p)=>sum+(p.timeline?.length||p.last-p.first+1),0);
  const guided=scope.filter(p=>!!p.directorGuide).length;
  const allowed=model && consent && !disabled && !loading && shots>0 && !referenceProblem(director.images);
  return <section className="ad-rewrite" aria-label="重新生成导演稿">
    <div className="ad-scope">
      <strong>重新生成导演稿</strong>
      <p>复用 V{doc.version} 的分镜、对白和人物。无需重传原片，完成后另存新版本。</p>
      <label>生成范围<select value={all?'all':'part'} disabled={disabled} onChange={e=>{setAll(e.target.value==='all');setConsent(false);}}>
        <option value="part" disabled={current.locked}>本段 · 第 {num(index+1)} 段{current.locked?'（已锁定）':''}</option>
        <option value="all">全片 · {available.length} 段可精修</option>
      </select></label>
      <small>本次处理 {shots} 镜{all?'，跳过 '+(doc.parts.length-available.length)+' 个锁定段':''}</small>
      <label>精修模型<select value={model?.id||''} disabled={disabled||!channels.length} onChange={e=>{setSelection(e.target.value);setConsent(false);}}>
        {!channels.length && <option value="">暂无可用模型</option>}
        {channels.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
      </select></label>
      <label>编写方式<select value={strategy} disabled={disabled} onChange={e=>{setStrategy(e.target.value);setConsent(false);}}>
        <option value="auto">沿用各段设置</option>
        <option value="compose">按完整分镜重写</option>
        <option value="supplement">保留底稿，只补调度与声音</option>
      </select></label>
      <p>{strategy==='supplement'?'优先保留精修底稿，没有底稿时保留当前正文。':strategy==='auto' && guided?
        guided+' 段保留底稿，只补充调度与声音。其他段按分镜重写。':'保留镜号、时间轴和对白，重新编写镜内动作与声音。'}</p>
      {!!doc.director?.images?.length && <details><summary>上次的参考图标签 · 需重新选图</summary>
        {doc.director.images.map(image=><p key={image.tag}>{image.tag}　{image.description}</p>)}
      </details>}
    </div>
    <DirectorInputs value={director} onChange={value=>{setDirector(value);setConsent(false);}} disabled={disabled}
      loading={loading} onLoading={value=>{setLoading(value);if(value)setConsent(false);}}/>
    <div className="ad-charge">
      {restarting && <p role="alert">新建任务会再次调用已完成的批次。沿用原设置时，可取消并选择继续上次任务。</p>}
      {model && <p>每批精修分别计费。{cost(model)} 只发送本次选择的参考图。</p>}
      <div className="dl-row">
        <label className="dl-grow"><input type="checkbox" disabled={disabled||!model||loading} checked={consent} onChange={e=>setConsent(e.target.checked)}/>
          确认发送分镜、对白、改编要求{director.images.length?'及 '+director.images.length+' 张参考图':''}并计费</label>
        <button type="button" disabled={disabled} onClick={onCancel}>取消</button>
        <button type="button" className="dl-primary" disabled={!allowed} onClick={()=>{
          if(allowed)onStart({version:doc.version,...(all?{}:{index}),requestKey,analysisModel:model.id,director:strategy==='auto'?director:{...director,strategy}});
        }}><Clapperboard/>{all?'生成全片导演稿':'生成本段导演稿'}</button>
      </div>
    </div>
  </section>;
}

export function AutoDelivery({id,api,models=[]}:{id:string;api:<T>(endpoint:string,body?:object)=>Promise<T>;models?:Model[]}) {
  const endpoint='/projects/'+encodeURIComponent(id)+'/delivery';
  const [doc,setDoc]=useState<Doc|null>(null);
  const [i,setI]=useState(0);
  const [tab,setTab]=useState('提示词');
  const [saving,setBusy]=useState(false);
  const [open,setOpen]=useState(false);
  const [job,setJob]=useState<DirectorJob>();
  const [submitting,setSubmitting]=useState(false);
  const [statusError,setStatusError]=useState('');
  const [postError,setPostError]=useState('');
  const [refresh,setRefresh]=useState(0);
  const review=job?.status==='needs_review' || job?.status==='result_error';
  const waiting=saving || submitting || !job || running(job) || !!statusError;
  const busy=waiting || open;
  const directorUrl=endpoint+'/director';
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [text,setText]=useState('');
  const [version,setVersion]=useState(1);
  const [point,setPoint]=useState(0);
  const video=useRef<HTMLVideoElement>(null);
  const reader=useRef<HTMLDialogElement>(null);
  const progress=useRef<HTMLInputElement>(null);
  const nav=useRef<HTMLElement>(null);
  const p=doc?.parts[i];
  const dirty=p && p.text!==text;
  const cache='auto-draft:'+id+':'+doc?.version+':'+i;
  function select(d:Doc,n:number) {
    const part=d.parts[n];
    setOpen(false);
    const url=new URL(window.location.href);
    if(url.searchParams.get('view')==='delivery' && (n>0 || url.searchParams.has('part'))){
      url.searchParams.set('part',String(n+1));
      window.history.replaceState(window.history.state,'',url);
    }
    setDoc(d);setI(n);setVersion(d.version);setPoint(part.first);
    if (part.writing?.mode!=='director') setTab(t=>t==='精修对照'?'提示词':t);
    let saved='';
    try { saved=sessionStorage.getItem('auto-draft:'+id+':'+d.version+':'+n)||''; } catch {}
    setText(saved||part.text);setError('');setNotice(saved?'已恢复本标签页草稿':'');
  }
  function checkStatus(){
    setJob(undefined);setStatusError('');setRefresh(n=>n+1);
  }
  // Only GET may be replayed. A dropped POST response must never start another paid job.
  async function submitDirector(body:Action) {
    if(waiting || dirty || review)return;
    setSubmitting(true);setPostError('');setNotice('');
    try {
      await api<DirectorJob>(directorUrl,body);
      setOpen(false);
    } catch(e){setPostError((e as Error).message);}
    finally {setSubmitting(false);checkStatus();}
  }
  useEffect(()=>{
    let live=true, timer:number;
    let previous=doc;
    async function poll(){
      try {
        const result=await api<DirectorJob>(directorUrl);
        if(!live)return;
        // A paused job can also save a new version with its completed shots.
        const finished=result.status!=='idle' && !running(result);
        if(!previous || finished && previous.version<=(result.version??previous.version)){
          const d=await api<Doc>(endpoint);
          if(!live)return;
          const requested=Number(new URLSearchParams(window.location.search).get('part'));
          const initial=Number.isSafeInteger(requested) && requested>0 && requested<=d.parts.length?requested-1:0;
          if(!previous)select(d,initial);
          if(previous && d.version>previous.version){
            select(d,Math.min(i,d.parts.length-1));
            setPostError('');setNotice((result.status==='completed'?'导演稿':'已完成部分')+'已保存为 V'+d.version);setTab('提示词');
          }
          previous=d;
        }
        setJob(result);
        if(result.status==='needs_review' || result.status==='result_error')setOpen(false);
        if(running(result)){
          setPostError('');setOpen(false);
          timer=window.setTimeout(poll,1800);
        }
      } catch(e){if(live)setStatusError((e as Error).message);}
    }
    void poll();
    return ()=>{live=false;window.clearTimeout(timer);};
  },[id,refresh]);
  useEffect(()=>{
    const box=nav.current, active=box?.querySelector('[aria-current]');
    if(!box || !active)return;
    const r=active.getBoundingClientRect(), b=box.getBoundingClientRect();
    if(r.right>b.right || r.left<b.left)box.scrollLeft+=r.left-b.left-10;
    if(r.bottom>b.bottom || r.top<b.top)box.scrollTop+=r.top-b.top-10;
  },[i,doc?.version]);
  if(!doc || !p) return <div className="ad-import" role="status">{statusError ?
    <>{statusError}<button type="button" onClick={checkStatus}>重新读取交付</button></>:'读取分镜和交付文件…'}</div>;
  const clip='/demo'+endpoint+'/clip/'+(i+1)+'?version='+doc.version;
  const lines=doc.lines.filter(l=>l.end>p.start && l.start<p.end);
  const shots=doc.shots.slice(p.first-1,p.last);
  const next=doc.parts[i+1];
  const seek=(t:number)=>{if(video.current){video.current.currentTime=Math.max(0,t-p.start);void video.current.play().catch(()=>setError('请点击播放器播放'));}};
  const edit=async(action:Action)=>{
    if(busy)return;
    if(dirty && action.action!=='text'){setError('请先保存或撤销提示词草稿');return;}
    if(['merge','boundary','split','settings','line','restore','unlock'].includes(String(action.action)) &&
      !window.confirm('将保留当前版本并更新相关片段。确认继续？'))return;
    setBusy(true);setError('');setNotice('');
    try {
      const d=await api<Doc>(endpoint,{...action,index:i,version:doc.version});
      select(d,Math.min(i,d.parts.length-1));setNotice('已保存为版本 '+d.version);
      try {sessionStorage.removeItem(cache);} catch {}
    } catch(e){setError((e as Error).message);}finally{setBusy(false);}
  };
  const copy=async()=>{try{await navigator.clipboard.writeText(text);setNotice('已复制本段提示词');}catch{setError('复制失败，请手动选择正文');}};
  const failed=doc.parts.some(x=>x.errors.length);
  const archive='/demo'+endpoint+'/archive?version='+doc.version;
  const gaps=doc.coverage.filter(b=>b.reason && doc.mode!=='local');
  const generatedCount=doc.parts.reduce((n,part)=>n+(part.timeline?.length||part.last-part.first+1),0);
  const hasDirector=doc.parts.some(part=>part.writing?.mode==='director');
  const refined=doc.parts.reduce((n,part)=>n+(part.writing?.mode==='director'?new Set(part.writing.geminiIds).size:0),0);
  const legacy=doc.stages.some(s=>s.phase.startsWith('导演精修-')) ?
    doc.parts.reduce((n,part)=>n+(part.writing?.mode==='director'?0:
      part.writing?.shots?.filter(s=>s.description && part.text.includes(s.description)).length||0),0) : 0;
  const unlocked=doc.parts.some(s=>!s.locked);
  const resume=job?.status==='failed' && job.id && job.version===doc.version;
  const unknownVoices=doc.lines.filter(line=>line.speaker==='待辨认').length;
  const count=doc.parts.filter(x=>x.risks.length || x.errors.length).length;
  return <div className="delivery ad-work">
    <div className="dl-row dl-head">
      <div className="dl-grow"><strong>{doc.parts.length} 段 · {doc.shots.length} 镜</strong>
        <span className="dl-meta">{doc.mode==='local'?'本机检测':doc.coverage.length+' 批音画'} · {count?count+' 段待核':'已校验'} · {doc.media.count} 帧</span></div>
      <input hidden ref={progress} type="file" accept=".json" aria-label="选择自动交付进度" onChange={async e=>{
        const file=e.target.files?.[0]; e.target.value='';
        if(!file)return;
        try {
          if(file.size>32*1024*1024)throw Error('进度文件过大');
          const saved=JSON.parse(await file.text());
          if(saved.format!=='automatic-delivery-v1' || saved.project!==id || !Number.isSafeInteger(saved.version)) {
            throw Error('请使用当前项目交付包内的 segments.json');
          }
          await edit({action:'restore',restoreVersion:saved.version});
        } catch(e){setError((e as Error).message);}
      }}/>
      <button type="button" className="ad-director-toggle" aria-expanded={open} disabled={waiting||!!dirty||review||!unlocked}
        onClick={()=>{setOpen(!open);setPostError('');}}
        title={dirty?'请先保存或撤销草稿':unlocked?'基于已有分镜生成新版本':'所有段落已锁定，请先解除锁定'}>
        <Clapperboard/>{open?'收起设置':'精修导演稿'}</button>
      <details className="ad-history"><summary>版本与进度 · V{doc.version}</summary>
      <div className="dl-row">
      <button type="button" disabled={busy} onClick={()=>progress.current?.click()} title="恢复本项目交付包对应的已保存版本">导入进度</button>
      <label>版本<select aria-label="历史版本" value={version} onChange={e=>setVersion(Number(e.target.value))}>
        {Array.from({length:doc.version},(_,j)=><option key={j} value={doc.version-j}>V{doc.version-j}</option>)}
      </select></label>
      <button type="button" disabled={version===doc.version || busy} onClick={()=>void edit({action:'restore',restoreVersion:version})}>恢复</button>
      </div></details>
      {!failed && !dirty ? <a className="ad-download ad-accent" href={archive} download><FileArchive/>下载整包 ZIP</a> :
        <span className="dl-warn">请先保存草稿并修复校验问题</span>}
    </div>
    {open && <RewritePanel doc={doc} index={i} models={models} disabled={waiting || !!dirty || review}
      restarting={!!resume} onCancel={()=>setOpen(false)} onStart={body=>void submitDirector(body)}/>}
    {statusError?<div className="ad-gaps dl-row" role="alert">状态读取失败，已暂停提交。{statusError}
      <button type="button" onClick={checkStatus}>重新查询状态</button></div>:
    (submitting || !job || running(job))?<div className="ad-job dl-row" role="status">
      <Loader2 className="spin"/><span className="dl-grow">{submitting?'正在提交导演稿…':job?.progressMessage || (job?'等待导演精修…':'正在核对任务状态…')}</span>
      {job && <><progress aria-label="导演稿生成进度" max={100} value={job.progressPercent||0}/><span>{job.progressPercent||0}%</span></>}
    </div>: (review || job.status==='failed') && <div className="ad-gaps dl-row" role="alert">
      <span className="dl-grow">{review?'上次精修结果待核实，已暂停新请求。':'上次精修未完成。'}{job.error||job.progressMessage}</span>
      {resume && <button type="button" disabled={busy||!!dirty||open} onClick={()=>{
        if(window.confirm('使用上次的模型、改编要求和参考图继续精修。未完成的批次会调用模型并计费，确认继续？'))void submitDirector({resume:job.id});
      }}>继续上次任务</button>}
      {review && <button type="button" onClick={checkStatus}>重新查询状态</button>}
    </div>}
    {postError && <div className="ad-gaps" role="alert">{postError}</div>}
    {doc.stages.some(s=>s.status.includes('待核实')) && <div className="ad-gaps" role="status">
      {doc.stages.find(s=>s.status.includes('待核实'))?.phase}请求待核实，已暂停模型调用。以下保留已完成的音画记录和本地草稿。
    </div>}
    {gaps.length>0 && <details className="ad-gaps"><summary>有 {gaps.length} 批缺少模型画面分析，已保留本机切点和原声</summary>
      {gaps.map(b=><p key={b.start}>{stamp(b.start)} – {stamp(b.end)}　{b.reason}</p>)}</details>}
    {(doc.summary || hasDirector || legacy>0) && <details className="ad-summary">
      <summary>{doc.summary?'全片剧情梗概':'精修记录'}
        {hasDirector && <span>AI 已精修 {refined} / {generatedCount} 镜</span>}
        {legacy>0 && <span>旧版精修 {legacy} 镜</span>}
        {unknownVoices>0 && <span>{unknownVoices} 条说话人待辨认</span>}
      </summary>
      <p>{doc.summary||'统计已写入当前版本的模型精修镜头。'}</p>
    </details>}
    <div className="ad-timeline" aria-label="全片剧情时间轴">
      <span>00:00</span>
      <div>{doc.parts.map((s,n)=><button type="button" key={n} style={{flexGrow:s.end-s.start}}
        aria-label={'第'+(n+1)+'段 '+s.title} title={stamp(s.start)+' '+s.title} aria-pressed={n===i} disabled={busy}
        onClick={()=>{if(!dirty || window.confirm('提示词尚未保存，确定切换片段？'))select(doc,n);}}/>)}</div>
      <span>{stamp(doc.media.duration).slice(0,5)}</span>
    </div>
    <div className="dl-grid">
      <nav ref={nav} aria-label="剧情段">
        <strong>剧情目录 · {doc.parts.length}</strong>
        {doc.parts.map((s,n)=><button type="button" key={n} aria-current={n===i?'true':undefined} disabled={busy}
          onClick={()=>{if(!dirty || window.confirm('提示词尚未保存，确定切换片段？'))select(doc,n);}}>
          <span className="dl-number">{num(n+1)}</span>
          <span className="dl-item"><b>{s.title}</b><small>S{num(s.first)}{s.last!==s.first?'–'+num(s.last):''} · {sec(s.end-s.start)}</small></span>
          {s.errors.length || s.risks.length?<AlertCircle aria-label="待复核"/>:<Check/>}
        </button>)}
      </nav>
      <div className="dl-source">
        <b>第 {num(i+1)} 段 · {p.title}</b>
        <video key={clip} ref={video} src={clip} controls playsInline preload="metadata" aria-label="已生成的原速片段"
          onError={()=>setError('原速片段无法载入，请检查原片和登录状态')}/>
        <small>{stamp(p.start)} – {stamp(p.end)} · {p.check.frames} 帧</small>
        <a className="ad-download" href={clip+'&download=1'} download><Download/>下载 {filename(i)}.mp4</a>
      </div>
      <div className="dl-editor">
        <div className="dl-row"><strong className="dl-grow">第 {num(i+1)} 段 · 目标 {sec(p.target)}</strong>
          <small>{p.method} · {p.locked?'文案已锁定':dirty?'未保存':'已保存'}</small>
        </div>
        <p className="ad-reason">{p.reason}</p>
        <div className="ad-tabs">{['提示词',...(p.writing?.mode==='director'?['精修对照']:[]),'逐句对白','人物','镜头与切点','时长与素材'].map(name=>
          <button type="button" key={name} aria-pressed={tab===name} onClick={()=>{setTab(name);setNotice('');setError('');}}>{name}</button>)}
          {tab==='提示词' && <button type="button" className="ad-read" aria-haspopup="dialog" aria-label="放大阅读" title="放大阅读"
            onClick={()=>{setNotice('');reader.current?.showModal();}}><Maximize2/><span>放大阅读</span></button>}
        </div>
        <dialog className="ad-reader" ref={reader} aria-label="导演稿全文">
          <div className="dl-row">
            <strong className="dl-grow">第 {num(i+1)} 段 · {p.title}</strong>
            <span role="status">{notice==='已复制本段提示词'?notice:error.startsWith('复制失败')?error:''}</span>
            <button type="button" onClick={()=>void copy()}><Copy/>复制全文</button>
            <button type="button" onClick={()=>reader.current?.close()}><X/>关闭</button>
          </div>
          <pre tabIndex={0}>{text}</pre>
        </dialog>
        <fieldset key={i+'-'+doc.version+'-'+tab} className="ad-content" disabled={busy}>
          {tab==='提示词' && <textarea aria-label="本段导演稿" spellCheck={false} value={text} disabled={busy}
            onChange={e=>{const value=e.target.value;setText(value);setNotice('');try{sessionStorage.setItem(cache,value);}catch{setError('草稿暂存失败，请及时保存');}}}/>}
          {tab==='精修对照' && <>
            <p>{p.directorGuide?'精修底稿保留原文。下方只列出已采用的模型补写。':'下方按镜号列出模型编排的调度、节拍与声音。'}点击镜号定位原片。</p>
            {p.writing?.shots?.map(row=>{
              const origin=shots.find(s=>s.id===row.id.replace(/[a-z]$/,''));
              return <div className="ad-line" key={row.id}>
                <button type="button" disabled={!origin} onClick={()=>origin && seek(origin.start)}>S{row.id}　{origin && stamp(origin.start)}</button>
                {row.description && <p>{row.description}</p>}
                {row.beats?.map(beat=><p key={beat.start}><small>{sec(beat.start)}–{sec(beat.end)}</small>　{beat.action}</p>)}
                {row.sound && <p>声音　{row.sound}</p>}
              </div>;
            })}
            {p.directorGuide && <details><summary>查看本段精修底稿</summary>
              <p style={{whiteSpace:'pre-wrap'}}>{p.directorGuide.text}</p>
            </details>}
          </>}
          {tab==='人物' && <>
            {!doc.characters?.length && <p>未提取到人物资料，请结合原片核对。</p>}
            {doc.characters?.map(r=>{
              const hits=doc.shots.filter(s=>s.characters?.includes(r.id));
              const current=shots.filter(s=>s.characters?.includes(r.id));
              return <div className="ad-line" key={r.id}><strong>{r.name} · 本段 {current.length} 镜 / 全片 {hits.length} 镜</strong>
                {r.aliases?.length ? <small>同一主体　{r.aliases.join('、')}</small> : null}
                <p>{r.appearance}</p>
                {r.identityEvidence && <details><summary>查看人物识别依据</summary><p>{r.identityEvidence}</p></details>}
                <div className="dl-row">{current.map(s=><button type="button" key={s.id} onClick={()=>seek(s.start)}>S{s.id}</button>)}</div>
              </div>;
            })}
          </>}
          {tab==='逐句对白' && <>
            {!lines.length && <p>本段没有已提取的对白，请核对下方原声状态。</p>}
            {lines.map(l=><form key={l.id} className="ad-line" onSubmit={e=>{
              e.preventDefault(); const f=new FormData(e.currentTarget);
              const approved=f.get('text')===l.text || window.confirm('确定保留原声对照并批准这条改编台词？');
              if(approved)void edit({action:'line',id:l.id,...Object.fromEntries(f),approve:approved});
            }}>
              <div className="dl-row"><button type="button" onClick={()=>seek(l.start)}>{stamp(l.start)} – {stamp(l.end)}</button>
                <small>{l.source} · {l.review?'待核':'已核'} · {l.shotIds.map(s=>'S'+s).join(' / ')}</small></div>
              <input aria-label={l.id+' 台词'} name="text" defaultValue={l.text} required/>
              <div className="dl-row"><input name="speaker" aria-label={l.id+' 说话人'} defaultValue={l.speaker} required/>
                <select name="kind" defaultValue={l.kind==='旁白'?'旁白':'对白'} aria-label="对白类型"><option>对白</option><option>旁白</option></select>
                <button disabled={busy || p.locked} type="submit">核对并保存</button></div>
              {l.original!==l.text && <small>原声文案　{l.original}</small>}
            </form>)}
            <p>画面文字（独立于对白）</p>
            {doc.screenText.filter(t=>t.start>=p.start && t.start<p.end).map((t,j)=><p key={j}>{stamp(t.start)} {t.text}</p>)}
          </>}
          {tab==='镜头与切点' && <>
            <div className="ad-line"><p>上段衔接　{p.previous || doc.shots[p.first-2]?.stateOut || (i?'待核':'全片开始')}</p>
              <p>下段衔接　{p.next || doc.shots[p.last]?.stateIn || (next?'待核':'全片结束')}</p>
              <label>在此镜后切分<select value={point} onChange={e=>setPoint(Number(e.target.value))}>
                {doc.shots.slice(p.first-1,next?.last ?? p.last).map((s,j)=><option key={s.id} value={p.first+j}>S{s.id} · {stamp(s.end)}</option>)}
              </select></label>
              <div className="dl-row">
                <button type="button" disabled={busy||p.locked||point>=p.last} onClick={()=>void edit({action:'split',last:point})}>拆为两段</button>
                <button type="button" disabled={busy||p.locked||!next||point===p.last||point>=next.last} onClick={()=>void edit({action:'boundary',last:point})}>移动切点</button>
                <button type="button" disabled={busy||p.locked||!next} onClick={()=>void edit({action:'merge'})}>合并下一段</button>
              </div>
            </div>
            {shots.map(s=><button type="button" className="ad-shot" key={s.id} onClick={()=>seek(s.start)}>
              <img src={'/demo/projects/'+id+'/original/'+s.id} alt="" loading="lazy"/>
              <span>S{s.id} · {s.title}<small>{stamp(s.start)} – {stamp(s.end)}　{s.evidence}</small>{s.action}<small>{s.audio}</small></span>
            </button>)}
          </>}
          {tab==='时长与素材' && <form className="ad-line" onSubmit={e=>{e.preventDefault();void edit({action:'settings',...Object.fromEntries(new FormData(e.currentTarget))});}}>
            {doc.director && <details><summary>上次精修设置 · {doc.director.images?.length?doc.director.images.length+' 张参考图':'未附参考图'}</summary>
              {doc.director.brief && <p>{doc.director.brief}</p>}
              {doc.director.bindings && <p>{doc.director.bindings}</p>}
              {doc.director.images?.map(image=><p key={image.tag}>{image.tag}　{image.description}</p>)}
            </details>}
            <label>生成秒数<input type="number" name="target" min="0.034" max={doc.settings.limit} step="any" defaultValue={p.target} required/></label>
            <small>上限 {doc.settings.limit} 秒。重排只影响生成时间，不改变原速片段。</small>
            <label>替换商品<input name="product" defaultValue={p.product} placeholder="留空保留原片"/></label>
            <label>本段素材标签<textarea name="bindings" defaultValue={p.manualBindings??p.bindings} placeholder="每行填写一个已绑定的 @ 标签及用途"/></label>
            <small>此处只保存文字。需要让模型读取图片时，请在「精修导演稿」中选择参考图。</small>
            <button disabled={busy||p.locked} type="submit"><Scissors/>按动作与对白重排</button>
          </form>}
        </fieldset>
        {p.errors.length>0 && <div className="dl-warn" role="alert"><AlertCircle/>{p.errors.join(' · ')}</div>}
        {p.risks.length>0 && <details className="ad-notes" key={i}><summary>需核对 {p.risks.length} 项 · {p.risks[0]}</summary>
          {p.risks.map((risk,n)=><p key={n}>{risk}</p>)}</details>}
        {error && <p role="alert">{error}</p>}
        <div className="dl-row">
          {p.locked && <button type="button" disabled={busy} onClick={()=>void edit({action:'unlock'})}>解除锁定</button>}
          {tab==='提示词' && <>
            <button type="button" disabled={busy||!dirty} onClick={()=>{setText(p.text);sessionStorage.removeItem(cache);}}>撤销</button>
            <button type="button" disabled={busy||!dirty} onClick={()=>void edit({action:'text',text})}><Save/>保存并锁定</button>
            <button type="button" onClick={()=>void copy()}><Copy/>复制全文</button>
            <button type="button" className="dl-primary" disabled={dirty||!!p.errors.length} onClick={()=>saveText(p.text,filename(i)+'.txt')}><Download/>导出 TXT</button>
          </>}
          <span role="status">{saving?<><Loader2 className="spin"/> 正在校验修订…</>:notice}</span>
        </div>
      </div>
    </div>
    <details className="dl-settings"><summary>分析记录 · {doc.media.vfr?'可变帧率':'固定帧率'} · {doc.coverage.length} 批</summary>
      {doc.coverage.map((b,n)=><p key={n}>{stamp(b.start)} – {stamp(b.end)}　{b.source} · {b.shots} 镜 · {b.speech} · {b.lines} 句　{b.reason}</p>)}
      {doc.stages.map((s,n)=><small key={n+'-'+s.phase}>{s.phase} · {s.status}　</small>)}
    </details>
  </div>;
}
