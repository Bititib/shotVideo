import { directReferences } from './directMedia';
import { generationRequestId, notifyUndo } from './generationUndo';
import { fitReferenceBlob, fitReferenceDataUrl } from '../utils/imageNormalization';
import { getAuthSession, isCurrentAuthSession } from './authSession';
import type { HussMjOptions } from '../../../shared/hussMidjourney';
import type { ModelAvailability } from '../../../shared/upstreamAvailability';
import { requestModelList, isGenerationModel } from './modelListRequest';
import { publicGenerationEvent } from '../../../shared/generationMessages';
import type { ModelInputLimits } from '../../../shared/modelRouting';
import { legacyImageReferenceLimit } from '../../../shared/imageCapabilities';
export interface ImageModel extends ModelAvailability {
  routingLimits?: ModelInputLimits;
  maxReferenceImages?: number;
  id: string;
  name: string;
  description: string;
  available: boolean;
  rate?: number;
  resolutionPrices?: Record<string, number>;
}

export function imageReferenceLimit(model: ImageModel | undefined): number {
  return model ? model.routingLimits?.maxImages ?? model.maxReferenceImages ?? legacyImageReferenceLimit(model.id) : 0;
}

/** Read generated images through the authenticated download endpoint before reusing them. */
export async function generatedImageReference(url: string, modelId?: string, maxBytes?: number): Promise<string> {
  if (url.startsWith('data:image/')) return fitReferenceDataUrl(url, modelId, maxBytes);
  const session = getAuthSession();
  const { token } = session;
  // A saved input belongs to the protected upload store, not the result proxy.
  const history = url.match(/^\/(?:api\/)?uploads\/history-assets\/([a-f0-9]{64}\.[a-z0-9]+(?:\?[^#]*)?)$/i);
  const source = history ? '/api/uploads/history-assets/' + history[1] :
    url.startsWith('/api/media/') ? url : '/api/image-gen/download?url=' + encodeURIComponent(url);
  const response = await fetch(source, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) throw new Error('原图读取失败，请重新上传图片后再试');
  const blob = await response.blob();
  if (!isCurrentAuthSession(session)) throw new Error('登录状态已改变，请重新选择图片');
  const value = await fitReferenceBlob(blob, modelId, maxBytes);
  if (!isCurrentAuthSession(session)) throw new Error('登录状态已改变，请重新选择图片');
  return value;
}

export interface ImageGenerateParams extends HussMjOptions {
  editorPrompt?: import('../../../shared/editorPrompt').PromptDraft;
  prompt: string;
  model?: string;
  aspect_ratio?: string;
  resolution?: '1K' | '2K' | '4K';
  quality?: 'low' | 'medium' | 'high' | '0.25' | '0.5' | '1' | '2';
  n?: number;                    // 生成数量 1~4
  reference_images?: string[];   // base64 数据 URL
}

export interface ImageSSEEvent {
  background?: boolean;
  type: 'content_id' | 'disconnected' | 'status' | 'queue' | 'progress' | 'content' | 'image_ready' | 'image_error' | 'complete' | 'error';
  status?: string;
  progress?: number;
  index?: number;               // 多图时的图片索引
  total?: number;               // 多图总数
  content?: string;
  imageUrl?: string;            // 单张图片 URL（image_ready）
  imageUrls?: string[];         // 所有图片 URL（complete）
  message?: string;
  contentId?: number;           // 已持久化的内容记录 ID，刷新页面后可继续恢复
  position?: number;
  running?: number;
  concurrencyLimit?: number;
  queued?: number;
}

const MODEL_CACHE_TTL_MS = 30_000;
const PERSISTED_MODEL_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const PERSISTED_MODEL_CACHE_KEY = 'image-models-cache-v1';
let imageModelCache: { token: string; expiresAt: number; data: ImageModel[] } | null = null;
let imageModelRequest: { token: string; promise: Promise<ImageModel[]> } | null = null;

/** Return the last successful model list immediately while the latest config loads. */
export function getCachedImageModels(): ImageModel[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const cached = JSON.parse(localStorage.getItem(PERSISTED_MODEL_CACHE_KEY) || 'null');
    if (!cached || (cached.identity ?? '') !== (localStorage.getItem('token') || '') || !Array.isArray(cached.data) || Date.now() - Number(cached.savedAt || 0) > PERSISTED_MODEL_CACHE_TTL_MS) {
      return [];
    }
    return cached.data.filter((model: any) => model && typeof model.id === 'string' && typeof model.name === 'string');
  } catch {
    return [];
  }
}

function persistImageModels(data: ImageModel[], identity: string) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(PERSISTED_MODEL_CACHE_KEY, JSON.stringify({ savedAt: Date.now(), identity, data }));
  } catch { /* storage may be disabled or full */ }
}

/** 获取可用的图片模型列表；短时缓存并合并并发请求。 */
export async function fetchImageModels(force = false): Promise<ImageModel[]> {
  const token = localStorage.getItem('token');
  const cacheKey = token || '';
  const now = Date.now();
  if (!force && imageModelCache?.token === cacheKey && imageModelCache.expiresAt > now) {
    return imageModelCache.data;
  }
  if (imageModelRequest?.token === cacheKey) return imageModelRequest.promise;

  const promise = requestModelList<ImageModel>('/api/image-gen/models', token, isGenerationModel)
    .then((data) => {
      imageModelCache = { token: cacheKey, expiresAt: Date.now() + MODEL_CACHE_TTL_MS, data };
      if ((localStorage.getItem('token') || '') === cacheKey) persistImageModels(data, cacheKey);
      return data;
    })
    .finally(() => {
      if (imageModelRequest?.promise === promise) imageModelRequest = null;
    });
  imageModelRequest = { token: cacheKey, promise };
  return promise;
}

/** Download through the authenticated same-origin proxy to force a file save. */
export async function downloadGeneratedImage(url: string, filename = 'generated-image.png'): Promise<void> {
  if (url.startsWith('data:') || url.startsWith('blob:')) {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    return;
  }

  const token = localStorage.getItem('token');
  const endpoint = '/api/image-gen/download?url='+encodeURIComponent(url)+'&filename='+encodeURIComponent(filename);
  const get = (target:string) => fetch(target,{headers: token ? {Authorization: 'Bearer '+token} : {}});
  // A bucket without a browser CORS policy still supports same-origin delivery.
  let response = url.startsWith('/api/media/') ? await get(url)
    : await get(endpoint+'&direct=1').catch(()=>get(endpoint));
  if (response.redirected && !response.ok) response = await get(endpoint);
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || `图片下载失败 (${response.status})`);
  }

  const blob = await response.blob();
  const blobUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = blobUrl;
    // A synced canvas frame has an opaque media URL. Its full-size bytes
    // may be JPEG even when the node has no extension and defaults to PNG.
    anchor.download = url.startsWith('/api/media/') && blob.type === 'image/jpeg'
      ? filename.replace(/\.png$/i, '.jpg') : filename;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1_000);
  }
}

/** 发起图片生成（SSE 流式），返回 AbortController 可用于取消 */
export function generateImage(
  params: ImageGenerateParams,
  onEvent: (event: ImageSSEEvent) => void,
): AbortController {
  const controller = new AbortController();
  const token = localStorage.getItem('token');

  let terminal = false;
  let backgroundHandoff = false;
  let contentId: number | undefined;
  const emit = (event: ImageSSEEvent) => {
    if (controller.signal.aborted || terminal) return;
    contentId = event.contentId || contentId;
    // A background event confirms that the request was durably stored and that
    // database polling has taken ownership. The server intentionally closes the
    // SSE stream after this handoff, so that close is not a lost result.
    if (event.background && contentId) backgroundHandoff = true;
    if (event.type === 'complete' || event.type === 'error') terminal = true;
    notifyUndo(event);
    onEvent(publicGenerationEvent({ ...event, contentId }));
  };
  const disconnected = () => {
    if (backgroundHandoff) return;
    emit({ type: 'disconnected', contentId,
      message: '实时连接已断开，正在核实后台结果，请勿重复提交' });
  };
  directReferences(params,controller.signal).then(prepared=>{
    controller.signal.throwIfAborted();
    if (localStorage.getItem('token')!==token) throw Error('登录状态已变化，请重新提交');
    return prepared;
  }).catch(error=>{
    if (!controller.signal.aborted) emit({type:'error',message:error.message});
    throw error;
  }).then(prepared=>fetch('/api/image-gen/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Generation-Request-Id': generationRequestId() },
    body: JSON.stringify(prepared), signal: controller.signal,
  })).then(async response => {
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      emit({ type: 'error', message: err.error || `请求失败 (${response.status})` });
      return;
    }
    const reader = response.body?.getReader();
    if (!reader) { disconnected(); return; }
    const decoder = new TextDecoder();
    let buffer = '';
    const consume = (line: string) => {
      if (!line.startsWith('data:')) return;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') return;
      let event: ImageSSEEvent;
      try { event = JSON.parse(data); } catch { return; }
      emit(event);
    };
    try {
      while (true) {
        const { done, value } = await reader.read();
        buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        lines.forEach(consume);
        if (done) { consume(buffer); break; }
      }
      if (!terminal) disconnected();
    } finally { reader.releaseLock(); }
  }).catch(() => { if (!controller.signal.aborted) disconnected(); });
  return controller;
}
