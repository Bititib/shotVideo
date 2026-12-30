import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, ChevronDown, CircleAlert, Download, Film, Loader2, Play } from 'lucide-react';
import { cleanAction } from '../../../shared/storyScenes.mjs';
import { analysisLabel, QualityView, ShotNotes, SourceFrames, shotNo, StoryMap, time, title, two, type SourceReport as Report } from './SourceInsights';
import './source-study.css';

const views={shots:'逐镜分析',story:'剧情脉络',quality:'质量报告',issues:'待复核'} as const;

function findShot(doc:Report,id:string) {
  const normalized=(v:string)=>v.replace(/^S/i,'').replace(/^0+(?=\d)/,'');
  const pos=doc.shots.findIndex(s=>normalized(s.id)===normalized(id))+1;
  const part=doc.parts.findIndex(p=>p.first<=pos&&p.last>=pos);
  if(part<0)return;
  return {part,n:pos-doc.parts[part].first};
}

export function SourceStudy({id,source,initial,api,next,assets,fallback}:{
  id:string;source:string;initial:number;api:<T>(url:string)=>Promise<T>;next:(part:number)=>void;assets?:(part:number)=>void;
  fallback?:{shots:Report['shots'];duration:number;title:string};
}){
  const [doc,setDoc]=useState<Report>();
  const [failure,setFailure]=useState('');
  const [index,setIndex]=useState(initial);
  const [selected,setSelected]=useState(0);
  const [expanded,setExpanded]=useState(false);
  const [view,setView]=useState<keyof typeof views>('shots');
  const pending=useRef<number|null>(null);
  const video=useRef<HTMLVideoElement>(null);
  const rail=useRef<HTMLDivElement>(null);
  const list=useRef<HTMLDivElement>(null);
  const url='/projects/'+id+'/delivery';
  useEffect(()=>{
    let live=true;
    function receive(d:Report){
      if(!live)return;
      const query=new URLSearchParams(window.location.search);
      const address=findShot(d,query.get('shot')||'');
      if(address){
        setIndex(address.part);setSelected(address.n);
        pending.current=address.n;
        setExpanded(true);
      }
      setDoc(d);
    }
    if(fallback){
      receive({shots:fallback.shots,version:0,parts:[{first:1,last:fallback.shots.length,title:fallback.title,start:0,end:fallback.duration}]});
    }else api<Report>(url+'?source=1').then(receive).catch(e=>{if(live)setFailure(e.message)});
    return ()=>{live=false};
  },[url]);
  const i=doc?.parts[index]?index:0;
  const p=doc?.parts[i];
  const shots=doc?.shots.slice((p?.first||1)-1,p?.last)||[];
  const active=shots[selected]||shots[0];
  useEffect(()=>{
    if(!doc)return;
    const reveal=()=>rail.current?.querySelector('[aria-current]')?.scrollIntoView?.({block:'nearest',inline:'nearest'});
    reveal();
    window.addEventListener('resize',reveal);
    return ()=>window.removeEventListener('resize',reveal);
  },[doc,i]);
  useEffect(()=>{
    const container=list.current;
    const row=container?.querySelector<HTMLElement>('[aria-current]');
    if(!container || !row)return;
    // Keep playback inside the shot list without scrolling the entire page.
    const box=container.getBoundingClientRect(),active=row.getBoundingClientRect();
    if(expanded || active.top<box.top || active.bottom>box.bottom)container.scrollTop+=active.top-box.top;
  },[doc,i,selected,view,expanded]);
  if(failure)return <div role="alert">{failure}</div>;
  if(doc && (!p || !active))return <div role="status">暂无可用的剧情段，等待拉片结果。</div>;
  if(!doc || !p || !active)return <div className="ss-loading" role="status"><Loader2 className="spin"/>读取拉片记录…</div>;
  const quality:Report['sourceQuality']=doc.sourceQuality;
  const record=new Map((quality?.shots||[]).map(s=>[s.id,s] as const));
  const current=quality?.parts.find(q=>q.index===i+1);
  const local=doc.mode==='local';
  function updateUrl(part:number,shot?:string){
    const address=new URL(window.location.href);
    address.searchParams.set('part',String(part+1));
    if(shot)address.searchParams.set('shot',shot);
    else address.searchParams.delete('shot');
    window.history.replaceState(window.history.state,'',address);
  }
  const path=source.replace(/\/source(?:\?.*)?$/,'');
  const clip=doc.version?path+'/delivery/clip/'+(i+1)+'?version='+doc.version:source;
  const choose=(part:number,n=0,open=false)=>{
    const position=doc.parts[part].first-1+n;
    const target=doc.shots[position];
    if(!target)return;
    setIndex(part);setSelected(n);setExpanded(open);
    if(open)setView('shots');
    updateUrl(part,open?target.id:undefined);
    if(part!==i || !video.current?.readyState)pending.current=n;
    else{
      pending.current=null;
      video.current.currentTime=Math.max(0,target.start-p.start);
    }
  };
  const locate=(id:string)=>{
    const target=findShot(doc,id);
    if(target)choose(target.part,target.n,true);
  };
  return <section className="ss" aria-label="原片拉片">
    <header className="ss-head">
      <h1>原片拉片</h1><span>{time(doc.shots.at(-1)!.end)} · {doc.parts.length} 段 · {doc.shots.length} 镜
        <small>{analysisLabel(doc)}{quality&&quality.reviewed>0?' · 高清复核 '+quality.reviewed+' 镜':''}</small>
      </span>
      {!!doc.version&&<a href={path+'/delivery/archive?version='+doc.version+(quality?'&quality=1':'')} download><Download/>导出拉片</a>}
      <button className={'ss-action'+(assets?' ss-secondary':'')} onClick={()=>next(i+1)}>进入剧情改编 <ArrowRight/></button>
      {assets&&<button className="ss-action" onClick={()=>assets(i+1)}>直接制作资产 <ArrowRight/></button>}
    </header>
    <div className="ss-work">
      <aside><h2>{local?'检测分段':'剧情分段'} <small>{doc.parts.length}</small></h2>
        <div className="ss-parts" ref={rail}>{doc.parts.map((item,n)=>
          <button key={item.first} aria-current={n===i?'true':undefined} onClick={()=>choose(n)}>
            <img alt="" loading="lazy" src={path+'/original/'+doc.shots[item.first-1].id}/>
            <div><b>{two(n+1)}　{title(item.title)}</b><small>{time(item.start)} – {time(item.end)}　{item.last-item.first+1} 镜</small></div>
          </button>)}</div>
      </aside>
      <div className="ss-center">
        <h2><Film/>第 {two(i+1)} 段 · {title(p.title)}</h2>
        <video key={clip} ref={video} src={clip} controls playsInline preload="metadata" aria-label="原片片段"
          onLoadedMetadata={e=>{
            const n=pending.current;
            pending.current=null;
            if(n!==null&&shots[n])e.currentTarget.currentTime=Math.max(0,shots[n].start-p.start);
          }}
          poster={path+'/original/'+shots[0].id} onTimeUpdate={e=>{
            if(pending.current!==null)return;
            // Browsers may round seek positions to microseconds at a frame boundary.
            const t=p.start+e.currentTarget.currentTime+0.00001;
            const n=shots.findIndex(s=>t>=s.start && t<s.end);
            if(n>=0&&n!==selected){
              setSelected(n);
              if(expanded){setExpanded(false);updateUrl(i);}
            }
          }}/>
        <div className="ss-track">{shots.map((s,n)=><button key={s.id} style={{flexGrow:s.end-s.start}} aria-current={selected===n?'true':undefined}
          onClick={()=>choose(i,n,true)} title={shotNo(s.id)+' '+s.title} aria-label={'跳到 '+shotNo(s.id)}/>)}</div>
        <small>{shotNo(active.id)}　{active.title} · {Number((active.end-active.start).toFixed(2))} 秒</small>
      </div>
      <article aria-label="原片记录">
        <div className="ss-views" role="group" aria-label="原片分析视图">
          {(Object.keys(views) as (keyof typeof views)[]).map(v=>
            v==='issues'&&!quality?null:
            <button key={v} type="button" aria-pressed={v===view} onClick={()=>setView(v)}>
              {views[v]}{v==='issues'&&quality&&<span>{quality.flagged}</span>}
            </button>)}
        </div>
        {view==='story'?<StoryMap doc={doc} part={i} locate={locate}/>:
          view!=='shots'?<QualityView doc={doc} part={i} locate={locate} issues={view==='issues'} showIssues={()=>setView('issues')}/>:<>
        <small className="ss-current-source">{local?'本机检测只提取切点与可用对白，无画面剧情分析。':
          [current?.method||p.method,record.get(active.id)?.source||'原片记录'].filter(Boolean).join(' · ')}</small>
        <div className="ss-shots" ref={list}>{shots.map((s,n)=>{
          const lines=doc.lines?.filter(l=>l.shotIds?.includes(s.id) || (!l.shotIds?.length&&l.end>s.start&&l.start<s.end));
          const dialogue=lines?.map(l=>[l.speaker,l.text].filter(Boolean).join('　')).join(' / ')||s.caption;
          const language=[s.shotSize,s.angle,s.camera==='auto'?'':s.camera].filter(Boolean).join(' · ');
          const action=cleanAction(s.action);
          const item=record.get(s.id);
          const showing=expanded&&n===selected;
          return <div className="ss-row" key={s.id}>
          <button type="button" aria-expanded={showing} aria-current={n===selected?'true':undefined}
            onClick={()=>showing?setExpanded(false):choose(i,n,true)}>
            <div className="ss-thumb"><img src={path+'/original/'+s.id} alt="" loading="lazy"/><Play/></div>
            <div><b><em>{shotNo(s.id)}</em> {s.title}{!!item?.reasons.length&&<CircleAlert className="ss-alert" aria-label="待复核"/>}</b><small>{time(s.start)} · {Number((s.end-s.start).toFixed(2))} 秒{language?'　'+language:''}</small>
              {action&&<p>{action}</p>}{dialogue&&<blockquote>{dialogue}</blockquote>}
              {selected===n&&s.audio&&<small>声音　{s.audio}</small>}
              <span className="ss-more">{showing?'收起':'专业记录'}<ChevronDown aria-hidden/></span>
            </div>
          </button>{showing&&<ShotNotes doc={doc} shot={s} record={item}>
            {!!doc.version&&<SourceFrames shotId={s.id} url={url} api={api} seek={absolute=>{
              if(!video.current || absolute<s.start-0.002 || absolute>=s.end)return;
              pending.current=null;
              video.current.pause();
              video.current.currentTime=Math.max(0,absolute-p.start);
            }}/>}
          </ShotNotes>}</div>;
        })}</div></>}
      </article>
    </div>
  </section>;
}
