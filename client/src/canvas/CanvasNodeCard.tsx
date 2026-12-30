import { ImageThumbnail } from '../components/MediaPreview';
import { mediaPreviewUrl } from '../utils/mediaPreview';
import { flushSync } from 'react-dom';
import { memo, useEffect, useRef, useState, type MutableRefObject, type PointerEvent, type MouseEvent } from 'react';
import { Camera, CheckCircle2, Download, Ellipsis, History, Image as ImageIcon, Loader2, Maximize2, Music2, Play, Plus, Replace, RotateCw, Type, Video } from 'lucide-react';
import { publicCanvasJobMessage } from '../../../shared/generationMessages';
import { canvasVideoSource, type CanvasNode } from './model';
import { mediaFrame, type ReportMediaSize } from './mediaFrames';
export type CanvasNodeActions = {
  begin: (event: PointerEvent, ids?: string[], resize?: boolean) => void;
  beginLink: (event: PointerEvent, node: CanvasNode, side: 'in' | 'out') => void;
  select: (id: string, open: boolean) => void;
  context: (event: MouseEvent, node: CanvasNode) => void;
  connectClick: (event: MouseEvent, id: string) => void;
  startEdit: () => void;
  finishEdit: () => void;
  titlePointerDown: (event: PointerEvent<HTMLInputElement>, id: string, isSelected: boolean) => void;
  textPointerDown: (event: PointerEvent, id: string) => void;
  editNode: (id: string, patch: Partial<CanvasNode>) => void;
  pick: (id: string) => void;
  downloadNode: (node: CanvasNode) => Promise<void>;
  previewNode: (node: CanvasNode) => void;
  frameMenu?: (node: CanvasNode, button: HTMLButtonElement) => void;
  openHistory: (id: string) => void;
};
type Props = {
  mediaRatio?: number; reportSize?: ReportMediaSize;
  incomingConnected?: boolean; outgoingConnected?: boolean;
  node: CanvasNode; isSelected: boolean; incomingReady: boolean; outgoingReady: boolean;
  linkState: '' | 'valid' | 'invalid'; actions: MutableRefObject<CanvasNodeActions>;
  storyImage?: string; storyCount?: number; storyText?: string; storySeconds?: number;
  referenceLabel?: string; vertical?: boolean; phone?: boolean; overview?: boolean;
};

type NodeMediaProps = { src: string; title: string; overview: boolean; reportSize?: ReportMediaSize };
const NodeImage = memo(function NodeImage({ src, title, overview, reportSize }: NodeMediaProps) {
  // A preview queue miss on a distant card must not trigger an original-size
  // download. Full cards retain the usual thumbnail -> original fallback.
  const preview = mediaPreviewUrl(src, 'image');
  const [failed, setFailed] = useState<{src: string; deferred: boolean}>();
  const fallback = failed?.src === src;
  if (overview && fallback && failed.deferred) return <span role="img" aria-label={title}>图片</span>;
  return <img src={preview && !fallback ? preview : src} alt={title} draggable={false}
    loading="lazy" decoding="async" fetchPriority={overview ? 'low' : 'auto'}
    onLoad={({currentTarget: image}) => {
      reportSize?.(src, image.naturalWidth, image.naturalHeight);
      if (fallback && failed.deferred) setFailed({src, deferred: false});
    }}
    onError={preview && !fallback ? () => setFailed({src, deferred: overview}) : undefined}/>;
});

const NodeVideo = memo(function NodeVideo({ src, title, overview, reportSize }: NodeMediaProps) {
  const video = useRef<HTMLVideoElement>(null);
  const initialPoster = mediaPreviewUrl(src, 'poster');
  const [posterState,setPosterState]=useState<'initial'|'waiting'|'retry'|'missing'|'recovered'>('initial');
  const poster = initialPoster && (posterState==='retry' || posterState==='missing' || posterState==='recovered') ? initialPoster+'&coverRetry=1' : initialPoster;
  const [phase, setPhase] = useState<'initial' | 'active' | 'failed'>('initial');
  const cover = Boolean(poster) && phase === 'initial';
  const posterOnly = overview && cover;
  useEffect(()=>{
    if (!cover || posterState!=='waiting' || overview) return;
    const timer=setTimeout(()=>setPosterState('retry'),2500);
    return ()=>clearTimeout(timer);
  },[cover,posterState,overview]);
  const failedPoster=()=>setPosterState(state=>state==='initial' || state==='waiting'?'waiting':'missing');
  const measurePoster = (image: HTMLImageElement) => {
    setPosterState(state=>state==='waiting'?'initial':state==='missing' || state==='retry'?'recovered':state);
    reportSize?.(src, image.naturalWidth, image.naturalHeight, true);
  };
  const unavailable=cover && (posterState==='waiting' || posterState==='retry' || posterState==='missing');
  const measureVideo = () => {
    const player = video.current;
    if (player) reportSize?.(src, player.videoWidth, player.videoHeight);
  };
  const start = () => {
    // Mount before play() in this very click, including on browsers where
    // tapping a button doesn't focus it. Never replace a started player.
    if (posterOnly) flushSync(() => setPhase('active'));
    const player = video.current;
    if (!player) return;
    setPhase('active');
    // A fatal media error needs an explicit reload. A paused clip must keep its position.
    if (player.error) player.load();
    void player.play()?.catch(error => {
      if (video.current === player && error?.name !== 'AbortError') setPhase('failed');
    });
  };
  return <>
    {posterOnly ? <img src={poster} alt={title} loading="lazy" decoding="async" fetchPriority="low" draggable={false}
      onError={failedPoster} style={unavailable?{opacity:0}:undefined} onLoad={e => measurePoster(e.currentTarget)}/>
      : <video ref={video} draggable={false} aria-label={title} src={canvasVideoSource(src)} controls={!cover} playsInline
      preload={!overview && src.startsWith('data:video/') ? 'metadata' : 'none'} poster={poster}
      onLoadedMetadata={measureVideo} onResize={measureVideo}
      onPointerDown={event => { if (!cover) event.stopPropagation(); }}
      onPlay={() => setPhase('active')} onError={() => setPhase('failed')}/>}
    {/* Native poster dimensions aren't exposed on HTMLVideoElement. Reuse its
        preview URL without preloading the video stream. */}
    {cover && !posterOnly && <img alt="" src={poster} style={{display:'none'}} onError={failedPoster}
      onLoad={e => measurePoster(e.currentTarget)}/>}
    {unavailable && <div className="studio-poster-unavailable">
      {posterOnly ? <Video size={40}/> : <span>{posterState!=='missing'?'正在重试加载封面':'暂无封面，点击播放'}</span>}
    </div>}
    {(cover || phase === 'failed') && <button className={cover ? 'studio-node-play' : 'studio-node-retry'}
      aria-label={`${cover ? '播放视频' : '重试播放'} ${title}`} onPointerDown={event => event.stopPropagation()}
      onClick={event => { event.stopPropagation(); start(); }}>
      {cover ? !posterOnly && <Play size={19} fill="currentColor"/> : <><RotateCw size={15}/>重试播放</>}
    </button>}
  </>;
});

function emptyTitle({job, kind}: CanvasNode) {
  if (!job) return kind === 'image' ? '下一张好作品，从这里开始' : kind === 'audio' ? '让文字拥有声音' : '让画面动起来';
  if (job.status === 'error') return '生成未完成';
  if (job.status === 'interrupted') return '请核实任务结果';
  if (job.message === '视频已生成，正在等待结果交付') return '已生成，等待交付';
  if (job.message === '视频已生成，正在保存到本站存储') return '正在保存结果';
  return job.status === 'done' ? '请核实任务结果' : '正在创作中';
}

// Events read the current controller; viewport/draft updates do not repaint unchanged media cards.
export default memo(function CanvasNodeCard({ node, mediaRatio, reportSize, incomingConnected, outgoingConnected, storyImage, storyCount, storyText, storySeconds, isSelected, incomingReady, outgoingReady, linkState, actions, referenceLabel, vertical, phone, overview }: Props) {
  // Focus can be inside an editor or native player even when the selection
  // changes. Keep the same DOM and input selection through zoom transitions.
  const [focused, setFocused] = useState(false);
  const compact = Boolean(overview && !focused);
  const Icon = node.kind === 'image' ? ImageIcon : node.kind === 'video' ? Video : node.kind === 'audio' ? Music2 : Type;
  const label = node.kind === 'image' ? '图片' : node.kind === 'video' ? '视频' : '音频';
  const overviewTitle = compact ? `${referenceLabel ? '@' + referenceLabel : node.kind === 'text' ? '文字' : label} · ${node.title}` : undefined;
  const running = node.job?.status === 'running';
  const done = node.job?.status === 'done';
  const message = publicCanvasJobMessage(node.job);
  const progress = node.job?.progress == null ? undefined : Math.min(100, Math.max(0, node.job.progress));
  const versions = node.versions?.length || 0;
  const summary = !compact && isSelected && node.src && node.kind !== 'text' && (done || versions > 0);
  const showJob = node.job && (!done || !node.src || (message && message !== '已完成'));
  const frame = mediaFrame(node, mediaRatio);
  const connector = (side: 'in' | 'out', connected?: boolean) => {
    const input = side === 'in';
    const ready = input ? incomingReady : outgoingReady;
    return <button type="button" data-board-add data-connected={connected || undefined}
      className={`studio-port port-${side} ${ready ? 'ready' : ''} ${linkState ? 'link-' + linkState : ''}`}
      aria-label={input ? `连接到 ${node.title}` : `从 ${node.title} 连接`} aria-haspopup="menu"
      title={input ? '添加上游节点，或拖动连接参考素材' : '添加下游节点，或拖动连接已有节点'}
      onKeyDown={e => { if (e.code === 'Space') e.stopPropagation(); }}
      onPointerDown={e => actions.current.beginLink(e, node, side)}
      onClick={e => actions.current.connectClick(e, node.id)}><Plus size={14} aria-hidden="true"/></button>;
  };
  return <article className={`studio-node kind-${node.kind} ${node.src ? 'has-media' : 'is-empty'} ${isSelected ? 'is-selected' : ''}`}
    data-vertical={vertical || undefined} data-phone={phone || undefined} data-job={node.job?.status}
    data-overview-title={overviewTitle} data-node-id={node.id}
    onFocusCapture={() => setFocused(true)}
    onBlurCapture={event => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setFocused(false);
    }}
    data-compact={frame.width < 320 || undefined} data-short={frame.height < 192 || undefined}
    data-narrow={frame.width < 170 || undefined}
    style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height }} aria-label={node.title}
    onPointerDown={event => actions.current.begin(event, [node.id])}
    onDoubleClick={event => {
      const target = event.target as HTMLElement;
      if (node.kind === 'text' || target.closest('input,textarea,select,video[controls],audio,button:not(.studio-node-empty)')) return;
      event.preventDefault(); event.stopPropagation();
      actions.current.select(node.id, true);
    }}
    onContextMenu={event => actions.current.context(event, node)}>
    {connector('in', incomingConnected)}
    {!compact && <header>
      <span className="studio-node-icon"><Icon size={16}/></span>
      <input aria-label="素材名称" value={node.title} maxLength={120} title="拖动标题栏移动卡片，再次点击或双击修改名称"
        onPointerDown={event => actions.current.titlePointerDown(event, node.id, isSelected)}
        onDoubleClick={event => { event.stopPropagation(); event.currentTarget.focus(); event.currentTarget.select(); }}
        onFocus={() => { actions.current.startEdit(); actions.current.select(node.id, false); }}
        onChange={event => actions.current.editNode(node.id, { title: event.target.value })} onBlur={() => actions.current.finishEdit()}/>
      {referenceLabel ? <span className="studio-node-reference">@{referenceLabel}</span>
        : phone && node.kind !== 'audio' && node.settings?.resolution ? <span className="studio-node-resolution">{node.settings.resolution}</span>
        : <button className="studio-node-more" aria-label={`更多操作 ${node.title}`} title="更多操作" onPointerDown={event => event.stopPropagation()}
          onKeyDown={event => { if (event.code === 'Space') event.stopPropagation(); }}
          onClick={event => actions.current.context(event, node)}><Ellipsis size={17}/></button>}
    </header>}
    {node.kind === 'text' ? compact ? <div className="studio-overview-text">{node.text.slice(0, 120) || '写下想法、提示词或分镜…'}</div> : <>
      <textarea aria-label="卡片文字" placeholder="写下想法、提示词或分镜…" value={node.text} onPointerDown={event => actions.current.textPointerDown(event, node.id)}
        onFocus={() => actions.current.startEdit()} onChange={event => actions.current.editNode(node.id, { text: event.target.value })} onBlur={() => actions.current.finishEdit()}/>
      <footer><span>{node.text.length} 字</span></footer>
    </> : node.src ? <div className="studio-media" onPointerDownCapture={event => {
      // A touch on a native player still selects its node and exposes the phone actions.
      if (phone && !isSelected && event.button === 0 && (event.target as Element).closest('audio,video[controls],.studio-node-play,.studio-node-retry')) {
        actions.current.select(node.id, false);
      }
    }}>
      {node.kind === 'image' ? <NodeImage key={node.src} src={node.src} title={node.title} overview={compact} reportSize={reportSize}/>
        : node.kind === 'audio' ? <audio src={node.src} aria-label={node.title} preload="none" controls onPointerDown={event => event.stopPropagation()} />
        : <NodeVideo key={node.src} src={node.src} title={node.title} overview={compact} reportSize={reportSize}/>}
      {!compact && <div className="studio-node-media-actions" onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
        {node.kind === 'video' && !running && actions.current.frameMenu &&
          <button type="button" className="studio-frame-trigger" aria-haspopup="menu" aria-label={`截帧与续拍 ${node.title}`} title="截帧与续拍"
            onClick={event => actions.current.frameMenu?.(node,event.currentTarget)}><Camera size={16}/></button>}
        <button className="studio-node-pick" disabled={running} aria-label="从素材库选择 / 替换" title="从素材库选择 / 替换"
          onClick={() => actions.current.pick(node.id)}><Replace size={16}/></button>
        {node.kind === 'image' && <button className="studio-node-enlarge" aria-label={`放大查看 ${node.title}`} title="放大查看原图"
          onClick={() => actions.current.previewNode(node)}><Maximize2 size={15}/><span>放大查看</span></button>}
        <button className="studio-node-download" aria-label={`下载${label} ${node.title}`} title={`下载${label}`}
          onClick={() => void actions.current.downloadNode(node)}><Download size={16}/><span>下载{label}</span></button>
      </div>}
    </div> : <>
      <button className="studio-node-empty" onClick={event => { if (event.detail === 0) actions.current.select(node.id, false); }}>
        {!compact && storyImage ? <ImageThumbnail className="story-node-thumbnail" src={storyImage} alt="分镜参考图" draggable={false}/> : !compact && <span className="studio-empty-badge">{running ? node.job?.message === '视频已生成，正在等待结果交付'
          ? <CheckCircle2 size={23}/> : <Loader2 size={23} className="studio-spin" /> : <Icon size={24}/>}</span>}
        <strong>{node.storyboardId && !node.job ? '分镜草稿 · ' + (storySeconds ?? node.settings?.seconds ?? 5) + ' 秒' : emptyTitle(node)}</strong>
        {!compact && node.storyboardId && !node.job && <span className="story-node-text">{(storyText ?? node.text).slice(0, 140)}</span>}
        {!compact && !node.job && <span>{node.storyboardId ? (storyCount ? '已关联 ' + storyCount + ' 项素材' : '文生视频') : phone ? '连接参考素材，点按创作' : '连接参考素材，双击节点开始创作'}</span>}
      </button>
    </>}
    {showJob && <div className="studio-node-job" role="status" title={message}>
      <span>{message}{running && progress != null && !message.includes('%') && `${message ? ' · ' : ''}${Math.round(progress)}%`}</span>
      {!compact && running && <progress aria-label="生成进度" max={100} value={progress}/>}
    </div>}
    {!compact && node.kind !== 'text' && !node.src && <button className="studio-node-pick" disabled={running} onPointerDown={event => event.stopPropagation()}
      onClick={() => node.storyboardId && !node.job ? actions.current.select(node.id, true) : actions.current.pick(node.id)}>{node.storyboardId && !node.job ? '编辑草稿' : '从素材库选择 / 上传'}</button>}
    {summary && <footer className="studio-node-summary">
      {done && !showJob && <span className="studio-node-done" role="status">已完成</span>}
      {node.kind !== 'audio' && <span className="studio-node-format">{[node.ratio, !phone && node.settings?.resolution].filter(Boolean).join(' · ')}</span>}
      {versions > 0 && <button aria-label={`历史版本 ${versions}`} onPointerDown={event => event.stopPropagation()} onClick={() => actions.current.openHistory(node.id)}>
        <History size={14}/>历史版本 {versions}
      </button>}
    </footer>}
    {connector('out', outgoingConnected)}
    {isSelected && <button className="studio-resize" aria-label="调整素材大小" title="拖动调整大小" onPointerDown={e => actions.current.begin(e, [node.id], true)} />}
  </article>;
});
