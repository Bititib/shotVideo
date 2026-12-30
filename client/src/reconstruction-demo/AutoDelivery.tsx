import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Repeat1, Info, Download, FileArchive, Loader2, Save, Scissors, AlertCircle, Copy, ImagePlus, Clapperboard, Maximize2, Play, X } from 'lucide-react';
import { MOBILE_IMAGE_ACCEPT, normalizeImageFile } from '../utils/imageNormalization';
import { scriptWithShotEdits } from '../../../shared/segmentScript.mjs';
import './automatic.css';

type Model = { id:string; name:string; real?:boolean; rate?:number; billingType?:string; previewProjectId?:string; previewSourceId?:string };
type Reference = {tag:string;description:string;dataUrl:string};
type Director = {brief:string;bindings:string;images:Reference[];
  replacements?:Array<{kind:'person'|'product';from:string;to:string;tag:string;sourceRoleId?:string}>};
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

function directorFields(d:Director,auditAfter:boolean,quality=false,adaptDialogue=false):Record<string,string> {
  if(!d.brief && !d.bindings && !d.images.length && !auditAfter && !quality)return {};
  const value=JSON.stringify({...d,...directorOptions(auditAfter,quality,adaptDialogue)});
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

function DirectorInputs({value,onChange,loading,onLoading,disabled,hideBrief=false,imageLimit=maxImages}:{
  hideBrief?:boolean;imageLimit?:number;
  value:Director;onChange:(v:Director)=>void;loading:boolean;onLoading:(v:boolean)=>void;disabled:boolean;
}) {
  const fileInput=useRef<HTMLInputElement>(null);
  const [error,setError]=useState('');
  const {images}=value;
  const problem=referenceProblem(images);
  const update=(i:number,patch:Partial<Reference>)=>onChange({...value,images:images.map((item,n)=>n===i?{...item,...patch}:item)});
  async function add(files:File[]) {
    if(!files.length || disabled || loading)return;
    if(files.length+images.length>imageLimit){setError('最多添加 8 张参考图，还可以选择 '+(imageLimit-images.length)+' 张');return;}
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
  return <fieldset className="ad-direction vc-brief" disabled={disabled || loading}>
    <div className="vc-brief-main">
      {!hideBrief&&<label><span>改编要求 <small>选填</small></span>
        <textarea aria-label="改编要求" rows={2} maxLength={12000} value={value.brief}
          onChange={e=>onChange({...value,brief:e.target.value})} placeholder="例如，保留原声对白，把场景换成咖啡馆，主角始终穿红外套。"/>
      </label>}
      <input ref={fileInput} type="file" aria-label="选择参考图" accept={MOBILE_IMAGE_ACCEPT} hidden multiple
        onChange={e=>{void add(Array.from(e.target.files||[]));e.target.value='';}}/>
      <button className="vc-add-image" aria-label="添加参考图" type="button" disabled={images.length>=imageLimit}
        onClick={()=>fileInput.current?.click()}>
        <span>{loading?<Loader2 size={19} className="spin"/>:<ImagePlus size={19}/>}添加参考图</span>
        <small role="status">{loading?'正在处理图片…':images.length?images.length+' / '+imageLimit+' 张':'人物、场景或产品 · 最多 '+imageLimit+' 张'}</small>
      </button>
    </div>
    {!!images.length && <div className="vc-reference-list">
      {images.map(({tag,description,dataUrl},i)=><div key={i} className="vc-reference">
        <img src={dataUrl} alt={'参考图 '+(i+1)}/>
        <label>图片标签<input aria-label={'参考图 '+(i+1)+' 标签'} maxLength={32} value={tag} placeholder="@图1"
          onChange={e=>update(i,{tag:e.target.value})}/></label>
        <label>这张图用来参考什么？<input aria-label={'参考图 '+(i+1)+' 用途'} aria-required="true"
          maxLength={1000} value={description} placeholder="例如，主角的发型和外套" onChange={e=>update(i,{description:e.target.value})}/></label>
        <button type="button" aria-label={'移除参考图 '+(i+1)} onClick={()=>{setError('');onChange({...value,images:images.filter((_,n)=>n!==i)});}}><X size={16}/></button>
      </div>)}
      <small>标签已自动填写，可在改编要求中引用。图片会在本机压缩，确认后发送给模型。</small>
    </div>}
    {(error||problem) && <span role="alert">{error||problem}</span>}
    <details className="vc-manual-tags">
      <summary>手动补充素材标签 <small>{value.bindings.trim()?'已填写':'选填'}</small></summary>
      <label>素材绑定说明
        <textarea rows={2} maxLength={12000} value={value.bindings}
          onChange={e=>onChange({...value,bindings:e.target.value})} placeholder="例如，@主角 始终穿红外套，@产品 只在结尾出现。"/>
      </label>
      <small>可以只写标签和说明。没有对应图片时，模型会按文字理解。</small>
    </details>
  </fieldset>;
}

const auditBilling='每批审校调用 1 次模型，发现问题时再复核 1 次，按次计费。';
function directorOptions(audit:boolean,quality:boolean,dialogue:boolean) {
  if(quality)return {quality:true,strategy:'compose',auditAfter:true,...(dialogue?{adaptDialogue:true}:{})};
  return audit?{auditAfter:true}:{};
}

export function QualitySettings({enabled,disabled,canAdapt=true,adaptDialogue,onChange,onDialogue}:{
  enabled:boolean;disabled:boolean;canAdapt?:boolean;adaptDialogue:boolean;
  onChange:(value:boolean)=>void;onDialogue:(value:boolean)=>void;
}){
  const note=React.useId();
  return <div className="ad-auto-audit vc-check-script ad-quality">
    <label>导演稿模式
      <select disabled={disabled} value={enabled?'quality':'standard'} aria-describedby={note}
        onChange={e=>onChange(e.target.value==='quality')}>
        <option value="quality">高质量导演稿</option>
        <option value="standard">常规导演稿</option>
      </select>
    </label>
    <small id={note}>{enabled?
      '全片统筹剧情和道具，锁定原片已确认的事实，检查动作时长并自动二审。已完成的批次自动保存。可安全恢复时继续，受理不明的请求不重发。补写、场记合稿与审校按批计费。':
      '按分段编写，可单独开启生成后审校。'}</small>
    {enabled && (canAdapt?<><label>允许改编对白
      <input type="checkbox" role="switch" checked={adaptDialogue} disabled={disabled}
        onChange={e=>onDialogue(e.target.checked)}/>
    </label><small>{adaptDialogue?'按改编要求只改必要的原声台词，保留原片版。改写另计模型费用。':'默认保留原声台词。'}</small></>:
      <small>仅在首次全片精修、原声台词未经手动确认且各段可写入时允许改编对白。</small>)}
  </div>;
}
function AuditSwitch({enabled,disabled,onChange}:{enabled:boolean;disabled:boolean;onChange:(value:boolean)=>void}){
  const note=React.useId();
  return <div className="ad-auto-audit vc-check-script">
    <label>生成后自动审校
      <input type="checkbox" role="switch" checked={enabled} aria-describedby={note} disabled={disabled} onChange={e=>onChange(e.target.checked)}/>
    </label>
    <small id={note}>检查人物、动作、道具、运镜和改编要求，只修改有问题的镜头。{auditBilling}</small>
  </div>;
}

export { DirectorInputs, AuditSwitch, emptyDirector, referenceProblem, referenceJpeg, directorFields, cost };
export type { Model, Director };

type Line = {id:string;start:number;end:number;text:string;original:string;kind:string;speaker:string;source:string;review:boolean;shotIds:string[];approved?:boolean};
type Shot = {id:string;title:string;manualPrompt?:string;videoPrompt?:string;framePrompt?:string;characters:string[];action?:string;audio?:string;start:number;end:number;evidence:string;stateIn:string;stateOut:string;
  scene?:string;shotSize?:string;angle?:string;camera?:string;composition?:string;lighting?:string};
const sources={compose:'模型完整重写',supplement:'模型补写',original:'原稿',local:'本地补写',pending:'未完成'} as const;
type Origin=keyof typeof sources;
type Cue={id:string;sourceId?:string;start?:number;end?:number};
type AuthoredCue=Cue & {origin:Origin};
type AuditIssue={id:string;category:string;reason:string};
type DirectorReview={
  baseVersion:number;checkedIds:string[];unreviewedIds:string[];handoffCheckedIds?:string[];
  changes:(AuditIssue & {before:string;after:string})[];flags:AuditIssue[];
};
type Part = {title:string;first:number;last:number;start:number;end:number;firstFrame:number;endFrame:number;target:number;
  directorReview?:DirectorReview;sourceOnly?:boolean;durationProblem?:string;
  method:string;reason:string;timeline?:Cue[];previous?:string;next?:string;errors:string[];risks:string[];text:string;bindings?:string;manualBindings?:string;
  writing?:{mode?:string;shots?:{id:string;description:string;sound?:string;beats?:{start:number;end:number;action:string}[]}[];
    geminiIds?:string[];localIds?:string[];recoveredIds?:string[];origins?:Record<string,Origin>;
    comparisonText?:string;rewrittenIds?:string[];editedIds?:string[]};
  directorGuide?:{text:string};product?:string;locked?:boolean;check:{frames:number};conflict?:string};
type Doc = { characters:{id:string;name:string;appearance:string;kind?:string;aliases?:string[];identityEvidence?:string}[];version:number;mode:string;parts:Part[];lines:Line[];shots:Shot[];settings:{limit:number};media:{duration:number;vfr:boolean;count:number;width?:number;height?:number;rotation?:number};
  workflow?:'analysis'|'adapt'|'replicate';
  director?:{brief:string;bindings:string;images:Omit<Reference,'dataUrl'>[];quality?:boolean;adaptDialogue?:boolean};directorGuide?:unknown;
  directorPlan?:{continuity?:string;scenes?:string[];fallback?:boolean;dialogueChanges?:number;unresolved?:string[];synchronizedIds?:string[]};
  coverage:{start:number;end:number;source:string;reason:string;speech:string;shots:number;lines:number}[];
  summary?:string;screenText:{start:number;text:string}[];stages:{phase:string;status:string}[] };
type Action = Record<string,unknown>;
const sec=(v:number)=>Number(v.toFixed(3))+'s';
const num=(i:number)=>String(i).padStart(2,'0');
const stamp=(v:number)=>num(Math.floor(v/60))+':'+(v%60).toFixed(3).padStart(6,'0');
const filename=(i:number)=>'Part'+num(i+1);
const hasWriting=(p:Part)=>!!(p.directorGuide || p.writing?.mode==='director' || p.writing?.origins || p.writing?.geminiIds || p.writing?.localIds);
const isModel=(cue:AuthoredCue)=>cue.origin==='compose' || cue.origin==='supplement';

const reportTabs=(d:Doc)=>['分镜速览','逐句对白','人物','镜头与切点'].filter(name=>
  d.mode!=='local' || (name==='人物'?d.characters?.some(r=>!r.kind||r.kind==='person'):name==='逐句对白'?d.lines.length||d.screenText.length:true));
const isReport=(doc:Doc,part:Part)=>doc.workflow==='analysis'||!!part.sourceOnly;
const editorText=(doc:Doc,part:Part):string=>isReport(doc,part) ? part.text :
  scriptWithShotEdits(part, doc.shots.slice(part.first-1, part.last));

const shortTime=(value:number)=>stamp(value).replace(/\.000$/,'').replace(/(\.\d*?[1-9])0+$/,'$1');
const isPlaceholder=(shot:Shot)=>/^按原片 .+ 秒的构图与动作复现，具体动作待核。$/.test(shot.action||'');
const imageUrl=(project:string,shot:Shot)=>'/demo/projects/'+encodeURIComponent(project)+'/original/'+encodeURIComponent(shot.id);
type Drafts=Record<string,string>;
const titleOf=(s:Shot)=>s.title==='镜头 S'+s.id?'':s.title;
const shotKey=(project:string,version:number)=>'shot-prompts:'+project+':'+version;
function readDrafts(project:string,doc:Doc):Drafts {
  try {
    const saved=JSON.parse(sessionStorage.getItem(shotKey(project,doc.version))||'{}');
    return Object.fromEntries(doc.shots.filter(s=>typeof saved[s.id]==='string').map(s=>[s.id,saved[s.id]]));
  }catch{return {};}
}

// Keep source evidence, the latest authored text and user changes separate.
function promptFor(s:Shot,part:Part,doc:Doc,cues:AuthoredCue[],saved:Map<string,string>){
  const related=cues.filter(cue=>sourceShotId(cue.id,cue)===s.id);
  if(!isReport(doc,part)){
    const passages=related.map(cue=>{
      const row=part.writing?.shots?.find(x=>x.id===cue.id);
      const value=saved.get(cue.id)||[row?.description,...(row?.beats||[]).map(b=>b.action),row?.sound].filter(Boolean).join('\n');
      return value && (related.length>1?'S'+cue.id+'\n':'')+value;
    }).filter(Boolean);
    if(passages.length)return {label:'本镜导演稿',value:passages.join('\n\n')};
  }
  if(s.videoPrompt?.trim())return {label:'视频提示词',value:s.videoPrompt.trim()};
  if(s.framePrompt?.trim())return {label:'首帧提示词',value:s.framePrompt.trim()};
  const framing=[s.scene,s.shotSize,s.angle,s.camera!=='auto' && s.camera,s.composition,s.lighting].filter(Boolean);
  const cast=doc.characters?.filter(c=>s.characters?.includes(c.id)).map(c=>c.name).join('、');
  const spoken=doc.lines.filter(l=>l.shotIds[0]===s.id).map(l=>(l.kind==='旁白'?'旁白':l.speaker)+' “'+l.text+'”');
  const value=[framing.join(' · '),cast && '主体　'+cast,!isPlaceholder(s) && s.action,...spoken,s.audio && '声音　'+s.audio]
    .filter(Boolean).join('\n');
  return {label:value?'原片分析记录':'未生成',value};
}

function ShotList({project,shots,active,choose,drafts,overview}:{
  project:string;shots:Shot[];active:number;choose:(index:number,play:boolean)=>void;drafts:Drafts;overview:boolean;
}){
  const strip=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const box=strip.current, item=box?.querySelector('[aria-current]');
    if(!box || !item)return;
    const reveal=()=>{
      const a=item.getBoundingClientRect(), b=box.getBoundingClientRect();
      if(a.top<b.top || a.bottom>b.bottom)box.scrollTop+=a.top-b.top-(b.height-a.height)/2;
      if(a.left<b.left || a.right>b.right)box.scrollLeft+=a.left-b.left-(b.width-a.width)/2;
    };
    reveal();
    if(typeof ResizeObserver==='undefined')return;
    const observer=new ResizeObserver(reveal);
    observer.observe(box);
    return ()=>observer.disconnect();
  },[active,shots[0]?.id]);
  return <aside className="rv-list" aria-label="分镜列表">
    <div className="rv-list-title"><strong>分镜列表</strong><small>{shots.length} 镜</small></div>
    <div ref={strip} className="rv-list-items">
      {shots.map((s,n)=><div className="rv-tile" key={s.id} aria-current={active===n?'true':undefined}>
        <button type="button" aria-label={'选择镜头 S'+s.id} aria-pressed={active===n} onClick={()=>choose(n,false)}>
          <img src={imageUrl(project,s)} alt="" loading="lazy"/>
          <span>
            <b>S{s.id}<small>{Number.isFinite(s.end)?sec(s.end-s.start):''}</small></b>
            {titleOf(s) && <span title={s.title}>{s.title}</span>}
            {Number.isFinite(s.start) && <small>{shortTime(s.start)} – {shortTime(s.end)}</small>}
            {drafts[s.id]!==undefined?<em>未保存</em>:s.manualPrompt?<em>已修改</em>:null}
          </span>
        </button>
        <button type="button" aria-pressed={active===n} aria-label={overview?'播放 S'+s.id+' 对应原片':'列表播放 S'+s.id}
          title="播放此镜" onClick={()=>choose(n,true)}><Play fill="currentColor"/></button>
      </div>)}
    </div>
  </aside>;
}

function ShotEvidence({s,shots,doc}:{s:Shot;shots:Shot[];doc:Doc}){
  const names=doc.characters?.filter(c=>s.characters?.includes(c.id)).map(c=>c.name).join('、');
  const detail=[['人物',names],['场景',s.scene],['景别',s.shotSize],['机位',s.angle],['运镜',s.camera==='auto'?'':s.camera],
    ['构图',s.composition],['光影',s.lighting],['动作',!isPlaceholder(s) && s.action],['声音',s.audio],['切点依据',s.evidence]]
    .filter(([,value])=>value);
  const visible=new Set(shots.map(item=>item.id));
  const lines=doc.lines.filter(l=>l.shotIds.find(id=>visible.has(id))===s.id);
  if(!detail.length && !lines.length)return null;
  return <details className="rv-evidence">
    <summary>查看原片分析依据</summary>
    <dl>{detail.map(([label,value])=><div key={String(label)}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {lines.map(l=><p key={l.id}><b>{l.kind==='旁白'?'旁白':l.speaker}</b>{l.shotIds[0]!==s.id && '（续）'}{l.text}</p>)}
  </details>;
}

// Count generated cues, including splits like 98a/98b, without attributing a whole segment to its model.
function authoredCues(part:Part,shots:Shot[]):AuthoredCue[]{
  const writing=part.writing;
  const model=new Set(writing?.geminiIds), local=new Set(writing?.localIds);
  const cues=part.timeline?.length?part.timeline:shots.slice(part.first-1,part.last).map(({id})=>({id}));
  return cues.map(cue=>{
    const origin=writing?.origins?.[cue.id] ??
      (model.has(cue.id)?(part.directorGuide?'supplement':'compose'):
        local.has(cue.id)?'local':part.directorGuide?'original':'pending');
    return {...cue,origin};
  });
}

function SourceCounts({cues,label,showZero=false}:{cues:AuthoredCue[];label:string;showZero?:boolean}){
  const counts={compose:0,supplement:0,original:0,local:0,pending:0};
  for(const cue of cues)counts[cue.origin]++;
  return <div className="ad-sources" role="group" aria-label={label}>
    <b>{label}</b>
    {(Object.keys(sources) as Origin[]).map(key=>showZero || counts[key]?
      <span key={key} data-origin={key}>{sources[key]} {counts[key]} 镜</span>:null)}
  </div>;
}

function auditCounts(cues:AuthoredCue[],review?:DirectorReview){
  const checked=new Set(review?.checkedIds);
  for(const id of review?.unreviewedIds||[])checked.delete(id);
  const missing=cues.filter(cue=>!checked.has(cue.id)).map(cue=>cue.id);
  const changes=new Set(review?.changes.map(change=>change.id));
  return {checked:cues.length-missing.length,missing,changed:changes.size,flags:review?.flags.length||0};
}

function AuditDiff({before,after}:{before:string;after:string}){
  // Preserve full text while highlighting the exact edit, including insertions and deletions.
  const left=Array.from(before), right=Array.from(after);
  const limit=Math.min(left.length,right.length);
  let prefix=0, suffix=0;
  while(prefix<limit && left[prefix]===right[prefix])prefix++;
  while(prefix+suffix<limit && left.at(-1-suffix)===right.at(-1-suffix))suffix++;
  function line(value:string[],Mark:'ins'|'del'){
    const end=value.length-suffix;
    return <>{value.slice(0,prefix).join('')}{end>prefix && <Mark>{value.slice(prefix,end).join('')}</Mark>}{value.slice(end).join('')}</>;
  }
  return <dl className="ad-diff">
    <dt>原文</dt><dd>{before?line(left,'del'):'（无）'}</dd>
    <dt>修改后</dt><dd>{after?line(right,'ins'):'（删除）'}</dd>
  </dl>;
}

function auditItems(audit:DirectorReview,flagsFirst:boolean){
  return flagsFirst?[...audit.flags,...audit.changes]:[...audit.changes,...audit.flags];
}
const sourceShotId=(id:string,cue?:Cue)=>cue?.sourceId || id.replace(/[a-z]$/,'');
function AuditComparison({part,cues,shots,seek,flagsFirst}:{
  part:Part;cues:AuthoredCue[];shots:Shot[];seek:(time:number)=>void;flagsFirst:boolean;
}){
  const audit=part.directorReview;
  if(!audit)return <p>本段尚未审校。可在「精修导演稿」中选择「二次审校」。</p>;
  const status=auditCounts(cues,audit);
  const saved=excerptMap(part.text);
  const items=auditItems(audit,flagsFirst);
  const ids=[...new Set(items.map(item=>item.id))];
  return <div className="ad-comparison ad-audit-results">
    <div className="ad-audit-counts">
      <b>{audit.baseVersion?'基于 V'+audit.baseVersion:'生成后审校'}</b>
      <span>已审 {status.checked} / {cues.length} 镜</span>
      <span>改动 {status.changed} 镜 · {audit.changes.length} 处</span>
      {!!status.flags && <span className="dl-warn">待复核 {status.flags} 项</span>}
    </div>
    {!!status.missing.length && <p className="ad-audit-warning">未审校　{status.missing.map(id=>'S'+id).join('、')}</p>}
    {!ids.length && status.checked>0 && <p>已审校的镜头没有改动。</p>}
    {ids.map(id=>{
      const cue=cues.find(t=>t.id===id);
      const source=id && shots.find(s=>s.id===sourceShotId(id,cue));
      const label=id?'S'+id:'整段';
      return <article key={id} aria-label={label+' 审校记录'}>
        <div className="dl-row">
          <strong>{label}</strong>
          {cue && <span data-origin={cue.origin}>{sources[cue.origin]}</span>}
          {source && <button type="button" onClick={()=>seek(source.start)} aria-label={'播放 '+label+' 对应原片'}>
            <Play/>原片 {stamp(source.start)}</button>}
        </div>
        {audit.flags.filter(flag=>flag.id===id).map((flag,n)=><p className="ad-audit-warning" key={n}>
          <b>待复核 · {flag.category}</b>{flag.reason}</p>)}
        {audit.changes.filter(change=>change.id===id).map((change,n)=><div key={n} className="ad-correction">
          <p><b>{change.category}</b>{change.reason}</p>
          <AuditDiff before={change.before} after={change.after}/>
        </div>)}
        {saved.has(id) && <details><summary>查看整镜正文</summary><p>{saved.get(id)}</p></details>}
      </article>;
    })}
  </div>;
}

// Local edits can exist only in the saved text. Match explicit time headings, never guess by position.
function excerptMap(text=''){
  const excerpts=new Map<string,string>();
  const blocks=text.split(/\n(?=\d+(?:\.\d+)?\s*[–—-]\s*\d+(?:\.\d+)?秒?\s*[｜|]\s*S\d+|【)/);
  for(const block of blocks){
    const match=block.match(/^\d+(?:\.\d+)?\s*[–—-]\s*\d+(?:\.\d+)?秒?\s*[｜|]\s*S(\d+[a-z]?)[｜|\s]*(.*)$/s);
    if(match)excerpts.set(match[1],match[2].trim());
  }
  return excerpts;
}

function CompareShots({part,cues,shots,seek}:{part:Part;cues:AuthoredCue[];shots:Shot[];seek:(time:number)=>void}){
  const [active,setActive]=useState('');
  const rows=new Map(part.writing?.shots?.map(row=>[row.id,row]));
  const guide=excerptMap(part.directorGuide?.text);
  const previous=excerptMap(part.writing?.comparisonText);
  const saved=excerptMap(part.text);
  return <div className="ad-comparison">
    {cues.map(cue=>{
      const row=rows.get(cue.id);
      const source=shots.find(s=>s.id===sourceShotId(cue.id,cue));
      const original=guide.get(cue.id);
      const prior=part.writing?.rewrittenIds?.includes(cue.id) && previous.get(cue.id);
      const audited=part.directorReview?.changes.some(change=>change.id===cue.id);
      const written=!(audited && saved.has(cue.id)) && cue.origin!=='original' && cue.origin!=='pending' && row;
      const excerpt=written?undefined:saved.get(cue.id)||original;
      return <article key={cue.id} aria-label={'S'+cue.id+' '+sources[cue.origin]} data-selected={active===cue.id}>
        <div className="dl-row">
          <strong>S{cue.id}</strong>
          <span data-origin={cue.origin}>{sources[cue.origin]}</span>
          {prior && <small>本次重写</small>}
          {audited?<small>审校已修改</small>:part.writing?.editedIds?.includes(cue.id) && <small>已校订</small>}
          {cue.start!=null && cue.end!=null && <small>目标 {sec(cue.start)}–{sec(cue.end)}</small>}
          <button type="button" disabled={!source} aria-label={'播放 S'+cue.id+' 对应原片'}
            onClick={()=>{if(source){setActive(cue.id);seek(source.start);}}}>
            <Play/>原片{source?' '+stamp(source.start):''}</button>
        </div>
        {prior && <details><summary>对照上一版</summary><p>{prior}</p></details>}
        {original && excerpt!==original && <details><summary>对照原稿</summary><p>{original}</p></details>}
        {excerpt && <p>{excerpt}</p>}
        {written && <>
          {written.description && <p>{written.description}</p>}
          {written.beats?.map(beat=><p key={beat.start}><small>{sec(beat.start)}–{sec(beat.end)}</small>　{beat.action}</p>)}
          {written.sound && <p className="ad-sound">声音　{written.sound}</p>}
        </>}
        {!written && !excerpt && <p>{cue.origin==='original'?'保留原稿，详见本段底稿。':
          cue.origin==='pending'?'尚无已采用的精修内容。':'请在本段导演稿中查看正文。'}</p>}
        {source?.action && <details><summary>原片动作记录</summary><p>{source.action}</p></details>}
      </article>;
    })}
    {part.directorGuide && <details><summary>查看本段精修底稿</summary><p>{part.directorGuide.text}</p></details>}
  </div>;
}
function saveText(text:string,name:string){
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob(['\uFEFF',text],{type:'text/plain;charset=utf-8'}));a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}

type DirectorJob = {
  status:'idle'|'queued'|'running'|'completed'|'needs_review'|'result_error'|'failed';
  strategy?:string;auditAfter?:boolean;quality?:boolean;initialRefusal?:boolean;
  id?:string;modelId?:string;version?:number;index?:number;progressMessage?:string;progressPercent?:number;error?:string;
};
function running(job?:DirectorJob){return job?.status==='queued' || job?.status==='running';}
function RewritePanel({doc,index,models,cues,restarting,disabled,onCancel,onStart}:{
  doc:Doc;index:number;models:Model[];cues:AuthoredCue[][];restarting:boolean;disabled:boolean;onCancel:()=>void;onStart:(payload:Action)=>void;
}) {
  const current=doc.parts[index];
  const available=doc.parts.filter(p=>!p.locked);
  const missing=cues.map((segment,i)=>doc.parts[i].locked?0:segment.filter(cue=>!isModel(cue)).length);
  const allMissing=missing.reduce((a,b)=>a+b,0);
  const channels=models.filter(m=>m.real && m.billingType!=='preview-only');
  const freshProject=doc.parts.every(p=>isReport(doc,p)&&!p.locked&&!hasWriting(p));
  const [all,setAll]=useState(!!current.locked||freshProject);
  const scope=all?available:[current];
  const hasReports=scope.some(p=>isReport(doc,p));
  const usesManual=scope.some(part=>doc.shots.slice(part.first-1,part.last).some(s=>s.manualPrompt));
  const firstDraft=scope.every(p=>isReport(doc,p));
  const [strategy,setStrategy]=useState(()=>firstDraft?'compose':doc.parts.some(hasWriting) && allMissing?'remaining':'auto');
  const [auditAfter,setAuditAfter]=useState(false);
  const [highQuality,setHighQuality]=useState(true);
  const [adaptDialogue,setAdaptDialogue]=useState(false);
  const showQuality=all&&freshProject&&strategy==='compose'&&channels.length>0;
  const quality=showQuality&&highQuality;
  const canAdapt=doc.parts.every(p=>p.sourceOnly&&!p.durationProblem)&&doc.lines.length>0&&!doc.lines.some(l=>l.approved);
  const dialogue=quality&&canAdapt&&adaptDialogue;
  const auditOnly=strategy==='audit';
  const [selection,setSelection]=useState('');
  const [consent,setConsent]=useState(false);
  const [loading,setLoading]=useState(false);
  const [director,setDirector]=useState<Director>({brief:doc.director?.brief||'',bindings:doc.director?.bindings||'',images:[]});
  const [requestKey]=useState(()=>crypto.randomUUID());
  const model=channels.find(m=>m.id===selection) || channels.find(m=>m.id==='gemini-auto') ||
    channels.find(m=>/gemini/i.test(m.id)) || channels[0];
  const shots=strategy==='remaining'?(all?allMissing:missing[index]):scope.reduce((sum,p)=>sum+(p.timeline?.length||p.last-p.first+1),0);
  const remainingAuditSize=cues.reduce((sum,segment,n)=>sum+((all||n===index)&&missing[n]?segment.length:0),0);
  const guided=scope.filter(p=>!!p.directorGuide).length;
  const allowed=model && consent && !disabled && !loading && shots>0 && !referenceProblem(director.images);
  const label=firstDraft?'生成导演稿':'重新生成导演稿';
  return <section className="ad-rewrite" aria-label={label}>
    <div className="ad-scope">
      <strong>{auditOnly?'二次审校':label}</strong>
      <p>{doc.mode==='local'?'仅根据本机切点、已有文字和本次参考图编写，不会重新识别原片画面。':'复用 V'+doc.version+' 的分镜、对白和人物。'}无需重传原片，完成后另存新版本。</p>
      {doc.parts.length>1 && <label>生成范围<select value={all?'all':'part'} disabled={disabled} onChange={e=>{
        const full=e.target.value==='all';
        if(full && available.some(p=>isReport(doc,p)) && available.some(p=>!isReport(doc,p))){
          setStrategy('remaining');
        }else if(!full && isReport(doc,current))setStrategy('compose');
        setAll(full);setConsent(false);setAdaptDialogue(false);
      }}>
        <option value="part" disabled={current.locked}>本段 · 第 {num(index+1)} 段{current.locked?'（已锁定）':''}</option>
        <option value="all">全片 · {available.length} 段可精修</option>
      </select></label>}
      <small>本次处理 {shots} 镜{all?'，跳过 '+(doc.parts.length-available.length)+' 个锁定段':''}</small>
      <label>精修模型<select value={model?.id||''} disabled={disabled||!channels.length} onChange={e=>{setSelection(e.target.value);setConsent(false);}}>
        {!channels.length && <option value="">{models.some(m=>m.billingType==='preview-only')?'本地预览仅支持手动编辑':'暂无可用模型'}</option>}
        {channels.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
      </select></label>
      {!firstDraft && <label>编写方式<select value={strategy} disabled={disabled} onChange={e=>{setStrategy(e.target.value);setAuditAfter(false);setConsent(false);}}>
        {!hasReports && <option value="audit">二次审校 · 仅精修问题镜头</option>}
        <option value="remaining">只重写剩余镜头</option>
        <option value="auto">沿用各段设置</option>
        <option value="compose">按完整分镜重写</option>
        {!hasReports && <option value="supplement">保留底稿，只补调度与声音</option>}
      </select></label>}
      {!firstDraft && !auditOnly && <small>可重写剩余镜头 · 本段 {missing[index]} 镜 · 全片 {allMissing} 镜</small>}
      {strategy==='remaining' && !shots && <p role="alert">{all?'全片':'本段'}没有可重写的剩余镜头。</p>}
      <p>{firstDraft?(dialogue?'根据原片分镜和改编要求编写导演稿，保留镜号。':'根据分镜和改编要求编写导演稿，保留镜号与对白。'):auditOnly?'逐镜检查人物、动作、道具、运镜和改编。只修改有问题的文字，保留原写作来源，疑点列为待复核。':
        strategy==='remaining'?'只按分镜重写原稿、本地补写和未完成的镜头，保留已有模型重写与补写。':
        strategy==='supplement'?'优先保留精修底稿，没有底稿时保留当前正文。':strategy==='auto' && guided?
        guided+' 段保留底稿，只补充调度与声音。其他段按分镜重写。':'保留镜号、时间轴和对白，重新编写镜内动作与声音。'}</p>
      {!!doc.director?.images?.length && <details><summary>上次的参考图标签 · {auditOnly?'沿用文字说明':'需重新选图'}</summary>
        {doc.director.images.map(image=><p key={image.tag}>{image.tag}　{image.description}</p>)}
      </details>}
    </div>
    <div className="ad-scope">
      <DirectorInputs value={director} onChange={value=>{setDirector(value);setConsent(false);}} disabled={disabled}
        loading={loading} onLoading={value=>{setLoading(value);if(value)setConsent(false);}}/>
      {showQuality&&<QualitySettings enabled={quality} disabled={disabled||!model||loading} canAdapt={canAdapt}
        adaptDialogue={dialogue} onDialogue={v=>{setAdaptDialogue(v);setConsent(false);}}
        onChange={v=>{setHighQuality(v);setAuditAfter(false);setAdaptDialogue(false);setConsent(false);}}/>}
      {!auditOnly && !quality && <AuditSwitch enabled={auditAfter} disabled={disabled||!model||loading} onChange={v=>{setAuditAfter(v);setConsent(false);}}/>}
      {auditAfter && strategy==='remaining' && remainingAuditSize>shots && <p>
        先重写 {shots} 镜，再审校涉及的整段，共 {remainingAuditSize} 镜。已有模型稿中的问题也可能被局部修正。
      </p>}
    </div>
    <div className="ad-charge">
      {restarting && <p role="alert">新建任务会再次调用已完成的批次。沿用原设置时，可取消并选择继续上次任务。</p>}
      {usesManual && <p>本次会发送所处理镜头的手改提示词，每镜最多取前 2,000 字作为改编要求。</p>}
      {auditOnly && doc.director?.quality && <p>沿用全片统筹与原片事实。缺稿镜头使用已有画面记录和音轨重排，单独标记来源。回执格式异常时可能额外调用模型校正并计费。</p>}
      {model && <p>{auditOnly?auditBilling:'每批精修分别计费。'}{cost(model)}
        {auditOnly && !director.images.length?'沿用项目改编要求、人物和场景绑定及参考图标签说明，不重发旧图。':'只发送本次选择的参考图。'}</p>}
      <div className="dl-row">
        <label className="dl-grow"><input type="checkbox" disabled={disabled||!model||loading} checked={consent} onChange={e=>setConsent(e.target.checked)}/>
          确认发送{auditOnly?'导演稿、':''}分镜、对白、改编要求{director.images.length?'及 '+director.images.length+' 张参考图':''}{quality?'并支付含全片统筹、'+(dialogue?'对白改编、':'')+'二次审校的费用':auditAfter?'并支付含二次审校的费用':'并计费'}</label>
        <button type="button" disabled={disabled} onClick={onCancel}>取消</button>
        <button type="button" className="dl-primary" disabled={!allowed} onClick={()=>{
          if(allowed)onStart({version:doc.version,...(all?{}:{index}),requestKey,analysisModel:model.id,
            director:{...director,...(strategy==='auto'?{}:{strategy}),...directorOptions(auditAfter&&!auditOnly,quality,dialogue)}});
        }}><Clapperboard/>{auditOnly?(all?'审校全片':'审校本段'):all?'生成全片导演稿':'生成本段导演稿'}</button>
      </div>
    </div>
  </section>;
}

function RevisionDiff({endpoint,version,part,value,api}:{endpoint:string;version:number;part:Part;value:string;api:<T>(path:string)=>Promise<T>}) {
  const modal=useRef<HTMLDialogElement>(null);
  const [old,setOld]=useState<string>();
  const [error,setError]=useState('');
  const open=async()=>{
    setError('');setOld(undefined);
    modal.current?.showModal();
    try {
      const previous=await api<Doc>(endpoint+'?version='+(version-1));
      const match=previous.parts.find(p=>p.first===part.first && p.last===part.last);
      if(!match)throw Error('上一版的分段范围不同，请在版本与进度中查看。');
      setOld(editorText(previous,match));
    } catch(e){setError((e as Error).message);}
  };
  const left=old?.split('\n')||[],right=value.split('\n');
  let start=0,end=0;
  while(start<left.length && left[start]===right[start])start++;
  while(end<Math.min(left.length,right.length)-start && left[left.length-1-end]===right[right.length-1-end])end++;
  const pivot=right.slice(0,start+1).reverse().find(line=>/[｜|]\s*S\d+/.test(line));
  function highlight(line:string,index:number){
    const a=left[start+index]||'',b=right[start+index]||'';
    if(a===b)return line;
    let from=0,tail=0;
    while(from<Math.min(a.length,b.length)&&a[from]===b[from])from++;
    while(tail<Math.min(a.length,b.length)-from&&a[a.length-1-tail]===b[b.length-1-tail])tail++;
    return <>{line.slice(0,from)}<mark>{line.slice(from,line.length-tail)}</mark>{line.slice(line.length-tail)}</>;
  }
  return <><button type="button" className="ss-compare" onClick={()=>void open()}>与 V{version-1} 对照</button>
    <dialog ref={modal} className="ss-dialog" aria-label="本段修改对照">
      <header><strong>本段修改对照</strong><button type="button" aria-label="关闭对照" onClick={()=>modal.current?.close()}><X/></button></header>
      {error || (old===undefined?'读取上一版…':old===value?'本段导演稿与上一版相同。':<>
        {pivot&&<p>{pivot.slice(0,80)}</p>}
        <div>{[left,right].map((lines,n)=>{
          const changed=lines.slice(start,lines.length-end);
          return <section key={n}><b>{n?'当前稿':'上一版'} · V{version-1+n}</b>
            {changed.length?changed.map((l,k)=><p key={k}>{highlight(l,k)}</p>):<p>此处无内容</p>}</section>;
        })}</div></>)}
    </dialog></>;
}

type SetupInfo={version:number;parts:number;allowDialogue:boolean;disabled:boolean;error:string;
  onBack:()=>void;onDirty:(changed:boolean)=>void;onStart:(body:Action)=>void};
export function AutoDelivery({id,api,models=[],onDirtyChange,onVersionChange,renderSetup,assetSummary,onReplicate,onAssets,onSource}:{
  onAssets?:()=>void;onSource?:()=>void;
  renderSetup?:(info:SetupInfo)=>React.ReactNode;assetSummary?:React.ReactNode;onReplicate?:()=>void;
  onDirtyChange?:(dirty:boolean)=>void;onVersionChange?:(version:number)=>void;id:string;api:<T>(endpoint:string,body?:object)=>Promise<T>;models?:Model[]}) {
  const endpoint='/projects/'+encodeURIComponent(id)+'/delivery';
  const [doc,setDoc]=useState<Doc|null>(null);
  const [i,setI]=useState(0);
  const [tab,setTab]=useState('提示词');
  const [flagsFirst,setFlagsFirst]=useState(false);
  const [saving,setBusy]=useState(false);
  const [open,setOpen]=useState(false);
  const [setup,setSetup]=useState(()=>new URLSearchParams(window.location.search).get('stage')==='assets');
  const [setupDirty,setSetupDirty]=useState(false);
  const replicateJob=useRef<string>();
  function showSetup(value:boolean){
    const url=new URL(window.location.href);
    if(value)url.searchParams.set('stage','assets');else url.searchParams.delete('stage');
    window.history.replaceState(window.history.state,'',url);
    setSetup(value);setOpen(false);setPostError('');
    if(value&&video.current&&!video.current.paused)video.current.pause();
  }
  const [job,setJob]=useState<DirectorJob>();
  const [submitting,setSubmitting]=useState(false);
  const [statusError,setStatusError]=useState('');
  const [postError,setPostError]=useState('');
  const [refresh,setRefresh]=useState(0);
  const refused=job?.status==='result_error' && job.initialRefusal;
  const review=job?.status==='needs_review' || (job?.status==='result_error'&&!refused);
  const waiting=saving || submitting || !job || running(job) || !!statusError;
  const busy=waiting || open;
  const directorUrl=endpoint+'/director';
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [text,setText]=useState('');
  const [version,setVersion]=useState(1);
  const [point,setPoint]=useState(0);
  const [active,setActive]=useState(0);
  const [repeat,setRepeat]=useState(false);
  const [drafts,setDrafts]=useState<Drafts>({});
  const [clipVersion,setClipVersion]=useState(1);
  const initialShot=useRef('');
  const promptEditor=useRef<HTMLTextAreaElement>(null);
  const video=useRef<HTMLVideoElement>(null);
  const reader=useRef<HTMLDialogElement>(null);
  const progress=useRef<HTMLInputElement>(null);
  const nav=useRef<HTMLElement>(null);
  const content=useRef<HTMLFieldSetElement>(null);
  const tabRow=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const row=tabRow.current, button=row?.querySelector('[aria-pressed=true]');
    if(!row || !button || row.scrollWidth<=row.clientWidth)return;
    const a=button.getBoundingClientRect(), b=row.getBoundingClientRect();
    if(a.left<b.left || a.right>b.right)row.scrollLeft+=a.left-b.left-(b.width-a.width)/2;
  },[tab]);
  function showEditor(){
    const editor=content.current?.parentElement;
    if(editor && editor.getBoundingClientRect().top<0)editor.scrollIntoView?.({block:'start'});
  }
  const perPart=React.useMemo(()=>doc?.parts.map(part=>authoredCues(part,doc.shots))||[],[doc]);
  const audits=React.useMemo(()=>perPart.map((cues,n)=>auditCounts(cues,doc?.parts[n].directorReview)),[doc,perPart]);
  const p=doc?.parts[i];
  const savedPart=React.useMemo(()=>doc && p ? editorText(doc,p) : '',[doc,p]);
  const partDirty=p && savedPart!==text;
  const pending=Object.keys(drafts);
  const dirty=partDirty || pending.length>0;
  React.useEffect(()=>{
    onDirtyChange?.(!!dirty || saving || submitting || setupDirty);
    return ()=>onDirtyChange?.(false);
  },[dirty,saving,submitting,setupDirty,onDirtyChange]);
  useEffect(()=>{
    if(replicateJob.current && job?.id===replicateJob.current && job.status==='completed' && doc){
      replicateJob.current=undefined;
      onReplicate?.();
    }
  },[job?.id,job?.status,doc?.version]);
  React.useEffect(()=>{
    if(doc?.version)onVersionChange?.(doc.version);
  },[doc?.version,id]);
  const people=doc?.characters?.filter(r=>!r.kind || r.kind==='person');
  const passages=React.useMemo(()=>excerptMap(p?.text),[p]);
  function keepDrafts(changes:Drafts,version:number){
    setDrafts(changes);
    try {
      const key=shotKey(id,version);
      if(Object.keys(changes).length)sessionStorage.setItem(key,JSON.stringify(changes));
      else sessionStorage.removeItem(key);
    }catch{setError('浏览器无法暂存草稿，请在离开前保存修改');}
  }
  const cache='auto-draft:'+id+':'+doc?.version+':'+i;
  function select(d:Doc,n:number) {
    const part=d.parts[n];
    setOpen(false);
    const url=new URL(window.location.href);
    if(url.searchParams.get('view')==='delivery' || n>0 || url.searchParams.has('part')){
      url.searchParams.set('part',String(n+1));
      window.history.replaceState(window.history.state,'',url);
    }
    if(doc?.version!==d.version)setDrafts(readDrafts(id,d));
    setClipVersion(d.version);
    setDoc(d);setI(n);setVersion(d.version);setPoint(part.first);setActive(0);setRepeat(false);
    setTab(t=>isReport(d,part)
      ? (reportTabs(d).includes(t)?t:'分镜速览')
      : ((t==='分镜速览' && (!doc || isReport(doc,doc.parts[i]))) || (t==='精修对照' && !hasWriting(part))?'提示词':t));
    let saved='';
    if(!isReport(d,part)){
      try { saved=sessionStorage.getItem('auto-draft:'+id+':'+d.version+':'+n)||''; } catch {}
    }
    setText(saved||editorText(d,part));setError('');setNotice(saved?'已恢复本标签页草稿':'');
  }
  function checkStatus(){
    setJob(undefined);setStatusError('');setRefresh(n=>n+1);
  }
  // Only GET may be replayed. A dropped POST response must never start another paid job.
  async function submitDirector(body:Action) {
    if(waiting || dirty || review)return;
    setSubmitting(true);setPostError('');setNotice('');
    try {
      const queued=await api<DirectorJob>(directorUrl,body);
      if(body.workflow==='replicate')replicateJob.current=queued?.id;
      if(setup)showSetup(false);
      setOpen(false);
    } catch(e){setPostError((e as Error).message);}
    finally {setSubmitting(false);checkStatus();}
  }
  useEffect(()=>{
    let live=true, timer:number, retryDelay=1800;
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
          if(!previous){
            select(d,initial);
            const requestedTab=new URLSearchParams(window.location.search).get('tab');
            if(requestedTab==='shots' || (!requestedTab && excerptMap(d.parts[initial].text).size>0)){
              initialShot.current=new URLSearchParams(window.location.search).get('shot')||'';
              setTab('分镜速览');
            }
            else if(!isReport(d,d.parts[initial]) && requestedTab==='audit')setTab('审校对照');
          }
          if(previous && d.version>previous.version){
            const audit=result.strategy==='audit'||result.auditAfter;
            const firstReviewed=audit?d.parts.findIndex(part=>part.directorReview?.baseVersion===previous?.version):-1;
            const selected=firstReviewed>=0 && d.parts[i]?.directorReview?.baseVersion!==previous.version?
              firstReviewed:Math.min(i,d.parts.length-1);
            select(d,selected);
            setPostError('');setNotice((result.status==='completed'?'导演稿':'已完成部分')+'已保存为 V'+d.version);
            setFlagsFirst(false);
            if(!isReport(d,d.parts[selected]))setTab(audit&&!result.quality?'审校对照':'提示词');
          }
          previous=d;
        }
        retryDelay=1800;
        setStatusError('');
        setJob(result);
        if(result.status==='needs_review' || result.status==='result_error')setOpen(false);
        if(running(result)||review||result.status==='needs_review'||result.status==='result_error'){
          if(setup)showSetup(false);
        }
        if(running(result)){
          setPostError('');setOpen(false);
          timer=window.setTimeout(poll,1800);
        }
      } catch(e){
        if(!live)return;
        setStatusError((e as Error).message);
        timer=window.setTimeout(poll,retryDelay);
        retryDelay=Math.min(retryDelay*2,30000);
      }
    }
    void poll();
    return ()=>{live=false;window.clearTimeout(timer);};
  },[id,refresh]);
  useEffect(()=>{
    if(!doc)return;
    const url=new URL(window.location.href);
    if(url.searchParams.get('view')!=='delivery')return;
    if(tab!=='分镜速览')url.searchParams.delete('shot');
    if(tab==='审校对照')url.searchParams.set('tab','audit');
    else if(tab==='分镜速览' && doc.workflow!=='analysis')url.searchParams.set('tab','shots');
    else if(['audit','shots'].includes(url.searchParams.get('tab')||''))url.searchParams.delete('tab');
    if(url.href!==window.location.href)window.history.replaceState(window.history.state,'',url);
  },[doc,tab]);
  useEffect(()=>{
    const box=nav.current, active=box?.querySelector('[aria-current]');
    if(!box || !active)return;
    const reveal=()=>{
      const r=active.getBoundingClientRect(), b=box.getBoundingClientRect();
      if(r.right>b.right || r.left<b.left)box.scrollLeft+=r.left-b.left-(b.width-r.width)/2;
    };
    reveal();
    if(typeof ResizeObserver==='undefined')return;
    const observer=new ResizeObserver(reveal);
    observer.observe(box);
    return ()=>observer.disconnect();
  },[i,doc?.version]);
  useEffect(()=>{
    const s=doc?.shots[(p?.first??1)-1+active];
    if(!doc || !s || !p || tab!=='分镜速览')return;
    const url=new URL(window.location.href);
    if(url.searchParams.get('view')!=='delivery' || url.searchParams.get('tab')!=='shots')return;
    if(initialShot.current){
      const wanted=doc.shots.findIndex(t=>t.id===initialShot.current);
      initialShot.current='';
      if(wanted>=p.first-1 && wanted<p.last && video.current && Number.isFinite(doc.shots[wanted].start)){
        setActive(wanted-p.first+1);
        video.current.currentTime=Math.max(0,doc.shots[wanted].start-p.start);
        return;
      }
    }
    url.searchParams.set('shot',s.id);
    if(url.href!==window.location.href)window.history.replaceState(window.history.state,'',url);
  },[doc,p,active,tab]);
  // Align a paused preview with the first issue, mapping split director cues to source shots.
  useEffect(()=>{
    const player=video.current;
    if(!doc || !player?.paused || tab!=='审校对照' || !p?.directorReview)return;
    const issue=auditItems(p.directorReview,flagsFirst).find(item=>item.id);
    if(!issue)return;
    const source=sourceShotId(issue.id,perPart[i].find(cue=>cue.id===issue.id));
    const index=doc.shots.findIndex(s=>s.id===source);
    if(index<p.first-1 || index>=p.last || !Number.isFinite(doc.shots[index].start))return;
    setActive(index-p.first+1);
    player.currentTime=Math.max(0,doc.shots[index].start-p.start);
  },[doc,p,perPart,i,tab,flagsFirst]);
  if(!doc || !p) return <div className="ad-import" role="status">{statusError ?
    <>{statusError} 正在自动恢复读取。<button type="button" onClick={checkStatus}>重新读取交付</button></>:'读取分镜和交付文件…'}</div>;
  const clip='/demo'+endpoint+'/clip/'+(i+1)+'?version='+clipVersion;
  const lines=doc.lines.filter(l=>l.end>p.start && l.start<p.end);
  const shots=doc.shots.slice(p.first-1,p.last);
  const analysisOnly=isReport(doc,p);
  const local=doc.mode==='local';
  const several=doc.parts.length>1;
  const rotated=Math.abs(doc.media.rotation??0)%180===90;
  const landscape=((doc.media.width??0)>(doc.media.height??0))!==rotated;
  const visibleRisks=p.risks.filter(r=>!local || !r.startsWith('未调用视觉模型，按画面变化检测'));
  const tabs=analysisOnly?reportTabs(doc):['分镜速览','提示词',...(hasWriting(p)?['精修对照']:[]),'审校对照','逐句对白','人物','镜头与切点','时长与素材'];
  const next=doc.parts[i+1];
  const shotAt=(time:number)=>{
    const index=shots.findIndex(s=>s.end>time+0.0001);
    return index<0?Math.max(0,shots.length-1):index;
  };
  const play=(player:HTMLVideoElement)=>void player.play().catch(e=>{
    if(e?.name!=='AbortError' && video.current===player)setError('请点击播放器播放');
  });
  const seek=(t:number,autoplay=true)=>{
    if(!Number.isFinite(t) || !video.current)return;
    const time=Math.max(p.start,t);
    setActive(shotAt(time));
    video.current.currentTime=time-p.start;
    if(autoplay)play(video.current);
    else if(!video.current.paused)video.current.pause();
    const rect=video.current.getBoundingClientRect();
    if(rect.bottom<80 || rect.top>window.innerHeight)video.current.scrollIntoView?.({block:'center'});
  };
  const current=shots[active];
  const base=current?promptFor(current,p,doc,perPart[i],passages):{label:'',value:''};
  const savedPrompt=current?.manualPrompt??base.value;
  const changedShot=!!current && drafts[current.id]!==undefined;
  const prompt=changedShot?drafts[current.id]:savedPrompt;
  const canSaveShot=changedShot && !busy && !p.locked && !partDirty && prompt.length<=20000 && (!!prompt.trim() || !base.value);
  const saveShot=()=>{
    if(canSaveShot)void edit({action:'shotPrompt',id:current.id,text:prompt.trim()===base.value.trim()?'':prompt.trim()});
  };
  const draftShot=(value:string)=>{
    if(!current || p.locked || partDirty || busy)return;
    setNotice('');setError('');
    const changes={...drafts};
    if(value===savedPrompt)delete changes[current.id];
    else changes[current.id]=value;
    keepDrafts(changes,doc.version);
  };
  const chooseShot=(n:number,autoplay:boolean)=>{
    if(!shots[n])return;
    setTab('分镜速览');setError('');setNotice('');
    setActive(n);
    seek(shots[n].start,autoplay);
  };
  const partStart=p.start;
  function syncShot(player:HTMLVideoElement){
    const time=player.currentTime+partStart;
    const current=shots[active];
    if(repeat && current && !player.seeking && time>=current.end-0.001 && (!player.paused || player.ended)){
      player.currentTime=current.start-partStart;
      if(player.paused)play(player);
    }else setActive(shotAt(time));
  }
  const edit=async(action:Action)=>{
    if(busy)return;
    if((partDirty && action.action!=='text') || (pending.length && action.action!=='shotPrompt')){setError('请先保存或撤销提示词草稿');return;}
    if(['merge','boundary','split','settings','line','restore','unlock'].includes(String(action.action)) &&
      !window.confirm('将保留当前版本并更新相关片段。确认继续？'))return;
    if(action.action==='text' && shots.some(s=>s.manualPrompt)){
      if(!window.confirm('本段含逐镜手改。保存后，以当前全文作为新导演稿，之前的逐镜稿可从历史版本恢复。确认合并？'))return;
      action={...action,includeShotEdits:true};
    }
    setBusy(true);setError('');setNotice('');
    try {
      const d=await api<Doc>(endpoint,{...action,index:i,version:doc.version});
      if(action.action==='shotPrompt'){
        const remaining={...drafts};
        delete remaining[String(action.id)];
        keepDrafts(remaining,d.version);
        try{sessionStorage.removeItem(shotKey(id,doc.version));}catch{}
        setVersion(d.version);setDoc(d);setText(editorText(d,d.parts[i]));
        setNotice('S'+action.id+(action.text?' 已保存':' 已恢复')+' · V'+d.version);
        return;
      }
      select(d,Math.min(i,d.parts.length-1));setNotice('已保存为版本 '+d.version);
      try {sessionStorage.removeItem(cache);} catch {}
    } catch(e){setError((e as Error).message);}finally{setBusy(false);}
  };
  const copy=async()=>{try{await navigator.clipboard.writeText(text);setNotice('已复制本段提示词');}catch{setError('复制失败，请手动选择正文');}};
  const failed=doc.parts.some(x=>x.errors.length);
  const archive='/demo'+endpoint+'/archive?version='+doc.version;
  const gaps=doc.coverage.filter(b=>b.reason && doc.mode!=='local');
  const allCues=perPart.flat();
  const generatedCount=allCues.length;
  const hasDirector=doc.workflow!=='analysis' && doc.parts.some(hasWriting);
  const hasAudit=doc.workflow!=='analysis' && doc.parts.some(part=>!!part.directorReview);
  const checked=audits.reduce((sum,a)=>sum+a.checked,0);
  const changed=audits.reduce((sum,a)=>sum+a.changed,0);
  const flags=audits.reduce((sum,a)=>sum+a.flags,0);
  const targetList=(kind:'changes'|'flags')=>doc.parts.map((_,n)=>n).filter(n=>
    kind==='flags'?audits[n].flags:changed?audits[n].changed:doc.parts[n].directorReview);
  function jumpToAudit(kind:'changes'|'flags'){
    const targets=targetList(kind);
    const target=targets.find(n=>n>i || (n===i && tab!=='审校对照'))??targets[0];
    if(target===undefined || !doc || busy || dirty)return;
    if(i!==target)select(doc,target);
    showEditor();
    setFlagsFirst(kind==='flags');
    setTab('审校对照');
  }
  const refined=allCues.filter(isModel).length;
  const unconfirmed=doc.stages.filter(s=>s.status.includes('待核实'));
  const isolated=unconfirmed.filter(s=>s.status.includes('原请求未重发'));
  const held=unconfirmed.find(s=>!isolated.includes(s));
  const handoff=doc.parts.flatMap(s=>s.directorReview?.handoffCheckedIds||[]);
  const conformed=doc.parts.flatMap(s=>s.writing?.recoveredIds||[]);
  const sourceCues=allCues.filter(c=>c.origin==='local');
  const missingCues=allCues.filter(c=>c.origin==='pending');
  const gapsByPart=perPart.map((cues,index)=>({index,cues:cues.filter(c=>c.origin==='local'||c.origin==='pending')}))
    .filter(group=>group.cues.length>0);
  const legacy=doc.stages.some(s=>s.phase.startsWith('导演精修-')) ?
    doc.parts.reduce((n,part)=>n+(part.writing?.mode==='director'?0:
      part.writing?.shots?.filter(s=>s.description && part.text.includes(s.description)).length||0),0) : 0;
  const unlocked=doc.parts.some(s=>!s.locked);
  const resume=job?.status==='failed' && job.id && job.version===doc.version;
  const unknownVoices=doc.lines.filter(line=>line.speaker==='待辨认').length;
  const needsCheck=(part:Part)=>part.errors.length || part.risks.length || part.directorReview?.unreviewedIds.length || part.directorReview?.flags.length;
  const count=doc.parts.filter(needsCheck).length;
  function choosePart(n:number){
    if(!doc || busy || n===i)return;
    if(!partDirty || window.confirm('提示词尚未保存，确定切换片段？'))select(doc,n);
  }
  const firstCreation=renderSetup&&doc.parts.every(part=>isReport(doc,part)&&!hasWriting(part))&&unlocked;
  if(firstCreation && setup && !review && !running(job) && !dirty && !doc.parts.some(part=>part.locked)){
    return <div className="delivery ad-work rv">
      {renderSetup!({version:doc.version,parts:doc.parts.length,disabled:waiting,
        allowDialogue:doc.lines.length>0&&!doc.lines.some(line=>line.approved)&&!doc.parts.some(part=>part.durationProblem),
        error:postError||statusError,onDirty:setSetupDirty,
        onBack:()=>{if(!setupDirty||window.confirm('放弃未提交的创作设置，返回分镜？'))onSource?onSource():showSetup(false);},
        onStart:body=>void submitDirector(body)})}
    </div>;
  }
  return <div className="delivery ad-work rv">
    <div className={'dl-row dl-head'+(onAssets&&!analysisOnly?' ss-heading':'')}>
      <div className="rv-title">
        <h1>{analysisOnly?'分镜分析':onAssets?'剧情改编':'导演稿工作台'}</h1>
        <span>{shortTime(doc.media.duration)} · {several?doc.parts.length+' 段剧情 · ':''}{doc.shots.length} 个原片镜头{hasDirector?' · '+generatedCount+' 个导演稿镜头':''}</span>
      </div>
      {onAssets&&!analysisOnly&&<button type="button" className="ss-next" disabled={!!dirty||waiting||review} onClick={onAssets}>进入资产制作 <ChevronRight/></button>}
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
      <button type="button" className={firstCreation?'pa-manual':'ad-director-toggle'} aria-expanded={open} disabled={waiting||!!dirty||review||!unlocked}
        onClick={()=>{setOpen(!open);setPostError('');}}
        title={dirty?'请先保存或撤销草稿':unlocked?'基于已有分镜生成新版本':'所有段落已锁定，请先解除锁定'}>
        <Clapperboard/>{open?'收起设置':firstCreation?'按段精修':analysisOnly?'继续改编精修':'精修导演稿'}</button>
      <details className="ad-history" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))e.currentTarget.open=false;}}
        onKeyDown={e=>{if(e.key==='Escape'){e.currentTarget.open=false;e.currentTarget.querySelector('summary')?.focus();}}}>
        <summary>版本与进度 · V{doc.version}</summary>
      <div className="dl-row">
      <button type="button" disabled={busy} onClick={()=>progress.current?.click()} title="恢复本项目交付包对应的已保存版本">导入进度</button>
      <label>版本<select aria-label="历史版本" value={version} onChange={e=>setVersion(Number(e.target.value))}>
        {Array.from({length:doc.version},(_,j)=><option key={j} value={doc.version-j}>V{doc.version-j}</option>)}
      </select></label>
      <button type="button" disabled={version===doc.version || busy} onClick={()=>void edit({action:'restore',restoreVersion:version})}>恢复</button>
      </div></details>
      {!failed && !dirty ? <a className="ad-download rv-archive" href={archive} download aria-label="下载整包 ZIP" title="下载整包 ZIP"><FileArchive/>下载整包</a> :
        pending.length?<button type="button" disabled={busy} onClick={()=>{
          const index=doc.shots.findIndex(s=>drafts[s.id]!==undefined);
          const part=doc.parts.findIndex(t=>t.first<=index+1 && t.last>=index+1);
          if(part<0)return;
          if(part===i)chooseShot(index-p.first+1,false);
          else{
            if(partDirty)return;
            select(doc,part);setTab('分镜速览');setActive(index-doc.parts[part].first+1);
          }
        }}>{pending.length} 镜未保存</button>:<span className="dl-warn">{failed?'请修复校验问题':'整段导演稿未保存'}</span>}
    </div>
    {!!firstCreation&&!open&&!running(job)&&<div className="pa-banner">
      {assetSummary}
      <button type="button" disabled={waiting||!!dirty||review||doc.parts.some(part=>part.locked)} onClick={()=>showSetup(true)}
        title={dirty?'请先保存或撤销修改':doc.parts.some(part=>part.locked)?'请先解除段落锁定':'选择要替换的资产和创作方式'}>选择资产与创作方式 <ChevronRight/></button>
    </div>}
    {open && <RewritePanel doc={doc} index={i} models={models} cues={perPart} disabled={waiting || !!dirty || review}
      restarting={!!resume} onCancel={()=>setOpen(false)} onStart={body=>void submitDirector(body)}/>}
    {statusError?<div className="ad-gaps dl-row" role="alert">状态读取失败，正在自动查询原任务，不会自动重发。{statusError}
      <button type="button" onClick={checkStatus}>重新查询状态</button></div>:
    (submitting || !job || running(job))?<div className="ad-job dl-row" role="status">
      <Loader2 className="spin"/><span className="dl-grow">{submitting?'正在提交任务…':job?.progressMessage || (job?job.strategy==='audit'?'等待二次审校…':'等待导演精修…':'正在核对任务状态…')}</span>
      {job?.quality&&!submitting&&<small>{job.modelId} · 后台分批保存，刷新后将自动读取进度</small>}
      {job && !submitting && <><progress aria-label="导演稿生成进度" max={100} value={job.progressPercent}/>{job.progressPercent!=null && <span>{job.progressPercent}%</span>}</>}
    </div>: refused?<div className="ad-gaps" role="alert">
      <b>模型服务暂不可用，未取得全片统筹稿。</b>
      <p>首次请求已被明确拒绝，自动重试已结束。服务恢复后可在本项目重新发起精修，无需重传原片。</p>
      {job.error&&<details><summary>查看接口记录</summary><p>{job.error}</p></details>}
    </div>: (review || job.status==='failed') && <div className="ad-gaps dl-row" role="alert">
      <div className="dl-grow">
        <b>{review?'任务结果待核实，已暂停新请求。':'上次任务未完成。'}不会自动重发。</b>
        {job.progressMessage && <p>{job.progressMessage}</p>}
        {job.error && job.error!==job.progressMessage && <p>{job.error}</p>}
        <small>{job.strategy==='audit'||job.auditAfter?
          '当前版本 V'+doc.version+' 已审校 '+checked+' / '+generatedCount+' 镜':
          '当前版本 V'+doc.version+' 已保存模型内容 '+refined+' / '+generatedCount+' 镜'}</small>
      </div>
      {resume && <button type="button" disabled={busy||!!dirty||open} onClick={()=>{
        if(window.confirm('沿用上次的模型、改编要求和参考图。未完成的批次会调用模型并计费。'+
          (job.quality?'高质量模式会按进度继续，额外模型调用按批计费。':job.strategy==='audit'||job.auditAfter?auditBilling:'')+'确认继续？'))void submitDirector({resume:job.id});
      }}>继续上次任务</button>}
      {review && <button type="button" onClick={checkStatus}>重新查询状态</button>}
    </div>}
    {postError && <div className="ad-gaps" role="alert">{postError}</div>}
    {held && <div className="ad-gaps" role="status">
      {held.phase}请求待核实，已暂停模型调用。以下保留已完成的音画记录和本地草稿。
    </div>}
    {!!isolated.length && <details className="ad-gaps">
      <summary>{isolated.length} 批超时已隔离 · 模型初写 {refined-conformed.length} 镜
        {!!conformed.length && ' · 模型合稿 '+conformed.length+' 镜'}
        {!!sourceCues.length && ' · 原片重排 '+sourceCues.length+' 镜'}
        {!!missingCues.length && ' · 缺稿 '+missingCues.length+' 镜'}</summary>
      <p>已保留其他批次。以下请求受理情况待核实，未重复提交。{isolated.map(s=>s.phase).join('、')}</p>
      {!!conformed.length&&<p>已用原片记录、对白切点和前后镜头完成模型合稿　{conformed.map(id=>'S'+id).join('、')}</p>}
      {!!handoff.length&&<p>其中 {handoff.length} 镜按声画切点和相邻镜头核对交接，未重新提交整批审校。{handoff.map(id=>'S'+id).join('、')}</p>}
      {!!doc.directorPlan?.synchronizedIds?.length&&<p>{doc.directorPlan.synchronizedIds.length} 句对白已随分镜编排或合稿完成。</p>}
      {gapsByPart.map(({index,cues})=><button type="button" key={index} disabled={busy||!!dirty}
        onClick={()=>{choosePart(index);showEditor();setTab('提示词');}}>
        查看第 {num(index+1)} 段 · {cues.map(c=>'S'+c.id).join('、')}
      </button>)}
    </details>}
    {gaps.length>0 && <details className="ad-gaps"><summary>有 {gaps.length} 批缺少模型画面分析，已保留本机切点和原声</summary>
      {gaps.map(b=><p key={b.start}>{stamp(b.start)} – {stamp(b.end)}　{b.reason}</p>)}</details>}
    {doc.director?.quality&&doc.directorPlan&&<details className="ad-plan">
      <summary>全片统筹 · {doc.directorPlan.fallback?'统筹不完整，沿用原片事件':doc.directorPlan.scenes?.length+' 段剧情'}
        {doc.director?.adaptDialogue&&doc.directorPlan.dialogueChanges!=null?' · 改编对白 '+doc.directorPlan.dialogueChanges+' 句':''}
        {!!doc.directorPlan.unresolved?.length&&<span className="dl-warn"> · 待核对白 {doc.directorPlan.unresolved.length} 句</span>}
      </summary>
      {doc.directorPlan.continuity&&<p>{doc.directorPlan.continuity}</p>}
      {doc.directorPlan.scenes?.[i]&&<p>第 {num(i+1)} 段　{doc.directorPlan.scenes[i]}</p>}
      {!!doc.directorPlan.unresolved?.length&&<p>以下台词保留原声，需核对　{doc.directorPlan.unresolved.join('、')}</p>}
    </details>}
    {hasAudit && <div className="ad-audit-summary" role="group" aria-label="全片审校统计">
      <div className="ad-audit-counts">
        <b>{doc.director?.quality?'高质量导演稿 · 二次审校':'二次审校'}</b>
        <span>已审 {checked} / {generatedCount} 镜</span>
        <span>改动 {changed} 镜</span>
        {doc.director?.quality&&<span>共 {doc.parts.reduce((sum,item)=>sum+(item.directorReview?.changes.length||0),0)} 处</span>}
        {checked<generatedCount && <span>未审校 {generatedCount-checked} 镜</span>}
      </div>
      <div className="dl-row">
        {flags>0 && <button type="button" className="ad-flag-link" disabled={busy || !!dirty}
          onClick={()=>jumpToAudit('flags')}>待复核 {flags} 项</button>}
        <button type="button" disabled={busy || !!dirty} onClick={()=>jumpToAudit('changes')}>
          {changed?(tab==='审校对照' && targetList('changes').length>1?'下一段改动':'查看改动'):'查看审校结果'}</button>
      </div>
    </div>}
    {several && <div className="rv-chapters">
      <button type="button" disabled={busy || i===0} aria-label="上一段" onClick={()=>choosePart(i-1)}><ChevronLeft/></button>
      <nav ref={nav} aria-label="剧情段">
        {doc.parts.map((s,n)=><button type="button" key={n} aria-current={n===i?'true':undefined} disabled={busy}
          aria-label={'第'+(n+1)+'段 '+s.title} title={s.title+' · '+shortTime(s.start)+' – '+shortTime(s.end)} onClick={()=>choosePart(n)}>
          <span>{num(n+1)}</span><b>{s.title}</b>
          {!!needsCheck(s) && !local && <AlertCircle aria-label="待复核"/>}
        </button>)}
      </nav>
      <button type="button" disabled={busy || !next} aria-label="下一段" onClick={()=>choosePart(i+1)}><ChevronRight/></button>
    </div>}
    <div className={'dl-grid'+(landscape?' rv-wide':'')}>
      <ShotList project={id} shots={shots} active={active} choose={chooseShot} drafts={drafts} overview={tab==='分镜速览'}/>
      <div className="dl-source">
        <div className="rv-player-title">
          <strong>{several?'第 '+num(i+1)+' 段 · '+p.title:'原片预览'}</strong>
          <a href={clip+'&download=1'} download aria-label={'下载 '+filename(i)+'.mp4'} title="下载原速视频"><Download/>{several?'下载片段':'下载原片'}</a>
        </div>
        <video key={clip} ref={video} src={clip} controls playsInline preload="metadata" aria-label="已生成的原速片段"
          onLoadedMetadata={e=>{
            if(current && Number.isFinite(current.start) && current.start>p.start && !e.currentTarget.currentTime)
              e.currentTarget.currentTime=current.start-p.start;
          }}
          onTimeUpdate={e=>syncShot(e.currentTarget)} onSeeked={e=>setActive(shotAt(e.currentTarget.currentTime+p.start))}
          onError={()=>setError('原速片段无法载入，请检查原片和登录状态')}/>
        {shots[active] && <div className="rv-skip">
          <button type="button" aria-label="上一镜" title="上一镜" disabled={!active} onClick={()=>seek(shots[active-1].start)}><ChevronLeft/></button>
          <span>S{shots[active].id}<small>{active+1} / {shots.length}</small></span>
          <button type="button" aria-label="下一镜" title="下一镜" disabled={active>=shots.length-1} onClick={()=>seek(shots[active+1].start)}><ChevronRight/></button>
          <button type="button" aria-pressed={repeat} onClick={()=>setRepeat(!repeat)} title="连续回放选中的镜头"><Repeat1/>单镜循环</button>
        </div>}
        {shots.length>1 && shots.length<=20 && <div className="rv-timing" aria-label="镜头时间轴">
          {shots.map((s,n)=><button type="button" key={s.id} style={{flexGrow:s.end-s.start}} onClick={()=>chooseShot(n,false)}
            aria-pressed={active===n} aria-label={'定位 S'+s.id} title={'S'+s.id+' · '+sec(s.end-s.start)}/>)}
        </div>}
      </div>
      <div className="dl-editor">
        <div className="ad-tabs" ref={tabRow}>{tabs.map(name=>
          <button type="button" key={name} aria-label={name} aria-pressed={tab===name} onClick={()=>{showEditor();setFlagsFirst(false);setTab(name);setNotice('');setError('');}}>{name==='提示词'?'整段导演稿':name}</button>)}
          {analysisOnly && <button type="button" className="rv-export" disabled={!!p.errors.length} aria-label="导出本段记录"
            title="导出原始拉片记录" onClick={()=>saveText(p.text,filename(i)+'.txt')}><Download/>原片记录</button>}
          {tab==='提示词' && <button type="button" className="ad-read" aria-haspopup="dialog" aria-label="放大阅读" title="放大阅读"
            onClick={()=>{setNotice('');reader.current?.showModal();}}><Maximize2/><span>放大阅读</span></button>}
        </div>
        {!analysisOnly && tab==='提示词' && <div className="rv-saved">
          <span>本段目标 {sec(p.target)}</span>
          {doc.version>1 && !partDirty && <React.Fragment key={i+'-'+doc.version}><RevisionDiff endpoint={endpoint} version={doc.version} part={p} api={api} value={savedPart}/></React.Fragment>}
          <span>{p.locked?'已保护手改内容':partDirty?'保存后需更新本段视频':pending.length?'请先保存分镜草稿':'已保存'}</span>
        </div>}
        <dialog className="ad-reader" ref={reader} aria-label="导演稿全文">
          <div className="dl-row">
            <strong className="dl-grow">第 {num(i+1)} 段 · {p.title}</strong>
            <span role="status">{notice==='已复制本段提示词'?notice:error.startsWith('复制失败')?error:''}</span>
            <button type="button" onClick={()=>void copy()}><Copy/>复制全文</button>
            <button type="button" onClick={()=>reader.current?.close()}><X/>关闭</button>
          </div>
          <pre tabIndex={0}>{text}</pre>
        </dialog>
        <fieldset ref={content} key={i+'-'+doc.version+'-'+tab} className="ad-content" disabled={busy}>
          {tab==='分镜速览' && current && <article key={current.id} className="rv-prompt" aria-label={'S'+current.id+' 分镜记录'}>
            <div className="rv-prompt-title">
              <b>S{current.id}</b>
              <strong>{titleOf(current)||'镜头提示词'}</strong>
              {Number.isFinite(current.start) && <small>{shortTime(current.start)} – {shortTime(current.end)}</small>}
            </div>
            {local && !base.value && !prompt && <p className="rv-local"><Info/>本机仅检测到镜头切换，未生成画面提示词。可对照原片手动填写。</p>}
            <div className="rv-prompt-label">
              <label htmlFor={'rv-prompt-'+current.id}>{titleOf(current)?'镜头提示词':'提示词正文'}</label>
              <span>{changedShot?'未保存':current.manualPrompt?'手动修改':base.label}</span>
              <button type="button" disabled={!prompt.trim()} aria-label="导出本镜提示词" title="导出本镜提示词 TXT"
                onClick={()=>saveText(prompt,'S'+current.id+'-提示词.txt')}><Download/>导出</button>
              <button type="button" disabled={!prompt.trim()} onClick={async()=>{
                try{await navigator.clipboard.writeText(prompt);setNotice('已复制 S'+current.id+' 提示词');}
                catch{promptEditor.current?.select();setError('请手动复制选中的正文');}
              }}><Copy/>复制</button>
            </div>
            <textarea key={current.id} ref={promptEditor} id={'rv-prompt-'+current.id} aria-label={'S'+current.id+' 镜头提示词'}
              value={prompt} readOnly={!!p.locked || !!partDirty} maxLength={20000} spellCheck={false}
              onFocus={()=>{if(video.current && !video.current.paused)video.current.pause();}}
              onKeyDown={e=>{
                if((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='s'){e.preventDefault();saveShot();}
              }}
              onChange={e=>draftShot(e.target.value)}
              placeholder={'写下这一镜的画面、动作和声音\n\n例如，近景，镜头缓慢推进。她低头展开信纸，夕阳从画面右侧照亮指尖。保留纸张摩擦声。'}/>
            {(changedShot || current.manualPrompt) && <small>保存后，首帧和视频生成会优先使用本镜修改稿。{prompt.length>2000?'精修只读前 2,000 字，保存和导出会保留全文。':''}</small>}
            {partDirty && <small>请先在「整段导演稿」保存或撤销草稿。</small>}
            <div className="rv-prompt-actions">
              {changedShot?<button type="button" onClick={()=>draftShot(savedPrompt)}>撤销修改</button>:
                current.manualPrompt && !p.locked?<button type="button" onClick={()=>draftShot(base.value)}>恢复原文</button>:
                !prompt && !p.locked && !partDirty?<button type="button" onClick={()=>{
                  draftShot('画面与构图　\n人物与动作　\n运镜与光影　\n对白与声音　');
                  promptEditor.current?.focus();
                }}>插入填写模板</button>:null}
              <small>{prompt.length} 字</small>
              <button type="button" className="dl-primary" disabled={!canSaveShot} title="保存本镜 · Ctrl / ⌘ + S" onClick={saveShot}>
                <Save/>{busy && saving?'保存中…':'保存本镜'}</button>
            </div>
            {changedShot && !!base.value && !prompt.trim() && <small>请填写提示词，或撤销本次修改。</small>}
            {changedShot && !prompt.trim() && current.manualPrompt && !base.value && <small>保存后会移除本镜的手写提示词。</small>}
            {current.manualPrompt && base.value && <details><summary>对照{base.label}</summary><p>{base.value}</p></details>}
            {(!local || base.value) && <ShotEvidence s={current} doc={doc} shots={shots}/>}
          </article>}
          {tab==='提示词' && <textarea aria-label="本段导演稿" spellCheck={false} value={text} disabled={busy||!!pending.length}
            onChange={e=>{const value=e.target.value;setText(value);setNotice('');try{sessionStorage.setItem(cache,value);}catch{setError('草稿暂存失败，请及时保存');}}}/>}
          {tab==='精修对照' && <CompareShots part={p} cues={perPart[i]} shots={shots} seek={seek}/>}
          {tab==='审校对照' && <AuditComparison part={p} cues={perPart[i]} shots={shots} seek={seek} flagsFirst={flagsFirst}/>}
          {tab==='人物' && <>
            {!people?.length && <p>未提取到人物资料，请结合原片核对。</p>}
            {people?.map(r=>{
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
            <div className="ad-line">
              {p.reason && p.reason!=='原片结束' && <p>分段依据　{p.reason}</p>}
              {several && <><p>上段衔接　{p.previous || doc.shots[p.first-2]?.stateOut || (i?'待核':'全片开始')}</p>
              <p>下段衔接　{p.next || doc.shots[p.last]?.stateIn || (next?'待核':'全片结束')}</p></>}
              {!several && <p>选中一个镜头，把原片从该镜头结束处拆成两段。</p>}
              <label>在此镜后切分<select value={point} onChange={e=>setPoint(Number(e.target.value))}>
                {doc.shots.slice(p.first-1,next?.last ?? p.last).map((s,j)=><option key={s.id} value={p.first+j}>S{s.id} · {stamp(s.end)}</option>)}
              </select></label>
              <div className="dl-row">
                <button type="button" disabled={busy||p.locked||point>=p.last} onClick={()=>void edit({action:'split',last:point})}>拆为两段</button>
                {next && <button type="button" disabled={busy||p.locked||point===p.last||point>=next.last} onClick={()=>void edit({action:'boundary',last:point})}>移动切点</button>}
                <button type="button" disabled={busy||p.locked||!next} onClick={()=>void edit({action:'merge'})}>合并下一段</button>
              </div>
            </div>
            {shots.map(s=><button type="button" className="ad-shot" key={s.id} onClick={()=>seek(s.start)}>
              <img src={'/demo/projects/'+id+'/original/'+s.id} alt="" loading="lazy"/>
              <span>S{s.id}{s.title && s.title!=='镜头 S'+s.id?' · '+s.title:''}<small>{stamp(s.start)} – {stamp(s.end)}　{s.evidence}</small>{!isPlaceholder(s) && s.action}<small>{s.audio}</small></span>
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
        {visibleRisks.length>0 && <details className="ad-notes" key={i}><summary>需核对 {visibleRisks.length} 项 · {visibleRisks[0]}</summary>
          {visibleRisks.map((risk,n)=><p key={n}>{risk}</p>)}</details>}
        {error && <p role="alert">{error}</p>}
        {(p.locked || tab==='提示词' || saving || notice) && <div className="dl-row rv-actions">
          {p.locked && <button type="button" disabled={busy} onClick={()=>void edit({action:'unlock'})}>解锁编辑</button>}

          {tab==='提示词' && <>
            <button type="button" disabled={busy||!partDirty} onClick={()=>{setText(savedPart);sessionStorage.removeItem(cache);}}>撤销</button>
            <button type="button" disabled={busy||!partDirty} onClick={()=>void edit({action:'text',text})}><Save/>保存并保护</button>
            <button type="button" onClick={()=>void copy()}><Copy/>复制全文</button>
            <button type="button" className="dl-primary" disabled={dirty||!!p.errors.length} onClick={()=>saveText(savedPart,filename(i)+'.txt')}><Download/>导出 TXT</button>
          </>}
          <span role="status">{saving?<><Loader2 className="spin"/> 正在校验修订…</>:notice}</span>
        </div>}
      </div>
    </div>
    <div className="rv-extras">
    {(doc.summary || legacy>0 || unknownVoices>0) && <details className="ad-summary">
      <summary>{doc.summary?'全片剧情梗概':'精修记录'}
        {legacy>0 && <span>旧版精修 {legacy} 镜</span>}
        {unknownVoices>0 && <span>{unknownVoices} 条说话人待辨认</span>}
      </summary>
      <p>{doc.summary||'统计已写入当前版本的模型精修镜头。'}</p>
    </details>}
    {hasDirector && <details className="rv-origins">
      <summary>AI 已精修 {refined} / {generatedCount} 镜</summary>
      <div className="ad-record">全片来源<SourceCounts label="全片来源" cues={allCues} showZero/></div>
      {!analysisOnly && <div className="ad-record">本段来源<SourceCounts label="本段来源" cues={perPart[i]}/></div>}
    </details>}
    <details className="dl-settings"><summary>分析记录</summary>
      <p>{doc.media.vfr?'可变帧率':'固定帧率'} · {doc.media.count} 帧 · {doc.coverage.length} 批 · {count?count+' 段待核':'已校验分段'}</p>
      <p>第 {num(i+1)} 段 · {p.check.frames} 帧 · {p.method}</p>
      {doc.coverage.map((b,n)=><p key={n}>{stamp(b.start)} – {stamp(b.end)}　{b.source} · {b.shots} 镜 · {b.speech} · {b.lines} 句　{b.reason}</p>)}
      {doc.stages.map((s,n)=><small key={n+'-'+s.phase}>{s.phase} · {s.status}　</small>)}
    </details>
    </div>
  </div>;
}
