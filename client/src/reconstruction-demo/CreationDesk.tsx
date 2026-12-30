import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight, Check, ChevronDown, CirclePlay, Clapperboard, FileVideo,
  Link2, Loader2, ScanLine, SlidersHorizontal, Upload, WandSparkles, Sparkles, RefreshCw, CircleCheck,
} from 'lucide-react';
import {
  AuditSwitch, QualitySettings, cost, directorFields, DirectorInputs, emptyDirector, referenceProblem,
  type Model,
} from './AutoDelivery';
import { Replacements, bindChanges, type Change } from './Replacements';
import './creation.css';
import './setup.css';

const choices = [
  { id:'analysis', title:'仅拉片分析', icon:ScanLine, action:'开始拉片分析' },
  { id:'adapt', title:'拉片改编精修', icon:WandSparkles, action:'开始改编精修' },
  { id:'replicate', title:'全自动复刻', icon:Clapperboard, action:'开始全自动复刻' },
] as const;
export type Workflow = typeof choices[number]['id'];
export type Launch = {
  workflow:Workflow; analysisModel:string; goal:number; limit:number; language:string;
  director?:string;
};
export type Staging =
  | { kind:'file'; file:File; operationId:string }
  | { kind:'sample' }
  | { kind:'link'; url:string };

type DeskProps = {
  embedded:boolean;
  source?:{id:string; title:string; source:string} | null;
  models:Model[];
  busy:string;
  stage:(input:Staging)=>void;
  launch:(input:Launch)=>void;
  production?:React.ReactNode;
  videoModel?:React.ReactNode;
  videoResolution?:React.ReactNode;
  productionReady:boolean;
  reuseFrames?:boolean;
  segmented?:boolean;
  videoTiming?:{label:string; seconds:number[]; real:boolean; controls:React.ReactNode; resolution?:React.ReactNode; name?:string};
  error?:string;
  productionNotice?:string;
  initialMode?:Workflow;
};

function FilmArt(){
  const key=React.useId().replace(/:/g,'');
  return <svg className="vc-art" viewBox="0 0 222 132" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id={key+'sky'} x1="0" x2="0.2" y2="1">
        <stop stopColor="#7165e5"/><stop offset=".57" stopColor="#c4acff"/><stop offset=".93" stopColor="#ffcfba"/>
      </linearGradient>
      <linearGradient id={key+'land'} x1="0" y1="0" x2="1" y2=".55">
        <stop stopColor="#4638ab"/><stop offset="1" stopColor="#8078ed"/>
      </linearGradient>
      <pattern id={key+'film'} width="10" height="8" patternUnits="userSpaceOnUse">
        <rect x="2" y="2" width="5.5" height="4.5" rx="1.1" fill="#fff"/>
      </pattern>
      <clipPath id={key+'clip'}><rect x="52" y="30" width="120" height="79" rx="9"/></clipPath>
    </defs>
    <g transform="rotate(-15 95 68)">
      <rect x="26" y="18" width="124" height="83" rx="8" fill="#ada6fd"/>
      <path d="M29 35h118v49H29z" fill="#c7c5ff"/>
      <path fill={'url(#'+key+'film)'} d="M33 24h110v8H33zm0 64h110v8H33z"/>
    </g>
    <g transform="rotate(12 144 61)">
      <rect x="78" y="14" width="114" height="84" rx="9" fill="#d1d7ff" stroke="#fff" strokeWidth="2"/>
      <path fill="#9faff9" d="M81 82l40-34 30 18 16-9 22 15v20H81z"/>
      <circle cx="172" cy="35" r="8" fill="#fff"/>
    </g>
    <g clipPath={'url(#'+key+'clip)'}>
      <rect x="52" y="30" width="120" height="79" fill={'url(#'+key+'sky)'}/>
      <circle cx="139" cy="61" r="13" fill="#fff0ca"/>
      <path d="M49 94L88 64l12 8 18-6 27 14 16-9 17 8v34H49z" fill="#9983e2"/>
      <path d="M47 69l23-9 35 24 21 9 57-29v49H47z" fill={'url(#'+key+'land)'}/>
      <path d="M48 97l34-15 42 20 57-16v26H48z" fill="#3c3599"/>
    </g>
    <rect x="51" y="29" width="122" height="81" rx="10" stroke="#fff" strokeWidth="3"/>
    <circle cx="112" cy="70" r="17.5" fill="white"/>
    <path d="M108 62.3a1.6 1.6 0 0 0-2.3 1.4v12.6a1.6 1.6 0 0 0 2.3 1.4l11-6.3a1.6 1.6 0 0 0 0-2.8z" fill="#6154d8"/>
    <path d="M32 13v12m-6-6h12m159 70v9m-5-4.5h10" stroke="#968aff" strokeWidth="2.4" strokeLinecap="round"/>
  </svg>;
}

function SourcePane({source,stage,busy,embedded,change,setChange,error,readOnly}:Pick<DeskProps,'source'|'stage'|'busy'|'embedded'|'error'>&{
  change:boolean;readOnly:boolean;setChange:(v:boolean)=>void;
}){
  const picker=useRef<HTMLInputElement>(null);
  const attempt=useRef<Extract<Staging,{kind:'file'}>|null>(null);
  const [link,setLink]=useState('');
  const [meta,setMeta]=useState('');
  const [portrait,setPortrait]=useState(false);
  const [drag,setDrag]=useState(false);
  const [problem,setProblem]=useState('');
  const max=embedded?'5 GB':'150 MB';
  useEffect(()=>{ setMeta('');setLink('');setProblem('');setChange(false);attempt.current=null; },[source?.id]);
  function selectFile(files:FileList|null){
    if(!files?.length||busy)return;
    if(files.length!==1){setProblem('每个项目使用一条原片，请选择一个视频。');return;}
    const file=files[0];
    if(!file.size||!(/\.(mp4|mov|webm|avi)$/i.test(file.name)||file.type.startsWith('video/'))){
      setProblem('请选取非空视频文件。');return;
    }
    if(file.size>(embedded?5120:150)*1048576){setProblem('视频大小超过 '+max+'，请更换素材。');return;}
    setProblem('');
    const last=attempt.current;
    if(!last||last.file!==file)attempt.current={kind:'file',file,operationId:crypto.randomUUID()};
    stage(attempt.current!);
  }
  const ready=source&&!change;
  const upload=busy.startsWith('正在上传原片');
  return <section className="vc-source" aria-labelledby="vc-source-heading">
    <div className="vc-label">
      <h2 id="vc-source-heading">{ready?'原片预览':'导入原片'}</h2>
      {readOnly?<small>本地预览</small>:ready?<button type="button" onClick={()=>setChange(true)}><RefreshCw size={14}/>更换原片</button>
        :source?<button type="button" onClick={()=>{setChange(false);setProblem('');}}>取消更换</button>
        :<button type="button" onClick={()=>{attempt.current=null;stage({kind:'sample'});}}><CirclePlay size={16}/>使用示例视频</button>}
    </div>
    {ready ? <>
      <div className="vc-media" data-portrait={portrait}>
        <video key={source.id} src={source.source} controls playsInline preload="metadata" aria-label="原片预览"
          onLoadedMetadata={e=>{
            const {duration,videoHeight,videoWidth}=e.currentTarget;
            setPortrait(videoHeight>videoWidth);
            if(Number.isFinite(duration))setMeta(String(Math.floor(duration/60)).padStart(2,'0')+':'+String(Math.floor(duration%60)).padStart(2,'0')+' · '+videoWidth+' × '+videoHeight);
          }}/>
      </div>
      <div className="vc-file"><FileVideo size={19}/><strong title={source.title}>{source.title}</strong><small>{meta}</small></div>
    </> : <>
      <input hidden type="file" ref={picker} accept="video/*" aria-label="上传原片"
        onChange={e=>{selectFile(e.target.files);e.target.value='';}}/>
      <button type="button" className={'vc-drop'+(drag?' is-over':'')} aria-label="选择视频"
        onDragOver={e=>{e.preventDefault();setDrag(true);}} onDragLeave={()=>setDrag(false)}
        onDrop={e=>{e.preventDefault();setDrag(false);selectFile(e.dataTransfer.files);}} onClick={()=>picker.current?.click()}>
        <FilmArt/>
        <b>{upload?busy:drag?'松开鼠标上传视频':'拖拽视频到这里'}</b>
        <small>MP4 / MOV / WebM · {max} 以内{embedded?'':' · 60 分钟内'}</small>
        <span>{upload?<Loader2 size={17} className="spin"/>:<Upload size={17}/>}选择视频</span>
      </button>
      {error&&attempt.current&&!busy&&<div className="vc-retry">
        <span>{attempt.current.file.name}</span>
        <button type="button" onClick={()=>{if(attempt.current)stage(attempt.current);}}>重试上传</button>
      </div>}
      <form className="vc-link" onSubmit={e=>{e.preventDefault();if(link.trim()&&!busy){attempt.current=null;stage({kind:'link',url:link.trim()});}}}>
        <Link2 size={17}/><input aria-label="视频链接" value={link} onChange={e=>setLink(e.target.value)}
          placeholder={embedded?'或粘贴视频链接':'示例链接 /demo/sample.mp4'}/>
        <button type="submit" disabled={!link.trim()}>导入</button>
      </form>
    </>}
    {problem&&<p role="alert">{problem}</p>}
  </section>;
}

export function CreationDesk(props:DeskProps){
  const {source,models,busy,launch,production,productionReady,productionNotice,embedded}=props;
  const [change,setChange]=useState(false);
  const lastSource=useRef(source?.id);
  const [mode,setMode]=useState<Workflow>(props.initialMode||'analysis');
  const [chosenId,setChosenId]=useState('');
  const [language,setLanguage]=useState('auto');
  const [goal,setGoal]=useState('30');
  const [limit,setLimit]=useState('60');
  const [target,setTarget]=useState<{spec:string; value:number}>();
  const [director,setDirector]=useState(emptyDirector);
  const [processing,setProcessing]=useState(false);
  const [auditAfter,setAuditAfter]=useState(false);
  const [quality,setQuality]=useState(true);
  const [dialogueOverride,setDialogueOverride]=useState<boolean>();
  const [changes,setChanges]=useState<Change[]>([]);
  const [preview,setPreview]=useState(false);
  const summary=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(preview)summary.current?.scrollIntoView?.({block:'nearest'});},[preview]);
  const [consent,setConsent]=useState('');
  const [advanced,setAdvanced]=useState(false);
  const settingsId=React.useId();
  useEffect(()=>{
    if(lastSource.current && lastSource.current!==source?.id){
      setDirector(emptyDirector);setAuditAfter(false);setConsent('');setQuality(true);setDialogueOverride(undefined);setChanges([]);setPreview(false);
    }
    lastSource.current=source?.id;
  },[source?.id]);
  const channels=models.filter(m=>m.real);
  const fallback=channels.find(m=>m.id==='gemini-auto')||channels.find(m=>/gemini/i.test(m.id))||channels[0];
  const model=chosenId || fallback?.id || 'mock-local';
  const chosen=channels.find(m=>m.id===model);
  const paid=model!=='mock-local';
  const adapt=mode==='adapt',full=mode==='replicate';
  const choice=choices.find(c=>c.id===mode)!;
  const ready=Boolean(source)&&!change;
  const timing=mode==='analysis'?undefined:props.videoTiming;
  const timed=!!timing?.real;
  const seconds=timed?[...new Set(timing.seconds.filter(n=>Number.isFinite(n)&&n>=1&&n<=600))].sort((a,b)=>a-b):[];
  const spec=[productionNotice,timing?.label,...seconds].join('|');
  const upper=timed?(seconds.at(-1)??0):adapt?Number(limit):60;
  const preferred=timed?(target?.spec===spec&&seconds.includes(target.value)?target.value:upper):Number(goal);
  const writing=(adapt||full)&&paid;
  const {director:bound,issue,hasChanges}=bindChanges(changes,adapt?director:emptyDirector);
  const adaptDialogue=quality&&(dialogueOverride??hasChanges);
  const key=[source?.id,model,mode,preferred,upper,language,auditAfter,quality,adaptDialogue,spec].join('|');
  // The read-only local gallery can exercise the form without dispatching a job.
  const sample=!embedded&&models.find(m=>m.billingType==='preview-only'&&m.previewSourceId===source?.id);
  const previewId=sample&&sample.previewProjectId;
  const mustConfirm=!sample&&(paid || (full&&embedded));
  const validSeconds=(value:string)=>Number.isInteger(Number(value))&&Number(value)>=1&&Number(value)<=600;
  const times=timed?!!seconds.length:validSeconds(goal)&&(!adapt||validSeconds(limit));
  const blocked=adapt&&!paid?'改编精修需要支持音画分析的模型，请在高级设置中切换分析模型。':
    timed&&!times?'该视频模型在当前画幅和分辨率下没有可用时长，请更换模型或规格。':
    timed&&!paid?'制作整段导演稿需要支持音画分析的模型，请在高级设置中切换分析模型。':
    full&&!productionReady?(props.reuseFrames?'请先配置可用的视频模型。':'请先配置可用的图像和视频模型。'):
    full&&!paid&&hasChanges?'请在高级设置中选择支持音画分析的模型，才能应用替换。':
    !times?'请在高级设置中填写 1 到 600 秒之间的时长。':
    paid&&!chosen?'当前分析模型不可用，请在高级设置中重新选择。':
    writing?(issue||referenceProblem(bound.images)):'';
  const valid=ready&&!busy&&!processing&&!blocked&&(!mustConfirm||consent===key);
  const reset=()=>{setConsent('');setPreview(false);};
  const submit=()=>{
    if(!valid)return;
    if(sample){
      if(preview)summary.current?.scrollIntoView?.({block:'nearest'});
      else setPreview(true);
      return;
    }
    launch({workflow:mode,analysisModel:model,language,goal:preferred,limit:upper,
      ...(writing?directorFields(bound,auditAfter,quality,adaptDialogue):{})});
  };
  const notice=adapt?'按剧情生成整段导演稿，供你确认后制作视频。':
    full?(props.segmented?'按剧情分段生成视频并合成，出片前确认总价。':'自动生成视频并合成，制作期间请保持页面打开。'):
    paid?'按剧情拆分镜头，提取人物和对白，不生成导演稿或视频。':'用本机检测镜头和停顿，不生成导演稿或视频。';
  const modelPicker=mode!=='analysis'&&(timing?.controls||(full&&props.videoModel));
  const changesCount=bound.replacements?.length??0;
  const targetLabel=timed&&times?'每段最长 '+upper+' 秒':'智能分段';
  const feeInfo=paid&&chosen?cost(chosen):'';
  return <fieldset key={source?.id} className="vc-desk vd-desk" disabled={!!busy||processing} onChangeCapture={e=>{
    if((e.target as HTMLInputElement).name!=='vc-consent')reset();
  }}>
    <div className="vd-layout">
      <SourcePane {...props} readOnly={!!sample} change={change} setChange={v=>{setChange(v);reset();}}/>
      <section className="vd-form" aria-labelledby="vc-modes-heading">
        <div className="vd-block">
          <h2 id="vc-modes-heading">创作方式</h2>
          <div role="radiogroup" aria-label="创作方式" className="vd-choices">
            {choices.map(({id,title,icon:Icon})=>
              <label key={id} className={'vd-option'+(mode===id?' active':'')}>
                <input type="radio" name="vc-mode" checked={mode===id} aria-label={title}
                  onChange={()=>{setMode(id);reset();}}/>
                <Icon size={19}/><span>{title}</span>
                {mode===id&&<CircleCheck className="vd-selected" size={15}/>}
              </label>)}
          </div>
          <p className="vd-note" aria-live="polite">{notice}</p>
        </div>
        {mode==='analysis'?<div className="vd-overview">
          <strong>分析完成后可查看</strong>
          <ul>
            <li><Check/>分镜列表与原片切点</li>
            {paid?<><li><Check/>剧情分段与逐句对白</li>
            <li><Check/>人物、场景和商品</li></>:<li><Check/>原片时码与镜头时长</li>}
          </ul>
          <small>需要导演稿时，可在结果页继续改编精修。</small>
        </div>:<>
          {paid&&<Replacements rows={changes} setRows={list=>{setChanges(list);reset();}}
            onLoading={setProcessing} otherImages={adapt?director.images.length:0}/>}
          {adapt&&paid&&<label className="vd-brief"><span>改编要求 <small>可选</small></span>
            <textarea aria-label="改编要求" rows={2} maxLength={12000} value={director.brief}
              onChange={e=>setDirector({...director,brief:e.target.value})} placeholder="例如，保留原片节奏，把结尾改为产品特写。"/>
          </label>}
          {modelPicker&&<div className="vd-video">
            <div className="vd-model">{modelPicker}</div>
            {timed&&times&&<small>{timing?.name?'根据剧情和对白自动匹配每段时长。':<>支持 {timing?.label}，自动按剧情匹配时长。</>}</small>}
            {timing&&!timed&&<small>本地预演只用于查看节奏，实际可生成时长由视频模型决定。</small>}
          </div>}
        </>}
        <div className="vd-details">
          <button type="button" className="vd-disclose" aria-expanded={advanced} aria-controls={settingsId}
            onClick={()=>setAdvanced(!advanced)}>
            <SlidersHorizontal size={16}/>高级设置<ChevronDown size={16}/>
          </button>
          <div id={settingsId} hidden={!advanced} className="vd-advanced">
            <div className="vc-generation">
              <label>分析模型
                <select value={model} onChange={e=>{setChosenId(e.target.value);setAuditAfter(false);}} aria-label="分析模型">
                  {channels.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
                  <option value="mock-local">本机检测 · 免费</option>
                </select>
              </label>
              <label>原声语言<select aria-label="原声语言" value={language} onChange={e=>setLanguage(e.target.value)}>
                <option value="auto">自动识别</option><option value="zh">中文</option><option value="en">英语</option><option value="ja">日语</option>
              </select></label>
              {mode!=='analysis'&&(timing?.resolution||(!timing&&full&&props.videoResolution))}
              {timed&&times&&<label>每段目标<select aria-label="导演稿每段目标时长" value={preferred} disabled={seconds.length===1}
                onChange={e=>setTarget({spec,value:Number(e.target.value)})}>
                {seconds.map(n=><option key={n} value={n}>{n} 秒</option>)}
              </select></label>}
              {!timed&&<label>每段约（秒）<input type="number" min="1" max="600" aria-label="每段约多少秒"
                aria-invalid={!validSeconds(goal)} value={goal} onChange={e=>setGoal(e.target.value)}/></label>}
              {!timed&&adapt&&<label>单段导演稿最长（秒）<input type="number" min="1" max="600" aria-label="单段导演稿最长多少秒"
                aria-invalid={!validSeconds(limit)} value={limit} onChange={e=>setLimit(e.target.value)}/></label>}
            </div>
            <small>{timed?'按剧情和对白匹配可用时长，单段最长 '+upper+' 秒。':'系统按剧情和对白调整分段位置，不会删减或加速原片。'}</small>
            {full&&production}
            {writing&&chosen&&<small>{chosen.name} 将用于音画分析和整段导演稿编写。请选支持视频和音频输入的模型。</small>}
            {writing&&<div className="vc-director">
              {adapt&&<DirectorInputs hideBrief imageLimit={8-changes.filter(r=>r.image).length} value={director}
                onChange={v=>{setDirector(v);reset();}} disabled={!!busy} loading={processing} onLoading={setProcessing}/>}
              <QualitySettings enabled={quality} disabled={!!busy||processing} adaptDialogue={adaptDialogue}
                onDialogue={setDialogueOverride} onChange={v=>{setQuality(v);setDialogueOverride(undefined);setAuditAfter(false);}}/>
              {!quality&&<AuditSwitch enabled={auditAfter} disabled={!!busy||processing} onChange={setAuditAfter}/>}
            </div>}
          </div>
        </div>
        {blocked&&!(advanced&&adapt&&paid&&referenceProblem(director.images)===blocked)&&<p role="alert">{blocked}</p>}
        {!paid&&<small>本机检测镜头和停顿，可用时提取对白。人物识别和剧情理解需要支持音画分析的模型。</small>}
        {ready&&mustConfirm&&!blocked&&<div className="vd-bill">
          <p>{paid&&<>{chosen?.name} · {feeInfo}分批音画分析、画面复核、分段{writing?'和编排':''}分别计费。</>}
            {full&&(props.segmented?'视频生成前确认分段报价。':'资产、首帧和视频按实际调用计费。')}</p>
          <label><input name="vc-consent" type="checkbox" checked={consent===key} onChange={e=>setConsent(e.target.checked?key:'')}/>
            确认{paid?'发送音画':''}{writing?'、改编要求'+(bound.images.length?'和 '+bound.images.length+' 张参考图':''):''}{full?(paid?'并开始自动制作':'开始自动制作'):''}，同意以上费用{writing&&quality?'（含全片统筹、'+(adaptDialogue?'对白改编、':'')+'二次审校）':writing&&auditAfter?'（含二次审校）':''}</label>
        </div>}
        <div className="vd-action">
          <small>{sample?'仅预览，不发送素材或计费':ready?'原片已就绪，切换方式无需重新上传':'上传一次原片，即可切换创作方式'}</small>
          <button className="vc-run" type="button" disabled={!valid} onClick={submit}>
            {busy?<><Loader2 className="spin" size={17}/>{busy}</>:<>{sample?'预览创作方案':choice.action}<ArrowRight size={17}/></>}
          </button>
        </div>
        {sample&&preview&&<div className="vd-result" role="status" ref={summary}>
          <strong><Sparkles size={17}/> {choice.title} · 方案预览</strong>
          <p>{mode==='analysis'?(paid?'提取分镜和对白，自动按剧情分段。':'本机检测切点和停顿，输出分镜列表。'):<>
            {changesCount?'替换 '+changesCount+' 项，按分镜关联资产。':'保留原片人物与商品。'}
            {timing?.name&&timing.name+' · '}{targetLabel}。{quality&&writing?'全片统筹并二次审校。':''}
            {adaptDialogue?'按需改编对白。':'保留原声对白。'}{full?'确认报价后按段生成并合成。':'交付整段导演稿。'}</>}</p>
          {bound.replacements&&writing&&<ul>{bound.replacements.map((r,i)=><li key={i}>{r.from||(r.kind==='person'?'原人物':'原商品')} → {r.to||'参考图'}{r.to&&r.tag?'（含参考图）':''}</li>)}</ul>}
          {adapt&&director.brief.trim()&&<p>改编要求 · {director.brief.trim()}</p>}
          <small>未运行模型，已有拉片结果不含本次修改。</small>
          {previewId&&<a href={'/app/video-reconstruction/project/'+encodeURIComponent(previewId)+'/script?view=delivery'}>查看已有拉片结果 <ArrowRight size={14}/></a>}
        </div>}
      </section>
    </div>
  </fieldset>;
}
