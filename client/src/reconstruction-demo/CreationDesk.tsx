import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight, Check, ChevronDown, CirclePlay, Clapperboard, FileVideo, Film,
  Link2, Loader2, ScanLine, SlidersHorizontal, Upload, WandSparkles,
} from 'lucide-react';
import {
  AuditSwitch, QualitySettings, cost, directorFields, DirectorInputs, emptyDirector, referenceProblem,
  type Model,
} from './AutoDelivery';
import './creation.css';

const choices = [
  { id:'analysis', title:'仅拉片分析', icon:ScanLine, detail:'拆解分镜、识别人物和对白，按剧情分段', action:'开始拉片分析' },
  { id:'adapt', title:'拉片改编精修', icon:WandSparkles, detail:'结合改编要求和参考图，生成导演级提示词', action:'开始改编精修' },
  { id:'replicate', title:'全自动复刻', icon:Clapperboard, detail:'按剧情段关联多张资产图，生成视频并合成', action:'开始全自动复刻' },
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
  productionReady:boolean;
  reuseFrames?:boolean;
  segmented?:boolean;
  videoTiming?:{label:string; seconds:number[]; real:boolean; controls:React.ReactNode};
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

function SourcePane({source,stage,busy,embedded,change,setChange,error}:Pick<DeskProps,'source'|'stage'|'busy'|'embedded'|'error'>&{
  change:boolean;setChange:(v:boolean)=>void;
}){
  const picker=useRef<HTMLInputElement>(null);
  const attempt=useRef<Extract<Staging,{kind:'file'}>|null>(null);
  const [link,setLink]=useState('');
  const [meta,setMeta]=useState('');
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
      <h2 id="vc-source-heading"><span>{ready?<Check size={14}/>: '01'}</span>导入原片</h2>
      {ready?<button type="button" onClick={()=>setChange(true)}>更换原片</button>
        :source?<button type="button" onClick={()=>{setChange(false);setProblem('');}}>取消更换</button>
        :<button type="button" onClick={()=>{attempt.current=null;stage({kind:'sample'});}}><CirclePlay size={16}/>使用示例视频</button>}
    </div>
    {ready ? <>
      <div className="vc-media">
        <video key={source.id} src={source.source} controls playsInline preload="metadata" aria-label="原片预览"
          onLoadedMetadata={e=>{
            const {duration,videoHeight,videoWidth}=e.currentTarget;
            if(Number.isFinite(duration))setMeta(Math.floor(duration/60)+':'+String(Math.floor(duration%60)).padStart(2,'0')+' · '+videoWidth+' × '+videoHeight);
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
  const [adaptDialogue,setAdaptDialogue]=useState(false);
  const [consent,setConsent]=useState('');
  const [advanced,setAdvanced]=useState(false);
  const settingsId=React.useId();
  useEffect(()=>{
    if(lastSource.current && lastSource.current!==source?.id){
      setDirector(emptyDirector);setAuditAfter(false);setConsent('');setQuality(true);setAdaptDialogue(false);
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
  const key=[source?.id,model,mode,preferred,upper,language,auditAfter,quality,adaptDialogue,spec].join('|');
  const mustConfirm=paid || (full&&embedded);
  const validSeconds=(value:string)=>Number(value)>=1&&Number(value)<=600;
  const times=timed?!!seconds.length:validSeconds(goal)&&(!adapt||validSeconds(limit));
  const blocked=adapt&&!paid?'改编精修需要支持音画分析的模型，请切换分析模型。':
    timed&&!times?'该视频模型在当前画幅和分辨率下没有可用时长，请更换模型或规格。':
    timed&&!paid?'制作整段导演稿需要支持音画分析的模型，请切换分析模型。':
    full&&!productionReady?(props.reuseFrames?'请先配置可用的视频模型。':'请先配置可用的图像和视频模型。'):
    !times?'请在「智能分段」中填写 1 到 600 秒之间的时长。':
    paid&&!chosen?'当前分析模型不可用，请重新选择。':'';
  const valid=ready&&!busy&&!processing&&!blocked&&(!adapt||!referenceProblem(director.images))&&(!mustConfirm||consent===key);
  const submit=()=>{
    if(!valid)return;
    launch({workflow:mode,analysisModel:model,language,goal:preferred,limit:upper,
      ...(adapt?directorFields(director,auditAfter,quality,adaptDialogue):{})});
  };
  const durationSummary=timing&&(timed?times&&<div className="vc-video-timing">
    <label>每段目标
      <select aria-label="导演稿每段目标时长" value={preferred} disabled={seconds.length===1}
        onChange={e=>setTarget({spec,value:Number(e.target.value)})}>
        {seconds.map(n=><option key={n} value={n}>{n} 秒</option>)}
      </select>
    </label>
    <span>支持 {timing.label}<small>按剧情和对白匹配可用时长，单段最长 {upper} 秒。</small></span>
  </div>:<p>本地预演只用于查看节奏，实际可生成时长由视频模型决定。</p>);
  return <fieldset className="vc-desk" disabled={!!busy||processing} onChangeCapture={e=>{
    if((e.target as HTMLInputElement).name!=='vc-consent')setConsent('');
  }}>
    <div className="vc-panels">
      <SourcePane {...props} change={change} setChange={v=>{setChange(v);setConsent('');}}/>
      <section className="vc-modes" aria-labelledby="vc-modes-heading">
        <div className="vc-label"><h2 id="vc-modes-heading"><span>02</span>选择创作方式</h2></div>
        <div role="radiogroup" aria-label="创作方式" className="vc-choices">
          {choices.map(({id,title,detail,icon:Icon})=>
            <label key={id} className={'vc-choice vc-'+id+(mode===id?' is-selected':'')}>
              <input type="radio" name="vc-mode" checked={mode===id} aria-label={title}
                onChange={()=>{setMode(id);setConsent('');}}/>
              <span className="vc-icon"><Icon size={23} strokeWidth={1.85}/></span>
              <span><b>{title}</b><small>{detail}</small></span>
              <i aria-hidden="true"/>
            </label>)}
        </div>
      </section>
    </div>
    <div className="vc-config">
      <div className="vc-options">
        <label className="vc-control"><span>分析模型</span>
          <select value={model} onChange={e=>{setChosenId(e.target.value);setAuditAfter(false);}} aria-label="分析模型">
            {channels.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
            <option value="mock-local">本机检测 · 免费</option>
          </select>
        </label>
        <label className="vc-control"><span>原声语言</span><select value={language} onChange={e=>setLanguage(e.target.value)}>
          <option value="auto">自动识别</option><option value="zh">中文</option><option value="en">英语</option><option value="ja">日语</option>
        </select></label>
        {!timed&&<button className="vc-advanced" type="button" aria-expanded={advanced} aria-controls={settingsId}
          onClick={()=>setAdvanced(v=>!v)}>
          <SlidersHorizontal size={16}/>智能分段
          <small>{times?'每段约 '+goal+' 秒':'请检查时长'}</small><ChevronDown size={15}/></button>}
      </div>
      {mode==='analysis'?<p className="vc-note">仅拉片分析不编写导演稿。需要整段提示词时，请选择改编精修或全自动复刻。</p>:
        chosen&&<p className="vc-note">{chosen.name} 将用于音画分析和整段导演稿编写。请选支持视频和音频输入的模型。各模型识别和写作效果有差异，请核对成稿。</p>}
      {!timed&&<div className="vc-length" id={settingsId} hidden={!advanced}>
        <label>每段约<span><input type="number" min="1" max="600" aria-label="每段约多少秒"
          aria-invalid={!validSeconds(goal)} value={goal} onChange={e=>setGoal(e.target.value)}/>秒</span></label>
        {adapt&&<label>单段导演稿最长<span><input type="number" min="1" max="600" aria-label="单段导演稿最长多少秒"
          aria-invalid={!validSeconds(limit)} value={limit} onChange={e=>setLimit(e.target.value)}/>秒</span></label>}
        <p>系统按剧情和对白调整分段位置，不会删减或加速原片。{adapt?'时长上限只影响导演稿。':''}</p>
      </div>}
      {adapt&&timing&&<div className="vc-production"><h3>导演稿时长</h3>
        <div className="vc-generation">{timing.controls}</div>
        {durationSummary}
        <p>本步只编写导演稿，不生成视频。</p>
      </div>}
      {adapt&&paid&&<div className="vc-director">
        <DirectorInputs value={director} onChange={v=>{setDirector(v);setConsent('');}} disabled={!!busy}
          loading={processing} onLoading={setProcessing}/>
        <QualitySettings enabled={quality} disabled={!!busy||processing} adaptDialogue={adaptDialogue}
          onDialogue={setAdaptDialogue} onChange={v=>{setQuality(v);setAdaptDialogue(false);setAuditAfter(false);}}/>
        {!quality&&<AuditSwitch enabled={auditAfter} disabled={!!busy||processing} onChange={setAuditAfter}/>}
      </div>}
      {full&&<div className="vc-production"><h3>成片设置</h3>{production}{durationSummary}
        <p>{props.segmented ? '每段用完整导演稿和资产参考图生成一条视频。超出模型时长或图片上限时会暂停，计费前可核对总价。' : props.reuseFrames
          ? '直接用原片画面和导演稿生成视频，跳过资产生图和逐镜首帧。'+(embedded?'分镜视频按实际调用计费。':'本地使用模拟视频。')
          : embedded?'按所选模型的支持时长向上匹配，超长镜头分次生成，合成时对齐原片。资产、首帧和各段视频按实际调用计费。':'本地预览中，资产、首帧和视频使用模拟素材。'}请保持页面打开，方便自动衔接后续步骤。</p>
      </div>}
      {blocked&&<p role="alert">{blocked}</p>}
      {ready&&!paid&&<p className="vc-note">本机检测镜头和停顿，可用时提取对白。人物识别和剧情理解需要支持音画分析的模型。</p>}
      {ready&&mustConfirm&&!blocked&&<div className="vc-consent">
        {paid&&<p>分批音画分析、必要的画面复核和全片分段分别计费。{mode!=='analysis'?'导演稿生成和精修按批计费。':''}{cost(chosen)}</p>}
        <label><input name="vc-consent" type="checkbox" checked={consent===key} onChange={e=>setConsent(e.target.checked?key:'')}/>
          确认{paid?'发送音画':''}{adapt?'、改编要求'+(director.images.length?'和 '+director.images.length+' 张参考图':''):''}{full?(paid?'并开始自动制作':'开始自动制作'):''}，同意以上费用{adapt&&quality?'（含全片统筹、'+(adaptDialogue?'对白改编、':'')+'二次审校）':adapt&&auditAfter?'（含二次审校）':''}</label>
      </div>}
    </div>
    <div className="vc-footer">
      <span>{ready?<><Check size={16}/>原片已就绪，切换方式无需重新上传</>:<><Film size={16}/>上传一次原片，即可切换创作方式</>}</span>
      <button className="vc-run" type="button" disabled={!valid} onClick={submit}>
        {busy?<><Loader2 size={17} className="spin"/>{busy}</>:<>{choice.action}<ArrowRight size={18}/></>}
      </button>
    </div>
  </fieldset>;
}
