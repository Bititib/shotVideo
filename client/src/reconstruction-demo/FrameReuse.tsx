import React from 'react';
import { canReuseSource } from '../../../shared/reconstructionSource.mjs';

type Picture = { confirmed?:boolean; outdated?:boolean; status:string; file?:string|null; input?:Record<string, any> };
type Shot = {id:string; title?:string; characters:string[]};
type Board = {
  id:string; hasSource?:boolean;
  plan:{characters:{id:string;name:string;kind?:string}[];shots:Shot[]}|null;
  assets:{frame:Record<string,Picture>;role:Record<string,Picture>;video:Record<string,Picture>};
  versions?:{frame?:Record<string,Picture[]>};
};
export type FramePolicy = 'reuse'|'original'|'assets';
export type SourceRequest = {frameSource:'original'} | {frameSource:'generated';frameShotId?:string} | {frameSource:'asset';assetId:string};
type Option = { key:string; label:string; src:string; request:SourceRequest };
const usable=(a?:Picture)=>!!a?.file && a.confirmed && a.status==='completed' && !a.outdated;

export function resolveFrame(project:Board,shot:Shot,policy:FramePolicy,override?:string) {
  const {assets, plan}=project;
  const frame=assets.frame[shot.id];
  const own:Option|undefined = usable(frame) ? {key:'self',label:'本镜首帧',src:frame.file!,request:{frameSource:'generated'}} : undefined;
  const original:Option|undefined = project.hasSource && canReuseSource(plan,shot) ? {key:'original',label:'原片画面',
    src:'/demo/projects/'+project.id+'/original/'+encodeURIComponent(shot.id),request:{frameSource:'original'}} : undefined;
  const refs:Option[]=[];
  // A replacement product has to take precedence over the old packaging in
  // the source video. Keep normal shot composition for scenes with no swap.
  let product:Option|undefined;
  for (const id of shot.characters) {
    const a=assets.role[id], role=plan?.characters.find(c=>c.id===id);
    if (!usable(a) || !role) continue;
    const option:Option={key:'asset:'+id,label:'资产 · '+role.name,src:a.file!,request:{frameSource:'asset',assetId:id}};
    refs.push(option);
    if (role.kind==='product' && !product) product=option;
  }
  const defaults=policy==='original' ? original || own || product || refs[0]
    :policy==='assets' ? product || refs[0] || own || original
    :own || product || original || (refs.length===1 ? refs[0] : undefined);
  const options=[own,original,...refs].filter((opt):opt is Option=>!!opt);
  for (const other of plan?.shots || []) {
    const v=assets.frame[other.id];
    if(other.id!==shot.id && usable(v)) options.push({key:'shot:'+other.id,label:'S'+other.id+' · '+(other.title || '已确认首帧'),
      src:v.file!,request:{frameSource:'generated',frameShotId:other.id}});
  }
  const existing=assets.video[shot.id]?.outdated ? undefined : assets.video[shot.id]?.input;
  const last=existing?.frameSource==='asset' ? 'asset:'+existing.assetId
    :existing?.frameSource==='original' ? 'original' :existing?.frameShotId ? 'shot:'+existing.frameShotId
    :existing?.firstFrameTask ? 'self' : '';
  const choice=override ?? last;
  const selected = choice ? options.find(o=>o.key===choice) : defaults;
  const pending = (project.versions?.frame?.[shot.id] || []).some(v=>['running','queued','needs_review','result_error'].includes(v.status));
  const reason = pending ? '请先核对首帧任务' : selected ? '' : choice ? '画面已失效，请重新选择' : '请选择已有画面或补一张首帧';
  return {options,selected,choice,defaults,reason};
}

export function FrameChoice({source,shotId,onSelect,disabled}:{
  source:ReturnType<typeof resolveFrame>;shotId:string;onSelect:(value:string)=>void;disabled:boolean;
}) {
  return <>
    <select className="reuse-select" aria-label={'镜头 '+shotId+' 的视频参考画面'}
      value={source.choice} disabled={disabled} onChange={e=>onSelect(e.target.value)}>
      <option value="">自动 · {source.defaults?.label||'请选择'}</option>
      {source.choice&&!source.selected&&<option disabled value={source.choice}>请重新选择</option>}
      {source.options.map(o=><option key={o.key} value={o.key}>{o.label}</option>)}
    </select>
    {source.reason && <small className="reuse-warning">{source.reason}</small>}
  </>;
}
