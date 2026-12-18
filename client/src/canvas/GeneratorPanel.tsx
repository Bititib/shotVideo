import { createPortal } from 'react-dom';
import { canvasModelPrice } from './modelPrice';
import { HussMidjourneySettings } from '../components/HussMidjourneySettings';
import { HUSS_MJ_MODEL, HUSS_MJ_DEFAULT_QUALITY, hussMjOptions, type HussMjOptions } from '../../../shared/hussMidjourney';
import { modelAvailabilityMessage } from '../../../shared/upstreamAvailability';
import { publicCanvasJobMessage } from '../../../shared/generationMessages';
import { useVideoQuote } from '../hooks/useVideoQuote';
import type { ModelInputLimits } from '../../../shared/modelRouting';
import { ttsVoices } from '../../../shared/tts';
import ReferencePrompt from './ReferencePrompt';
import SmartReference, { type SmartReferenceResult } from '../components/SmartReference';
import { candidateFilter, currentAssets, smartLimits, type CanvasSmartLimits } from './smartReferences';
import './smartReferences.css';
import { bindReferences, referenceLabel, insertReference, resolveReferenceMentions, type ReferenceBindings } from './referenceMentions';
import type { CSSProperties } from 'react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Video, Sparkles, X, RefreshCw, Paperclip, Crosshair } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { ImageModel } from '../api/imageGen';
import type { VideoModel } from '../api/video';
import { useCanvasModels, type CanvasModel } from './useCanvasModels';
import { snumomSdMiniSecondsForResolution } from '../utils/videoModelCapabilities';
import { useAuthStore } from '../stores/authStore';
import { canvasVideoReferenceLimits } from '../../../shared/canvasVideoReferences';
import { VIDEO_EDIT_MODEL, videoInputError } from './videoInputs';
import type { CanvasDocument, CanvasNode, GenerationDraft } from './model';

export type GenerateOptions = GenerationDraft & { inputPrompt?: string; expectedCost?: number; routingLimits?: ModelInputLimits };
const EMPTY_MODELS: CanvasModel[] = [];
type Props = { onPreviewReference?: (node: CanvasNode) => void; document?: CanvasDocument; projects?: CanvasDocument[]; onMentionReference?: (node: CanvasNode, draft: GenerationDraft, start: number, end: number) => {prompt: string; caret: number; bindings: ReferenceBindings} | {error: string} | undefined; onPickReferences?: (kind: GenerationDraft['kind']) => void; onFocus?: () => void; onReorderReference?: (id: string, direction: number) => void; onUploadReferences?: (kind: GenerationDraft['kind']) => void; onDropReferences?: (kind: GenerationDraft['kind'], files: File[]) => void; importing?: boolean; key?: string; draft?: GenerationDraft; onDraft?: (draft: GenerationDraft) => void; references: CanvasNode[]; selected?: CanvasNode; busy: boolean; onClose: () => void; onGenerate: (options: GenerateOptions) => void; onConnect: () => void; onRemoveReference?: (id: string) => void };
type SmartProps = {
  onSmartReferences?: (draft: GenerationDraft, result: SmartReferenceResult, limits: CanvasSmartLimits) => GenerationDraft;
};
export default function GeneratorPanel({ onSmartReferences, onPreviewReference, document: canvasDocument, projects, onMentionReference, onPickReferences, onFocus, onReorderReference, draft, onDraft, references, selected, busy, onClose, onGenerate, onRemoveReference, onUploadReferences, onDropReferences, importing }: Props & SmartProps) {
  const [menu, setMenu] = useState<'models' | 'params' | null>(null);
  const [search, setSearch] = useState('');
  const modelTrigger = useRef<HTMLButtonElement>(null);
  const paramsTrigger = useRef<HTMLButtonElement>(null);
  const modelPopup = useRef<HTMLDivElement>(null);
  const paramsPopup = useRef<HTMLDivElement>(null);
  const popup = menu === 'models' ? modelPopup : paramsPopup;
  // Keep theme inheritance, but escape the composer's backdrop-filter containing block.
  const popupHost = modelTrigger.current?.closest('.studio-shell') || window.document.body;
  // The first render must already be out of flow. Otherwise measuring the
  // trigger includes the menu's height and the composer then moves underneath it.
  const [popupStyle, setPopupStyle] = useState<CSSProperties>({ position: 'fixed' });
  useLayoutEffect(() => {
    if (!menu) return;
    let lastBounds = '';
    const position = () => {
      const rect = (menu === 'models' ? modelTrigger : paramsTrigger).current?.getBoundingClientRect();
      if (!rect) return;
      const bounds = [rect.left, rect.top, rect.bottom, window.innerWidth, window.innerHeight].join(':');
      if (bounds === lastBounds) return;
      lastBounds = bounds;
      const width = Math.min(menu === 'models' ? 360 : 250, window.innerWidth - 24);
      const above = rect.top - 20, below = window.innerHeight - rect.bottom - 20;
      const up = above >= Math.min(320, below);
      setPopupStyle({position:'fixed', width, left:Math.max(12,Math.min(rect.left,window.innerWidth-width-12)),
        top:up ? 'auto' : Math.max(12,rect.bottom+8), // The parameter popover has a CSS bottom offset. Clear it when opening downwards.
        bottom:up ? Math.max(12,window.innerHeight-rect.top+8) : menu === 'params' ? 'auto' : undefined,
        maxHeight:Math.max(80,Math.min(360,up ? above : below))});
    };
    // ResizeObserver does not observe translations from panning or node movement.
    let frame = 0;
    const followAnchor = () => { position(); frame = requestAnimationFrame(followAnchor); };
    followAnchor(); window.addEventListener('resize',position); window.addEventListener('scroll',position,true);
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(position);
    const trigger = (menu === 'models' ? modelTrigger : paramsTrigger).current;
    if (trigger) {
      observer?.observe(trigger);
      const composer = trigger.closest('.studio-composer-anchor') || trigger.closest('.studio-inspector');
      if (composer) observer?.observe(composer);
    }
    const dismiss = (e: PointerEvent) => { const target=e.target as Node; if (!popup.current?.contains(target) && !modelTrigger.current?.contains(target) && !paramsTrigger.current?.contains(target)) setMenu(null); };
    const escape = (e: KeyboardEvent) => { if(e.key === 'Escape') {e.preventDefault();e.stopPropagation();setMenu(null);(menu === 'models' ? modelTrigger : paramsTrigger).current?.focus();} };
    document.addEventListener('pointerdown',dismiss); document.addEventListener('keydown',escape,true);
    return () => { cancelAnimationFrame(frame); observer?.disconnect();window.removeEventListener('resize',position);window.removeEventListener('scroll',position,true);document.removeEventListener('pointerdown',dismiss);document.removeEventListener('keydown',escape,true); };
  }, [menu]);
  const user = useAuthStore(s => s.user);
  const [kind, setKind] = useState<GenerationDraft['kind']>(draft?.kind ?? (selected?.kind === 'video' ? 'video' : selected?.kind === 'audio' ? 'audio' : 'image'));
  const [prompt, setPrompt] = useState(draft?.prompt ?? selected?.text ?? '');
  const [savedBindings, setBindings] = useState<ReferenceBindings>(draft?.referenceBindings ?? {});
  const bindings = useMemo(() => bindReferences(savedBindings, references), [savedBindings, references]);
  useEffect(() => { if (bindings !== savedBindings) setBindings(bindings); }, [bindings, savedBindings]);
  const [model, setModel] = useState(draft?.model ?? selected?.model ?? '');
  const { models: catalog, loading, refreshing, error, refresh } = useCanvasModels(kind, user?.id, model);
  const images = kind === 'image' ? catalog : EMPTY_MODELS;
  const videos = kind === 'video' ? catalog : EMPTY_MODELS;
  const audios = kind === 'audio' ? catalog : EMPTY_MODELS;
  const [mjOptions,setMjOptions] = useState<HussMjOptions>(draft?.mjOptions ?? selected?.settings?.mjOptions ?? {});
  const isMj = kind === 'image' && model === HUSS_MJ_MODEL;
  let mjError = '';
  if (isMj) { try { hussMjOptions(mjOptions); } catch (e) {mjError = e instanceof Error ? e.message : '请检查风格参数';} }
  const [count, setCount] = useState(draft?.count || 1);
  const [videoMode, setVideoMode] = useState<NonNullable<GenerationDraft['videoMode']>>(draft?.videoMode || (selected?.kind === 'video' && selected.src && !selected.generator ? 'edit' : 'reference'));
  const referenceSignature = references.map(n => n.id + ':' + n.kind).join('|');
  const previousReferences = useRef<string | undefined>(undefined);
  useEffect(() => {
    const signature = kind + ':' + referenceSignature;
    if (previousReferences.current === signature) return;
    previousReferences.current = signature;
    if (kind !== 'video') return;
    if (references.some(n => n.kind === 'video' || n.kind === 'audio')) {
      if (videoMode !== 'edit' || references.some(n => n.kind === 'audio')) setVideoMode('multimodal');
    } else if (references.some(n => n.kind === 'image') && videoMode === 'text') setVideoMode('reference');
  }, [kind, referenceSignature, videoMode]);
  const [firstFrameId, setFirstFrame] = useState(draft?.firstFrameId || '');
  const [lastFrameId, setLastFrame] = useState(draft?.lastFrameId || '');
  const [voice, setVoice] = useState(draft?.voice || '');
  const voices = ttsVoices(audios.find(m => m.id === model)?.voices);
  useEffect(() => {
    if (kind === 'audio') setVoice(current => voices.includes(current) ? current : (voices[0] || ''));
  }, [kind, voices]);
  const [ratio, setRatio] = useState(draft?.ratio ?? selected?.ratio ?? '16:9');
  const [resolution, setResolution] = useState(draft?.resolution ?? selected?.settings?.resolution ?? (selected?.kind === 'video' ? '720p' : '1K'));
  const [seconds, setSeconds] = useState(draft?.seconds ?? selected?.settings?.seconds ?? 5);
  useEffect(() => { onDraft?.({ mjOptions, kind, prompt, model, ratio, resolution, seconds, count, videoMode, firstFrameId, lastFrameId, voice, referenceBindings: bindings }); }, [kind, prompt, model, ratio, resolution, seconds, count, videoMode, firstFrameId, lastFrameId, voice, JSON.stringify(bindings), JSON.stringify(mjOptions)]);
  const models = kind === 'image' ? images : kind === 'audio' ? audios : videos.filter(m => videoMode === 'edit' ? m.id === VIDEO_EDIT_MODEL : videoMode === 'multimodal' ? Boolean(m.routingLimits ? m.routingLimits.maxVideos || m.routingLimits.maxAudios : canvasVideoReferenceLimits(m.id)) : m.id !== VIDEO_EDIT_MODEL);
  const activeModel = models.find(m => m.id === model);
  const limits = useMemo(() => smartLimits(kind, videoMode, activeModel), [kind, videoMode, activeModel]);
  const targetId = selected?.kind === kind && (!selected.src || selected.generator) ? selected.id : undefined;
  const accept = useMemo(() => candidateFilter(canvasDocument?.id, canvasDocument?.edges, targetId, limits.wavOnly),
    [canvasDocument?.id, canvasDocument?.edges, targetId, limits.wavOnly]);
  const current = useMemo(() => currentAssets(references, bindings, canvasDocument?.id), [references, bindings, canvasDocument?.id]);
  const video = kind === 'video' ? videos.find(m => m.id === model) : undefined;
  const managedLimits = (activeModel as ImageModel | VideoModel | undefined)?.routingLimits;
  const allowedImageCounts = [1, 2, 4].filter(n => isMj ? n === 1 : managedLimits?.outputsPerTask ? n === managedLimits.outputsPerTask : !managedLimits || n <= managedLimits.maxOutputs);
  const outputCount = isMj ? 1 : kind === 'image' ? (managedLimits?.outputsPerTask || (allowedImageCounts.includes(count) ? count : (allowedImageCounts[0] ?? 1))) : count;
  useEffect(() => { if (kind === 'image' && outputCount !== count) setCount(outputCount); }, [kind, model, outputCount, count]);
  const resolutions = managedLimits ? managedLimits.resolutions : kind === 'image' ? (model === 'gpt-image-2' ? ['1K', '4K'] : ['1K', '2K', '4K']) : Object.keys(video?.rates ?? { '720p': 0 });
  const durations = kind === 'video' && videoMode === 'edit' ? [10] : model === 'sd-mini' ? [snumomSdMiniSecondsForResolution(resolution)]
    : video?.allowedSeconds?.length ? video.allowedSeconds : [5, 10, 15].filter(n => !video?.maxSeconds || n <= video.maxSeconds);
  useEffect(() => { if (!loading && !models.some(m => m.id === model)) setModel(models.find(m => m.id === selected?.model)?.id || models.find(m => m.available)?.id || models[0]?.id || ''); }, [kind, videoMode, images, videos, audios, model, loading]);
  useEffect(() => { if (!loading && !resolutions.includes(resolution)) setResolution(resolutions[0] || (kind === 'image' ? '1K' : '720p')); }, [kind, model, resolutions.join(','), loading]);
  const durationModel = useRef(draft?.seconds != null || selected?.settings?.seconds != null ? model : undefined);
  useEffect(() => {
    if (loading || !video) return;
    const newModel = durationModel.current !== video.id;
    durationModel.current = video.id;
    if (newModel && managedLimits?.defaultSeconds !== undefined) setSeconds(managedLimits.defaultSeconds);
    else if (!durations.includes(seconds)) setSeconds(durations[0] || 5);
  }, [video?.id, model, resolution, durations.join(','), loading]);
  const ratios = managedLimits ? managedLimits.ratios : kind === 'video' && videoMode === 'edit' ? ['16:9', '9:16'] : ['16:9', '9:16', '1:1', '4:3', '3:4'];
  useEffect(() => { if (!ratios.includes(ratio)) setRatio(ratios[0]); }, [kind, videoMode, ratio, ratios.join(',')]);
  const imageRefs = references.filter(n => n.kind === 'image' && n.src);
  const inputError = videoInputError({ kind, videoMode, model, ratio, seconds, resolution, count: outputCount, firstFrameId: firstFrameId || imageRefs[0]?.id, lastFrameId }, references, managedLimits);
  const referenceLimits = kind === 'video' && videoMode === 'multimodal' ? managedLimits ? { images: managedLimits.maxImages, videos: managedLimits.maxVideos, audios: managedLimits.maxAudios, wavOnly: false } : canvasVideoReferenceLimits(model) : undefined;
  const textRefs = references.filter(n => n.kind === 'text' && n.text.trim());
  const combined = [...textRefs.map(n => n.text), prompt.trim()].filter(Boolean).join('\n\n');
  const mentionResult = useMemo(() => resolveReferenceMentions(combined, bindings, references,
    {kind, videoMode, firstFrameId:firstFrameId || imageRefs[0]?.id, lastFrameId}),
    [combined, bindings, references, kind, videoMode, firstFrameId, lastFrameId]);
  const hasPrompt = Boolean(combined);
  const missingRef = Boolean(video?.requireRef && !imageRefs.length);
  const supportsFrames = managedLimits ? managedLimits.firstFrame : /^(veo|wan3\.0)/i.test(model);
  const frameInvalid = kind === 'video' && videoMode === 'frames' && (!supportsFrames || !imageRefs.some(n => n.id === (firstFrameId || imageRefs[0]?.id)) || Boolean(lastFrameId && !imageRefs.some(n => n.id === lastFrameId)));
  const imagePrice = kind === 'image' ? (activeModel as ImageModel | undefined)?.resolutionPrices?.[resolution] ?? (activeModel as ImageModel | undefined)?.rate : undefined;
  const quoteReferences = useMemo(()=>references.filter(n=>n.kind==='video'&&n.src).map(n=>n.src!),[references]);
  const videoQuote = useVideoQuote(model, resolution, seconds, Boolean(user && kind === 'video' && video), quoteReferences);
  const videoPrice = videoQuote.quote?.cost;
  const estimatedCost = kind === 'image' && imagePrice != null ? imagePrice * (isMj || managedLimits?.outputsPerTask ? 1 : outputCount) : kind === 'audio' && activeModel?.rate != null ? activeModel.rate * combined.length : videoPrice;
  return <aside className="studio-inspector" aria-label="创作面板">
    <div className="studio-inspector-scroll">
      <div className="studio-prompt-label"><label htmlFor="canvas-prompt">你想创作什么？</label></div>
      <ReferencePrompt value={prompt} onChange={setPrompt} references={references} bindings={bindings} document={canvasDocument} projects={projects} target={selected} kind={kind}
        smartAction={choosingManually => kind !== 'audio' && onSmartReferences && <SmartReference compact prompt={prompt} current={current} limits={limits}
          modelId={model} paused={choosingManually}
          document={canvasDocument} projects={projects} excludeNodeId={targetId} accept={accept}
          disabled={busy || importing || loading || !activeModel || activeModel.available === false}
          onApply={result => {
            if (busy || importing) throw new Error('正在生成或导入素材，请完成后再引用。');
            if (!activeModel || activeModel.available === false) throw new Error('请先选择可用的生成模型。');
            const next = onSmartReferences({ mjOptions, kind, prompt, model, ratio, resolution, seconds, count, videoMode,
              firstFrameId, lastFrameId, voice, referenceBindings: bindings }, result, limits);
            setPrompt(next.prompt);
            setBindings(next.referenceBindings ?? {});
            setVideoMode(next.videoMode ?? 'reference');
            setFirstFrame(next.firstFrameId ?? '');
            setLastFrame(next.lastFrameId ?? '');
          }} />}
        toolbar={kind === 'video' ? <div className="studio-video-modes">{([['multimodal', '多模态参考'], ['reference', '图片参考'], ['frames', '首尾帧'], ['edit', '视频编辑'], ['text', '文生视频']] as const).map(([id, label]) => <button key={id} aria-pressed={videoMode === id} className={videoMode === id ? 'active' : ''} onClick={() => setVideoMode(id)}>{label}</button>)}</div> : <span>{kind === 'image' ? '图像创作' : '音频创作'}</span>}
        panelActions={<>{onFocus && <button type="button" className="studio-prompt-panel-action" onClick={onFocus} aria-label="聚焦节点" title="聚焦节点"><Crosshair size={15}/></button>}<button type="button" className="studio-prompt-panel-action" onClick={onClose} aria-label="收起创作面板" title="收起创作面板"><X size={16}/></button></>}
        onPick={(source,start,end) => {
          if (!/^[@＠][^@＠\s]{0,60}$/.test(prompt.slice(start, end))) return { error: '提示词已变化，请重新选择引用位置。' };
          let result;
          if (references.some(n => n === source || (n.id === source.id && (!source.origin || source.origin.projectId === canvasDocument?.id)))) {
            const next = bindReferences(bindings,[source]);
            result = {...insertReference(prompt,start,end,referenceLabel(next,source.id)!),bindings:next};
          } else result = onMentionReference?.(source,{mjOptions,kind,prompt,model,ratio,resolution,seconds,count,videoMode,firstFrameId,lastFrameId,voice,referenceBindings:bindings},start,end);
          if (!result || 'error' in result) return result;
          setPrompt(result.prompt);setBindings(result.bindings);return result.caret;
        }} placeholder={kind === 'image' ? '描述主体、场景、光线和你想要的感觉…' : kind === 'audio' ? '输入希望朗读的文字…' : videoMode === 'edit' ? '描述想修改的部分，以及需要保留的主体与动作…' : '描述主体动作、镜头运动和画面变化…'}/>
      {selected?.job && <p className="studio-job-detail">{publicCanvasJobMessage(selected.job)}{selected.job.status !== 'done' && <Link to="/app/history">查看生成记录 <ArrowUpRight size={12} /></Link>}</p>}
      {selected?.origin && <p className="studio-hint">来源：{selected.origin.title} · 原始素材已保留</p>}
      <section className="studio-attachments" onDragOver={e => { e.preventDefault(); e.stopPropagation(); }} onDrop={e => { e.preventDefault(); e.stopPropagation(); onDropReferences?.(kind, Array.from(e.dataTransfer.files)); }}>
{onPickReferences && <button className="studio-attach-button" disabled={busy} onClick={()=>onPickReferences(kind)}>从素材库引用</button>}
{onUploadReferences && <button className="studio-attach-button" aria-label="上传参考图片 / 视频 / 音频" title="上传或拖入参考素材" disabled={importing} onClick={() => onUploadReferences(kind)}><Paperclip size={14}/>{importing ? '导入中…' : '添加参考'}</button>}
{references.length > 0 && <span className="studio-linked-label">已连接 {references.length} 项</span>}
{references.map((n, index) => <div className="studio-attachment" key={n.id}><details><summary title={n.title}>{n.kind === 'image' && n.src ? <img src={n.src} alt=""/> : n.kind === 'video' ? <Video size={14}/> : <span>{n.kind === 'audio' ? '♫' : '文'}</span>}<span>{referenceLabel(bindings,n.id) && <b className="studio-reference-label">@{referenceLabel(bindings,n.id)} </b>}{n.title}{(n.kind === 'text' ? !n.text.trim() : !n.src) ? ' · 待添加内容' : n.job?.status === 'running' ? ' · 生成中' : ''}</span></summary><div className="studio-attachment-preview">{n.kind === 'image' && n.src ? <img src={n.src} alt={n.title}/> : n.kind === 'audio' && n.src ? <audio controls preload="metadata" src={n.src} aria-label={'试听 '+n.title}/> : n.kind === 'video' && n.src ? <video controls preload="metadata" src={n.src.startsWith('data:') ? n.src : '/api/video/play?url='+encodeURIComponent(n.src)} aria-label={'预览 '+n.title}/> : <p>{n.text}</p>}</div></details>{n.kind === 'image' && n.src && onPreviewReference && <button aria-label={'放大参考图 '+n.title} title="放大查看参考图" onClick={() => onPreviewReference(n)}>放大</button>}{onReorderReference && references.length > 1 && <><button disabled={busy || index === 0} aria-label={'前移参考 '+n.title} onClick={() => onReorderReference(n.id,-1)}>‹</button><button disabled={busy || index === references.length-1} aria-label={'后移参考 '+n.title} onClick={() => onReorderReference(n.id,1)}>›</button></>}{kind === 'video' && n.kind === 'image' && n.src && supportsFrames && <select aria-label={'参考用途 '+n.title} value={videoMode === 'frames' ? (firstFrameId || imageRefs[0]?.id) === n.id ? 'first' : lastFrameId === n.id ? 'last' : 'unused' : 'reference'} disabled={busy} onChange={e => { if (e.target.value === 'reference') setVideoMode('reference'); else { setVideoMode('frames'); if(e.target.value === 'first') {setFirstFrame(n.id); if(lastFrameId === n.id) setLastFrame('');} else {setLastFrame(n.id); if((firstFrameId || imageRefs[0]?.id) === n.id) setFirstFrame(imageRefs.find(r => r.id !== n.id)?.id || n.id);} } }}><option value="reference">普通参考</option><option value="first">首帧</option><option value="last">尾帧</option><option value="unused" disabled>本次不使用</option></select>}{onRemoveReference && <button disabled={busy} onClick={() => onRemoveReference(n.id)} aria-label={'移除参考 '+n.title}><X size={12}/></button>}</div>)}
</section>
      {!references.length && <p className="studio-hint studio-link-hint">从素材节点右侧拖线到此节点左侧，即可用作参考。</p>}
      {kind === 'video' && videoMode === 'edit' && <p className="studio-hint">连接一个不超过 15 秒的原视频，可附加图片。输出固定 10 秒，原片保留。{!loading && !models.length && ' 视频编辑模型暂不可用，请检查登录状态或重试加载。'}</p>}
      {inputError && (model || !inputError.includes('请选择可用')) && <p className="studio-inline-error" role="alert">{inputError}</p>}
      {kind === 'video' && videoMode === 'frames' && <div className="studio-frame-slots"><label>首帧<select value={firstFrameId || imageRefs[0]?.id || ''} onChange={e => setFirstFrame(e.target.value)}><option value="">选择参考图</option>{imageRefs.map(n => <option key={n.id} value={n.id}>{n.title}</option>)}</select></label><label>尾帧（选填）<select value={lastFrameId} onChange={e => setLastFrame(e.target.value)}><option value="">不指定</option>{imageRefs.map(n => <option key={n.id} value={n.id}>{n.title}</option>)}</select></label>{!supportsFrames && <small>首尾帧模式请选择 Veo 或 Wan 3.0 模型。</small>}</div>}
      {kind === 'image' && activeModel && !activeModel.available && <p className="studio-inline-error" role="status">{modelAvailabilityMessage(activeModel)}</p>}
      {error && <div className="studio-inline-error" role="alert">{error}<button disabled={refreshing} onClick={refresh}><RefreshCw size={13} /> 重试</button></div>}
      {mentionResult.error && <p className="studio-inline-error" role="alert">{mentionResult.error}</p>}
      {missingRef && <p className="studio-inline-error">此模型需要参考图，请先选中或连接一张图片。</p>}
    </div><div className="studio-prompt-count" aria-label="提示词字数">{prompt.length} 字符</div><div className="studio-composer-tools"><select onPointerDown={() => setMenu(null)} aria-label="创作类型" value={kind} onChange={e => setKind(e.target.value as GenerationDraft['kind'])}><option value="image">图像生成</option><option value="video">视频生成</option><option value="audio">音频生成</option></select><button ref={modelTrigger} className="studio-model-trigger" aria-label="生成模型" aria-haspopup="listbox" aria-expanded={menu === 'models'} title={activeModel?.name || '选择模型'} disabled={loading || !models.length} onClick={() => {setSearch('');setMenu(menu === 'models' ? null : 'models');}}><span>{loading ? '加载模型…' : activeModel?.name || '暂无可用模型'}</span><span aria-hidden="true">⌄</span></button><button ref={paramsTrigger} className="studio-params-trigger" aria-label="生成参数" aria-expanded={menu === 'params'} onClick={() => setMenu(menu === 'params' ? null : 'params')}>{kind === 'audio' ? voice : ratio+' · '+resolution+' · '+(kind === 'video' ? seconds+' 秒' : isMj ? '4 张候选图' : outputCount+' 张')} ⌄</button>
      {menu === 'models' && createPortal(<div ref={popup} className="studio-floating-menu studio-model-menu" style={popupStyle} data-canvas-ui onKeyDown={e => {if(e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return; e.preventDefault(); const options: HTMLButtonElement[]=Array.from(popup.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') || []);const index=options.indexOf(document.activeElement as HTMLButtonElement);options[(index+(e.key === 'ArrowDown' ? 1 : -1)+options.length)%options.length]?.focus();}}><input autoFocus aria-label="搜索模型" placeholder="搜索模型…" value={search} onChange={e => setSearch(e.target.value)}/><div role="listbox" aria-label="可用生成模型">{models.filter(m => (m.name+' '+m.id+' '+(m.description || '')).toLowerCase().includes(search.toLowerCase())).map(m => <button role="option" title={m.name + "\n" + canvasModelPrice(m, kind) + "\n" + (m.description?.trim() || '后台暂未填写模型说明')} aria-label={m.name} aria-description={canvasModelPrice(m, kind) + '；' + (m.description?.trim() || '后台暂未填写模型说明')} aria-selected={model === m.id} key={m.id} onClick={() => {setModel(m.id);setMenu(null);modelTrigger.current?.focus();}}><span className="studio-model-copy"><span className="studio-model-name">{m.name}{!m.available ? ' · 暂不可用' : ''}</span><span className="studio-model-price" title={canvasModelPrice(m, kind)}>{canvasModelPrice(m, kind)}</span></span>{model === m.id && <span className="studio-model-check" aria-hidden="true">✓</span>}</button>)}</div>{!models.some(m => (m.name+' '+m.id+' '+(m.description || '')).toLowerCase().includes(search.toLowerCase())) && <p>未找到匹配模型</p>}</div>, popupHost)}
      {createPortal(<div ref={paramsPopup} hidden={menu !== 'params'} role="dialog" aria-label="生成参数设置" className="studio-floating-menu studio-parameter-popover" style={menu === 'params' ? popupStyle : undefined} data-canvas-ui>
      {kind !== 'audio' && <div className="studio-field-grid"><label className="studio-field">画面比例<select value={ratio} onChange={e => setRatio(e.target.value)}>{ratios.map(r => <option key={r}>{r}</option>)}</select></label><label className="studio-field">{kind === 'image' && managedLimits?.resolutions.length === 1 ? '输出分辨率（固定）' : '清晰度'}<select disabled={kind === 'image' && managedLimits?.resolutions.length === 1} value={resolution} onChange={e => setResolution(e.target.value)}>{resolutions.map(r => <option key={r}>{r}</option>)}</select></label></div>}
      {kind === 'audio' && !voices.length && <p role="status">上游尚未返回音色列表，暂时无法选择音色。</p>}{kind === 'audio' && <label className="studio-field">音色<select value={voice} onChange={e => setVoice(e.target.value)}>{voices.map(v => <option key={v}>{v}</option>)}</select></label>}
      {isMj && <><HussMidjourneySettings mjOptions={mjOptions} setMjOptions={setMjOptions}/><label className="studio-field">质量<select value={String(mjOptions.quality || HUSS_MJ_DEFAULT_QUALITY)} onChange={e=>setMjOptions(v=>({...v,quality:e.target.value}))}><option value="">默认</option>{['0.25','0.5','1','2'].map(q=><option key={q} value={q}>{q}</option>)}</select></label>{mjError && <p role="alert">{mjError}</p>}</>}
      {kind === 'image' && <label className="studio-field">生成数量<select disabled={isMj || Boolean(managedLimits?.outputsPerTask)} value={outputCount} onChange={e => setCount(Number(e.target.value))}>{[1, 2, 4].filter(n => isMj ? n === 1 : managedLimits?.outputsPerTask ? n === managedLimits.outputsPerTask : !managedLimits || n <= managedLimits.maxOutputs).map(n => <option key={n} value={n}>{isMj ? '4 张候选图 · 按次计费' : managedLimits?.outputsPerTask ? '按实际结果 · 按次计费' : n + ' 张'}</option>)}</select></label>}
      {kind === 'video' && <label className="studio-field">视频时长<select value={seconds} onChange={e => setSeconds(Number(e.target.value))}>{durations.map(s => <option key={s} value={s}>{s} 秒</option>)}</select></label>}
{kind === 'video' && videoMode === 'reference' && <small>参考上限：{managedLimits?.maxImages ?? canvasVideoReferenceLimits(model)?.images ?? 10} 张图片</small>}{referenceLimits && <small>参考上限：{referenceLimits.images} 图 / {referenceLimits.videos} 视频 / {referenceLimits.audios} 音频{referenceLimits.wavOnly ? '（仅 WAV）' : ''}</small>}<small>图片 ≤20 MB · 视频 / 音频 ≤40 MB</small></div>, popupHost)}</div>
    <footer className="studio-generate-footer"><button aria-label={busy ? '节点正在生成' : user ? `生成${kind === 'image' ? '图像' : kind === 'audio' ? '音频' : '视频'}` : '登录后生成'} title={user ? '生成' : '登录后生成'} className="studio-generate" disabled={busy || (Boolean(user) && (!activeModel || (activeModel as any).available === false || loading || (kind === 'video' && (!videoQuote.quote || videoQuote.loading)) || (kind === 'audio' && !voices.includes(voice)) || !hasPrompt || Boolean(mjError) || Boolean(mentionResult.error) || Boolean(inputError) || missingRef || frameInvalid || kind === 'video' && videoMode === 'text' && video?.requireRef))} onClick={() => onGenerate({ ...(isMj ? {mjOptions:hussMjOptions(mjOptions)} : {}), expectedCost: kind === 'video' ? videoQuote.quote?.cost : undefined, routingLimits: managedLimits, kind, prompt: mentionResult.prompt, inputPrompt: prompt, referenceBindings: bindings, model, ratio, resolution: kind === 'image' && managedLimits?.resolutions.length === 1 ? managedLimits.resolutions[0] : resolution, seconds, count: outputCount, videoMode, firstFrameId: firstFrameId || imageRefs[0]?.id, lastFrameId, voice })}><Sparkles size={17} />{busy ? '节点正在生成' : user ? `生成${kind === 'image' ? '图像' : kind === 'audio' ? '音频' : '视频'}` : '登录后生成'}<ArrowUpRight size={17} /></button>
      <small aria-label="本次生成费用" role="status" aria-live="polite">{kind === 'video' && user && videoQuote.loading ? '正在预估费用…' : kind === 'video' && videoQuote.error ? videoQuote.error : estimatedCost != null ? '将预扣 ¥'+(kind === 'video' ? estimatedCost.toLocaleString('zh-CN', {minimumFractionDigits:2,maximumFractionDigits:6}) : Number(estimatedCost.toFixed(kind === 'audio' ? 6 : 2)))+' · 失败退回' : '价格待确认，以提交时服务端报价为准'}{kind === 'image' && (isMj || managedLimits?.outputsPerTask) ? ' · 完整保留原结果，仅收一次费用' : kind === 'image' && outputCount > 1 ? ' · 按成功张数结算' : ''}</small>{kind === 'video' && videoQuote.error && <button type="button" className="studio-icon" onClick={videoQuote.refresh}>重新预估</button>}</footer>
  </aside>;
}
