import { createPortal } from 'react-dom';
import { canvasModelPrice } from './modelPrice';
import { HussMidjourneySettings } from '../components/HussMidjourneySettings';
import { HUSS_MJ_MODEL, HUSS_MJ_DEFAULT_QUALITY, hussMjOptions, type HussMjOptions } from '../../../shared/hussMidjourney';
import { modelAvailabilityMessage } from '../../../shared/upstreamAvailability';
import { publicCanvasJobMessage } from '../../../shared/generationMessages';
import { mediaExtension } from '../../../shared/mediaReferences';
import { useVideoQuote } from '../hooks/useVideoQuote';
import { useDraftMatching } from '../hooks/useDraftMatching';
import { useSmartReferenceAuto } from '../hooks/useSmartReferenceAuto';
import type { ModelInputLimits } from '../../../shared/modelRouting';
import { ttsVoices } from '../../../shared/tts';
import ReferencePrompt from './ReferencePrompt';
import SmartReference, { type SmartReferenceResult } from '../components/SmartReference';
import { candidateFilter, currentAssets, smartLimits, type CanvasSmartLimits } from './smartReferences';
import { matchAssets, projectAssets } from '../utils/smartReferences';
import { bindReferences, cleanInvalidMentions, cleanInvalidReferences, namesAfterEdit, unboundAfterEdit, unboundError, editorReferenceOrder, referenceLabel, insertReference, insertionMarker, resolveReferenceMentions, type ReferenceBindings } from './referenceMentions';
import type { CSSProperties } from 'react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, AudioLines, ChevronDown, ChevronLeft, ChevronRight, Crosshair, Image as ImageIcon, Maximize2,
  Ellipsis, Paperclip, Plus, RectangleHorizontal, RefreshCw, ShieldCheck, Sparkles, Type, Video, X } from 'lucide-react';
import { ImageThumbnail, VideoPoster } from '../components/MediaPreview';
import { usePhoneLayout } from '../hooks/usePhoneLayout';
import { Link } from 'react-router-dom';
import type { ImageModel } from '../api/imageGen';
import type { VideoModel } from '../api/video';
import { useCanvasModels, type CanvasModel } from './useCanvasModels';
import { supportsContinuation } from './frameNodes';
import { snumomSdMiniSecondsForResolution } from '../utils/videoModelCapabilities';
import { useAuthStore } from '../stores/authStore';
import { canvasVideoReferenceLimits } from '../../../shared/canvasVideoReferences';
import { frameReferences, frameSelection, VIDEO_EDIT_MODEL, videoInputError } from './videoInputs';
import { canvasVideoSource, type CanvasDocument, type CanvasNode, type GenerationDraft } from './model';

export type GenerateOptions = GenerationDraft & { inputPrompt?: string; editorPrompt?: string; expectedCost?: number; routingLimits?: ModelInputLimits };
const EMPTY_MODELS: CanvasModel[] = [];
type Props = { onPreviewReference?: (node: CanvasNode) => void; document?: CanvasDocument; projects?: CanvasDocument[]; onMentionReference?: (node: CanvasNode, draft: GenerationDraft, start: number, end: number) => {prompt: string; caret: number; bindings: ReferenceBindings; picked: CanvasNode; unboundReferences?: number[]; namedReferences?: GenerationDraft["namedReferences"]} | {error: string} | undefined; onPickReferences?: (kind: GenerationDraft['kind']) => void; onFocus?: () => void; onReorderReference?: (id: string, direction: number) => void; onUploadReferences?: (kind: GenerationDraft['kind']) => void; onDropReferences?: (kind: GenerationDraft['kind'], files: File[]) => void; importing?: boolean; key?: string; draft?: GenerationDraft; onDraft?: (draft: GenerationDraft) => void; references: CanvasNode[]; selected?: CanvasNode; busy: boolean; onClose: () => void; onGenerate: (options: GenerateOptions) => void; onConnect: () => void; onRemoveReference?: (id: string) => void };
type SmartProps = {
  onWaitingForUpload?: (draft: GenerationDraft, limits?: CanvasSmartLimits) => void;
  skipInitialMatch?: boolean;
  onHighlightReference?: (id: string | null) => void;
  onLocateReference?: (id: string) => void;
  onSmartReferences?: (draft: GenerationDraft, result: SmartReferenceResult, limits: CanvasSmartLimits) => GenerationDraft;
  takeManualLinks?: (target: string) => Set<string> | undefined;
};
export default function GeneratorPanel({ skipInitialMatch, onWaitingForUpload, onHighlightReference, onLocateReference, onSmartReferences, takeManualLinks, onPreviewReference, document: canvasDocument, projects, onMentionReference, onPickReferences, onFocus, onReorderReference, draft, onDraft, references, selected, busy, onClose, onGenerate, onRemoveReference, onUploadReferences, onDropReferences, importing }: Props & SmartProps) {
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
      const viewport = window.visualViewport;
      const viewportTop = viewport?.offsetTop || 0;
      const viewportBottom = viewportTop + (viewport?.height || window.innerHeight);
      const bounds = [rect.left, rect.top, rect.bottom, window.innerWidth, window.innerHeight, viewportTop, viewportBottom].join(':');
      if (bounds === lastBounds) return;
      lastBounds = bounds;
      const width = Math.min(menu === 'models' ? 360 : 250, window.innerWidth - 24);
      const above = rect.top - viewportTop - 20, below = viewportBottom - rect.bottom - 20;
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
    const escape = (e: KeyboardEvent) => { if(e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {e.preventDefault();e.stopPropagation();setMenu(null);(menu === 'models' ? modelTrigger : paramsTrigger).current?.focus();} };
    document.addEventListener('pointerdown',dismiss); document.addEventListener('keydown',escape,true);
    return () => { cancelAnimationFrame(frame); observer?.disconnect();window.removeEventListener('resize',position);window.removeEventListener('scroll',position,true);document.removeEventListener('pointerdown',dismiss);document.removeEventListener('keydown',escape,true); };
  }, [menu]);
  const user = useAuthStore(s => s.user);
  const [kind, setKind] = useState<GenerationDraft['kind']>(draft?.kind ?? (selected?.kind === 'video' ? 'video' : selected?.kind === 'audio' ? 'audio' : 'image'));
  const initial = draft ?? selected?.promptDraft;
  const [prompt, setPrompt] = useState(initial?.prompt ?? selected?.text ?? '');
  const [named, setNamed] = useState(initial?.namedReferences);
  const [unbound, setUnbound] = useState(() => draft?.unboundReferences ??
    unboundAfterEdit('', undefined, prompt, initial?.referenceBindings ?? bindReferences({}, references), undefined, undefined, named));
  const [savedBindings, setBindings] = useState<ReferenceBindings>(initial?.referenceBindings ?? {});
  // A disconnect can edit the stored draft while this panel stays open.
  // Synchronize before onDraft runs, without treating cleanup as typed input.
  const [previousDraft, setPreviousDraft] = useState(draft);
  if (previousDraft !== draft) {
    setPreviousDraft(draft);
    if (draft && prompt === previousDraft?.prompt) {
      setPrompt(draft.prompt);
      setUnbound(draft.unboundReferences);
      setNamed(draft.namedReferences);
      if (draft.referenceBindings) setBindings(draft.referenceBindings);
    }
  }
  const [smartAuto, setSmartAuto] = useSmartReferenceAuto(user?.id, 'canvas');
  const matching = useDraftMatching();
  const checking = useRef(false);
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
  const [savedFrames, setFrames] = useState(() => ({
    firstFrameId: draft?.firstFrameId || '', lastFrameId: draft?.lastFrameId || '',
  }));
  const imageNodes = useMemo(() => references.filter(n => n.kind === 'image'), [references]);
  const inFrames = kind === 'video' && videoMode === 'frames';
  const { firstFrameId, lastFrameId } = inFrames ? frameSelection(imageNodes, savedFrames) : savedFrames;
  const order = useMemo(() => editorReferenceOrder(bindings, references, {kind, videoMode, firstFrameId, lastFrameId}),
    [bindings, references, kind, videoMode, firstFrameId, lastFrameId]);
  // The textarea, chips, picker and copy/paste all use the visible ordinals.
  // Keep a partially typed alias (e.g. @图片) intact until the user adds a number.
  const projected = useMemo(() => order.forEditor(prompt, unbound, named), [order, prompt, unbound, named]);
  const [literal, setLiteral] = useState<typeof projected & { projected: string }>();
  const editor = literal?.projected === projected.text ? literal : projected;
  const editorPrompt = editor.text, editorPending = editor.unbound;
  const [manualStart, setManualStart] = useState<number>();
  const manualDraftStart = manualStart == null ? undefined
    : order.forDraft(editorPrompt.slice(0, manualStart), editorPending, editor.named).text.length;
  const manualMove = useRef<{before:string; after:string; start:number; mapped:number} | undefined>(undefined);
  const remapManualStart = (value:string, start:number) => {
    const move = manualMove.current;
    if (!move || move.before !== value || move.after !== prompt || move.start !== start) return;
    return order.forEditor(prompt.slice(0, move.mapped), unbound, named).text.length;
  };
  const editPrompt = (value: string, event?: Event) => {
    const caret = event?.target instanceof HTMLTextAreaElement ? event.target.selectionEnd : undefined;
    const pasted = ['insertFromPaste', 'insertFromDrop'].includes((event as InputEvent)?.inputType);
    const names = namesAfterEdit(editorPrompt,editor.named,value,caret);
    const pending = unboundAfterEdit(editorPrompt, editorPending, value, order.visible, caret, pasted ? 'paste' : 'typing', names);
    const stored = order.forDraft(value, pending, names);
    const roundTrip = stored.text === value ? value : order.forEditor(stored.text, stored.unbound, stored.named).text;
    setLiteral(roundTrip === value ? undefined : {text:value, projected:roundTrip, unbound:pending, named:names});
    setNamed(stored.named);
    setPrompt(stored.text);
    setUnbound(stored.unbound);
    if (event && smartAuto) matching.edited(event);
  };
  useEffect(() => {
    if (firstFrameId !== savedFrames.firstFrameId || lastFrameId !== savedFrames.lastFrameId)
      setFrames({ firstFrameId, lastFrameId });
  }, [firstFrameId, lastFrameId, savedFrames]);
  const [voice, setVoice] = useState(draft?.voice || '');
  const voices = ttsVoices(audios.find(m => m.id === model)?.voices);
  useEffect(() => {
    if (kind === 'audio') setVoice(current => voices.includes(current) ? current : (voices[0] || ''));
  }, [kind, voices]);
  const [ratio, setRatio] = useState(draft?.ratio || selected?.ratio || '16:9');
  const [resolution, setResolution] = useState(draft?.resolution || selected?.settings?.resolution || (selected?.kind === 'video' ? '720p' : '1K'));
  const [seconds, setSeconds] = useState(draft?.seconds ?? selected?.settings?.seconds ?? 5);
  useEffect(() => { onDraft?.({ mjOptions, kind, prompt, model, ratio, resolution, seconds, count, videoMode, firstFrameId, lastFrameId, voice, referenceBindings: bindings, unboundReferences: unbound, namedReferences: named }); }, [kind, prompt, unbound, model, ratio, resolution, seconds, count, videoMode, firstFrameId, lastFrameId, voice, JSON.stringify(bindings), named, JSON.stringify(mjOptions)]);
  const models = kind === 'image' ? images : kind === 'audio' ? audios : videos.filter(m => videoMode === 'edit' ? m.id === VIDEO_EDIT_MODEL : videoMode === 'multimodal' ? Boolean(m.routingLimits ? m.routingLimits.maxVideos || m.routingLimits.maxAudios : canvasVideoReferenceLimits(m.id)) : m.id !== VIDEO_EDIT_MODEL);
  const activeModel = models.find(m => m.id === model);
  const limits = useMemo(() => smartLimits(kind, videoMode, activeModel), [kind, videoMode, activeModel]);
  const targetId = selected?.kind === kind && (!selected.src || selected.generator) ? selected.id : undefined;
  const accept = useMemo(() => candidateFilter(canvasDocument?.id, canvasDocument?.edges, targetId, limits.wavOnly),
    [canvasDocument?.id, canvasDocument?.edges, targetId, limits.wavOnly]);
  const current = useMemo(() => currentAssets(
    frameReferences({kind, videoMode, firstFrameId, lastFrameId}, references), bindings, canvasDocument?.id),
    [references, bindings, canvasDocument?.id, kind, videoMode, firstFrameId, lastFrameId]);
  // Check names and make automatic links from the same project snapshot. The
  // manual picker alone receives the other projects. Plain prose skips both.
  const scanNames = smartAuto && kind !== 'audio' && !!onSmartReferences && /[@＠]/.test(prompt);
  const {projectMedia, blockedTitles} = useMemo(() => {
    const blockedTitles = new Set<string>();
    const assets = scanNames && canvasDocument ? projectAssets([], canvasDocument, targetId) : [];
    const projectMedia = assets.filter(asset => {
      if (accept(asset)) return true;
      blockedTitles.add(asset.title.trim());
      blockedTitles.add(asset.title.trim().replace(mediaExtension, ''));
      return false;
    });
    return {projectMedia,blockedTitles};
  }, [scanNames, canvasDocument?.id, canvasDocument?.nodes, targetId, accept]);
  const canvasPlan = useMemo(() => scanNames
    ? matchAssets(prompt, current, projectMedia, limits, {mentionsOnly:true, unboundReferences:unbound, namedReferences:named,
        canvasId:canvasDocument?.id, manualStart:manualDraftStart}) : undefined,
    [scanNames, prompt, current, projectMedia, limits, unbound, named, canvasDocument?.id, manualDraftStart]);
  // Match newly available names even if the text did not change. Repainting,
  // moving a card or saving a draft does not constitute a new candidate.
  const ready = canvasPlan?.groups.length ? JSON.stringify(canvasPlan.groups.map(g => [g.kind,g.title,g.candidates[0].id])) : '';
  const lastMatch = useRef<{prompt:string; ready:string; manual?:number} | undefined>(undefined);
  useLayoutEffect(() => {
    const previous = lastMatch.current;
    lastMatch.current = {prompt, ready, manual:manualStart};
    if (!ready || !smartAuto) return;
    const retry = previous
      ? (previous.prompt === prompt && previous.ready !== ready) || (previous.manual != null && manualStart == null)
      : !skipInitialMatch;
    if (retry) matching.edited();
  }, [ready, prompt, smartAuto, manualStart, skipInitialMatch, matching.edited]);
  const missingNames = canvasPlan?.missing.filter(name => !blockedTitles.has(name)).join('、');
  const blockedNames = canvasPlan?.missing.filter(name => blockedTitles.has(name)).join('、');
  const duplicateNames = canvasPlan?.ambiguous.join('、');
  // Remember only a draft that actually requested a missing asset in this
  // session. Closing its panel should not require replaying the user's paste.
  useLayoutEffect(() => {
    if (!draft || draft.prompt !== prompt || draft.model !== model) return;
    onWaitingForUpload?.(draft, missingNames && !busy && !loading && activeModel?.available !== false && activeModel
      ? limits : undefined);
  }, [draft, prompt, model, missingNames, busy, loading, activeModel, limits, onWaitingForUpload]);
  const nameError = [missingNames && '本项目缺少素材「' + missingNames + '」。',
    blockedNames && '本项目的「' + blockedNames + '」会形成循环连线或格式不受支持，无法引用。',
    duplicateNames && '本项目有多个同名素材「' + duplicateNames + '」，请手动选择。'].filter(Boolean).join('');
  useLayoutEffect(() => {
    // The target can have just been created by the upload. Signal only once
    // and only if an added node is an active input (including frame roles).
    const linked = targetId && takeManualLinks?.(targetId);
    if (smartAuto && linked && current.some(asset => linked.has(asset.id))) matching.attached();
  }, [targetId, canvasDocument?.edges]);
  const video = kind === 'video' ? videos.find(m => m.id === model) : undefined;
  const managedLimits = (activeModel as ImageModel | VideoModel | undefined)?.routingLimits;
  const allowedImageCounts = [1, 2, 4].filter(n => isMj ? n === 1 : managedLimits?.outputsPerTask ? n === managedLimits.outputsPerTask : !managedLimits || n <= managedLimits.maxOutputs);
  const outputCount = isMj ? 1 : kind === 'image' ? (managedLimits?.outputsPerTask || (allowedImageCounts.includes(count) ? count : (allowedImageCounts[0] ?? 1))) : count;
  useEffect(() => { if (kind === 'image' && outputCount !== count) setCount(outputCount); }, [kind, model, outputCount, count]);
  const defaultResolutions = kind === 'image' ? (model === 'gpt-image-2' ? ['1K', '4K'] : ['1K', '2K', '4K']) : Object.keys(video?.rates ?? { '720p': 0 });
  const resolutions = managedLimits?.resolutions?.length ? managedLimits.resolutions : defaultResolutions;
  const durations = kind === 'video' && videoMode === 'edit' ? [10] : model === 'sd-mini' ? [snumomSdMiniSecondsForResolution(resolution)]
    : video?.allowedSeconds?.length ? video.allowedSeconds : [5, 10, 15].filter(n => !video?.maxSeconds || n <= video.maxSeconds);
  useEffect(() => {
    if (loading || models.some(m => m.id === model)) return;
    const frameModel = inFrames && firstFrameId ? models.find(supportsContinuation) : undefined;
    setModel(frameModel?.id || models.find(m => m.id === selected?.model)?.id || models.find(m => m.available)?.id || models[0]?.id || '');
  }, [kind, videoMode, firstFrameId, images, videos, audios, model, loading]);
  useEffect(() => { if (!loading && !resolutions.includes(resolution)) setResolution(resolutions[0] || (kind === 'image' ? '1K' : '720p')); }, [kind, model, resolutions.join(','), loading]);
  // A storyboard proposes a specific shot length. Loading a catalog, switching
  // models or changing resolution must never silently change that duration.
  const preserveSeconds = Boolean(selected?.storyboardId && selected.settings?.seconds);
  const unsupportedSeconds = preserveSeconds && !!video && !loading && !durations.includes(seconds);
  const durationModel = useRef(draft?.seconds != null || selected?.settings?.seconds != null ? model : undefined);
  useEffect(() => {
    if (loading || !video || preserveSeconds) return;
    const newModel = durationModel.current !== video.id;
    durationModel.current = video.id;
    if (newModel && managedLimits?.defaultSeconds !== undefined) setSeconds(managedLimits.defaultSeconds);
    else if (!durations.includes(seconds)) setSeconds(durations[0] || 5);
  }, [video?.id, model, resolution, durations.join(','), loading, preserveSeconds]);
  const defaultRatios = kind === 'video' && videoMode === 'edit' ? ['16:9', '9:16'] : ['16:9', '9:16', '1:1', '4:3', '3:4'];
  const ratios = managedLimits?.ratios?.length ? managedLimits.ratios : defaultRatios;
  useEffect(() => { if (ratios.length && !ratios.includes(ratio)) setRatio(ratios[0]); }, [kind, videoMode, ratio, ratios.join(',')]);
  const imageRefs = imageNodes.filter(n => n.src);
  const inputError = unsupportedSeconds ? `此模型不支持分镜时长 ${seconds} 秒。请在生成参数中选择时长，或切换模型。`
    : videoInputError({ kind, videoMode, model, ratio, seconds, resolution, count: outputCount, firstFrameId, lastFrameId }, references, managedLimits);
  const referenceLimits = kind === 'video' && videoMode === 'multimodal' ? managedLimits ? { images: managedLimits.maxImages, videos: managedLimits.maxVideos, audios: managedLimits.maxAudios, wavOnly: false } : canvasVideoReferenceLimits(model) : undefined;
  const textRefs = useMemo(() => references.filter(n => n.kind === 'text' && n.text.trim()), [references]);
  const combined = [...textRefs.map(n => n.text), prompt.trim()].filter(Boolean).join('\n\n');
  const promptOffset = combined.length - prompt.trimEnd().length;
  const pendingError = useMemo(() => unboundError(editorPrompt, editorPending, order.visible), [editorPrompt, editorPending, order.visible]);
  const mentionResult = useMemo(() => pendingError ? {prompt: combined, error: pendingError} : resolveReferenceMentions(combined, bindings, references,
    {kind, videoMode, firstFrameId, lastFrameId, namedReferences:named?.map(ref=>({...ref,start:ref.start + promptOffset}))}),
    [pendingError, combined, bindings, references, kind, videoMode, firstFrameId, lastFrameId, named, promptOffset]);
  // A connected text node can feed several generators. Only edit this draft.
  const referenceError = mentionResult.error;
  const cleaned = useMemo(() => referenceError ? cleanInvalidReferences(prompt, bindings, references, unbound, named) : undefined,
    [referenceError, prompt, bindings, references, unbound, named]);
  const invalidSource = useMemo(() => !pendingError && referenceError && textRefs.find(n => cleanInvalidMentions(n.text, bindings, references) !== n.text),
    [pendingError, referenceError, textRefs, bindings, references]);
  const hasPrompt = Boolean(combined);
  const missingRef = Boolean(video?.requireRef && !imageRefs.length);
  const supportsFrames = managedLimits ? managedLimits.firstFrame : /^(veo|wan3\.0)/i.test(model);
  const frameInvalid = inFrames && !supportsFrames;
  const readyFrames = imageRefs.filter(n => n.job?.status !== 'running');
  const canSetLast = supportsFrames && readyFrames.length > 1 && (!managedLimits ||
    (managedLimits.lastFrame && managedLimits.maxImages > 1 && (managedLimits.maxReferences ?? 2) > 1));
  const chooseFrame = (role: 'first' | 'last', id: string) => {
    const current = frameSelection(imageNodes, savedFrames);
    if (role === 'first') {
      if (!id) return;
      setFrames({ firstFrameId: id, lastFrameId: current.lastFrameId === id ? current.firstFrameId : current.lastFrameId });
    } else {
      if (id && !canSetLast) return;
      const first = current.firstFrameId === id
        ? current.lastFrameId || readyFrames.find(n => n.id !== id)?.id : current.firstFrameId;
      if (!first || first === id) return;
      setFrames({ firstFrameId: first, lastFrameId: id });
    }
    setVideoMode('frames');
  };
  const imagePrice = kind === 'image' ? (activeModel as ImageModel | undefined)?.resolutionPrices?.[resolution] ?? (activeModel as ImageModel | undefined)?.rate : undefined;
  const quoteReferences = useMemo(() => kind === 'video' && (videoMode === 'edit' || videoMode === 'multimodal')
    ? references.filter(n => n.kind === 'video' && n.src).map(n => n.src!) : [], [kind, videoMode, references]);
  const videoQuote = useVideoQuote(model, resolution, seconds, Boolean(user && kind === 'video' && video && !unsupportedSeconds), quoteReferences);
  const videoPrice = unsupportedSeconds ? undefined : videoQuote.quote?.cost;
  const submissionVersion = useRef(0);
  useLayoutEffect(() => {
    // A click may await the pending scan. Never submit an older cost, frame
    // selection, model or set of inputs if the user changes them meanwhile.
    return () => { submissionVersion.current++; };
  }, [user?.id, selected?.id, references, prompt, unbound, named, model, kind, ratio, resolution, seconds, outputCount,
    videoMode, firstFrameId, lastFrameId, voice, mjOptions, videoPrice, busy, importing, smartAuto]);
  const submit = async (button: HTMLButtonElement) => {
    if (referenceError || nameError) return;
    const check = user && smartAuto && kind !== 'audio' && matching.props.beforeSubmitRef.current;
    if (check) {
      if (checking.current) return;
      const version = submissionVersion.current;
      checking.current = true;
      try {
        if (!await check() || version !== submissionVersion.current || !button.isConnected || button.disabled) return;
      } finally { checking.current = false; }
    }
    onGenerate({ ...(isMj ? {mjOptions:hussMjOptions(mjOptions)} : {}),
      expectedCost: kind === 'video' ? videoPrice : undefined,
      routingLimits: managedLimits, kind, prompt: mentionResult.prompt, inputPrompt: prompt, editorPrompt, namedReferences: named, referenceBindings: bindings, model, ratio,
      resolution: kind === 'image' && managedLimits?.resolutions.length === 1 ? managedLimits.resolutions[0] : resolution,
      seconds, count: outputCount, videoMode, firstFrameId, lastFrameId, voice });
  };
  const estimatedCost = kind === 'image' && imagePrice != null ? imagePrice * (isMj || managedLimits?.outputsPerTask ? 1 : outputCount) : kind === 'audio' && activeModel?.rate != null ? activeModel.rate * combined.length : videoPrice;
  const phone = usePhoneLayout();
  const inspector = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const anchor = inspector.current?.closest<HTMLElement>('.studio-composer-anchor');
    if (!phone || !viewport || !anchor) return;
    // On-screen keyboards often resize only visualViewport. Keep the composer
    // inside it without changing document zoom, canvas coordinates or body scroll.
    const sync = () => {
      if (viewport.scale > 1.01) return;
      const top = Math.max(0, viewport.offsetTop);
      const bottom = Math.max(0, window.innerHeight - viewport.height - top);
      anchor.style.setProperty('--studio-editor-height', Math.max(1, viewport.height - 12) + 'px');
      anchor.style.setProperty('--studio-keyboard-offset', bottom + 'px');
      anchor.style.setProperty('--studio-view-top', top + 'px');
      anchor.toggleAttribute('data-short-editor', viewport.height < 430);
    };
    sync();
    viewport.addEventListener('resize', sync);
    viewport.addEventListener('scroll', sync);
    window.addEventListener('resize', sync);
    return () => {
      viewport.removeEventListener('resize', sync);
      viewport.removeEventListener('scroll', sync);
      window.removeEventListener('resize', sync);
      for (const key of ['--studio-editor-height', '--studio-keyboard-offset', '--studio-view-top']) anchor.style.removeProperty(key);
      anchor.removeAttribute('data-short-editor');
    };
  }, [phone]);
  const [openReference, setOpenReference] = useState('');
  const [hoverPreview, setHoverPreview] = useState<{ node: CanvasNode; style: CSSProperties } | null>(null);
  const hoverLabel = hoverPreview && order.positions.get(hoverPreview.node.id)?.label.replace(/^Image/, '图片');
  useEffect(() => {
    if (openReference && !references.some(node => node.id === openReference)) setOpenReference('');
    if (hoverPreview && !references.some(node => node.id === hoverPreview.node.id)) setHoverPreview(null);
  }, [openReference, hoverPreview, references]);
  const files = useRef<HTMLElement>(null);
  const referenceMenu = useRef<HTMLDivElement>(null);
  // The strip scrolls horizontally. Keep its controls in the top layer so
  // moving an input never clicks through the clipped menu into the board.
  useLayoutEffect(() => {
    const menu = referenceMenu.current;
    const anchor = menu?.parentElement;
    if (!openReference || !menu || !anchor) return;
    if (typeof menu.showPopover === 'function') {
      menu.popover = 'manual';
      menu.showPopover();
    }
    const align = () => {
      const box = anchor.getBoundingClientRect();
      const {width, height} = menu.getBoundingClientRect();
      const top = box.top >= height + 16 ? box.top - height - 6 : box.bottom + 6;
      menu.style.top = Math.max(10, Math.min(top, window.innerHeight - height - 10)) + 'px';
      menu.style.left = Math.max(10, Math.min(box.left, window.innerWidth - width - 10)) + 'px';
    };
    align();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(align) : undefined;
    observer?.observe(menu);
    window.addEventListener('resize', align);
    window.addEventListener('scroll', align, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', align);
      window.removeEventListener('scroll', align, true);
      if (menu.isConnected) menu.hidePopover?.();
    };
  }, [openReference, referenceSignature]);
  const highlightReference = useCallback((id: string | null) => {
    // Only touch the visible attachment list. No application state or graph
    // traversal is needed to show a hover outline.
    files.current?.querySelectorAll<HTMLElement>('.studio-attachment').forEach(chip =>
      chip.toggleAttribute('data-highlight', chip.dataset.source === id));
    onHighlightReference?.(id);
  }, [onHighlightReference]);
  useEffect(() => {
    if (!openReference) return;
    highlightReference(openReference);
    return () => highlightReference(null);
  }, [openReference, highlightReference]);
  useEffect(() => {
    if (!openReference) return;
    const dismiss = (event: PointerEvent) => {
      if (!files.current?.contains(event.target as Node)) setOpenReference('');
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault(); event.stopPropagation();
      files.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus();
      setOpenReference('');
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape, true);
    };
  }, [openReference]);
  const modes = [['multimodal', '多模态参考'], ['reference', '图片参考'], ['frames', '首尾帧'], ['edit', '视频编辑'], ['text', '文生视频']] as const;
  const kindLabel = kind === 'video' ? '视频生成' : kind === 'image' ? '图像生成' : '音频生成';
  const modeLabel = modes.find(([id]) => id === videoMode)?.[1] || '图片参考';
  const typeSelect = <label className="studio-create-kind">
    {kind === 'video' ? <Video size={16}/> : kind === 'image' ? <ImageIcon size={16}/> : <AudioLines size={16}/>}
    <span className="studio-select-label" aria-hidden="true">{kindLabel}</span>
    <select onPointerDown={() => setMenu(null)} aria-label="创作类型" value={kind} onChange={e => setKind(e.target.value as GenerationDraft['kind'])}>
      <option value="image">图像生成</option><option value="video">视频生成</option><option value="audio">音频生成</option>
    </select><ChevronDown size={13}/>
  </label>;
  const toolbar = phone ? <>{typeSelect}{kind === 'video' &&
    <label className="studio-mode-select">
      <span className="studio-select-label" aria-hidden="true">{modeLabel}</span>
      <select aria-label="视频模式" value={videoMode} onChange={event => setVideoMode(event.target.value as typeof videoMode)}>
        {modes.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select><ChevronDown size={13}/>
    </label>}</>
    : kind === 'video' ? <div className="studio-video-modes">{modes.map(([id, label]) =>
        <button type="button" key={id} aria-pressed={videoMode === id} className={videoMode === id ? 'active' : ''} onClick={() => setVideoMode(id)}>{label}</button>
      )}</div> : <span>{kind === 'image' ? '图像创作' : '音频创作'}</span>;
  const quoteLoading = kind === 'video' && user && videoQuote.loading;
  const quoteError = kind === 'video' && videoQuote.error;
  const price = !quoteLoading && !quoteError && estimatedCost != null ?
    '¥' + estimatedCost.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 }) : '';
  const billingDetail = kind === 'image' && (isMj || managedLimits?.outputsPerTask) ? ' · 完整保留原结果，仅收一次费用'
    : kind === 'image' && outputCount > 1 ? ' · 按成功张数结算' : '';
  const smartSwitch = kind !== 'audio' && onSmartReferences && <button type="button" className="studio-smart-switch"
    role="switch" aria-checked={smartAuto} aria-label="智能引用"
    title="开启后仅匹配本项目唯一同名的素材。@图片2 按素材名称匹配，关闭后可输入 @ 手动选择"
    onClick={() => {
      setSmartAuto(!smartAuto);
      // Explicit opt-in also retries unresolved names in an unchanged draft.
      if (!smartAuto) matching.edited();
    }}>智能引用<span aria-hidden="true"/></button>;
  const addReferences = (insertMedia: (node: CanvasNode) => void) => <section className="studio-attachments" ref={files} aria-label={`已连接 ${references.length} 项`}
    onDragOver={e => { e.preventDefault(); e.stopPropagation(); }}
    onDrop={e => { e.preventDefault(); e.stopPropagation(); onDropReferences?.(kind, Array.from(e.dataTransfer.files)); }}>
    {!!references.length && <div className="studio-linked-media">{references.map((node, index) => {
      const position = order.positions.get(node.id);
      const label = position?.label;
      const title = node.title + ((node.kind === 'text' ? !node.text.trim() : !node.src) ? ' · 待添加内容' : node.job?.status === 'running' ? ' · 生成中' : '');
      const open = openReference === node.id;
      const badgeNum = position?.ordinal ?? (node.kind === 'text' ? '文' : '…');
      const marker = insertionMarker(node, label, kind);
      const compact = node.kind === 'image' || !!marker;
      const options = {
        'aria-label': '参考素材 ' + title + (label ? ' @' + label : ''),
        'aria-expanded': open,
        onClick: () => { setHoverPreview(null); setOpenReference(open ? '' : node.id); },
      };
      const role = inFrames ? firstFrameId === node.id ? 'first'
        : lastFrameId === node.id ? 'last' : 'unused' : 'reference';
      return <div className="studio-attachment" key={node.id} data-source={node.id} data-kind={node.kind} data-open={open || undefined} data-compact={compact || undefined}
        onPointerEnter={e => {
          if (e.pointerType !== 'mouse') return;
          if (!openReference) highlightReference(node.id);
          if (!open && node.src && node.kind === 'image') {
            const rect = e.currentTarget.getBoundingClientRect();
            const width = 236;
            const vw = window.visualViewport?.width ?? window.innerWidth;
            const left = Math.max(12, Math.min(vw - width - 12, rect.left));
            const openAbove = rect.top > 220;
            setHoverPreview({
              node,
              style: {
                position: 'fixed',
                width,
                left,
                top: openAbove ? rect.top - 8 : rect.bottom + 8,
                transform: openAbove ? 'translateY(-100%)' : undefined,
              },
            });
          }
        }}
        onPointerLeave={e => {
          if (e.pointerType !== 'mouse') return;
          setHoverPreview(cur => (cur?.node.id === node.id ? null : cur));
          if (!openReference) highlightReference(null);
        }}>
        <button type="button" className="studio-asset-chip" title={marker ? '插入 ' + marker + ' · ' + title : (label ? '@' + label + ' · ' : '') + title}
          {...(marker ? {
            'aria-label': '插入 ' + marker + ' ' + title,
            onMouseDown: (event) => { if (event.button === 0) event.preventDefault(); },
            onClick: () => { setHoverPreview(null); setOpenReference(''); insertMedia(node); },
          } : options)}>
          <span className="studio-chip-art">
            {node.kind === 'image' && node.src ? <ImageThumbnail src={node.src} alt=""/> :
              node.kind === 'video' ? <><Video size={16}/>{node.src && <VideoPoster src={node.src}/>}</> :
              node.kind === 'audio' ? <AudioLines size={17}/> : <Type size={16}/>}
            <span className="studio-chip-number">{badgeNum}</span>
          </span>
          <span className="studio-chip-name">{label ? '@' + label : title}</span>
          <span className="studio-chip-alias" aria-hidden="true">{node.title}</span>
        </button>
        {marker && <button type="button" className="studio-chip-options" title={node.kind === 'audio' ? '试听和音频操作' : node.kind === 'video' ? '预览和视频操作' : '参考图操作'}
          {...options}><Ellipsis size={14}/></button>}
        <div className="studio-asset-options" ref={open ? referenceMenu : undefined}>
          {open && <div className="studio-asset-identity">{label && <b className="studio-reference-label">{marker ?? '@' + label}</b>} {title}</div>}
          <div className="studio-attachment-preview">
            {node.kind === 'image' && node.src ? open && <ImageThumbnail src={node.src} alt={node.title}/> :
              node.kind === 'audio' && node.src ? <audio controls preload="none" src={open ? node.src : undefined} aria-label={'试听 ' + node.title}/> :
              node.kind === 'video' && node.src ? <video controls playsInline preload="none"
                src={open ? canvasVideoSource(node.src) : undefined} aria-label={'预览 ' + node.title}/> : open && <p>{node.text}</p>}
          </div>
          <div className="studio-asset-controls">
            {node.kind === 'image' && node.src && onPreviewReference && <button type="button" aria-label={'放大参考图 ' + node.title}
              title="放大查看参考图" onClick={() => { setOpenReference(''); onPreviewReference(node); }}><Maximize2 size={14}/>放大</button>}
            {onLocateReference && <button type="button" aria-label={'定位节点 ' + node.title}
              onClick={() => { setOpenReference(''); onLocateReference(node.id); }}><Crosshair size={14}/>定位</button>}
            {onReorderReference && references.length > 1 && <>
              <button type="button" disabled={busy || index === 0} aria-label={'前移参考 ' + node.title} onClick={() => onReorderReference(node.id, -1)}><ChevronLeft size={14}/>前移</button>
              <button type="button" disabled={busy || index === references.length - 1} aria-label={'后移参考 ' + node.title} onClick={() => onReorderReference(node.id, 1)}>后移<ChevronRight size={14}/></button>
            </>}
            {kind === 'video' && node.kind === 'image' && node.src && supportsFrames &&
              <select aria-label={'参考用途 ' + node.title} value={role} disabled={busy || node.job?.status === 'running'} onChange={e => {
                const next = e.target.value;
                if (next === 'reference') { setVideoMode('reference'); return; }
                if (next === 'first' || next === 'last') chooseFrame(next, node.id);
              }}><option value="reference">普通参考</option><option value="first">首帧</option><option value="last" disabled={!canSetLast}>尾帧</option><option value="unused" disabled>本次不使用</option></select>}
            {phone && !compact && onRemoveReference && <button type="button" disabled={busy} aria-label={'移除参考 ' + node.title}
              onClick={() => { setOpenReference(''); onRemoveReference(node.id); }}>移除</button>}
          </div>
        </div>
        {!phone && !compact && onLocateReference && <button type="button" className="studio-chip-locate"
          onClick={() => { setHoverPreview(null); setOpenReference(''); onLocateReference(node.id); }}
          aria-label={'画布定位 ' + node.title} title="定位到画布节点"><Crosshair size={12}/></button>}
        {(!phone || compact) && onRemoveReference && <button type="button" className="studio-chip-remove" title="移除参考" disabled={busy}
          onClick={() => { setHoverPreview(null); setOpenReference(''); onRemoveReference(node.id); }} aria-label={'移除参考 ' + node.title}><X size={13}/></button>}
      </div>;
    })}</div>}
    {onPickReferences && <button type="button" className="studio-attach-button" aria-label="从素材库引用" title="从素材库引用或上传素材"
      disabled={busy} onClick={() => onPickReferences(kind)}><Plus size={16}/>{!phone && (references.length ? '添加' : '添加素材')}</button>}
    {onUploadReferences && <button type="button" className="studio-quick-upload" aria-label="上传参考图片 / 视频 / 音频"
      title="上传或拖入参考素材" disabled={importing} onClick={() => onUploadReferences(kind)}>
      {importing ? '导入中…' : <Paperclip size={15}/>}</button>}
    {smartSwitch}
    {hoverPreview && !openReference && hoverPreview.node.src && createPortal(
      <div className="studio-attachment-hover-card" style={hoverPreview.style} aria-hidden="true" data-canvas-ui>
        <ImageThumbnail src={hoverPreview.node.src} alt="" />
        <div className="studio-attachment-hover-meta">
          {hoverLabel && <b>@{hoverLabel}</b>}
          <span>{hoverPreview.node.title.replace(/(?:\s*·\s*(?:引用|编辑|副本))+$/i, '')}</span>
        </div>
      </div>,
      popupHost,
    )}
  </section>;
  const missingAssets = nameError && !pendingError && <p className="studio-inline-error" role="alert">
    {nameError}请补齐素材，或选中标记后输入 @ 手动选择。
  </p>;
  const notices = <div className="studio-inspector-scroll">
      {selected?.job && selected.job.status !== 'done' && <p className="studio-job-detail">{publicCanvasJobMessage(selected.job)}<Link to="/app/history">查看生成记录 <ArrowUpRight size={12} /></Link></p>}
      {selected?.origin && <p className="studio-hint">来源：{selected.origin.title} · 原始素材已保留</p>}
      {kind === 'video' && videoMode === 'edit' && <p className="studio-hint">连接一个不超过 15 秒的原视频，可附加图片。输出固定 10 秒，原片保留。{!loading && !models.length && ' 视频编辑模型暂不可用，请检查登录状态或重试加载。'}</p>}
      {inputError && (model || !inputError.includes('请选择可用')) && <p className="studio-inline-error" role="alert">{inputError}</p>}
      {inFrames && <div className="studio-frame-slots">
        <label>首帧<select value={firstFrameId} disabled={busy} onChange={e => chooseFrame('first', e.target.value)}>
          <option value="" disabled>选择参考图</option>
          {imageNodes.map(n => <option key={n.id} value={n.id} disabled={!n.src || n.job?.status === 'running'}>{n.title}</option>)}
        </select></label>
        <label>尾帧（选填）<select value={lastFrameId} disabled={busy || (!canSetLast && !lastFrameId)} onChange={e => chooseFrame('last', e.target.value)}>
          <option value="">不指定</option>
          {imageNodes.map(n => <option key={n.id} value={n.id} disabled={!n.src || n.job?.status === 'running' || !canSetLast}>{n.title}</option>)}
        </select></label>
        {!supportsFrames && <small>当前模型不支持首尾帧，请切换模型。</small>}
      </div>}
      {importing && <p className="studio-hint" role="status">正在导入素材，请等待完成后再生成。</p>}
      {kind === 'image' && activeModel && !activeModel.available && <p className="studio-inline-error" role="status">{modelAvailabilityMessage(activeModel)}</p>}
      {error && <div className="studio-inline-error" role="alert">{error}<button disabled={refreshing} onClick={refresh}><RefreshCw size={13} /> 重试</button></div>}
      {missingAssets}
      {referenceError && <p className="studio-inline-error" role="alert">
        {pendingError && nameError}
        {pendingError || (invalidSource ? mentionResult.error : order.forEditor(mentionResult.error).text)}
        {invalidSource && <>请检查文本节点「{invalidSource.title}」。
          {onLocateReference && <button type="button" onClick={() => onLocateReference(invalidSource.id)}>定位文本节点</button>}
        </>}
        {cleaned && (cleaned.prompt !== prompt || JSON.stringify(cleaned.namedReferences) !== JSON.stringify(named)) &&
          <button type="button" disabled={busy} title="只删除当前提示词中已失效的素材标记"
          onClick={() => { setPrompt(cleaned.prompt); setNamed(cleaned.namedReferences); setUnbound(undefined); setLiteral(undefined); }}>清理失效引用</button>}
      </p>}
      {missingRef && <p className="studio-inline-error">此模型需要参考图，请先选中或连接一张图片。</p>}
  </div>;
  return <aside ref={inspector} className="studio-inspector" aria-label="创作面板">
      {phone && <div aria-hidden="true" className="studio-editor-grip"/>}
      <div className="studio-prompt-label"><label htmlFor="canvas-prompt">你想创作什么？</label></div>
      <ReferencePrompt onLocateReference={onLocateReference} onHighlightReference={openReference ? undefined : highlightReference}
        onManualStart={setManualStart} remapManualStart={remapManualStart}
        onRepeatPaste={() => { if (smartAuto) matching.edited(); }}
        onPreviewReference={onPreviewReference} value={editorPrompt} unbound={editorPending} namedReferences={editor.named} onChange={editPrompt} references={references} bindings={order.visible} document={canvasDocument} projects={projects} target={selected} kind={kind}
        smartAction={() => kind !== 'audio' && onSmartReferences && <SmartReference headless mentionsOnly compact prompt={prompt} unboundReferences={unbound} current={current} limits={limits}
          {...matching.props} draftKey={JSON.stringify([canvasDocument?.id, selected?.id, kind])}
          modelId={model}
          document={canvasDocument} canvasPlan={canvasPlan} excludeNodeId={targetId}
          disabled={busy || importing || loading || !activeModel || activeModel.available === false}
          onApply={result => {
            if (busy || importing) throw new Error('正在生成或导入素材，请完成后再引用。');
            if (!activeModel || activeModel.available === false) throw new Error('请先选择可用的生成模型。');
            const next = onSmartReferences({ mjOptions, kind, prompt, model, ratio, resolution, seconds, count, videoMode,
              firstFrameId, lastFrameId, voice, referenceBindings: bindings, unboundReferences: unbound, namedReferences: named }, result, limits);
            manualMove.current = manualStart != null && manualDraftStart != null && result.mapOffset
              ? {before:editorPrompt, after:next.prompt, start:manualStart, mapped:result.mapOffset(manualDraftStart)} : undefined;
            setPrompt(next.prompt);
            setUnbound(next.unboundReferences);
            setNamed(next.namedReferences);
            setLiteral(undefined);
            setBindings(next.referenceBindings ?? {});
            setVideoMode(next.videoMode ?? 'reference');
            setFrames({ firstFrameId: next.firstFrameId ?? '', lastFrameId: next.lastFrameId ?? '' });
          }} />}
        toolbar={toolbar} attachments={addReferences} expandedAction={smartSwitch} notices={notices}
        expandedNotices={(missingAssets || pendingError || invalidSource) && <div className="studio-inspector-scroll">
          {missingAssets}
          {pendingError && <p className="studio-inline-error" role="alert">{nameError}{pendingError}</p>}
          {invalidSource && <p className="studio-inline-error" role="alert">上级文字节点「{invalidSource.title}」{mentionResult.error}</p>}
        </div>}
        counter={<div className="studio-prompt-count" aria-label="提示词字数">{activeModel?.promptMax ?
          editorPrompt.length.toLocaleString('zh-CN') + ' / ' + activeModel.promptMax.toLocaleString('zh-CN') : editorPrompt.length + ' 字符'}</div>}
        panelActions={<>{onFocus && <button type="button" className="studio-prompt-panel-action" onClick={onFocus} aria-label="聚焦节点" title="聚焦节点"><Crosshair size={15}/></button>}<button type="button" className="studio-prompt-panel-action" onClick={onClose} aria-label="收起创作面板" title="收起创作面板"><X size={16}/></button></>}
        onPick={(source,start,end,origin) => {
          const thumbnail = origin === 'thumbnail';
          if (source.kind === 'text' || (!thumbnail && !/^[@＠][^@＠\s，。、：；！？,;:!?()（）[\]【】"“”'‘’<>《》|]{0,60}$/.test(editorPrompt.slice(start, end)))) return { error: '提示词已变化，请重新选择引用位置。' };
          // A saved @Image12 can be @Image1 on screen. Convert selection offsets
          // too, so inserting a mention mid-sentence never clips adjacent text.
          const from = order.forDraft(editorPrompt.slice(0, start), editorPending, editor.named).text.length;
          const to = prompt.length - order.forDraft(editorPrompt.slice(end), editorPending?.filter(p => p >= end).map(p => p - end),
            editor.named?.filter(n=>n.start>=end).map(n=>({...n,start:n.start-end}))).text.length;
          let updatedOrder = order;
          let result;
          if (references.some(n => n === source || (n.id === source.id && (!source.origin || source.origin.projectId === canvasDocument?.id)))) {
            const label = referenceLabel(bindings, source.id);
            if (!label) return {error: '参考素材已断开，请重新选择。'};
            result = {...insertReference(prompt,from,to,label,unbound,named),bindings};
          } else {
            if (thumbnail) return {error: '参考素材已断开，请重新选择。'};
            result = onMentionReference?.(source,{mjOptions,kind,prompt,model,ratio,resolution,seconds,count,videoMode,firstFrameId,lastFrameId,voice,referenceBindings:bindings,unboundReferences:unbound,namedReferences:named},from,to);
            if (!result || 'error' in result) return result;
            updatedOrder = editorReferenceOrder(result.bindings, [...references, result.picked], {kind,videoMode,firstFrameId,lastFrameId});
          }
          setPrompt(result.prompt); setUnbound(result.unboundReferences); setNamed(result.namedReferences); setBindings(result.bindings); setLiteral(undefined);
          return updatedOrder.forEditor(result.prompt.slice(0, result.caret), result.unboundReferences, result.namedReferences).text.length;
        }} placeholder={kind === 'image' ? '描述你想要生成的画面内容，输入 @ 引用素材…' : kind === 'audio' ? '输入希望朗读的文字…' : videoMode === 'edit' ? '描述想修改的部分，以及需要保留的主体与动作，输入 @ 引用素材…' : '描述你想要生成的画面内容，输入 @ 引用素材…'}/>
    <div className="studio-composer-tools">
      {!phone && typeSelect}
      <button ref={modelTrigger} className="studio-model-trigger" aria-label="生成模型" aria-haspopup="listbox" aria-expanded={menu === 'models'} title={activeModel?.name || '选择模型'} disabled={loading || !models.length} onClick={() => {setSearch('');setMenu(menu === 'models' ? null : 'models');}}><span>{loading ? '加载模型…' : activeModel?.name || '暂无可用模型'}</span><ChevronDown size={13}/></button>
      <button ref={paramsTrigger} className="studio-params-trigger" aria-label="生成参数" aria-expanded={menu === 'params'} onClick={() => setMenu(menu === 'params' ? null : 'params')}>{kind !== 'audio' && <RectangleHorizontal size={16}/> }
        <span>{kind === 'audio' ? voice : ratio+' · '+resolution+' · '+(kind === 'video' ? seconds+' 秒' : isMj ? '4 张候选图' : outputCount+' 张')}</span><ChevronDown size={13}/></button>
      {menu === 'models' && createPortal(<div ref={popup} className="studio-floating-menu studio-model-menu" style={popupStyle} data-canvas-ui onKeyDown={e => {if(e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return; e.preventDefault(); const options: HTMLButtonElement[]=Array.from(popup.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') || []);const index=options.indexOf(document.activeElement as HTMLButtonElement);options[(index+(e.key === 'ArrowDown' ? 1 : -1)+options.length)%options.length]?.focus();}}><input autoFocus aria-label="搜索模型" placeholder="搜索模型…" value={search} onChange={e => setSearch(e.target.value)}/><div role="listbox" aria-label="可用生成模型">{models.filter(m => (m.name+' '+m.id+' '+(m.description || '')).toLowerCase().includes(search.toLowerCase())).map(m => <button role="option" title={m.name + "\n" + canvasModelPrice(m, kind) + "\n" + (m.description?.trim() || '后台暂未填写模型说明')} aria-label={m.name} aria-description={canvasModelPrice(m, kind) + '；' + (m.description?.trim() || '后台暂未填写模型说明')} aria-selected={model === m.id} key={m.id} onClick={() => {setModel(m.id);setMenu(null);modelTrigger.current?.focus();}}><span className="studio-model-copy"><span className="studio-model-name">{m.name}{!m.available ? ' · 暂不可用' : ''}</span><span className="studio-model-price" title={canvasModelPrice(m, kind)}>{canvasModelPrice(m, kind)}</span></span>{model === m.id && <span className="studio-model-check" aria-hidden="true">✓</span>}</button>)}</div>{!models.some(m => (m.name+' '+m.id+' '+(m.description || '')).toLowerCase().includes(search.toLowerCase())) && <p>未找到匹配模型</p>}</div>, popupHost)}
      {createPortal(<div ref={paramsPopup} hidden={menu !== 'params'} role="dialog" aria-label="生成参数设置" className="studio-floating-menu studio-parameter-popover" style={menu === 'params' ? popupStyle : undefined} data-canvas-ui>
      {kind !== 'audio' && <div className="studio-field-grid"><label className="studio-field">画面比例<select value={ratio} onChange={e => setRatio(e.target.value)}>{ratios.map(r => <option key={r}>{r}</option>)}</select></label><label className="studio-field">{kind === 'image' && managedLimits?.resolutions.length === 1 ? '输出分辨率（固定）' : '清晰度'}<select disabled={kind === 'image' && managedLimits?.resolutions.length === 1} value={resolution} onChange={e => setResolution(e.target.value)}>{resolutions.map(r => <option key={r}>{r}</option>)}</select></label></div>}
      {kind === 'audio' && !voices.length && <p role="status">上游尚未返回音色列表，暂时无法选择音色。</p>}{kind === 'audio' && <label className="studio-field">音色<select value={voice} onChange={e => setVoice(e.target.value)}>{voices.map(v => <option key={v}>{v}</option>)}</select></label>}
      {isMj && <><HussMidjourneySettings mjOptions={mjOptions} setMjOptions={setMjOptions}/><label className="studio-field">质量<select value={String(mjOptions.quality || HUSS_MJ_DEFAULT_QUALITY)} onChange={e=>setMjOptions(v=>({...v,quality:e.target.value}))}><option value="">默认</option>{['0.25','0.5','1','2'].map(q=><option key={q} value={q}>{q}</option>)}</select></label>{mjError && <p role="alert">{mjError}</p>}</>}
      {kind === 'image' && <label className="studio-field">生成数量<select disabled={isMj || Boolean(managedLimits?.outputsPerTask)} value={outputCount} onChange={e => setCount(Number(e.target.value))}>{[1, 2, 4].filter(n => isMj ? n === 1 : managedLimits?.outputsPerTask ? n === managedLimits.outputsPerTask : !managedLimits || n <= managedLimits.maxOutputs).map(n => <option key={n} value={n}>{isMj ? '4 张候选图 · 按次计费' : managedLimits?.outputsPerTask ? '按实际结果 · 按次计费' : n + ' 张'}</option>)}</select></label>}
      {kind === 'video' && <label className="studio-field">视频时长<select value={seconds} onChange={e => setSeconds(Number(e.target.value))}>{unsupportedSeconds && <option value={seconds} disabled>{seconds} 秒（当前不支持）</option>}{durations.map(s => <option key={s} value={s}>{s} 秒</option>)}</select></label>}
{kind === 'video' && videoMode === 'reference' && <small>参考上限：{managedLimits?.maxImages ?? canvasVideoReferenceLimits(model)?.images ?? 10} 张图片</small>}{referenceLimits && <small>参考上限：{referenceLimits.images} 图 / {referenceLimits.videos} 视频 / {referenceLimits.audios} 音频{referenceLimits.wavOnly ? '（仅 WAV）' : ''}</small>}<small>单张原图 ≤500 MB，自动压缩 · 视频 / 音频 ≤40 MB</small></div>, popupHost)}</div>
    <footer className="studio-generate-footer"><button aria-label={busy ? '节点正在生成' : user ? `生成${kind === 'image' ? '图像' : kind === 'audio' ? '音频' : '视频'}` : '登录后生成'} title={user ? '生成' : '登录后生成'} className="studio-generate"
      disabled={busy || importing || (Boolean(user) && (matching.pending || !activeModel || (activeModel as any).available === false || loading || (kind === 'video' && (!videoQuote.quote || videoQuote.loading)) || (kind === 'audio' && !voices.includes(voice)) || !hasPrompt || Boolean(mjError) || Boolean(referenceError) || Boolean(nameError) || Boolean(inputError) || missingRef || frameInvalid || kind === 'video' && videoMode === 'text' && video?.requireRef))}
      onClick={event => void submit(event.currentTarget)}>
      <Sparkles size={17} />{busy ? '节点正在生成' : user ? `生成${kind === 'image' ? '图像' : kind === 'audio' ? '音频' : '视频'}` : '登录后生成'}{price && <span className="studio-button-price">{price}</span>}</button>
      <div className="studio-billing-message">
        <small aria-label="本次生成费用" role="status" aria-live="polite">{quoteLoading ? '正在预估费用…' : quoteError || (price ?
          <><span className="studio-sr-note">将预扣 ¥{kind === 'video' ? price.slice(1) : Number(estimatedCost!.toFixed(kind === 'audio' ? 6 : 2))} · 失败退回</span>
            <span aria-hidden="true"><ShieldCheck size={13}/>提交后预扣，生成失败自动退回</span></> : '价格待确认，以提交时服务端报价为准')}{billingDetail}</small>
        {quoteError && <button type="button" className="studio-requote" onClick={videoQuote.refresh}>重新预估</button>}
      </div>
    </footer>
  </aside>;
}
