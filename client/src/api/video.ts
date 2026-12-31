import { directReferences } from './directMedia';
import { generationRequestId, notifyUndo } from './generationUndo';
import { publicGenerationEvent } from '../../../shared/generationMessages';
import { requestModelList, isGenerationModel } from './modelListRequest';
import type { ModelInputLimits } from '../../../shared/modelRouting';
import type { VideoModelStatus } from '../../../shared/videoModelStatus';

export interface VideoModel {
  strictReferences?: boolean;
  validationRules?: import('../../../shared/zhiyingVideo').ZhiyingValidationRules;
  promptMax?: number;
  routingLimits?: ModelInputLimits;
  id: string;
  name: string;
  description: string;
  maxSeconds?: number;
  available: boolean;
  allowedSeconds?: number[] | null;
  requireRef?: boolean;
  series?: string;
  billingType?: 'per_call' | 'per_second' | 'per_token' | 'per_character' | null;
  rates?: {
    '480p'?: number;
    '720p'?: number;
    '1080p'?: number;
    '2k'?: number;
  };
  successRate?: number;
  successRateEstimated?: boolean;
  totalCalls?: number;
  modelStatus?: VideoModelStatus;
}

export interface VideoGenerateParams {
  editorPrompt?: import('../../../shared/editorPrompt').PromptDraft;
  expectedCost?: number;
  prompt: string;
  model?: string;
  aspect_ratio?: string;
  video_length?: number;
  resolution?: string;
  reference_images?: string[];  // base64 dataURL 数组
  reference_video?: string;     // 旧兼容字段
  reference_videos?: string[];  // 多视频数组
  audio_url?: string;           // 旧兼容字段
  audio_urls?: string[];        // 多音频数组
  first_frame?: string;         // base64 首帧图片
  last_frame?: string;          // base64 尾帧图片
  face?: boolean;               // 旧版兼容字段；HM 渠道固定由上游处理
  face_processing?: boolean;    // 旧版兼容字段；本站 HM 人脸处理已全局禁用
  local_face_processed?: boolean; // 参考图是否已在浏览器完成眼嘴拆分
  compliance_enabled?: boolean; // 是否开启合规素材/过人脸
  compliance_mode?: string;    // 合规素材风格 (colored-pencil | watercolor | fishnet | grid)
}

export interface VideoSSEEvent {
  progressKnown?: boolean;
  type: 'status' | 'queue' | 'progress' | 'content' | 'complete' | 'error' | 'content_id' | 'close';
  progress?: number;
  content?: string;
  videoUrl?: string;
  message?: string;
  contentId?: number;
  position?: number;
  running?: number;
  concurrencyLimit?: number;
  queued?: number;
  canCancel?: boolean;
}

const MODEL_CACHE_TTL_MS = 30_000;
const PERSISTED_MODEL_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const PERSISTED_MODEL_CACHE_KEY = 'video-models-cache-v1';
let videoModelCache: { token: string; expiresAt: number; data: VideoModel[] } | null = null;
let videoModelRequest: { token: string; promise: Promise<VideoModel[]> } | null = null;

export function invalidateVideoModelCache() {
  videoModelCache = null;
  videoModelRequest = null;
  try { localStorage.removeItem(PERSISTED_MODEL_CACHE_KEY); } catch { /* storage unavailable */ }
}

/** Return the last successful public model list immediately while prices refresh in the background. */
export function getCachedVideoModels(): VideoModel[] {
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

function persistVideoModels(data: VideoModel[], identity: string) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(PERSISTED_MODEL_CACHE_KEY, JSON.stringify({ savedAt: Date.now(), identity, data }));
  } catch { /* storage may be disabled or full */ }
}

/** 获取可用的视频模型列表；短时缓存并合并并发请求，避免页面切换/聚焦时重复下载。 */
export async function fetchVideoModels(force = false): Promise<VideoModel[]> {
  const token = localStorage.getItem('token');
  const cacheKey = token || '';
  const now = Date.now();
  if (!force && videoModelCache?.token === cacheKey && videoModelCache.expiresAt > now) {
    return videoModelCache.data;
  }
  if (videoModelRequest?.token === cacheKey) return videoModelRequest.promise;

  const promise = requestModelList<VideoModel>('/api/video/models', token, isGenerationModel)
    .then((data) => {
      // A response begun before an admin rename must not repopulate either cache.
      if (videoModelRequest?.promise !== promise) return data;
      videoModelCache = { token: cacheKey, expiresAt: Date.now() + MODEL_CACHE_TTL_MS, data };
      if ((localStorage.getItem('token') || '') === cacheKey) persistVideoModels(data, cacheKey);
      return data;
    })
    .finally(() => {
      if (videoModelRequest?.promise === promise) videoModelRequest = null;
    });
  videoModelRequest = { token: cacheKey, promise };
  return promise;
}

/** 发起视频生成（SSE 流式）；AbortController 只断开进度连接，取消任务须经服务器确认。 */
export function generateVideo(
  params: VideoGenerateParams,
  onEvent: (event: VideoSSEEvent) => void,
): AbortController {
  const emit = (event: VideoSSEEvent) => { notifyUndo(event); onEvent(publicGenerationEvent(event)); };
  const controller = new AbortController();
  const token = localStorage.getItem('token');

  let submitting=false;
  directReferences(params,controller.signal).then(prepared=>{
    if (localStorage.getItem('token')!==token) throw Error('登录状态已变化，请重新提交');
    submitting=true;
    return prepared;
  }).catch(error=>{
    if (!controller.signal.aborted) emit({type:'error',message:error.message});
    throw error;
  }).then(prepared=>fetch('/api/video/generate', {
    method: 'POST',
    headers: {
      'X-Generation-Request-Id': generationRequestId(),
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(prepared),
    signal: controller.signal,
  }))
    .then(async (response) => {
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        emit({ type: 'error', message: err.error || `请求失败 (${response.status})` });
        return;
      }

      const reader = response.body?.getReader();
      if (!reader) {
        emit({ type: 'error', message: '无响应流' });
        return;
      }

      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          emit({ type: 'close' });
          break;
        }

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('data: ') && line !== 'data: [DONE]') {
            try {
              const event: VideoSSEEvent = JSON.parse(line.slice(6));
              emit(event);
            } catch { /* skip */ }
          }
        }
      }
    })
    .catch((err) => {
      if (submitting && err.name !== 'AbortError') {
        // 网络闪断或连接中断时，触发 close 事件提升为后台轮询，防止硬报错误导用户
        emit({ type: 'close' });
      }
    });


  return controller;
}

export interface VideoQuote { model: string; resolution: string; seconds: number; referenceVideoBilling?: boolean; referenceVideoSeconds?: number; billableSeconds?: number; cost: number; rate: number; billingType: 'per_call' | 'per_second' }
export async function fetchVideoQuote(model: string, resolution: string, seconds: number, signal?: AbortSignal, referenceVideoSeconds = 0, referenceVideos?: string[]): Promise<VideoQuote> {
  const token = localStorage.getItem('token');
  const response = await fetch('/api/video/quote', { method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify({ model, resolution, video_length: seconds, reference_video_seconds: referenceVideoSeconds, ...(referenceVideos?.length?{reference_videos:referenceVideos}:{}) }) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '费用预估失败');
  if (!Number.isFinite(result.cost) || result.cost < 0) throw new Error('费用预估无效');
  return result;
}
