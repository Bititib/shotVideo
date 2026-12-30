import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight, Check, ChevronDown, CirclePlay, FileVideo,
  Link2, Loader2, SlidersHorizontal, Upload, RefreshCw,
} from 'lucide-react';
import { cost, type Model } from './AutoDelivery';
import './creation.css';
import './setup.css';

export type Launch = {
  workflow:'analysis'; analysisModel:string; goal:number; limit:number; language:string;
  depth?:'basic'|'standard'|'professional';
};
const levels = {
  basic: {name:'快速', hint:'分批识别音画与剧情，不追加高清抽帧和全片连续性复核。'},
  standard: {name:'标准', hint:'每批最多选 3 镜高清复核，再核对全片人物、剧情和伏笔。'},
  professional: {name:'专业', hint:'逐批检查复杂动作与缺项，每组最多 3 镜高清复核。复核组数随镜头增加。'},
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
  error?:string;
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
        <video key={source.id} src={source.source} controls playsInline preload="auto" aria-label="原片预览"
          onError={()=>{setProblem('原片预览加载失败，请刷新或重新导入原片。');}}
          onLoadedMetadata={e=>{
            setProblem('');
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
  const {source,models,busy,launch,embedded}=props;
  const [change,setChange]=useState(false);
  const [chosenId,setChosenId]=useState('');
  const [language,setLanguage]=useState('auto');
  const [goal,setGoal]=useState('30');
  const [depth,setDepth]=useState<keyof typeof levels>('standard');
  const [consent,setConsent]=useState('');
  const [advanced,setAdvanced]=useState(false);
  const settingsId=React.useId();

  const sample=!embedded&&source&&models.find(m=>m.billingType==='preview-only'&&m.previewSourceId===source.id);
  const previewId=sample&&sample.previewProjectId;
  const channels=models.filter(m=>m.real&&m.billingType!=='preview-only');
  const fallback=channels.find(m=>m.id==='gemini-auto')||channels.find(m=>/gemini/i.test(m.id))||channels[0];
  const model=chosenId||fallback?.id||'mock-local';
  const chosen=channels.find(m=>m.id===model);
  const paid=model!=='mock-local';
  const ready=Boolean(source)&&!change;
  const validGoal=Number.isInteger(Number(goal))&&Number(goal)>=1&&Number(goal)<=600;
  const blocked=sample?(previewId?'':'暂未找到已有拉片结果。'):
    !validGoal?'请在高级设置中填写 1 到 600 秒之间的时长。':
    paid&&!chosen?'当前分析模型不可用，请在高级设置中重新选择。':'';
  const key=[source?.id,model,goal,language,depth,chosen?.rate,chosen?.billingType].join('|');
  const valid=ready&&!sample&&!busy&&!blocked&&(!paid||consent===key);
  const submit=()=>{
    if(valid)launch({workflow:'analysis',analysisModel:model,language,goal:Number(goal),limit:60,...(paid?{depth}:{})});
  };
  return <fieldset key={source?.id} className="vc-desk vd-desk" disabled={!!busy} onChangeCapture={e=>{
    if((e.target as HTMLInputElement).name!=='vc-consent')setConsent('');
  }}>
    <div className="vd-layout">
      <SourcePane {...props} readOnly={!!sample} change={change} setChange={v=>{setChange(v);setConsent('');}}/>
      <section className="vd-form" aria-labelledby="vc-analysis-heading">
        <div className="vd-block">
          <h2 id="vc-analysis-heading">拉片分析</h2>
          <p className="vd-note">{sample?'原片已完成分析，可以直接查看分镜和识别出的资产。':'先拆解原片，确认分析结果后再决定如何创作。'}</p>
        </div>
        <div className="vd-overview">
          <strong>{sample?'已有分析结果':'自动处理'}</strong>
          <ul>
            <li><Check aria-hidden/>检测镜头切换，标记分镜时间</li>
            {paid||sample?<>
              <li><Check aria-hidden/>提取对白，按剧情分段</li>
              <li><Check aria-hidden/>识别人物、场景、商品和道具</li>
            </>:<li><Check aria-hidden/>检测停顿，可用时提取对白</li>}
          </ul>
          <small>{paid||sample?'分析完成后，可查看分镜、选择要替换的资产，再复刻或改编。':'本机检测不识别人物和剧情。需要识别资产时，请选择支持音画分析的模型。'}</small>
        </div>
        {!sample&&<div className="vd-details">
          <button type="button" className="vd-disclose" aria-expanded={advanced} aria-controls={settingsId}
            onClick={()=>setAdvanced(!advanced)}>
            <SlidersHorizontal size={16}/>高级设置<ChevronDown size={16}/>
          </button>
          <div id={settingsId} hidden={!advanced} className="vd-advanced">
            <div className="vc-generation">
              <label>分析模型
                <select value={model} onChange={e=>setChosenId(e.target.value)} aria-label="分析模型">
                  {channels.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
                  <option value="mock-local">本机检测 · 免费</option>
                </select>
              </label>
              <label>原声语言<select aria-label="原声语言" value={language} onChange={e=>setLanguage(e.target.value)}>
                <option value="auto">自动识别</option><option value="zh">中文</option><option value="en">英语</option><option value="ja">日语</option>
              </select></label>
              <label>每段约（秒）<input type="number" min="1" max="600" aria-label="每段约多少秒"
                aria-invalid={!validGoal} value={goal} onChange={e=>setGoal(e.target.value)}/></label>
            </div>
            {paid&&<label className="vd-depth">分析深度
              <select aria-label="分析深度" value={depth} onChange={e=>setDepth(e.target.value as keyof typeof levels)}>
                {Object.entries(levels).map(([id,item])=><option key={id} value={id}>{item.name}拉片</option>)}
              </select>
            </label>}
            <small>参考段长仅用于剧情分段，原片保持原速。</small>
          </div>
        </div>}
        {blocked&&<p role="alert">{blocked}</p>}
        {ready&&!sample&&paid&&chosen&&!blocked&&<div className="vd-bill">
          <p><strong>{levels[depth].name}拉片</strong>　{levels[depth].hint}</p>
          <p>{chosen.name} · {cost(chosen)}分批音画分析、画面复核和分段分别计费。{depth!=='basic'&&'另按实际高清复核组数和全片检查次数计费，需模型支持视频和图片。'}</p>
          <label><input name="vc-consent" type="checkbox" checked={consent===key} onChange={e=>setConsent(e.target.checked?key:'')}/>
            确认发送音画，同意以上费用</label>
        </div>}
        <div className="vd-action">
          <small>{sample?'仅预览，不发送素材或计费':'只分析原片，不生成导演稿或视频'}</small>
          {previewId?<a className="vc-run" href={'/app/video-reconstruction/project/'+encodeURIComponent(previewId)+'/script?view=delivery'}>
            查看已有拉片结果<ArrowRight size={17}/>
          </a>:<button className="vc-run" type="button" disabled={!valid} onClick={submit}>
            {busy?<><Loader2 className="spin" size={17}/>{busy}</>:<>{sample?'查看已有拉片结果':'开始拉片分析'}<ArrowRight size={17}/></>}
          </button>}
        </div>
      </section>
    </div>
  </fieldset>;
}
