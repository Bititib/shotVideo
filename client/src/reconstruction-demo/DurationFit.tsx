import React, { useEffect, useRef, useState } from 'react';
import { Check, Clock3, Loader2, X } from 'lucide-react';
import { durationLabel, modelSeconds } from '../../../shared/segmentGeneration.mjs';
import './duration-fit.css';

type Unit={parent:number;title:string;first:string;last:string;seconds:number;billed?:number;images:number;rewrite?:boolean;problem?:string};
type Trial={token:string;original:number;parts:Unit[]};
type Props<T>={
  project:string; model:{id:string;name:string;real?:boolean}; ratio?:string; resolution?:string;
  active:number; currentLimit?:number; locked:boolean;
  api:<R>(url:string,body:object)=>Promise<R>; onChange:(next:T)=>void;
};
const fmt=(n:number)=>Number(n.toFixed(3));

export function DurationFit<T>({project,model,ratio,resolution,active,currentLimit,locked,api,onChange}:Props<T>){
  const ref=useRef<HTMLDialogElement>(null);
  const [open,setOpen]=useState(false);
  const [seconds,setSeconds]=useState(String(currentLimit||15));
  const [restore,setRestore]=useState(false);
  const [trial,setTrial]=useState<Trial>();
  const [problem,setProblem]=useState('');
  const [saving,setSaving]=useState(false);
  const path='/projects/'+project+'/delivery/video-fit';
  const max=Number(seconds);
  const choices=modelSeconds(model,ratio,resolution);
  const request={model:model.id,resolution,maxSeconds:max,restore};
  const valid=restore || (model.real ? choices.length>0 : Number.isInteger(max) && max>=1 && max<=600);
  useEffect(()=>{
    if(!open)return;
    ref.current?.showModal();
    setTrial(undefined);
    setProblem('');
    if(!valid)return;
    let live=true;
    const timer=setTimeout(()=>{
      void api<Trial>(path,request).then(data=>{if(live)setTrial(data);}).catch(e=>{if(live)setProblem(e.message);});
    },120);
    return ()=>{live=false;clearTimeout(timer);};
  },[open,restore,seconds,model.id,resolution,ratio,project]);
  const groups=new Map<number,Unit[]>();
  for(const part of trial?.parts || []) groups.set(part.parent,[...(groups.get(part.parent)||[]),part]);
  const blocked=[...groups.values()].filter(group=>group.some(item=>item.problem));
  const total=trial?.parts.reduce((sum,p)=>sum+p.seconds,0)||0;
  const billed=trial?.parts.reduce((sum,p)=>sum+(p.billed||0),0)||0;
  const compatible=[...groups.values()].filter(group=>!group.some(item=>item.problem));
  const partial=blocked.length>0 && compatible.some(group=>group.length>1 || group[0].rewrite);
  const unchanged=trial && trial.parts.length===trial.original && !currentLimit && !trial.parts.some(p=>p.rewrite);
  const canApply=!!trial && valid && !saving && !problem && !unchanged && (!blocked.length || partial);
  async function apply(){
    if(!trial || !canApply)return;
    setSaving(true);
    try{
      const state=await api<T>(path,{...request,apply:true,partial,token:trial.token});
      ref.current?.close();
      onChange(state);
    }catch(e){setProblem((e as Error).message);}
    finally{setSaving(false);}
  }
  return <>
    <button className="sv-btn" type="button" disabled={locked} onClick={()=>{setRestore(false);setOpen(true);}}>
      <Clock3 size={15}/>{currentLimit ? '已适配 '+currentLimit+' 秒' : '时长适配'}
    </button>
    {open && <dialog className="fit-dialog" ref={ref} aria-label="视频模型时长适配" onClose={()=>setOpen(false)}
      onCancel={e=>{if(saving)e.preventDefault();}}>
      <header>
        <div><h3>视频模型时长适配</h3>
          <p>{model.real ? model.name+' · '+durationLabel(model,ratio,resolution)+' · '+resolution : '本地试算 · 可模拟不同的单次时长上限'}</p></div>
        <button type="button" className="sv-link" aria-label="关闭试算" disabled={saving} onClick={()=>ref.current?.close()}><X size={18}/></button>
      </header>
      <div className="fit-options">
        {!model.real && !restore && <>
          <span>单次上限</span>
          {[5,8,10,15,30].map(n=><button key={n} type="button" className="fit-chip" disabled={saving}
            aria-pressed={max===n} onClick={()=>setSeconds(String(n))}>{n} 秒</button>)}
          <label><input aria-label="自定义单次秒数" type="number" min="1" max="600" disabled={saving}
            value={seconds} onChange={e=>setSeconds(e.target.value)}/> 秒</label>
        </>}
        {!!currentLimit && <button className="fit-chip" type="button" disabled={saving} aria-pressed={restore}
          onClick={()=>setRestore(!restore)}>{restore?'返回试算':'恢复原稿分段'}</button>}
      </div>
      <p className="fit-explain">优先整段生成。超长时沿完整镜头和对白间隙切分。只调整视频制作方案，保留整段导演稿、已有版本和原片。</p>
      {!valid ? <p role="alert">{model.real?'当前画幅与分辨率没有可用时长，请更换规格。':'请输入 1 到 600 之间的整数。'}</p> :
        problem ? <p role="alert">{problem}</p> : !trial ? <p role="status">正在核对镜头和对白…</p> : <>
        <div className="fit-count" role="status">
          <strong>{trial.original} 段剧情</strong>
          <span>{fmt(total)} 秒</span>
          {blocked.length ? <b>{blocked.length} 段需调整</b> :
            <strong>{restore?'恢复后 ':''}{trial.parts.length} 条视频{model.real && !restore ? ' · 计费时长 '+fmt(billed)+' 秒':''}</strong>}
        </div>
        <div className="fit-list" aria-label="各段时长方案">
          {[...groups.entries()].map(([index,items])=>{
            const issue=items.find(p=>p.problem)?.problem;
            return <div key={index} className="fit-item" aria-current={index===active}>
              <div><strong>{String(index+1).padStart(2,'0')}　{items[0].title}</strong>
                <span>{items.map(p=>p.seconds).join(' + ')} 秒</span></div>
              {issue ? <small role="alert">{issue}</small> : items[0].rewrite ? <small>新时长可容纳原镜，应用后请先在拉片分析中精修本段。</small> : <small>
                {items.map(p=>(p.first===p.last?'S'+p.first:'S'+p.first+'–S'+p.last)+' · '+p.images+' 张图'+
                  (p.billed && p.billed!==p.seconds?' · 按 '+p.billed+' 秒计费':'')).join('　/　')}
              </small>}
            </div>;
          })}
        </div>
      </>}
      <footer><small>{partial ? '其余 '+blocked.length+' 段保留整稿，待调整后再生成。' : unchanged && !blocked.length ? '全部可整段生成，无需调整。' : '试算和应用均不调用模型，不产生费用。'}</small>
        <button type="button" className="sv-btn sv-primary" disabled={!canApply}
          onClick={()=>void apply()}>{saving?<Loader2 size={15} className="spin"/>:<Check size={15}/>}{restore?'确认恢复':partial?'仅应用 '+compatible.length+' 段':'应用到分段视频'}</button>
      </footer>
    </dialog>}
  </>;
}
