import React, { useEffect, useRef, useState } from 'react';
import { Check, Download, FileArchive, Loader2, Save, UploadCloud, Scissors, AlertCircle, Copy } from 'lucide-react';
import './automatic.css';

type Model = { id:string; name:string; real?:boolean; rate?:number; billingType?:string };
type Props = { models:Model[]; submit:(file:File, fields:Record<string,string>)=>void; busy:boolean };
export function AutoImport({models,submit,busy}:Props) {
  const picker=useRef<HTMLInputElement>(null);
  const [selection,setSelection]=useState('');
  const [file,setFile]=useState<File>();
  const operation=useRef('');
  const [url,setUrl]=useState('');
  const [goal,setGoal]=useState('30');
  const [limit,setLimit]=useState('60');
  const [language,setLanguage]=useState('auto');
  const [consent,setConsent]=useState('');
  const [message,setMessage]=useState('');
  const channels=models.filter(m=>m.real);
  const model=selection || channels.find(m=>m.id==='gemini-auto')?.id || channels.find(m=>/gemini/i.test(m.id))?.id || 'mock-local';
  const chosen=channels.find(m=>m.id===model);
  const paid=model!=='mock-local';
  const times=[goal,limit].every(s=>Number(s)>=1 && Number(s)<=600);
  const valid=!busy && !!file && times && (!paid || !!chosen && consent===model);
  useEffect(()=>{
    if(!file) {setUrl('');return;}
    const preview=URL.createObjectURL(file);
    setUrl(preview);
    return ()=>URL.revokeObjectURL(preview);
  },[file]);
  function choose(next?:File){
    if(!next || busy)return;
    if(!next.size || (next.type && !next.type.startsWith('video/'))){setMessage('请选取非空视频文件');return;}
    operation.current=crypto.randomUUID();
    setFile(next);setMessage('');setConsent('');
  }
  return <div className="ad-import ad-launch">
    <div className="ad-pick" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();choose(e.dataTransfer.files[0]);}}>
      <input hidden type="file" ref={picker} accept="video/*" onChange={e=>{choose(e.target.files?.[0]);e.target.value='';}}/>
      {file ? <>
        {url && <video controls playsInline preload="metadata" src={url} aria-label="原片预览"/>}
        <div className="ad-file"><b>{file.name}</b><span>{(file.size/1048576).toFixed(1)} MB</span>
          <button type="button" onClick={()=>picker.current?.click()}>更换原片</button></div>
      </> : <button className="ad-target" type="button" onClick={()=>picker.current?.click()}>
        <UploadCloud size={38} strokeWidth={1.5}/>
        <strong>拖入一条完整视频</strong>
        <span>或点击此处选择原片</span>
        <small>先在本机预览，确认后再上传</small>
      </button>}
      {message && <p role="alert">{message}</p>}
    </div>
    <div className="ad-options">
      <strong>分析设置</strong>
      <div className="ad-form">
        <label>分析模型<select value={model} onChange={e=>{setSelection(e.target.value);setConsent('');}}>
          <option value="mock-local">本机检测 · 免费</option>
          {channels.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
        </select></label>
        <label>原声语言<select value={language} onChange={e=>setLanguage(e.target.value)}>
          <option value="auto">自动识别</option><option value="zh">中文</option><option value="en">英语</option><option value="ja">日语</option>
        </select></label>
        <label>参考段长（秒）<input type="number" min="1" max="600" value={goal} onChange={e=>setGoal(e.target.value)} /></label>
        <label>生成上限（秒）<input type="number" min="1" max="600" value={limit} onChange={e=>setLimit(e.target.value)} /></label>
      </div>
      {!times && <p role="alert">两项时长均需在 1 到 600 秒之间</p>}
      <p>参考段长用于选择剧情切点。生成上限只影响导演稿，原片保留原速。</p>
      {paid ? <div className="ad-bill">
        <p>视频与声音会分批发送。每批分析、必要的画面复核（每批最多一次）、全片分段和各段精修分别计费。
        {chosen?.billingType==='local-provider' ? '使用本地配置的外部接口，费用以服务商为准。HTTP 链接将明文传输。' : chosen?.billingType==='per_call' ? '每次 ¥'+chosen.rate : '每次按 2 万输入、4 千输出 token 估算预扣，按实际规则结算。'}</p>
        <label><input type="checkbox" checked={consent===model} onChange={e=>setConsent(e.target.checked?model:'')} /> 确认发送音画并按上述规则计费</label>
      </div> : <p className="ad-bill">本机检测镜头与停顿，可用时提取对白。人物识别、剧情理解和提示词精修需选择可读取视频的模型。</p>}
      <button className="btn-primary-action" type="button" disabled={!valid}
        onClick={()=>{if(file && valid)submit(file,{automatic:'true',operationId:operation.current,goal,limit,analysisModel:model,language});}}>
        {busy?<Loader2 className="spin" size={18}/>:<Scissors size={18}/>}{busy?'正在处理原片':'上传并开始拉片'}
      </button>
    </div>
  </div>;
}

type Line = {id:string;start:number;end:number;text:string;original:string;kind:string;speaker:string;source:string;review:boolean;shotIds:string[]};
type Shot = {id:string;title:string;characters:string[];action?:string;audio?:string;start:number;end:number;evidence:string;stateIn:string;stateOut:string};
type Part = {title:string;first:number;last:number;start:number;end:number;firstFrame:number;endFrame:number;target:number;
  method:string;reason:string;previous?:string;next?:string;errors:string[];risks:string[];text:string;bindings?:string;
  writing?:{shots?:{id:string;description:string}[]};product?:string;locked?:boolean;check:{frames:number};conflict?:string};
type Doc = { characters:{id:string;name:string;appearance:string;aliases?:string[];identityEvidence?:string}[];version:number;mode:string;parts:Part[];lines:Line[];shots:Shot[];settings:{limit:number};media:{duration:number;vfr:boolean;count:number};
  coverage:{start:number;end:number;source:string;reason:string;speech:string;shots:number;lines:number}[];
  summary?:string;screenText:{start:number;text:string}[];stages:{phase:string;status:string}[] };
type Action = Record<string,unknown>;
const sec=(v:number)=>Number(v.toFixed(3))+'s';
const num=(i:number)=>String(i).padStart(2,'0');
const stamp=(v:number)=>num(Math.floor(v/60))+':'+(v%60).toFixed(3).padStart(6,'0');
const filename=(i:number)=>'Part'+num(i+1);
function saveText(text:string,name:string){
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob(['\uFEFF',text],{type:'text/plain;charset=utf-8'}));a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}

export function AutoDelivery({id,api}:{id:string;api:<T>(endpoint:string,body?:object)=>Promise<T>}) {
  const endpoint='/projects/'+encodeURIComponent(id)+'/delivery';
  const [doc,setDoc]=useState<Doc|null>(null);
  const [i,setI]=useState(0);
  const [tab,setTab]=useState('提示词');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [text,setText]=useState('');
  const [version,setVersion]=useState(1);
  const [point,setPoint]=useState(0);
  const video=useRef<HTMLVideoElement>(null);
  const progress=useRef<HTMLInputElement>(null);
  const nav=useRef<HTMLElement>(null);
  const p=doc?.parts[i];
  const dirty=p && p.text!==text;
  const cache='auto-draft:'+id+':'+doc?.version+':'+i;
  function select(d:Doc,n:number) {
    const part=d.parts[n];
    setDoc(d);setI(n);setVersion(d.version);setPoint(part.first);
    let saved='';
    try { saved=sessionStorage.getItem('auto-draft:'+id+':'+d.version+':'+n)||''; } catch {}
    setText(saved||part.text);setError('');setNotice(saved?'已恢复本标签页草稿':'');
  }
  useEffect(()=>{
    let live=true;
    api<Doc>(endpoint).then(d=>{if(live)select(d,0);}).catch(e=>{if(live)setError(e.message);});
    return ()=>{live=false;};
  },[id]);
  useEffect(()=>{
    const box=nav.current, active=box?.querySelector('[aria-current]');
    if(!box || !active)return;
    const r=active.getBoundingClientRect(), b=box.getBoundingClientRect();
    if(r.right>b.right || r.left<b.left)box.scrollLeft+=r.left-b.left-10;
    if(r.bottom>b.bottom || r.top<b.top)box.scrollTop+=r.top-b.top-10;
  },[i,doc?.version]);
  if(!doc || !p) return <div className="ad-import" role="status">{error||'读取分镜和交付文件…'}</div>;
  const clip='/demo'+endpoint+'/clip/'+(i+1)+'?version='+doc.version;
  const lines=doc.lines.filter(l=>l.end>p.start && l.start<p.end);
  const shots=doc.shots.slice(p.first-1,p.last);
  const next=doc.parts[i+1];
  const seek=(t:number)=>{if(video.current){video.current.currentTime=Math.max(0,t-p.start);void video.current.play().catch(()=>setError('请点击播放器播放'));}};
  const edit=async(action:Action)=>{
    if(busy)return;
    if(dirty && action.action!=='text'){setError('请先保存或撤销提示词草稿');return;}
    if(['merge','boundary','split','settings','line','restore','unlock'].includes(String(action.action)) &&
      !window.confirm('将保留当前版本并更新相关片段。确认继续？'))return;
    setBusy(true);setError('');setNotice('');
    try {
      const d=await api<Doc>(endpoint,{...action,index:i,version:doc.version});
      select(d,Math.min(i,d.parts.length-1));setNotice('已保存为版本 '+d.version);
      try {sessionStorage.removeItem(cache);} catch {}
    } catch(e){setError((e as Error).message);}finally{setBusy(false);}
  };
  const copy=async()=>{try{await navigator.clipboard.writeText(text);setNotice('已复制本段提示词');}catch{setError('复制失败，请手动选择正文');}};
  const failed=doc.parts.some(x=>x.errors.length);
  const archive='/demo'+endpoint+'/archive?version='+doc.version;
  const gaps=doc.coverage.filter(b=>b.reason && doc.mode!=='local');
  const refined=doc.stages.some(s=>s.phase.startsWith('导演精修-')) ?
    doc.parts.reduce((n,part)=>n+(part.writing?.shots?.filter(s=>s.description && part.text.includes(s.description)).length||0),0) : 0;
  const unknownVoices=doc.lines.filter(line=>line.speaker==='待辨认').length;
  const count=doc.parts.filter(x=>x.risks.length || x.errors.length).length;
  return <div className="delivery ad-work">
    <div className="dl-row dl-head">
      <div className="dl-grow"><strong>{doc.parts.length} 段 · {doc.shots.length} 镜</strong>
        <span className="dl-meta">{doc.mode==='local'?'本机检测':doc.coverage.length+' 批音画'} · {count?count+' 段待核':'已校验'} · {doc.media.count} 帧</span></div>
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
      <details className="ad-history"><summary>版本与进度 · V{doc.version}</summary>
      <div className="dl-row">
      <button type="button" disabled={busy} onClick={()=>progress.current?.click()} title="恢复本项目交付包对应的已保存版本">导入进度</button>
      <label>版本<select aria-label="历史版本" value={version} onChange={e=>setVersion(Number(e.target.value))}>
        {Array.from({length:doc.version},(_,j)=><option key={j} value={doc.version-j}>V{doc.version-j}</option>)}
      </select></label>
      <button type="button" disabled={version===doc.version || busy} onClick={()=>void edit({action:'restore',restoreVersion:version})}>恢复</button>
      </div></details>
      {!failed && !dirty ? <a className="ad-download ad-accent" href={archive} download><FileArchive/>下载整包 ZIP</a> :
        <span className="dl-warn">请先保存草稿并修复校验问题</span>}
    </div>
    {doc.stages.some(s=>s.status.includes('待核实')) && <div className="ad-gaps" role="status">
      {doc.stages.find(s=>s.status.includes('待核实'))?.phase}请求待核实，已暂停模型调用。以下保留已完成的音画记录和本地草稿。
    </div>}
    {gaps.length>0 && <details className="ad-gaps"><summary>有 {gaps.length} 批缺少模型画面分析，已保留本机切点和原声</summary>
      {gaps.map(b=><p key={b.start}>{stamp(b.start)} – {stamp(b.end)}　{b.reason}</p>)}</details>}
    {doc.summary && <details className="ad-summary">
      <summary>全片剧情梗概
        {refined>0 && <span>已精修 {refined} / {doc.shots.length} 镜</span>}
        {unknownVoices>0 && <span>{unknownVoices} 条说话人待辨认</span>}
      </summary>
      <p>{doc.summary}</p>
    </details>}
    <div className="ad-timeline" aria-label="全片剧情时间轴">
      <span>00:00</span>
      <div>{doc.parts.map((s,n)=><button type="button" key={n} style={{flexGrow:s.end-s.start}}
        aria-label={'第'+(n+1)+'段 '+s.title} title={stamp(s.start)+' '+s.title} aria-pressed={n===i} disabled={busy}
        onClick={()=>{if(!dirty || window.confirm('提示词尚未保存，确定切换片段？'))select(doc,n);}}/>)}</div>
      <span>{stamp(doc.media.duration).slice(0,5)}</span>
    </div>
    <div className="dl-grid">
      <nav ref={nav} aria-label="剧情段">
        <strong>剧情目录 · {doc.parts.length}</strong>
        {doc.parts.map((s,n)=><button type="button" key={n} aria-current={n===i?'true':undefined} disabled={busy}
          onClick={()=>{if(!dirty || window.confirm('提示词尚未保存，确定切换片段？'))select(doc,n);}}>
          <span className="dl-number">{num(n+1)}</span>
          <span className="dl-item"><b>{s.title}</b><small>S{num(s.first)}{s.last!==s.first?'–'+num(s.last):''} · {sec(s.end-s.start)}</small></span>
          {s.errors.length || s.risks.length?<AlertCircle aria-label="待复核"/>:<Check/>}
        </button>)}
      </nav>
      <div className="dl-source">
        <b>第 {num(i+1)} 段 · {p.title}</b>
        <video key={clip} ref={video} src={clip} controls playsInline preload="metadata" aria-label="已生成的原速片段"
          onError={()=>setError('原速片段无法载入，请检查原片和登录状态')}/>
        <small>{stamp(p.start)} – {stamp(p.end)} · {p.check.frames} 帧</small>
        <a className="ad-download" href={clip+'&download=1'} download><Download/>下载 {filename(i)}.mp4</a>
      </div>
      <div className="dl-editor">
        <div className="dl-row"><strong className="dl-grow">第 {num(i+1)} 段 · 目标 {sec(p.target)}</strong>
          <small>{p.method} · {p.locked?'文案已锁定':dirty?'未保存':'已保存'}</small>
        </div>
        <p className="ad-reason">{p.reason}</p>
        <div className="ad-tabs">{['提示词','逐句对白','人物','镜头与切点','时长与素材'].map(name=>
          <button type="button" key={name} aria-pressed={tab===name} onClick={()=>{setTab(name);setNotice('');setError('');}}>{name}</button>)}</div>
        <div key={i+'-'+doc.version+'-'+tab} className="ad-content">
          {tab==='提示词' && <textarea aria-label="本段导演稿" spellCheck={false} value={text} disabled={busy}
            onChange={e=>{const value=e.target.value;setText(value);setNotice('');try{sessionStorage.setItem(cache,value);}catch{setError('草稿暂存失败，请及时保存');}}}/>}
          {tab==='人物' && <>
            {!doc.characters?.length && <p>未提取到人物资料，请结合原片核对。</p>}
            {doc.characters?.map(r=>{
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
            <div className="ad-line"><p>上段衔接　{p.previous || doc.shots[p.first-2]?.stateOut || (i?'待核':'全片开始')}</p>
              <p>下段衔接　{p.next || doc.shots[p.last]?.stateIn || (next?'待核':'全片结束')}</p>
              <label>在此镜后切分<select value={point} onChange={e=>setPoint(Number(e.target.value))}>
                {doc.shots.slice(p.first-1,next?.last ?? p.last).map((s,j)=><option key={s.id} value={p.first+j}>S{s.id} · {stamp(s.end)}</option>)}
              </select></label>
              <div className="dl-row">
                <button type="button" disabled={busy||p.locked||point>=p.last} onClick={()=>void edit({action:'split',last:point})}>拆为两段</button>
                <button type="button" disabled={busy||p.locked||!next||point===p.last||point>=next.last} onClick={()=>void edit({action:'boundary',last:point})}>移动切点</button>
                <button type="button" disabled={busy||p.locked||!next} onClick={()=>void edit({action:'merge'})}>合并下一段</button>
              </div>
            </div>
            {shots.map(s=><button type="button" className="ad-shot" key={s.id} onClick={()=>seek(s.start)}>
              <img src={'/demo/projects/'+id+'/original/'+s.id} alt="" loading="lazy"/>
              <span>S{s.id} · {s.title}<small>{stamp(s.start)} – {stamp(s.end)}　{s.evidence}</small>{s.action}<small>{s.audio}</small></span>
            </button>)}
          </>}
          {tab==='时长与素材' && <form className="ad-line" onSubmit={e=>{e.preventDefault();void edit({action:'settings',...Object.fromEntries(new FormData(e.currentTarget))});}}>
            <label>生成秒数<input type="number" name="target" min="0.034" max={doc.settings.limit} step="any" defaultValue={p.target} required/></label>
            <small>上限 {doc.settings.limit} 秒。重排只影响生成时间，不改变原速片段。</small>
            <label>替换商品<input name="product" defaultValue={p.product} placeholder="留空保留原片"/></label>
            <label>本段素材标签<textarea name="bindings" defaultValue={p.bindings} placeholder="每行填写一个已绑定的 @ 标签及用途"/></label>
            <small>只记录引用关系，不会自动上传图片。留空的素材会标为待补充。</small>
            <button disabled={busy||p.locked} type="submit"><Scissors/>按动作与对白重排</button>
          </form>}
        </div>
        {p.errors.length>0 && <div className="dl-warn" role="alert"><AlertCircle/>{p.errors.join(' · ')}</div>}
        {p.risks.length>0 && <details className="ad-notes" key={i}><summary>需核对 {p.risks.length} 项 · {p.risks[0]}</summary>
          {p.risks.map((risk,n)=><p key={n}>{risk}</p>)}</details>}
        {error && <p role="alert">{error}</p>}
        <div className="dl-row">
          {p.locked && <button type="button" disabled={busy} onClick={()=>void edit({action:'unlock'})}>解除锁定</button>}
          {tab==='提示词' && <>
            <button type="button" disabled={busy||!dirty} onClick={()=>{setText(p.text);sessionStorage.removeItem(cache);}}>撤销</button>
            <button type="button" disabled={busy||!dirty} onClick={()=>void edit({action:'text',text})}><Save/>保存并锁定</button>
            <button type="button" onClick={()=>void copy()}><Copy/>复制全文</button>
            <button type="button" className="dl-primary" disabled={dirty||!!p.errors.length} onClick={()=>saveText(p.text,filename(i)+'.txt')}><Download/>导出 TXT</button>
          </>}
          <span role="status">{busy?<><Loader2 className="spin"/> 正在校验修订…</>:notice}</span>
        </div>
      </div>
    </div>
    <details className="dl-settings"><summary>分析记录 · {doc.media.vfr?'可变帧率':'固定帧率'} · {doc.coverage.length} 批</summary>
      {doc.coverage.map((b,n)=><p key={n}>{stamp(b.start)} – {stamp(b.end)}　{b.source} · {b.shots} 镜 · {b.speech} · {b.lines} 句　{b.reason}</p>)}
      {doc.stages.map(s=><small key={s.phase}>{s.phase} · {s.status}　</small>)}
    </details>
  </div>;
}
