import React, { useState } from 'react';
import { ChevronRight, CircleAlert, ScanLine } from 'lucide-react';
import { cleanAction } from '../../../shared/storyScenes.mjs';

type Shot = {
  id:string; title:string; start:number; end:number;
  scene?:string; shotSize?:string; angle?:string; camera?:string; cameraHeight?:string|number; cameraHeightM?:number;
  composition?:string; lighting?:string; focus?:string; gaze?:string; emotion?:string;
  action?:string; audio?:string; caption?:string; transition?:string; beats?:string;
  hand?:string; propState?:string; stateIn?:string; stateOut?:string; continuityNote?:string;
  hdReview?:{evidence?:string;frames?:number[];observedSize?:string};
};
type Part = {first:number;last:number;title:string;start:number;end:number;event?:string;reason?:string;method?:string};
type ShotQuality = {id:string;part:number;source:string;voice:string;hd:string;missing:string[];reasons:string[]};
type Counts = {total:number;flagged:number;reviewed:number;fields:{key:string;label:string;count:number}[]};
type Analysis = {
  synopsis?:string;
  cast?:{id:string;name:string;role:string;arc:string}[];
  threads?:{setup:string;payoff:string;detail:string}[];
  checks?:{shotId:string;reason:string}[];
  scenes?:{index:number;event:string;link:string}[];
};
export type SourceReport = {
  version:number; mode?:string; summary?:string; settings?:{analysisModel?:string;depth?:'basic'|'standard'|'professional'};
  shots:Shot[]; parts:Part[];
  lines?:{shotIds?:string[];speaker?:string;text:string;start:number;end:number}[];
  screenText?:{start:number;end?:number;text:string}[];
  sourceQuality?: Counts & {parts:(Counts & {index:number;method:string})[];shots:ShotQuality[];notes:string[]};
  storyAnalysis?:Analysis;
};
export const two = (n:number)=>String(n).padStart(2,'0');
export const time = (s:number)=>two(Math.floor(s/60))+':'+two(Math.floor(s%60));
export const title = (s:string)=>s.replace(/^第?\d+段[\s·｜|]*/,'');
export const shotNo = (id:string)=>'S'+id.replace(/^S/i,'');

export function analysisLabel(doc:SourceReport){
  if(doc.mode==='local')return '本机切点检测';
  const depth=doc.settings?.depth;
  const level=depth && {basic:'快速拉片',standard:'标准拉片',professional:'专业拉片'}[depth];
  return [doc.settings?.analysisModel,level].filter(Boolean).join(' · ') || '已有拉片记录';
}

const detail=(value:unknown)=>typeof value==='string'?value.trim(): '';
type SourceFrame = {frame:number;time:number;src:string;cited:boolean};
type FrameResponse = {shotId:string;frames:SourceFrame[]};
export function SourceFrames({shotId,url,api,seek}:{
  shotId:string;url:string;api:<T>(endpoint:string)=>Promise<T>;seek:(at:number)=>void;
}){
  const [frames,setFrames]=useState<SourceFrame[]>([]);
  const [open,setOpen]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  async function toggle(){
    if(busy)return;
    if(open || frames.length){setOpen(!open);return;}
    setBusy(true);setError('');
    try{
      const result=await api<FrameResponse>(url+'/source-frames/'+encodeURIComponent(shotId));
      if(result.shotId!==shotId || !result.frames?.length)throw Error('未取得本镜原片画面');
      setFrames(result.frames);setOpen(true);
    }catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }
  return <div className="ss-proof">
    <button type="button" aria-expanded={open} disabled={busy} onClick={toggle}>
      {busy?'读取原片中…':open?'收起关键帧':error?'重新读取原片关键帧':'对照原片关键帧'}</button>
    {error&&<small role="alert">{error}</small>}
    {open&&<>
      <div className="ss-proof-grid">{frames.map(({frame,time:at,src,cited},i)=>{
        const position=i===0?'首帧':i===frames.length-1?'末帧':'中帧';
        const ms=Math.round(at*1000);
        const stamp=time(ms/1000)+'.'+String(ms%1000).padStart(3,'0');
        return <button key={frame} type="button" onClick={()=>seek(at)} title={'原片第 '+frame+' 帧 · '+stamp}>
          <img src={src} alt={shotNo(shotId)+' '+position}/>
          <span>{position}{cited?' · 模型引用':''}</span><small>{stamp}</small>
        </button>;
      })}</div>
      <small>点击画面定位播放器。查看原片不调用模型。</small>
    </>}
  </div>;
}

export function ShotNotes({doc,shot,record,children}:{doc:SourceReport;shot:Shot;record?:ShotQuality;children?:React.ReactNode}){
  const signs=doc.screenText?.filter(t=>t.start<shot.end&&(t.end!=null?t.end>shot.start:t.start>=shot.start)).map(t=>t.text)??[];
  const height=shot.cameraHeight??shot.cameraHeightM;
  const rows=[
    ['场景',shot.scene],['构图',shot.composition],['光影',shot.lighting],
    ['机位高度',typeof height==='number'?height+' m':height],['焦点',shot.focus],
    ['情绪',shot.emotion],['视线',shot.gaze],['起始状态',shot.stateIn],
    ['动作节拍',shot.beats],['手部动作',shot.hand],['道具状态',shot.propState],
    ['结束状态',shot.stateOut],['转场',shot.transition],['衔接',shot.continuityNote],
    ['画面文字',signs.join(' / ')],['原声记录',record?.voice],
    ['复核景别',shot.hdReview?.observedSize],['复核依据',shot.hdReview?.evidence],['原片帧号',shot.hdReview?.frames?.join('、')],
  ].filter(([label,value])=>detail(value)&&!record?.missing.includes(String(label)));
  return <section className="ss-notes" aria-label={shotNo(shot.id)+' 专业记录'}>
    <small className="ss-origin"><ScanLine aria-hidden/>{[record?.source,record?.hd&&'高清'+record.hd].filter(Boolean).join(' · ')||'未记录分析来源'}</small>
    {!!record?.reasons.length && <ul className="ss-warnings">{record.reasons.map((reason,i)=><li key={i}>{reason}</li>)}</ul>}
    {children}
    {rows.length>0?<dl>{rows.map(([key,value])=><div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>:
      <p className="ss-empty">未记录更多画面细节。</p>}
    {!!record?.missing.length&&<small>无独立记录　{record.missing.join('、')}</small>}
  </section>;
}

type JumpProps = {doc:SourceReport;part:number;locate:(id:string)=>void};
export function StoryMap({doc,part,locate}:JumpProps){
  const analysis=doc.storyAnalysis;
  const synopsis=cleanAction(analysis?.synopsis)||cleanAction(doc.summary);
  const local=doc.mode==='local';
  return <div className="ss-insights ss-plot">
    <h3>全片梗概</h3>
    <p>{synopsis||(local?'本机检测仅记录切点与可用的对白。需要画面剧情时，请使用支持音画分析的模型拉片。':'没有全片梗概，以下为已有分段记录。')}</p>
    {!!analysis?.cast?.length&&<details>
      <summary>人物与变化 · {analysis.cast.length}</summary>
      {analysis.cast.map((c,n)=><p key={n}><b>{c.name}</b>　{[c.role,c.arc].filter(Boolean).join(' · ')}</p>)}
    </details>}
    {!!analysis?.threads?.length&&<details>
      <summary>伏笔与回收 · {analysis.threads.length}</summary>
      {analysis.threads.map((t,n)=><p key={n}>
        <button type="button" onClick={()=>locate(t.setup)}>{shotNo(t.setup)}</button> → <button type="button" onClick={()=>locate(t.payoff)}>{shotNo(t.payoff)}</button>　{t.detail}
      </p>)}
    </details>}
    <h3>各段事件</h3>
    {doc.parts.map((p,n)=>{
      const scene=analysis?.scenes?.find(s=>s.index===n+1);
      const event=cleanAction(scene?.event)||cleanAction(p.event);
      return <button type="button" key={p.first} className="ss-finding" onClick={()=>locate(doc.shots[p.first-1].id)} aria-current={n===part||undefined}>
        <span><b>{two(n+1)}　{title(p.title)}</b><small>{time(p.start)} – {time(p.end)}　{p.last-p.first+1} 镜</small>
          {event&&<span>{event}</span>}{scene?.link&&<small>衔接　{scene.link}</small>}
        </span><ChevronRight aria-hidden/>
      </button>;
    })}
  </div>;
}

export function QualityView({doc,part,locate,issues,showIssues}:JumpProps & {issues:boolean;showIssues:()=>void}){
  const [whole,setWhole]=useState(true);
  const quality=doc.sourceQuality;
  if(!quality)return <div className="ss-insights"><p className="ss-empty">此版本没有质量报告。可以在逐镜分析中查看已保存的记录。</p></div>;
  const segment=quality.parts.find(p=>p.index===part+1);
  const counts=whole || !segment ? quality : segment;
  const lookup=new Map(doc.shots.map(s=>[s.id,s]));
  const flagged=quality.shots.filter(s=>(whole||s.part===part+1)&&s.reasons.length&&lookup.has(s.id));
  return <div className="ss-insights" key={issues?'issues':'quality'}>
    <div className="ss-scope" role="group" aria-label="报告范围">
      <button type="button" onClick={()=>setWhole(true)} aria-pressed={whole}>全片</button>
      {segment&&<button type="button" onClick={()=>setWhole(false)} aria-pressed={!whole}>第 {two(part+1)} 段</button>}
    </div>
    {issues?<><h3>待复核 · {flagged.length} 镜</h3>
      {!flagged.length && <p className="ss-empty">当前范围没有标记待复核的镜头。</p>}
      {flagged.map(s=>{
        const shot=lookup.get(s.id)!;
        return <button type="button" className="ss-finding" key={s.id} onClick={()=>locate(s.id)}>
          <span><b>{shotNo(s.id)}　{shot.title}</b><small>第 {two(s.part)} 段 · {time(shot.start)} · {s.source}</small>
            {s.reasons.map((r,i)=><span key={i}>{r}</span>)}</span><ChevronRight aria-hidden/>
        </button>})}
    </>:<>
      <h3>{analysisLabel(doc)}</h3>
      <p>{counts.total} 镜　·　高清复核 {counts.reviewed} 镜</p>
      {!whole&&segment?.method&&<p>分段依据　{segment.method}</p>}
      {!!counts.flagged&&<button type="button" className="ss-flag-link" onClick={showIssues}>
        <CircleAlert aria-hidden/>查看 {counts.flagged} 个待复核镜头 <ChevronRight aria-hidden/>
      </button>}
      {whole&&!!quality.notes.length&&<ul className="ss-warnings">{quality.notes.map((n,i)=><li key={i}>{n}</li>)}</ul>}
      <h3>字段覆盖</h3>
      <small>按独立字段有记录的镜头计数，内容准确性仍需结合原片核对。</small>
      <ul className="ss-fields">{counts.fields.map(f=><li key={f.key}>
        <span>{f.label}</span><progress aria-label={f.label} value={f.count} max={counts.total}/><span>{f.count} / {counts.total}</span>
      </li>)}</ul>
    </>}
  </div>;
}
