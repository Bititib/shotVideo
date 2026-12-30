import React, { useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, ChevronDown, Clapperboard, ImagePlus, Loader2, Plus, SlidersHorizontal, WandSparkles, X } from 'lucide-react';
import { MOBILE_IMAGE_ACCEPT } from '../utils/imageNormalization';
import { AuditSwitch, QualitySettings, DirectorInputs, cost, emptyDirector, referenceJpeg, referenceProblem, type Model } from './AutoDelivery';
import { bindChanges, categories, sourceAssets, type AnalyzedProject, type Category, type Change } from './Replacements';
import './after-analysis.css';

type Timing={model:string;name:string;real:boolean;resolution?:string;label:string;seconds:number[];
  controls:React.ReactNode;resolutionPicker?:React.ReactNode};
type Props={
  project:AnalyzedProject; version:number; models:Model[]; videoTiming?:Timing; disabled:boolean;
  allowDialogue:boolean; preview:boolean; onStart:(body:Record<string,unknown>)=>void;
  onBack?:()=>void; parts?:number; analysisModel?:string; onDirty?:(changed:boolean)=>void; error?:string;
};
const kinds=Object.keys(categories) as Category[];

export function AssetSummary({entries}:{entries:AnalyzedProject['plan']['characters']}){
  return <div><span><Check/> 拉片完成</span>{kinds.map(k=>
    <b key={k}>{categories[k]} {entries.filter(e=>(e.kind||'person')===k).length}</b>)}</div>;
}

export function AfterAnalysis({project,models,version,videoTiming:timing,disabled,allowDialogue,preview,onStart,onBack,parts,analysisModel,onDirty,error}:Props){
  const entries=useMemo(()=>sourceAssets(project),[project.plan,project.assets]);
  const counts=Object.fromEntries(kinds.map(k=>[k,entries.filter(e=>e.kind===k).length]));
  const [category,setCategory]=useState<Category>(kinds.find(k=>counts[k])||'person');
  const [rows,setRows]=useState<Change[]>([]);
  const [mode,setMode]=useState<'adapt'|'replicate'>('adapt');
  const [director,setDirector]=useState(emptyDirector);
  const [processing,setProcessing]=useState('');
  const [fileError,setFileError]=useState('');
  const [advanced,setAdvanced]=useState(false);
  const [quality,setQuality]=useState(true);
  const [audit,setAudit]=useState(false);
  const [dialogue,setDialogue]=useState<boolean>();
  const [chosen,setChosen]=useState('');
  const [permission,setPermission]=useState('');
  const [showPlan,setShowPlan]=useState(false);
  const [requestKey]=useState(()=>crypto.randomUUID());
  const summary=useRef<HTMLDivElement>(null);
  const channels=models.filter(m=>m.real);
  const model=chosen?channels.find(m=>m.id===chosen):channels.find(m=>m.id===analysisModel)||
    channels.find(m=>m.id==='gemini-auto')||channels.find(m=>/gemini/i.test(m.id))||channels[0];
  const full=mode==='replicate';
  const {director:bound,issue}=bindChanges(rows,full?emptyDirector:director);
  const rewrite=quality&&allowDialogue&&(dialogue??!!rows.length);
  const key=JSON.stringify([project.id,version,model?.id,model?.rate,model?.billingType,mode,timing?.model,timing?.resolution,timing?.label,quality,audit,rewrite]);
  const blocked=(!model?'需要可用的导演稿模型，请在高级设置中检查。':
    full&&!timing?'当前没有可用的分段视频模型。':
    timing?.real&&!timing.seconds.length?'该视频模型不支持当前画幅或分辨率，请更换模型或规格。':issue||referenceProblem(bound.images));
  const locked=!!processing||disabled;
  const allowed=!locked&&!blocked&&(preview||permission===key);
  const picked=rows.length>0||!!director.brief.trim()||!!director.bindings||!!director.images.length;
  React.useEffect(()=>{onDirty?.(picked);return ()=>onDirty?.(false);},[onDirty,picked]);
  React.useEffect(()=>{if(showPlan)summary.current?.scrollIntoView?.({block:'nearest'});},[showPlan]);
  function reset(){setPermission('');setShowPlan(false);}
  function update(row:Change,change:Partial<Change>){
    setRows(list=>list.map(r=>r.sourceRoleId===row.sourceRoleId?{...r,...change}:r));reset();setFileError('');
  }
  function remove(id:string){setRows(rows.filter(r=>r.sourceRoleId!==id));reset();setFileError('');}
  async function upload(row:Change,file?:File){
    if(!file||locked)return;
    setProcessing(row.sourceRoleId);setFileError('');reset();
    try{update(row,{image:await referenceJpeg(file)});}
    catch(e){setFileError('添加参考图失败，'+(e as Error).message);}
    finally{setProcessing('');}
  }
  function submit(){
    if(!allowed||!model)return;
    if(preview){
      if(showPlan)summary.current?.scrollIntoView?.({block:'nearest'});
      else setShowPlan(true);
      return;
    }
    onStart({version,workflow:mode,requestKey,analysisModel:model.id,
      ...(timing?{production:{segment:true,video:timing.model,resolution:timing.resolution}}:{}),
      director:{...bound,strategy:'compose',...(quality?{quality:true,auditAfter:true,...(rewrite?{adaptDialogue:true}:{})}:audit?{auditAfter:true}:{})}});
  }
  const visible=entries.filter(e=>e.kind===category);
  return <section className="pa" aria-label="基于拉片结果创作">
    <header className="pa-header">
      <div><h1>拉片资产</h1><span>{parts?parts+' 段剧情 · ':''}{project.plan.shots.length} 个镜头 · {entries.length} 项资产</span></div>
      {onBack&&<button type="button" disabled={locked} onClick={onBack}><ArrowLeft/>查看分镜</button>}
    </header>
    <div className="pa-columns">
      <div className="pa-library">
        <div className="pa-filters" role="group" aria-label="资产分类">
          {kinds.map(k=><button key={k} type="button" aria-pressed={category===k} onClick={()=>setCategory(k)}>{categories[k]}<span>{counts[k]}</span></button>)}
        </div>
        <p>{category==='person'||category==='product'?'选择要替换的原片资产，未选中的保持不变。':'这些资产会随分镜沿用，可在「资产制作」中修改。'}</p>
        <div className="pa-grid">
          {visible.map(item=>{
            const {id,kind,name,count,image,reference}=item;
            const active=rows.some(r=>r.sourceRoleId===id);
            const editable=kind==='person'||kind==='product';
            const content=<><div className="pa-frame">
              <span>{categories[kind]}</span>
              {image&&<img key={image} src={image} loading="lazy" alt={name+(item.adopted?'已采用图片':'原片画面')}
                onError={e=>{e.currentTarget.hidden=true;}}/>}
              {!!count&&<small>{count} 镜</small>}
              {active&&<i><Check/></i>}
            </div>
            <div className="pa-caption"><strong>{name}</strong>{editable&&(active?<Check/>:<Plus/>)}</div></>;
            const hint=[name,item.appearance,reference?'原片镜头 S'+reference:'未关联分镜'].filter(Boolean).join(' · ');
            return editable?<button type="button" key={id} className="pa-card" title={hint} aria-label={(active?'移除替换':'替换')+name} aria-pressed={active}
              disabled={locked||!count||(!active&&rows.length>=16)}
              onClick={()=>{
                if(active)return remove(id);
                setRows([...rows,{kind,sourceRoleId:id,from:name,to:''}]);reset();
              }}>{content}</button>:<div className="pa-card" key={id} title={hint}>{content}</div>;
          })}
        </div>
        {!visible.length&&<p className="pa-empty">本次拉片没有识别到{categories[category]}。可在「资产制作」中补充。</p>}
      </div>
      <fieldset disabled={locked} className="pa-settings" onChangeCapture={e=>{if((e.target as HTMLInputElement).name!=='pa-permission')reset();}}>
        <div>
          <h2>创作方式</h2>
          <div className="pa-modes" role="radiogroup" aria-label="创作方式">
            {(['adapt','replicate'] as const).map(value=><label key={value} className={value===mode?'active':''}>
              <input type="radio" name="pa-mode" checked={mode===value} onChange={()=>{setMode(value);reset();}}/>
              {value==='adapt'?<><WandSparkles/>改编</>:<><Clapperboard/>复刻</>}
            </label>)}
          </div>
          <p>{full?'沿用原片剧情，确认视频报价后按段生成并合成。':'按剧情生成整段导演稿，确认后再制作视频。'}</p>
        </div>
        <div>
          <h2>替换内容 <small>{rows.length?rows.length+' 项':'可选'}</small></h2>
          {!rows.length&&<p className="pa-keep">保留原片人物和商品</p>}
          {rows.map(row=>{
            const {from,sourceRoleId:id}=row;
            const asset=entries.find(e=>e.id===id);
            return <div className="pa-replace" key={id}>
              <div><strong>{from}</strong><small>{categories[row.kind]} · 关联 {asset?.count} 镜</small>
                <button type="button" aria-label={'取消替换'+from} onClick={()=>remove(id)}><X/></button>
              </div>
              <div className="pa-entry">
                <input autoFocus maxLength={480} value={row.to} placeholder={row.kind==='person'?'输入新人物设定或添加图片':'输入新商品名称或添加图片'}
                  aria-label={'替换后的'+from} onChange={e=>update(row,{to:e.target.value})}/>
                <label className="pa-file" title="添加或更换参考图">
                  <input type="file" aria-label={from+'参考图'} accept={MOBILE_IMAGE_ACCEPT} disabled={!row.image&&bound.images.length>=8}
                    onChange={e=>{void upload(row,e.target.files?.[0]);e.target.value='';}}/>
                  {processing===id?<Loader2 className="spin"/>:row.image?<img alt={from+'的新参考图'} src={row.image}/>:<><ImagePlus/>参考图</>}
                </label>
                {row.image&&<button type="button" aria-label={'移除'+from+'参考图'} onClick={()=>update(row,{image:undefined})}><X/></button>}
              </div>
            </div>;
          })}
          {fileError&&<p role="alert">{fileError}</p>}
        </div>
        {!full&&<label className="pa-brief">改编要求 <small>可选</small>
          <textarea rows={2} aria-label="改编要求" maxLength={12000} placeholder="例如，保留原片节奏，结尾增加商品特写。"
            value={director.brief} onChange={e=>setDirector({...director,brief:e.target.value})}/>
        </label>}
        {timing&&<div className="pa-model">{timing.controls}<p>{timing.real?'按模型支持的时长自动匹配剧情段。':'本地预演仅展示原片节奏。'}</p></div>}
        <div className="pa-more">
          <button type="button" className="pa-toggle" aria-expanded={advanced} onClick={()=>setAdvanced(!advanced)}>
            <SlidersHorizontal/>高级设置<ChevronDown/></button>
          {advanced&&<div className="pa-extra">
            <label>导演稿模型<select value={model?.id||''} onChange={e=>setChosen(e.target.value)}>
              {channels.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
            </select></label>
            {timing?.resolutionPicker}
            {!full&&<DirectorInputs hideBrief imageLimit={8-rows.filter(r=>r.image).length} value={director} disabled={locked}
              loading={!!processing} onLoading={v=>setProcessing(v?'more':'')} onChange={v=>{setDirector(v);reset();}}/>}
            <QualitySettings enabled={quality} disabled={locked} canAdapt={allowDialogue} adaptDialogue={rewrite}
              onDialogue={setDialogue} onChange={v=>{setQuality(v);setDialogue(undefined);setAudit(false);}}/>
            {!quality&&<AuditSwitch enabled={audit} disabled={locked} onChange={setAudit}/>}
          </div>}
        </div>
        {blocked&&!(advanced&&!full&&blocked===referenceProblem(director.images))&&<p role="alert">{blocked}</p>}
        {error&&<p role="alert">{error}</p>}
        {!preview&&model&&!blocked&&<div className="pa-charge">
          <p>{model.name} · {cost(model)}导演稿编排{quality?'、全片统筹、补写与二次审校':audit?'与审校':''}{rewrite?'、对白改编':''}按批计费。{full&&timing?.real?'生成视频前另行确认报价。':''}</p>
          <label><input type="checkbox" name="pa-permission" checked={permission===key} onChange={e=>setPermission(e.target.checked?key:'')}/>
            确认发送已有分镜、对白和创作要求{bound.images.length?'及 '+bound.images.length+' 张参考图':''}，同意上述费用</label>
        </div>}
        <div className="pa-submit">
          <small>{preview?'仅本地预览，不调用模型或计费':'沿用已有拉片结果'}</small>
          <button type="button" disabled={!allowed} onClick={submit}>{preview?'预览创作方案':full?'开始全自动复刻':'开始改编精修'}<ArrowRight/></button>
        </div>
        {preview&&showPlan&&<div className="pa-summary" ref={summary} role="status">
          <strong>{full?'复刻':'改编'}方案 · {timing?.name} {timing?.label}</strong>
          {rows.map(row=><p key={row.sourceRoleId}>{row.from} → {row.to||'新参考图'} · {entries.find(e=>e.id===row.sourceRoleId)?.count} 镜</p>)}
          {!full&&director.brief.trim()&&<p>{director.brief}</p>}
          <p>{rows.length?'其余资产保持不变。':'沿用原片全部资产。'}{quality?'全片统筹并二次审校。':''}{rewrite?'按需改编对白。':'保留原声对白。'}{full?'确认报价后分段出片。':'交付整段导演稿。'}</p>
          <small>未运行模型，已有拉片结果不含本次修改。</small>
        </div>}
      </fieldset>
    </div>
  </section>;
}
