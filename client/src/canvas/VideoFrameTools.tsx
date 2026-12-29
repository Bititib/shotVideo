import { useRef, useState } from 'react';
import { Camera, FastForward, Loader2, SkipBack, SkipForward, X } from 'lucide-react';
import CachedVideo from '../components/CachedVideo';
import { canvasVideoSource, type CanvasNode } from './model';
import type { FrameAction } from './frameNodes';
import './VideoFrameTools.css';

const tools = [
  { id: 'first', label: '截取首帧', icon: SkipBack },
  { id: 'current', label: '截取当前帧', icon: Camera },
  { id: 'last', label: '截取尾帧', icon: SkipForward },
  { id: 'continue', label: '尾帧续拍', icon: FastForward },
] as const;
type FrameControls = {
  busy?: FrameAction;
  onAction: (action: FrameAction, video?: HTMLVideoElement) => void;
};

export function FrameButtons({busy, onAction, menu}: FrameControls & {menu?: boolean}) {
  return <div className="studio-frame-buttons" role="group" aria-label="视频截帧">
    {tools.map(({id,label,icon:Icon}) => <button type="button" key={id} disabled={!!busy}
      role={menu ? 'menuitem' : undefined} data-frame-action={id}
      title={id === 'continue' ? '截取尾帧并将它设为新视频的首帧，确认后再生成' : label + '为独立图片'}
      onClick={() => onAction(id)}>
      {busy === id ? <Loader2 size={15} className="studio-spin"/> : <Icon size={15}/>}
      {label}
    </button>)}
  </div>;
}

export function VideoFramePreview({node, busy, error, onAction, onClose, initialTime}: FrameControls & {
  node: CanvasNode; error?: string; onClose: () => void; initialTime?: number;
}) {
  const player = useRef<HTMLDivElement>(null);
  const [time, setTime] = useState(initialTime ?? 0);
  const [ready, setReady] = useState(false);
  return <div className="studio-overlay studio-preview studio-frame-preview" onClick={onClose}
    role="dialog" aria-modal="true" aria-label="素材预览">
    <button type="button" className="studio-preview-close" aria-label="关闭预览"><X size={24}/></button>
    <div className="studio-frame-player" ref={player} onClick={event => event.stopPropagation()}>
      <CachedVideo cacheUrl={node.src!} src={canvasVideoSource(node.src!)} showCacheBadge controls playsInline
        autoPlay={initialTime == null} preload="auto"
        onLoadedMetadata={e => {
          if (initialTime && Number.isFinite(e.currentTarget.duration))
            e.currentTarget.currentTime = Math.min(initialTime, e.currentTarget.duration);
        }}
        onLoadedData={() => setReady(true)} onError={() => setReady(false)}
        onTimeUpdate={e => setTime(e.currentTarget.currentTime)}/>
    </div>
    <section className="studio-frame-bar" onClick={event => event.stopPropagation()}>
      <header><strong>{node.title}</strong><span>{time.toFixed(2)} 秒</span></header>
      <FrameButtons busy={busy} onAction={action => onAction(action,player.current?.querySelector('video') ?? undefined)}/>
      {error ? <p role="alert">{error}</p> :
        <p role="status">{busy ? '正在截取画面，关闭预览可取消' :
          !ready ? '等待视频画面加载' : '拖动进度条选择画面。尾帧续拍只创建草稿。'}</p>}
    </section>
  </div>;
}
