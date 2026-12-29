import { directMedia } from '../../api/directMedia';
import { MEDIA_REFERENCE_LABELS, type MediaReferenceKind } from '../../../../shared/mediaReferences';
import { bindDraftReferences, editDraftPrompt, missingReferenceError, remapDraftReferences, removeDraftReference, submissionPrompt, type PromptDraft } from './generationDraftReferences';
import SmartReference, { type SmartAsset, type SmartLimits, type SmartReferenceResult } from '../../components/SmartReference';
import { generatedImageReference } from '../../api/imageGen';
import { fitReferenceDataUrl, isSupportedImageFile, normalizeImageFile, referenceImageOptions, REFERENCE_IMAGE_MAX_BYTES } from '../../utils/imageNormalization';
import { referenceImageBudget } from '../../utils/referenceImageBudget';
import { getAuthSession, isCurrentAuthSession } from '../../api/authSession';
import { uid } from '../../canvas/model';
import { canvasVideoReferenceLimits } from '../../../../shared/canvasVideoReferences';
import { generationProblemSummary } from '../../../../shared/generationMessages';
import { getHayaVideoSpec } from '../../../../shared/hayaVideo';
import { getHmStudioAdditionalVideoModel } from '../../../../shared/hmStudioVideo';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Layers3, Plus, Trash2, Upload, Loader2, Download, RotateCcw } from 'lucide-react';
import { api } from '../../api/client';
import { fetchVideoModels, type VideoModel } from '../../api/video';
import { useAuthStore } from '../../stores/authStore';
import CachedVideo from '../../components/CachedVideo';
import { downloadVideoWithCache } from '../../utils/localVideoCache';
import { useAuthGuard } from '../../hooks/useAuthGuard';
import { promptEditKind } from '../../hooks/useDraftMatching';
import { keepPromptSelection, useMediaInsertion } from '../../hooks/useMediaInsertion';
import { formatBeijingTime, parseUtcTimestamp } from '../../../../shared/time';
import type { VideoBatchInput, VideoBatchDetail, VideoBatchItem, BatchItemStatus } from '../../../../shared/videoBatch';
import './VideoBatchPage.css';
import VideoModelStatusIndicator from '../../components/VideoModelStatusIndicator';
import { isOmniVideoEditModel, WX_HAIDIYUE_MULTIMODAL_MODEL } from '../../utils/videoModelCapabilities';

// Only the original prompt and its bindings accompany the normalized request.
// Keep library identities, upload metadata and draft revision counters local.
type BatchAsset = { asset: SmartAsset; value: string };
type Creative = PromptDraft & { key: string; promptRevision: number; fastEdit: boolean; attachmentRevision: number;
  count: number; images: BatchAsset[]; links: BatchAsset[];
  reference_videos: string[]; audio_urls: string[] };
type Draft = Omit<VideoBatchInput, 'creatives'> & { creatives: Creative[] };
type LinkField = 'reference_videos' | 'audio_urls';
const emptyCreative = (): Creative => ({ key: uid(), prompt: '', promptRevision: 0, fastEdit: false, attachmentRevision: 0,
  count: 10, images: [], links: [], reference_videos: [], audio_urls: [] });
const cleanLinks = (lines: string[]) => lines.map(url => url.trim()).filter(Boolean);

/** Preserve each surviving URL by occurrence, even when equal URLs appear twice.
 * A direct replacement in the same slot keeps its label. Explicit removal via
 * the per-link button identifies exactly which occurrence was removed. */
function linkPositions(before: string[], after: string[], removedIndex?: number) {
  if (removedIndex != null) return before.map((_, i) => i === removedIndex ? null : i < removedIndex ? i + 1 : i);
  if (before.length === after.length && before.filter((url, i) => url !== after[i]).length <= 1) {
    return before.map((_, i) => i + 1);
  }
  const slots = new Map<string, number[]>();
  for (let i = after.length - 1; i >= 0; i--) {
    const indices = slots.get(after[i]) || [];
    indices.push(i + 1);
    slots.set(after[i], indices);
  }
  const mapped = before.map(url => slots.get(url)?.pop() ?? null);
  const taken = new Set(mapped);
  return mapped.map((position, i) => position ?? (i < after.length && !taken.has(i + 1) ? i + 1 : null));
}

function referenceLimits(model?: VideoModel) {
  const id = model?.id || '';
  const limits = model?.routingLimits;
  const known = getHmStudioAdditionalVideoModel(id) ?? getHayaVideoSpec(id);
  const fallback = canvasVideoReferenceLimits(id);
  const wx = id === WX_HAIDIYUE_MULTIMODAL_MODEL;
  return {
    image: limits?.maxImages ?? known?.maxImages ?? fallback?.images ?? (wx ? 30 : 10),
    video: limits?.maxVideos ?? known?.maxVideos ?? fallback?.videos ?? (wx ? 10 : isOmniVideoEditModel(id) ? 1 : 0),
    audio: limits?.maxAudios ?? known?.maxAudios ?? fallback?.audios ?? (wx ? 10 : 0),
    total: limits?.maxReferences,
  };
}

function linkTitle(src: string) {
  try {
    if (/^(?:https?:\/\/|\/(?:api\/)?uploads\/)/i.test(src)) {
      return decodeURIComponent(new URL(src, window.location.origin).pathname.split('/').pop() || '');
    }
  } catch { /* An incomplete URL can still be edited in the original text area. */ }
  return '';
}

function linkAsset(c: Creative, kind: 'audio' | 'video', src: string, index: number): SmartAsset {
  const saved = c.links.find(link => link.value === src && link.asset.kind === kind);
  const id = c.key + '-' + kind + '-' + index;
  // A single library entry can occupy multiple submitted slots.
  return saved ? { ...saved.asset, id } : { id, kind, src, title: linkTitle(src) };
}

// /video-batches accepts at most 20,000,000 characters per media entry,
// including the data URL header and base64 expansion.
const batchImageLimit = 14 * 1024 * 1024;

async function batchAsset(asset: SmartAsset, model: string): Promise<BatchAsset> {
  let value = asset.src;
  if (asset.kind === 'image') {
    value = await generatedImageReference(value, model, batchImageLimit);
    if (!value.startsWith('data:image/')) throw new Error('参考图片读取失败，请更换素材后重试');
  } else {
    if (value.startsWith('data:' + asset.kind + '/')) {
      value = (await directMedia(value,asset.title) ?? await api.post<{url: string}>('/media', { dataUrl: value, filename: asset.title })).url;
    }
    const owned = /^\/api\/media\/([a-f0-9-]{36})$/i.exec(value);
    if (owned) value = (await api.post<{url: string}>('/media/' + owned[1] + '/link')).url;
    if (!/^(?:https?:\/\/|\/(?:api\/)?uploads\/)/i.test(value)) throw new Error('该素材无法取得可用链接，请重新选择');
  }
  const { id, kind, title, src } = asset;
  return { value, asset: { id, kind, title, src } };
}

type MatchCheck = { current: (() => Promise<boolean>) | null };
function CreativeReferences({ creative: c, modelId, limits, disabled, onApply, checks, onPending }: {
  creative: Creative; modelId: string; limits: SmartLimits; disabled: boolean; onApply: (result: SmartReferenceResult) => Promise<void>;
  checks: Map<string, MatchCheck>; onPending: (key: string, pending: boolean) => void;
}) {
  const check = useRef<MatchCheck['current']>(null);
  const pending = useCallback((active: boolean) => onPending(c.key, active), [c.key, onPending]);
  useLayoutEffect(() => {
    checks.set(c.key, check);
    return () => { checks.delete(c.key); pending(false); };
  }, [c.key, checks, pending]);
  const current = useMemo(() => [
    ...c.images.map(image => image.asset),
    ...cleanLinks(c.reference_videos).map((url, i) => linkAsset(c, 'video', url, i)),
    ...cleanLinks(c.audio_urls).map((url, i) => linkAsset(c, 'audio', url, i)),
  ], [c.key, c.images, c.links, c.reference_videos, c.audio_urls]);
  // Renumbering markers on deletion or reorder isn't a fresh prompt edit.
  return <SmartReference compact inlineNotice draftKey={c.key} autoEditKey={c.promptRevision} fastEdit={c.fastEdit}
    attachmentEditKey={c.attachmentRevision} modelId={modelId} prompt={c.prompt} namedReferences={c.namedReferences} current={current} limits={limits}
    disabled={disabled} onApply={onApply} beforeSubmitRef={check} onPendingChange={pending} />;
}
function BatchCountdown({detail,undo,busy}:{detail:VideoBatchDetail;undo:()=>void;busy:boolean}){
  const [clock,setClock]=useState(()=>Date.now());
  const deadline=Math.max(0,...detail.items.filter(i=>i.status==='queued' && !i.error).map(i=>i.next_run||0));
  const offset=useRef(0);
  useEffect(()=>{
    offset.current=(detail.serverNow||Date.now())-Date.now();
    setClock(Date.now());
    if(!deadline||deadline<=Date.now()+offset.current)return;
    const timer=setInterval(()=>{setClock(Date.now());if(Date.now()+offset.current>=deadline)clearInterval(timer)},250);
    return ()=>clearInterval(timer);
  },[detail,deadline]);
  const seconds=Math.ceil((deadline-clock-offset.current)/1000);
  return seconds>0?<aside className="undo-tray"><div><span><strong>{seconds} 秒后开始发送 · 批次 #{detail.id}</strong>
    <small>撤销未开始任务并全额退款</small></span>
    <button disabled={busy} onClick={undo}>{detail.items.every(i=>i.status==='queued')?'撤销整批':'撤销未开始'}</button></div></aside>:null;
}

const statusLabels: Record<BatchItemStatus, string> = { queued: '等待排队', dispatching: '提交中', running: '生成中', retry_wait: '等待重试', completed: '已完成', failed: '失败已退款', cancelled: '取消已退款', review: '结果待核实' };
const money = (value: number) => `¥${Number(value || 0).toFixed(2)}`;
function elapsed(item: VideoBatchItem) {
  const from = parseUtcTimestamp(item.started_at);
  const to = item.finished_at ? parseUtcTimestamp(item.finished_at) : Date.now();
  if (!Number.isFinite(from)) return '—';
  const seconds = Math.max(0, Math.floor((to - from) / 1000));
  return `${Math.floor(seconds / 60)}分${seconds % 60}秒`;
}
type Quote = { unitCost: number; total: number; totalCost: number };
type PreparedQuote = Quote & { payload: VideoBatchInput; session: ReturnType<typeof getAuthSession> };
type Summary = Pick<VideoBatchDetail, 'id' | 'name' | 'model' | 'total' | 'created_at'>;

export default function VideoBatchPage() {
  const guard = useAuthGuard();
  const insertMedia = useMediaInsertion();
  const { isAuthenticated, fetchProfile } = useAuthStore();
  const [models, setModels] = useState<VideoModel[]>([]);
  const [input, setInput] = useState<Draft>(() => ({ name: '', model: '', aspect_ratio: '9:16', video_length: 6, resolution: '720p', autoRetry: false, maxRetries: 2, creatives: [emptyCreative()] }));
  const editingLinks = useRef<{ original: Creative; field: LinkField; lastLines: string[]; lastDraft: PromptDraft }>();
  const matchChecks = useRef(new Map<string, MatchCheck>());
  const pendingMatches = useRef(new Set<string>());
  const [pendingKeys, setPendingKeys] = useState<string[]>([]);
  const [checking, setChecking] = useState<Draft | null>(null);
  const markPending = useCallback((key: string, pending: boolean) => {
    const keys = pendingMatches.current;
    if (keys.has(key) === pending) return;
    if (pending) keys.add(key);
    else keys.delete(key);
    setPendingKeys([...keys]);
  }, []);
  const currentInput = useRef(input);
  currentInput.current = input;
  const [quote, setQuote] = useState<PreparedQuote | null>(null);
  const [batches, setBatches] = useState<Summary[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [detail, setDetail] = useState<VideoBatchDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState('all');
  const [preview, setPreview] = useState<string | null>(null);
  const requestKey = useRef('');
  const actionKey = useRef<{ batchId: number; kind: string; key: string } | null>(null);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const total = input.creatives.reduce((n, c) => n + c.count, 0);
  const model = models.find(m => m.id === input.model);
  const limits = useMemo(() => referenceLimits(model), [model]);
  const uploading = useRef(false);

  useEffect(() => {
    fetchVideoModels().then(data => {
      setModels(data);
      setInput(previous => ({ ...previous, model: previous.model || data[0]?.id || '',
        resolution: Object.keys(data[0]?.rates || { '720p': 0 })[0],
        video_length: data[0]?.routingLimits?.defaultSeconds ?? data[0]?.allowedSeconds?.[0] ?? 6 }));
    }).catch(e => setError(e.message));
  }, []);
  useEffect(() => {
    let active = true;
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      // Refresh status without resetting the user's chosen duration or resolution.
      fetchVideoModels().then(data => { if (active) setModels(data); }).catch(() => {});
    };
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  useEffect(() => {
    if (!isAuthenticated) { setBatches([]); setDetail(null); setSelected(null); setPreview(null); return; }
    let stopped = false;
    const refresh = async () => {
      try {
        const rows = await api.get<Summary[]>('/video-batches');
        if (!stopped) { setBatches(rows); setSelected(id => id || rows[0]?.id || null); }
      } catch (e: any) { if (!stopped) setError(e.message); }
    };
    void refresh();
    return () => { stopped = true; };
  }, [isAuthenticated]);
  useEffect(() => {
    if (!selected || !isAuthenticated) return;
    let stopped = false;
    const refresh = async () => {
      try {
        const result = await api.get<VideoBatchDetail>(`/video-batches/${selected}`);
        if (!stopped) setDetail(result);
      } catch (e: any) { if (!stopped) setError(e.message); }
    };
    setDetail(null);
    void refresh();
    const timer = setInterval(refresh, 5000);
    return () => { stopped = true; clearInterval(timer); };
  }, [selected, isAuthenticated]);
  useEffect(() => {
    if (!preview) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setPreview(null); };
    document.addEventListener('keydown', close);
    return () => { document.body.style.overflow = previous; document.removeEventListener('keydown', close); };
  }, [preview]);

  function edit(patch: Partial<Draft> | ((old: Draft) => Partial<Draft>)) {
    setInput(old => ({ ...old, ...(typeof patch === 'function' ? patch(old) : patch) }));
    setQuote(null); requestKey.current = '';
  }
  function creativeEdit(c: Creative, patch: Partial<Creative>) {
    edit(old => ({ creatives: old.creatives.map(item => item.key === c.key ? { ...item, ...patch } : item) }));
  }
  function insertionProps(c: Creative, kind: MediaReferenceKind, ordinal: number, title: string) {
    const label = '插入 @' + MEDIA_REFERENCE_LABELS[kind] + ordinal;
    return {
      className: 'vb-insert', 'aria-label': label, title: title ? label + ' · ' + title : label,
      onMouseDown: keepPromptSelection,
      onClick: () => {
        const area = document.getElementById('vb-prompt-' + c.key);
        // A manual choice targets this creative only and must not restart smart matching.
        if (area instanceof HTMLTextAreaElement) insertMedia(area, kind, ordinal,
          (prompt, caret, replaced) => creativeEdit(c, editDraftPrompt(c, prompt, caret, replaced)), c.namedReferences);
      },
    };
  }
  function editLinks(c: Creative, field: LinkField, lines: string[], removedIndex?: number, event?: Event) {
    // Cut and paste are separate input events. Use the original bindings
    // throughout this edit, unless another action has changed the draft.
    const session = editingLinks.current;
    const original = removedIndex == null && session?.original.key === c.key && session.field === field
      && session.lastLines === c[field] && session.lastDraft.prompt === c.prompt
      && session.lastDraft.namedReferences === c.namedReferences ? session.original : c;
    const before = cleanLinks(original[field]), after = cleanLinks(lines);
    const kind = field === 'audio_urls' ? 'audio' : 'video';
    const draft = remapDraftReferences(original, kind, linkPositions(before, after, removedIndex));
    // Compare with both the start and the latest state of this edit. Moving
    // a URL by cutting and pasting, or refreshing its signature, isn't an add.
    const previousNames = new Set([...before, ...cleanLinks(c[field])].map(linkTitle));
    const suffix = kind === 'audio' ? /\.(?:wav|mp3|m4a|aac|ogg|flac|opus)$/i : /\.(?:mp4|mov|m4v|mkv|webm|avi)$/i;
    const added = removedIndex == null && promptEditKind(event) !== 'history' && after.some(url => {
      const name = linkTitle(url);
      return suffix.test(name) && !previousNames.has(name);
    });
    if (session) editingLinks.current = { original, field, lastLines: lines, lastDraft: draft };
    creativeEdit(c, {
      [field]: lines, ...draft,
      attachmentRevision: c.attachmentRevision + Number(added),
      links: original.links.filter(link => link.asset.kind !== kind || after.includes(link.value)),
    });
  }
  async function applyReferences(c: Creative, result: SmartReferenceResult) {
    const { additions, isCurrent } = result;
    const draft = bindDraftReferences(result, c);
    if (model?.promptMax && submissionPrompt(draft).length > model.promptMax)
      throw new Error(`添加引用后超过模型的 ${model.promptMax} 字符上限，请缩短提示词`);
    const assets: BatchAsset[] = [];
    for (const asset of additions) {
      if (!isCurrent()) throw new Error('提示词、素材或模型已变化，请重新匹配');
      assets.push(await batchAsset(asset, input.model));
    }
    const sameDraft = (item: Creative) => item.key === c.key && item.promptRevision === c.promptRevision
      && item.prompt === c.prompt && item.namedReferences === c.namedReferences
      && item.images === c.images && item.reference_videos === c.reference_videos && item.audio_urls === c.audio_urls;
    if (!isCurrent() || currentInput.current.model !== input.model || !currentInput.current.creatives.some(sameDraft)) {
      throw new Error('提示词、素材或模型已变化，请重新匹配');
    }
    const links = assets.filter(a => a.asset.kind !== 'image');
    // Other groups may finish matching concurrently. Never restore a stale
    // batch snapshot or apply an async response to a reindexed creative.
    edit(old => ({ creatives: old.creatives.map(item => !sameDraft(item) || old.model !== input.model ? item : {
      ...item, ...draft,
      images: [...item.images, ...assets.filter(a => a.asset.kind === 'image')],
      links: [...item.links, ...links],
      reference_videos: [...item.reference_videos, ...links.filter(a => a.asset.kind === 'video').map(a => a.value)],
      audio_urls: [...item.audio_urls, ...links.filter(a => a.asset.kind === 'audio').map(a => a.value)],
    }) }));
  }
  async function upload(c: Creative, files: File[]) {
    if (!files.length || busy || uploading.current || checking === input || pendingMatches.current.has(c.key)) return;
    if (files.some(f => !isSupportedImageFile(f))) { setError('请上传支持的图片格式'); return; }
    if (files.some(f => f.size > REFERENCE_IMAGE_MAX_BYTES)) { setError('单张参考原图不能超过 500 MB'); return; }
    if (c.images.length + files.length > limits.image) { setError('每组最多 ' + limits.image + ' 张参考图'); return; }
    if (limits.total != null && c.images.length + files.length + cleanLinks(c.reference_videos).length + cleanLinks(c.audio_urls).length > limits.total) {
      setError('每组素材合计最多 ' + limits.total + ' 项'); return;
    }
    uploading.current = true;
    setBusy(true); setError('');
    const session = getAuthSession();
    try {
      const added: BatchAsset[] = [];
      const options = referenceImageOptions(input.model, batchImageLimit);
      for (const file of files) {
        const { dataUrl: value } = await normalizeImageFile(file, options);
        if (!isCurrentAuthSession(session)) throw new Error('登录账号已变化，请重新添加图片。');
        added.push({ value, asset: { id: uid(), src: value, title: file.name, kind: 'image' } });
      }
      const latest = currentInput.current.creatives.find(item => item.key === c.key);
      if (!latest || latest.images !== c.images || currentInput.current.model !== input.model) {
        throw new Error('创意、参考素材或模型已变化，请重新添加图片。');
      }
      creativeEdit(c, { images: [...c.images, ...added], attachmentRevision: c.attachmentRevision + 1 });
    } catch (e: any) { setError(e.message); } finally { uploading.current = false; setBusy(false); }
  }
  async function submissionInput(): Promise<VideoBatchInput> {
    // Validate every creative before uploading anything. Report the exact
    // spelling that the user can locate in its editor.
    for (const [i,c] of input.creatives.entries()) {
      const missing = missingReferenceError(c, c.images.length, cleanLinks(c.reference_videos).length, cleanLinks(c.audio_urls).length, `创意 ${i+1} `);
      if (missing) throw new Error(missing);
    }
    // The model and the combined size may have changed after initial upload.
    // Fit one copy for the whole batch and reuse it for confirmation and retries.
    const count = input.creatives.reduce((sum, c) => sum + c.images.length, 0);
    const otherChars = input.creatives.reduce((sum, c) =>
      [...c.reference_videos, ...c.audio_urls].reduce((n, url) => n + url.length, sum), 0);
    const maxBytes = Math.min(referenceImageBudget(count, otherChars), batchImageLimit);
    const creatives: VideoBatchInput['creatives'] = [];
    for (const c of input.creatives) {
      const images: string[] = [];
      for (const image of c.images) {
        const fitted=await fitReferenceDataUrl(image.value,input.model,maxBytes);
        const remote=await directMedia(fitted,image.asset.title);
        images.push(remote?.url ?? fitted);
      }
      creatives.push({
        prompt: submissionPrompt(c), count: c.count, reference_images: images,
        editorPrompt: { prompt: c.prompt, namedReferences: c.namedReferences },
        reference_videos: cleanLinks(c.reference_videos), audio_urls: cleanLinks(c.audio_urls),
      });
    }
    return { ...input, creatives };
  }
  async function checkout() {
    if (busy || uploading.current || checking === input || pendingMatches.current.size || !guard()) return;
    const session = getAuthSession();
    // Flush each group's debounce together. A changed draft needs review and
    // a fresh quote, even if other groups have no matching assets.
    const checks = input.creatives.map(c => matchChecks.current.get(c.key)?.current).filter(check => !!check);
    if (checks.length) {
      setChecking(input);
      try {
        const ready = await Promise.all(checks.map(check => check()));
        if (!ready.every(Boolean) || currentInput.current !== input || pendingMatches.current.size || uploading.current) return;
      } finally {
        setChecking(old => old === input ? null : old);
      }
    }
    if (!isCurrentAuthSession(quote?.session ?? session)) {
      setQuote(null); setError('登录状态已变化，请核对素材后重新预估。'); return;
    }
    if (quote) return submit(quote);
    setBusy(true); setError(''); setNotice('');
    try {
      const payload = await submissionInput();
      if (currentInput.current !== input || !isCurrentAuthSession(session)) return;
      const result = await api.post<Quote>('/video-batches/quote', payload);
      if (currentInput.current === input && isCurrentAuthSession(session)) setQuote({ ...result, payload, session });
    }
    catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  }
  async function submit(quote: PreparedQuote) {
    if (!window.confirm(`生成 ${quote.total} 条视频，将预扣 ${money(quote.totalCost)}。自动重试不重复扣费，最终失败退款。是否开始？`)) return;
    setBusy(true); setError('');
    if (!requestKey.current) requestKey.current = crypto.randomUUID();
    try {
      const result = await api.post<VideoBatchDetail>('/video-batches', { ...quote.payload, expectedUnitCost: quote.unitCost, requestKey: requestKey.current });
      setBatches(old => [result, ...old.filter(b => b.id !== result.id)]);
      setSelected(result.id); setDetail(result); setQuote(null);
      requestKey.current = '';
      setNotice(`批次 #${result.id} 已开始，关闭页面也会继续执行。`);
      void fetchProfile().catch(() => {});
    } catch (e: any) { setError(`${e.message}。若网络中断，请用相同设置再次提交，系统会防止重复扣费。`); }
    finally { setBusy(false); }
  }
  async function action(kind: string) {
    if (!detail) return;
    const batchId = detail.id;
    const failed = detail.items.filter(i => i.status === 'failed' && i.billing_state === 'refunded');
    const failedCost = Math.round(failed.reduce((n, i) => n + i.unit_cost, 0) * 1e6) / 1e6;
    const pending = detail.items.filter(i => ['queued', 'retry_wait'].includes(i.status))
      .map(({ id, attempts, status }) => ({ id, attempts, status }));
    const confirmation = kind === 'retry-failed'
      ? { expectedRetry: { items: failed.map(({ id, attempts }) => ({ id, attempts })), amount: failedCost } }
      : kind === 'cancel-pending' ? { expectedPending: pending }
      : kind.startsWith('items/') ? { expectedItem: pending.find(i => kind === 'items/' + i.id + '/cancel') } : {};
    const message = kind.startsWith('items/')?'撤销此任务并退回本条预扣费用？':kind === 'retry-failed' ? `重新生成已确认失败的任务，需重新预扣 ${money(failedCost)}。确定继续？`
      : kind === 'cancel-pending' ? '取消所有尚未开始的任务并退款？正在生成的任务会继续，之后不再自动重试。'
        : '关闭这个批次的自动重试？已经进入重试等待的任务将退款。';
    if (!kind.startsWith('items/') && !window.confirm(message)) return;
    setBusy(true); setError('');
    try {
      if (actionKey.current?.batchId !== batchId || actionKey.current.kind !== kind) actionKey.current = { batchId, kind, key: crypto.randomUUID() };
      const result = await api.post<VideoBatchDetail>(`/video-batches/${batchId}/${kind}`, { requestKey: actionKey.current.key, ...confirmation });
      actionKey.current = null;
      if (selectedRef.current === batchId) setDetail(result);
      void fetchProfile().catch(() => {});
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  async function downloadAll() {
    if (!detail) return;
    setBusy(true); setError('');
    try {
      const result = await api.post<{ url: string }>(`/video-batches/${detail.id}/download`);
      const a = document.createElement('a'); a.href = result.url; a.download = `batch-${detail.id}.zip`; a.click();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }

  const completed = detail?.items.filter(i => i.status === 'completed').length || 0;
  const ended = detail?.items.filter(i => ['completed', 'failed', 'cancelled'].includes(i.status)).length || 0;
  return <main className="video-batch-page">
    <header className="vb-heading"><div><p className="vb-eyebrow">BATCH WORKSPACE</p><h1><Layers3 size={26} /> 批量视频</h1><p>一组提示词，多条成片。使用你的原始创意，不改写提示词。</p></div><span className="vb-pill">后台排队 · 按条预扣</span></header>
    {error && <div className="vb-alert" role="alert">{generationProblemSummary(error)}<button onClick={() => setError('')} aria-label="关闭提示">×</button></div>}
    {notice && <p className="vb-notice" role="status">{notice}</p>}
    <div className="vb-workspace">
      <section className="vb-panel">
        <h2>创建批次</h2>
        <fieldset disabled={busy} className="vb-form">
          <label>批次名称<input value={input.name} maxLength={80} placeholder="例如：秋季新品带货 · 第一批" onChange={e => edit({ name: e.target.value })} /></label>
          <label>视频模型<select value={input.model} onChange={e => {
            const m = models.find(v => v.id === e.target.value);
            edit({ model: e.target.value, aspect_ratio: m?.routingLimits?.ratios.includes(input.aspect_ratio) === false ? m.routingLimits.ratios[0] : input.aspect_ratio, resolution: Object.keys(m?.rates || { '720p': 0 })[0], video_length: m?.routingLimits?.defaultSeconds ?? m?.allowedSeconds?.[0] ?? Math.min(6, m?.maxSeconds || 6) });
          }}><option value="" disabled>请选择模型</option>{models.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
          {model && <><VideoModelStatusIndicator status={model.modelStatus} /><p className="vb-help">{model.description}</p></>}
          <div className="vb-three">
            <label>画面比例<select value={input.aspect_ratio} onChange={e => edit({ aspect_ratio: e.target.value })}>{(model?.routingLimits?.ratios || ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9']).map(v => <option key={v}>{v}</option>)}</select></label>
            <label>时长（秒）{model?.allowedSeconds?.length ? <select value={input.video_length} onChange={e => edit({ video_length: Number(e.target.value) })}>{model.allowedSeconds.map(v => <option key={v}>{v}</option>)}</select> : <input type="number" min={1} max={model?.maxSeconds || 120} value={input.video_length} onChange={e => edit({ video_length: Number(e.target.value) })} />}</label>
            <label>分辨率<select value={input.resolution} onChange={e => edit({ resolution: e.target.value })}>{Object.keys(model?.rates || { '720p': 0 }).map(v => <option key={v}>{v}</option>)}</select></label>
          </div>
          {input.creatives.map((c, index) => <article className="vb-creative" key={c.key}>
            <div className="vb-row"><h3>创意 {String(index + 1).padStart(2, '0')}</h3><button className="vb-icon" aria-label={`删除创意 ${index + 1}`} disabled={input.creatives.length === 1} onClick={() => edit(old => ({ creatives: old.creatives.filter(item => item.key !== c.key) }))}><Trash2 size={16} /></button></div>
            <div className="vb-prompt-bar">
              <label htmlFor={'vb-prompt-' + c.key}>原始提示词</label>
              <CreativeReferences creative={c} modelId={input.model} limits={limits} disabled={busy || !model?.available}
                checks={matchChecks.current} onPending={markPending} onApply={result => applyReferences(c, result)} />
            </div>
            <textarea id={'vb-prompt-' + c.key} rows={5} value={c.prompt} placeholder="粘贴你的完整提示词。该组每一条视频均使用此提示词与参考素材。" onChange={e => {
              const kind = promptEditKind(e.nativeEvent);
              creativeEdit(c, { ...editDraftPrompt(c, e.target.value, e.target.selectionEnd),
                promptRevision: c.promptRevision + Number(kind !== 'history'), fastEdit: kind === 'immediate' });
            }} />
            <div className="vb-row"><span className="vb-help">{c.prompt.length} 字符</span><label className="vb-count">生成 <input type="number" min={1} max={100} value={c.count} onChange={e => creativeEdit(c, { count: Number(e.target.value) })} /> 条</label></div>
            <div className="vb-images">{c.images.map(({value, asset}, i) => <div key={asset.id}>
              <button type="button" {...insertionProps(c, 'image', i + 1, asset.title)}>
                <img src={value} alt={`创意 ${index + 1} 参考图 ${i + 1}`} loading="lazy" decoding="async" /><span>@图片{i + 1}</span>
              </button>
              <button type="button" className="vb-remove" aria-label={`移除参考图 ${i + 1}`} onClick={() => creativeEdit(c, {
                images: c.images.filter((_, j) => i !== j), ...removeDraftReference(c, 'image', i + 1),
              })}>×</button>
            </div>)}</div>
            <label className="vb-upload" title="单张原图 ≤500 MB，自动压缩"><Upload size={16} /> 添加参考图片<input type="file" disabled={checking === input || pendingKeys.includes(c.key)} accept="image/*,.heic,.heif" multiple onChange={e => { void upload(c, Array.from(e.target.files || [])); e.target.value = ''; }} /></label>
            <div className="vb-link-list">{(['reference_videos', 'audio_urls'] as const).map(field => {
              const values = cleanLinks(c[field]), video = field === 'reference_videos';
              return values.map((url, i) => {
                const asset = linkAsset(c, video ? 'video' : 'audio', url, i);
                return <span className="vb-link" key={field + i}>
                  <button type="button" {...insertionProps(c, asset.kind, i + 1, asset.title)}>
                    <b>@{MEDIA_REFERENCE_LABELS[asset.kind]}{i + 1}</b>
                    <span>{asset.title || (video ? '参考视频' : '参考音频')}</span>
                  </button>
                  <button type="button" className="vb-remove" aria-label={`移除参考${video ? '视频' : '音频'} ${i + 1}`}
                    onClick={() => editLinks(c, field, values.filter((_, j) => i !== j), i)}>×</button>
                </span>;
              });
            })}</div>
            <details><summary>参考视频 / 音频链接（可选）</summary>
              {(['reference_videos', 'audio_urls'] as const).map(field => <label key={field}>
                {field === 'reference_videos' ? '参考视频' : '参考音频'}链接，每行一个
                <textarea rows={2} value={c[field].join('\n')}
                  onFocus={() => { editingLinks.current = { original: c, field, lastLines: c[field], lastDraft: c }; }}
                  onBlur={() => { editingLinks.current = undefined; }}
                  onChange={e => editLinks(c, field, e.target.value.split('\n'), undefined, e.nativeEvent)} />
              </label>)}
              <p className="vb-help">仅支持模型允许的素材类型；提交前会校验。</p>
            </details>
          </article>)}
          <button className="vb-secondary" disabled={input.creatives.length >= 20} onClick={() => { const added = emptyCreative(); edit(old => ({ creatives: [...old.creatives, added] })); }}><Plus size={16} /> 添加一组创意</button>
          <div className="vb-retry"><label className="vb-check"><input type="checkbox" checked={input.autoRetry} onChange={e => edit({ autoRetry: e.target.checked })} /> 确认失败后自动重新生成</label><p className="vb-help">同提示词、同素材、同参数，不重复扣费。审核或参数错误不重试；查询异常只查原任务。</p>{input.autoRetry && <label>每条最多重试<select value={input.maxRetries} onChange={e => edit({ maxRetries: Number(e.target.value) })}>{[1, 2, 3].map(n => <option value={n} key={n}>{n} 次</option>)}</select></label>}</div>
          <div className="vb-checkout"><div className="vb-row"><span>{input.creatives.length} 组创意 · 共 {total} 条</span><strong>{quote ? money(quote.totalCost) : '待预估'}</strong></div><p className="vb-help">单批最多 100 条。整批预扣，最终失败或取消未开始任务时原路退款。预扣尚未结算的任务会单独列出。</p>
            {uploading.current || pendingKeys.length > 0 || checking === input ? <>
              {pendingKeys.length > 0 && <p className="vb-help" role="status">正在读取创意 {input.creatives.flatMap((c, i) => pendingKeys.includes(c.key) ? [String(i + 1).padStart(2, '0')] : []).join('、')} 的参考素材，请稍候。</p>}
              <button className="vb-primary" disabled>正在准备参考素材</button>
            </> : quote ? <button className="vb-primary" onClick={checkout}>确认预扣 {money(quote.totalCost)} 并开始</button> : <button className="vb-primary" disabled={!input.model || total < 1 || total > 100} onClick={checkout}>{busy ? <Loader2 size={17} className="animate-spin" /> : null} 校验并预估费用</button>}
          </div>
        </fieldset>
      </section>
      <section className="vb-panel vb-results">
        <div className="vb-row"><h2>批次进度</h2><span className="vb-help">每 5 秒更新</span></div>
        <label>历史批次<select value={selected || ''} onChange={e => setSelected(Number(e.target.value))}><option value="" disabled>选择批次</option>{batches.map(b => <option key={b.id} value={b.id}>#{b.id} {b.name} · {b.total}条 · {formatBeijingTime(b.created_at)}</option>)}</select></label>
        {!detail ? <div className="vb-empty"><Layers3 size={40} /><h3>{selected ? '正在读取批次…' : '让重复操作交给队列'}</h3><p>添加提示词与素材，为每组设置生成数量。批次创建后，关闭页面也会继续运行。</p></div> : <>
          <div className="vb-progress"><div className="vb-row"><strong>成功 {completed} / {detail.total} 条</strong><span>已结束 {ended} 条</span></div><progress max={detail.total} value={ended} /><p className="vb-help">{detail.auto_retry ? `自动重试已开启 · 每条最多 ${detail.max_retries} 次` : '自动重试已关闭'} · 时间均为北京时间</p></div>
          <div className="vb-summary"><div><span>预扣待结算</span><strong>{money(detail.reserved)}</strong></div><div><span>成功实扣</span><strong>{money(detail.spent)}</strong></div><div><span>已退回</span><strong>{money(detail.refunded)}</strong></div></div>
          {detail.items.some(i => i.status === 'review') && <p className="vb-alert">部分任务结果待核实，预扣仍保留且不会自动补发。请联系管理员核对原上游任务，避免重复生成。</p>}
          <BatchCountdown detail={detail} busy={busy} undo={()=>action('cancel-pending')}/>
          <div className="vb-actions"><button disabled={busy || !completed} onClick={downloadAll}><Download size={15} /> 打包下载成功视频</button><button disabled={busy || !detail.items.some(i => i.status === 'failed')} onClick={() => action('retry-failed')}><RotateCcw size={15} /> 重试失败项（重新预扣）</button><button disabled={busy || !detail.auto_retry} onClick={() => action('stop-retries')}>关闭自动重试</button><button disabled={busy || !detail.items.some(i => ['queued', 'retry_wait'].includes(i.status))} onClick={() => action('cancel-pending')}>取消未开始任务</button></div>
          <div className="vb-row"><span className="vb-help">生成用时包含重试等待，不代表视频时长</span><select aria-label="筛选任务状态" value={filter} onChange={e => setFilter(e.target.value)}><option value="all">所有状态</option>{Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></div>
          <div className="vb-table-wrap"><table><thead><tr><th>任务</th><th>状态 / 次数</th><th>用时</th><th>费用</th><th>结果</th></tr></thead><tbody>{detail.items.filter(i => filter === 'all' || filter === i.status).map(i => <tr key={i.id}>
            <td><strong>创意 {i.creative_index + 1} · #{i.ordinal}</strong><small>记录 {i.content_id ? `#${i.content_id}` : '未提交'}</small></td>
            <td><span className={`vb-status vb-status-${i.status}`}>{statusLabels[i.status]}</span><small>已尝试 {i.attempts} 次</small>{i.error && <details className="vb-error-detail"><summary>查看原因</summary><p>{generationProblemSummary(i.error)}</p></details>}</td>
            <td>{elapsed(i)}</td><td>{money(i.unit_cost)}<small>{i.billing_state === 'reserved' ? '预扣保留' : i.billing_state === 'refunded' ? '已退款' : '已结算'}</small></td>
            <td>{['queued','retry_wait'].includes(i.status)?<button className="vb-undo" disabled={busy} onClick={()=>action('items/'+i.id+'/cancel')}>撤销</button>:i.result_url ? <button onClick={() => setPreview(i.result_url)}>预览</button> : '—'}</td>
          </tr>)}</tbody></table></div>
        </>}
      </section>
    </div>
    {preview && <div className="vb-modal" role="dialog" aria-modal="true" aria-label="视频预览" onClick={() => setPreview(null)}><div onClick={e => e.stopPropagation()}><button autoFocus onClick={() => setPreview(null)}>关闭预览</button><CachedVideo cacheUrl={preview} src={preview} showCacheBadge controls autoPlay /><button type="button" onClick={() => void downloadVideoWithCache(preview, preview, 'batch-video.mp4', useAuthStore.getState().user?.id)}>下载这条视频</button></div></div>}
  </main>;
}
