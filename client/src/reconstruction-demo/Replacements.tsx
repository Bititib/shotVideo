import React, { useRef, useState } from 'react';
import { ArrowRight, ImagePlus, Loader2, Package, Plus, UserRound, X } from 'lucide-react';
import { MOBILE_IMAGE_ACCEPT } from '../utils/imageNormalization';
import { referenceJpeg, type Director } from './AutoDelivery';

const kinds = {
  person:{label:'人物',icon:UserRound,source:'例如，男主角',target:'新人物的名字或外貌'},
  product:{label:'商品',icon:Package,source:'例如，桌上的饮料',target:'新商品的品牌或包装'},
};
type Kind = keyof typeof kinds;
export type Change = {id:number;kind:Kind;from:string;to:string;image?:string};
const maxRows=16;

export function bindChanges(rows:Change[], base:Director){
  const images=base.images.slice();
  const replacements:NonNullable<Director['replacements']>=[];
  const instructions:string[]=[];
  const counts={person:0,product:0};
  let issue='';
  for(const row of rows){
    const {kind,image}=row;
    const from=row.from.trim(), to=row.to.trim();
    const n=++counts[kind];
    const name=kinds[kind].label;
    if(!from&&!to&&!image)continue;
    if(!to&&!image)issue||='请为'+name+' '+n+' 填写替换目标或添加参考图。';
    if([from,to].some(v=>v.includes('@视频')))issue||='请勿在替换内容中使用原片保留标签。';
    const tag=image?'@'+name+n:'';
    if(image)images.push({tag,dataUrl:image,description:(to||'图中的'+name)+'，用于替换'+(from||'原片'+name)});
    replacements.push({kind,from,to,tag});
    instructions.push('将'+(from?'原片'+name+'「'+from+'」':'原片中的'+name)+'替换为'+
      (to?'「'+to+'」':'参考图中的'+name)+(tag?'，外观以 '+tag+' 为准':'')+'。');
  }
  if(images.length>8)issue='替换图和其他参考图合计最多 8 张。';
  const brief=[base.brief,...instructions].filter(Boolean).join('\n');
  if(brief.length>12000)issue='改编和替换要求合计不能超过 12000 字。';
  if(!replacements.length)return {director:base,issue,hasChanges:false};
  return {director:{...base,brief,images,replacements},issue,hasChanges:true};
}

export function Replacements({rows,setRows,onLoading,otherImages}:{
  rows:Change[];setRows:(rows:Change[])=>void;onLoading:(v:boolean)=>void;otherImages:number;
}){
  const next=useRef(rows.reduce((n,row)=>Math.max(n,row.id+1),1));
  const [loading,setLoading]=useState<number>();
  const [error,setError]=useState('');
  const full=otherImages+rows.filter(r=>r.image).length>=8;
  const counts={person:0,product:0};
  function update(row:Change, patch:Partial<Change>){
    setRows(rows.map(r=>r===row?{...r,...patch}:r));setError('');
  }
  async function upload(row:Change,file?:File){
    if(!file||loading)return;
    if(full&&!row.image){setError('最多添加 8 张参考图。');return;}
    setLoading(row.id);setError('');onLoading(true);
    try{update(row,{image:await referenceJpeg(file)});}
    catch(e){setError('图片添加失败，'+(e as Error).message);}
    finally{setLoading(undefined);onLoading(false);}
  }
  return <section className="vd-changes" aria-label="替换内容">
    <div className="vd-section-head"><strong>替换内容</strong><small>可选</small></div>
    <div className="vd-add">
      {(Object.keys(kinds) as Kind[]).map(kind=>{
        const {label,icon:Icon}=kinds[kind];
        return <button type="button" key={kind} aria-label={'替换'+label} disabled={rows.length>=maxRows}
          onClick={()=>setRows([...rows,{id:next.current++,kind,from:'',to:''}])}>
          <Icon size={18}/>替换{label}<Plus size={16}/></button>;
      })}
    </div>
    {rows.map(row=>{
      const {label,icon:Icon,source,target}=kinds[row.kind];
      const name=label+' '+(++counts[row.kind]);
      return <div className="vd-row" key={row.id}>
        <div className="vd-row-header"><Icon size={15}/><b>{name}</b>
          <button aria-label={'移除'+name} type="button" onClick={()=>{setError('');setRows(rows.filter(r=>r!==row));}}><X size={16}/></button></div>
        <div className="vd-pair">
          <label>原{label}<input autoFocus aria-label={'原'+name} maxLength={480} placeholder={source} value={row.from} onChange={e=>update(row,{from:e.target.value})}/></label>
          <ArrowRight size={16} aria-hidden="true"/>
          <label>替换为<input aria-label={'替换后的'+name} maxLength={480} placeholder={target} value={row.to} onChange={e=>update(row,{to:e.target.value})}/></label>
          <label className={'vd-image'+(row.image?' has-image':'')} title={row.image?'更换参考图':'添加参考图'}>
            <input type="file" aria-label={name+' 参考图'} accept={MOBILE_IMAGE_ACCEPT} disabled={full&&!row.image}
              onChange={e=>{void upload(row,e.target.files?.[0]);e.target.value='';}}/>
            {loading===row.id?<Loader2 className="spin" size={18}/>:row.image?<img alt={name+' 参考图'} src={row.image}/>:<><ImagePlus size={16}/>参考图</>}
          </label>
        </div>
        {row.image&&<button className="vd-remove-image" type="button" aria-label={'移除'+name+' 参考图'} onClick={()=>update(row,{image:undefined})}>移除参考图</button>}
      </div>;
    })}
    {rows.length>0&&<small>填写新{counts.person&&counts.product?'人物或商品':counts.person?'人物':'商品'}或上传参考图。原片中有多个候选时，请写明原对象，无法匹配时可在资产制作中确认。</small>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
