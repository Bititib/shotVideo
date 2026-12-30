import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight, Check, Clapperboard, Copy, FileText, Image as ImageIcon, Loader2, Maximize,
  Pause, Pencil, Play, RotateCcw, Sparkles, Volume2, VolumeX, X,
} from 'lucide-react';
import './segment-studio.css';

type Video = {
  input?: { modelId?: string };
  id: string; file?: string | null; status: string; confirmed?: boolean; outdated?: boolean; error?: string;
};

type Reference = {
  id: string; kind: string; assetType?: string; name: string; appearance: string; source: 'asset' | 'original' | 'text';
  taskId?: string; shotId?: string; shotIds: string[]; number?: number;
};

export type Segment = {
  id: string; index: number; title: string; start: number; end: number; target: number;
  shotIds: string[]; cueCount: number; prompt: string; references: Reference[];
  parentIndex?:number; piece?:number; pieces?:number; draftLabel?:string; draftModel?:string; fitIssue?:string;
  qualityProblem?:string; durationProblem?:string; directionText?:string; directionReady?:boolean; directionPreview?:boolean; outdated?:boolean; missingAssets?:string[];
  edited?:boolean; directionReferences?:Reference[]; directionNeedsEdit?:boolean;
  signature: string; problem?: string; asset?: Video; versions?: Video[];
};

export type SegmentStudioProps = {
  projectId: string; source: string; parts: Segment[]; active: number;
  onSelect: (index: number) => void; settings: React.ReactNode; modelNotice: string;
  busy: boolean; progress?: string; simulated: boolean;
  onGenerate: (id: string) => void; onBatch: () => void;
  onConfirm: (id: string, taskId: string) => void; onEdit: (index: number) => void;
  onAssets: () => void; onNext: () => void;
  onDirection?:(action:'edit'|'compose'|'reset',part?:Segment,text?:string)=>Promise<void>;
  onDirtyChange?:(dirty:boolean)=>void;
};

const pad = (n: number) => String(n).padStart(2, '0');
const partNumber = (part:Segment) => pad((part.parentIndex??part.index)+1)+(part.piece?'.'+part.piece:'');
const time = (seconds: number) => pad(Math.floor(seconds / 60)) + ':' + pad(Math.floor(seconds % 60));
const kindName: Record<string, string> = { person: '人物', scene: '场景', product: '商品', prop: '道具', vehicle:'载具' };
const assetKind = (ref:Reference) => kindName[ref.assetType || ref.kind] || ref.kind;
const mediaPrefixOf = (source?: string) =>
  source?.startsWith('/api/video-reconstruction/') ? '/api/video-reconstruction' : '/demo';
const originalFrame = (id: string, shot: string, prefix = '/demo') =>
  prefix + '/projects/' + encodeURIComponent(id) + '/original/' + encodeURIComponent(shot) + '?frame=asset';

function segmentState(part: Segment) {
  const history = new Map(part.versions?.map(video => [video.id, video]));
  if (part.asset) history.set(part.asset.id, part.asset);
  const tasks = [...history.values()];
  const playable = tasks.filter(video => video.status === 'completed' && video.file);
  const confirmed = playable.find(video => !video.outdated && video.confirmed);
  const pending = tasks.find(video => ['queued', 'running'].includes(video.status));
  const uncertain = tasks.find(video => ['needs_review', 'result_error'].includes(video.status)
    || (video.status === 'completed' && !video.file && !video.outdated));
  const last = tasks.at(-1);
  const latest = playable.at(-1);
  const candidate = latest && !latest.confirmed && !latest.outdated ? latest : undefined;
  const error = uncertain?.error || (last?.status === 'failed' ? last.error || '上一次生成失败' : '');
  const blocked = !!pending || !!uncertain || !!part.problem || part.directionReady===false || !part.prompt.trim();
  const label = uncertain ? '待核实' : pending ? '生成中' : candidate ? '待确认' : confirmed ? '已确认'
    : error ? '生成失败' : latest?.outdated ? '已过期' : blocked ? '待调整' : '待生成';
  return { label, confirmed, pending, uncertain, error, blocked, candidate, playable };
}

export function canBatchSegment(part: Segment) {
  const { blocked, confirmed, candidate } = segmentState(part);
  return !blocked && !confirmed && !candidate;
}

type Picture = { src: string; number?: number; items: Reference[] };

function groupReferences(projectId: string, refs: Reference[], prefix = '/demo') {
  const numbered = new Map<number, Picture>();
  const text: Picture[] = [];
  for (const ref of refs) {
    const src = ref.source === 'asset' && ref.taskId ? prefix + '/media/' + encodeURIComponent(ref.taskId)
      : ref.source === 'original' && ref.shotId ? originalFrame(projectId, ref.shotId, prefix) : '';
    if (!src || !ref.number) text.push({ src: '', items: [ref] });
    else {
      const previous = numbered.get(ref.number);
      if (previous) previous.items.push(ref);
      else numbered.set(ref.number, { src, number: ref.number, items: [ref] });
    }
  }
  return { pictures: [...numbered.values()].sort((a, b) => a.number! - b.number!), text };
}

function PreviewDialog({ picture, close }: { picture: Picture; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute('open', '');
    return () => dialog.close?.();
  }, []);
  return <dialog className="sv-dialog" aria-label="参考资产详情" ref={ref}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><strong>{picture.src ? '@图片' + picture.number + ' · ' +
      (picture.items[0].source === 'asset' ? '资产参考图' : '原片截图') : '文字参考'}</strong>
      <button className="sv-link" type="button" aria-label="关闭" onClick={close}><X size={18}/></button></header>
    {picture.src && <img src={picture.src} alt={picture.items.map(item => item.name).join('、')}/>}
    {picture.items.map(item => <section key={item.id}>
      <strong>{assetKind(item)} · {item.name}</strong>
      {item.appearance && <p>{item.appearance}</p>}
      {item.shotIds.length > 0 && <small>关联镜头 {item.shotIds.join('、')}</small>}
    </section>)}
  </dialog>;
}

// 原片采用段内进度，拖动、播放和重播都限制在当前剧情的时间范围。
function SourcePlayer({ source, start, end }: { source: string; start: number; end: number }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState('');
  const duration = end - start;
  function reset(video: HTMLVideoElement) {
    video.currentTime = start;
    setPosition(0);
  }
  function sync(video: HTMLVideoElement) {
    if (video.currentTime >= end) {
      video.pause();
      reset(video);
    } else if (video.currentTime < start) reset(video);
    else setPosition(video.currentTime - start);
  }
  function play(restart = false) {
    const video = ref.current!;
    if (!restart && !video.paused) { video.pause(); return; }
    if (restart || video.currentTime < start || video.currentTime >= end) reset(video);
    video.play()?.catch(() => setError('播放失败，请重试'));
  }
  if (!source || duration <= 0) return <div className="sv-player">暂无原片预览</div>;
  return <div className="sv-player">
    <video ref={ref} aria-label="本段原片" playsInline preload="metadata"
      src={source.split('#')[0] + '#t=' + start + ',' + end}
      onClick={() => play()} onLoadedMetadata={event => reset(event.currentTarget)}
      onSeeking={event => sync(event.currentTarget)} onTimeUpdate={event => sync(event.currentTarget)}
      onPlay={event => { sync(event.currentTarget); setPlaying(true); setError(''); }}
      onPause={() => setPlaying(false)} onEnded={event => reset(event.currentTarget)}
      onError={() => setError('原片加载失败')}/>
    {error && <span className="sv-player-error" role="status">{error}</span>}
    <div className="sv-controls">
      <input type="range" aria-label="段内进度" value={position} min={0} max={duration} step={0.01}
        onChange={event => {
          const seconds = Math.min(Number(event.target.value), Math.max(0, duration - 0.01));
          ref.current!.currentTime = start + seconds;
          setPosition(seconds);
        }}/>
      <button type="button" aria-label={playing ? '暂停' : '播放本段'} onClick={() => play()}>
        {playing ? <Pause size={16} fill="currentColor"/> : <Play size={16} fill="currentColor"/>}
      </button>
      <span>{time(position)} / {time(duration)}</span>
      <button type="button" aria-label="重播本段" onClick={() => play(true)}><RotateCcw size={16}/></button>
      <button type="button" aria-label={muted ? '开启声音' : '静音'} onClick={() => {
        ref.current!.muted = !muted;
        setMuted(!muted);
      }}>{muted ? <VolumeX size={17}/> : <Volume2 size={17}/>}</button>
      {typeof document !== 'undefined' && document.fullscreenEnabled && <button type="button" aria-label="切换全屏" onClick={() => {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void ref.current!.parentElement!.requestFullscreen();
      }}><Maximize size={16}/></button>}
    </div>
  </div>;
}

function Directory({ parts, active, onSelect, projectId, source, busy, onDirection }: SegmentStudioProps) {
  const prefix = mediaPrefixOf(source);
  const selection = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const item = selection.current;
    const list = item?.parentElement;
    if (!item || !list) return;
    const reveal = () => {
      const rect = item.getBoundingClientRect();
      const bounds = list.getBoundingClientRect();
      if (rect.top < bounds.top || rect.bottom > bounds.bottom) list.scrollTop += rect.top - bounds.top - (bounds.height - rect.height) / 2;
      if (rect.left < bounds.left || rect.right > bounds.right) list.scrollLeft += rect.left - bounds.left - (bounds.width - rect.width) / 2;
    };
    reveal();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [active]);
  return <nav className="sv-directory" aria-label="剧情目录">
    {parts.map(part => {
      const state = segmentState(part);
      const current = active === part.index;
      return <button type="button" key={part.id} ref={current ? selection : undefined}
        aria-current={current ? 'true' : undefined} disabled={!!onDirection&&busy} className="sv-entry" onClick={() => onSelect(part.index)}>
        {part.shotIds.length ? <img loading="lazy" src={originalFrame(projectId, part.shotIds[0], prefix)} alt=""/>
          : <Clapperboard size={22}/>}
        <span><strong title={part.title}><b>{partNumber(part)}</b>{part.title}</strong>
          <span>{part.target} 秒 <em data-state={state.label}>{onDirection&&!part.directionReady?part.draftLabel:state.label}</em></span></span>
      </button>;
    })}
  </nav>;
}

function Prompt({ value, pictures, preview }: { value: string; pictures: Picture[]; preview: (picture: Picture) => void }) {
  const numbered = new Map(pictures.map(p => [p.number, p]));
  return <div className="sv-script" aria-label="本段完整提示词" tabIndex={0}>
    {value.split(/(@(?:图片|场景)\d+|【[^】\n]+】)/g).map((chunk, i) => {
      if (chunk.startsWith('【')) return <strong key={i}>{chunk}</strong>;
      const image = chunk.startsWith('@') && numbered.get(Number(chunk.slice(3)));
      return image ? <button type="button" key={i} onClick={() => preview(image)}>{chunk}</button> : chunk;
    })}
  </div>;
}

function SegmentDetail({ part, studio }: { part: Segment; studio: SegmentStudioProps }) {
  const { projectId, source, busy, onGenerate, onEdit, onConfirm, onAssets } = studio;
  const { label, confirmed, candidate, pending, uncertain, error, blocked, playable } = segmentState(part);
  const [preview, setPreview] = useState<Picture>();
  const [selected, setSelected] = useState<string>();
  const [draft,setDraft]=useState<{part:Segment;text:string}>();
  const edit = draft?.text;
  const references = draft?.part.directionReferences || draft?.part.references || part.references;
  const { pictures, text } = groupReferences(projectId, references, mediaPrefixOf(source));
  const [saving,setSaving]=useState(false);
  const [failure,setFailure]=useState('');
  const display=edit ?? (!part.piece && part.directionText || part.prompt);
  const editing=edit!==undefined;
  useEffect(()=>{
    studio.onDirtyChange?.(editing);
    return ()=>studio.onDirtyChange?.(false);
  },[editing]);
  function beginEdit() {
    setFailure('');
    if (studio.onDirection) setDraft({part,text:part.directionText||''});
    else onEdit(part.index);
  }
  async function write(reset=false){
    if(!studio.onDirection || saving)return;
    if(reset && !window.confirm('将用当前剧本和关联资产重新编排本段，覆盖手动修改。其他段不受影响。继续吗？'))return;
    setSaving(true);setFailure('');
    try{
      if (draft) await studio.onDirection('edit',draft.part,draft.text);
      else await studio.onDirection(reset?'reset':'compose',part);
      setDraft(undefined);
    }catch(e){setFailure((e as Error).message);}
    finally{setSaving(false);}
  }
  const [copyState, setCopyState] = useState('');
  useEffect(() => {
    if (!copyState) return;
    const timeout = window.setTimeout(() => setCopyState(''), 2200);
    return () => window.clearTimeout(timeout);
  }, [copyState]);
  async function copy() {
    try { await navigator.clipboard.writeText(edit ?? (part.prompt || display)); setCopyState('已复制'); }
    catch { setCopyState('请手动复制'); }
  }
  const result = selected === 'source' ? undefined :
    playable.find(video => video.id === selected) ?? candidate ?? confirmed ?? playable.at(-1);
  const adopt = result && !result.outdated && !result.confirmed && !pending && !uncertain;
  const issue = uncertain ? uncertain.error || '请先核实上次生成结果，避免重复计费。'
    : error || part.problem || part.qualityProblem || (!part.prompt.trim() ? '请先补充整段导演稿。' : '');
  const outdated = result?.outdated || label === '已过期';
  return <>
    <div className="sv-media">
      <header><h3 title={part.title}>{partNumber(part)} · {part.title}</h3>
        {playable.length ? <select aria-label="预览版本" value={result?.id || 'source'}
          onChange={event => setSelected(event.target.value)}>
          <option value="source">原片片段</option>
          {playable.map((video, index) => <option key={video.id} value={video.id}>
            V{index + 1} · {video.input?.modelId==='local-segment-preview' && '本地预演 · '}{video.outdated ? '已过期' : video.confirmed ? '已确认' : '候选'}
          </option>)}
        </select> : <small>原片 {time(part.start)}–{time(part.end)}</small>}
      </header>
      {result ? <div className="sv-player"><video key={result.id} src={result.file!}
        playsInline controls preload="metadata" aria-label="本段生成视频"/></div>
        : <React.Fragment key={source + part.start + '-' + part.end}>
          <SourcePlayer source={source} start={part.start} end={part.end}/>
        </React.Fragment>}
      <header className="sv-ref-header">
        <h3>{editing&&part.piece?'整段资产':'关联资产'} <small>{pictures.length} 张图{text.length ? ' · ' + text.length + ' 条文字' : ''}</small></h3>
        <button type="button" className="sv-link" disabled={editing||saving} onClick={onAssets}>编辑资产 <ArrowRight size={14}/></button>
      </header>
      {references.length ? <div className="sv-refs" aria-label="关联参考图">
        {[...pictures, ...text].map(picture => {
          const name = picture.items.map(r => r.name).join('、');
          const kind = [...new Set(picture.items.map(assetKind))].join('、');
          const caption = picture.src ? (studio.onDirection && picture.items[0].kind==='scene'?'@场景':'@图片') + picture.number :
            part.missingAssets?.includes(name) ? '待锁图' : '仅文字';
          return <button type="button" key={picture.number || 'text-' + picture.items[0].id}
            aria-label={caption + ' ' + kind + ' ' + name} title={kind + ' · ' + name}
            onClick={() => setPreview(picture)}>
            <span>{picture.src ? <img src={picture.src} alt=""/> : <FileText size={19}/>}<b>{caption}</b></span>
            <span>{name}</span><small>{kind}</small>
          </button>;
        })}
      </div> : <button type="button" className="sv-empty" disabled={editing||saving} onClick={onAssets}>
        <ImageIcon size={16}/>关联人物、场景、商品或道具</button>}
    </div>
    <section className="sv-editor">
      <header>
        <h3>{part.piece&&!editing?'本次生成稿':'整段导演稿'}</h3>
        <button type="button" className="sv-link" onClick={copy} disabled={!display}>
          {copyState === '已复制' ? <Check size={14}/> : <Copy size={14}/>}{copyState || (studio.onDirection&&!editing&&part.prompt?'复制生成稿':'复制')}</button>
        {editing?<button type="button" className="sv-link" disabled={saving} onClick={()=>{setDraft(undefined);setFailure('');}}>取消修改</button>:
          <button type="button" className="sv-link" disabled={busy||saving}
            onClick={beginEdit}><Pencil size={14}/>{part.piece&&studio.onDirection?'修改整段原稿':'修改导演稿'}</button>}
      </header>
      {part.draftLabel && <div className="sv-origin" title={part.qualityProblem||''}>
        {part.draftModel && <span>{part.draftModel}</span>}
        {part.edited ? (part.outdated?'已保留手改稿 · 待确认':'手改稿已保护') : part.directionPreview?'已同步当前剧本与资产 · 待确认':part.draftLabel}
        {part.piece && <span>原稿第 {(part.parentIndex??part.index)+1} 段</span>}
        {studio.onDirection&&part.edited&&!editing&&<button type="button" className="sv-link sv-reset" disabled={busy||saving}
          onClick={()=>void write(true)}><RotateCcw size={13}/>用剧本重新生成覆盖本段</button>}
      </div>}
      {draft?<><div className="sv-origin">可直接改动作、场景、对白和画面提示。保留对白时间码可同步成片字幕。{part.piece?'使用整段图片编号，生成时自动重排。':''}</div>
        <textarea aria-label="编辑整段导演稿" className="sv-script" value={draft.text} maxLength={24000} disabled={saving}
          onChange={e=>{setDraft({...draft,text:e.target.value});setFailure('');}}/></>:
        studio.onDirection&&!display?<div className="sv-script sv-create"><Clapperboard size={30}/>
          <strong>{part.missingAssets?.length?'先锁定本段资产':'已载入定稿剧本'}</strong>
          {part.missingAssets?.length?part.missingAssets.join('、'):'将按原片的 '+part.shotIds.length+' 个镜头编排动作、对白与参考图。'}</div>:
          <Prompt value={display} pictures={pictures} preview={setPreview}/>}
      <footer>
        {failure && <div className="sv-issue" role="alert">{failure}</div>}
        {issue && !editing && !part.directionPreview && (!studio.onDirection || part.directionReady || !/请先合成分段导演稿/.test(issue)) && <div className="sv-issue" role="alert">{issue}</div>}
        {outdated && <div className="sv-issue">旧版视频与当前导演稿或资产不一致，请重新生成。</div>}
        <div className="sv-summary">
          <span>{draft ? draft.text.length+' / 24000 字 · '+pictures.length+' 张参考图' : part.shotIds.length+' 镜 · '+pictures.length+' 张参考图 · 目标 '+part.target+' 秒'}</span>
          <em data-state={label}>{label}</em>
        </div>
        {draft?<button type="button" className="sv-btn sv-primary" disabled={saving||!draft.text.trim()||(draft.text===draft.part.directionText && !!draft.part.directionReady)} onClick={()=>void write()}>保存本段导演稿</button>:
          studio.onDirection&&!part.directionReady?<button type="button" className="sv-btn sv-primary" disabled={busy||saving}
            onClick={part.missingAssets?.length?onAssets:part.directionNeedsEdit?beginEdit:()=>void write()}>
            {part.missingAssets?.length?'前往资产制作':part.directionNeedsEdit?'编辑本段内容':part.directionPreview?'确认更新本段导演稿':'编排本段导演稿'}</button>:
          adopt && result ? <button className="sv-btn sv-primary" type="button" disabled={busy}
          onClick={() => onConfirm(part.id, result.id)}><Check size={16}/>确认采用此版</button>
          : candidate && !pending && !uncertain ?
            <button className="sv-btn sv-primary" type="button" onClick={() => setSelected(candidate.id)}>
              <Play size={16}/>查看待确认视频</button>
          : <button className="sv-btn sv-primary" type="button" disabled={busy || blocked}
            onClick={() => onGenerate(part.id)}>
            {pending ? <Loader2 className="sv-spin" size={16}/> : <Sparkles size={16}/>}
            {pending ? '本段生成中' : uncertain ? '等待核实' : confirmed || outdated ? '重新生成本段' : '生成本段视频'}
          </button>}
      </footer>
    </section>
    {preview && <PreviewDialog picture={preview} close={() => setPreview(undefined)}/>}
  </>;
}

export function SegmentStudio(props: SegmentStudioProps) {
  const { active, parts, settings, simulated, progress, modelNotice, busy, onBatch, onNext } = props;
  const [composing,setComposing]=useState(false);
  const [failure,setFailure]=useState('');
  const waiting=parts.filter(p=>!p.directionReady);
  const canComposeAll=waiting.length>0 && waiting.every(p=>!p.missingAssets?.length && !p.directionNeedsEdit);
  async function compose(){
    if(!props.onDirection || composing)return;
    setFailure('');setComposing(true);
    try{await props.onDirection('compose');}catch(e){setFailure((e as Error).message);}
    finally{setComposing(false);}
  }
  const part = parts[active] || parts[0];
  if (!part) return <section className="segment-studio">完成剧情分段后，可以在这里生成视频。</section>;
  const remaining = parts.filter(canBatchSegment).length;
  const stale = parts.filter(p=>segmentState(p).label==='已过期');
  const affected=stale.find(p=>p.index===part.index)||stale[0];
  const complete = parts.filter(item => segmentState(item).confirmed).length;
  return <section className="segment-studio" aria-label="按剧情分段生成视频">
    <div className="sv-toolbar">
      <h2>{props.onDirection?'分段导演稿与视频':'剧情分段'} <span>· {parts.some(p=>p.piece) ? new Set(parts.map(p=>p.parentIndex)).size+' 段 / '+parts.length+' 条视频' : parts.length+' 段'}</span></h2>
      <div className="sv-settings">{settings}</div>
      {props.onDirection&&canComposeAll?<button type="button" className="sv-btn sv-primary" disabled={busy||composing}
        onClick={compose}><Clapperboard size={15}/>编排 {waiting.length} 段导演稿</button>:
        complete === parts.length ? <button className="sv-btn sv-primary" type="button" disabled={busy} onClick={onNext}>
        合成成片 <ArrowRight size={16}/></button> :
        <button type="button" className="sv-btn" disabled={busy || !remaining} onClick={onBatch}>
          <Clapperboard size={15}/>批量生成 · {remaining} 段</button>}
    </div>
    <div className="sv-note" role="status">
      <span>{complete}/{parts.length} 段已确认</span>
      <span>{parts.some(p=>p.piece)?'按完整镜头切分，保留原稿':'每段生成一条视频'}</span>
      {!!affected && <button type="button" className="ss-stale" onClick={()=>props.onSelect(affected.index)}>
        {stale.length} 段需更新 · 查看第 {partNumber(affected)} 段</button>}
      {simulated && <b>本地模拟</b>}
      {progress && <strong>{progress}</strong>}
      {modelNotice && <span>{modelNotice}</span>}
    </div>
    {failure&&<div role="alert" className="sv-issue">{failure}</div>}
    <div className="sv-grid">
      <Directory {...props} active={part.index}/>
      <React.Fragment key={part.id}><SegmentDetail part={part} studio={props}/></React.Fragment>
    </div>
  </section>;
}
