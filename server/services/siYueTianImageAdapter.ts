import { isSiYueTianChannel } from './siYueTianChannelService.js';

import { SI_YUE_TIAN_IMAGE_MODELS } from '../../shared/siYueTianImageModels.js';
export { SI_YUE_TIAN_IMAGE_MODELS };

export type SiYueTianImageModel = typeof SI_YUE_TIAN_IMAGE_MODELS[number];

export const SI_YUE_TIAN_UPSTREAM_IMAGE_MODELS = [
  'gpt-image-2',
  'gpt-image-2.5-flare',
  'gpt-image-2.5-sunburst',
  'nano-banana-2',
  'nano-banana-2.1',
  'nano-banana-2-lite',
  'nano-banana-pro',
] as const;

export type SiYueTianUpstreamImageModel = typeof SI_YUE_TIAN_UPSTREAM_IMAGE_MODELS[number];

export const SI_YUE_TIAN_IMAGE_TO_IMAGE_MODELS = new Set<SiYueTianImageModel>([
  'gpt-image-2-siyuetian',
  'gpt-image-2.5-sunburst',
  'nano-banana-2',
  'nano-banana-pro',
]);

export const SI_YUE_TIAN_IMAGE_PRICE = 0.05;
export const SI_YUE_TIAN_IMAGE_CONTENT_BASE_URL = 'https://llm.domie.studio';

const IMAGE_MODEL_SET = new Set<string>(SI_YUE_TIAN_IMAGE_MODELS);
const UPSTREAM_IMAGE_MODEL_SET = new Set<string>(SI_YUE_TIAN_UPSTREAM_IMAGE_MODELS);
const RETRYABLE_FAILURE = /未返回图片地址|temporar(?:ily|y) unavailable|system cpu overloaded|cpu overloaded|system overloaded|system busy|server busy|service unavailable|too many requests|rate[ -]?limit|HTTP\s*(?:429|502|503|504)/i;

export function isRetryableSiYueTianImageFailure(error: unknown): boolean {
  return RETRYABLE_FAILURE.test(String((error as any)?.message || error || ''));
}

export function isSiYueTianImageModel(model: unknown): model is SiYueTianImageModel {
  return typeof model === 'string' && IMAGE_MODEL_SET.has(model);
}

export function isSiYueTianUpstreamImageModel(model: unknown): model is SiYueTianUpstreamImageModel {
  return typeof model === 'string' && UPSTREAM_IMAGE_MODEL_SET.has(model);
}

export function siYueTianUpstreamImageModel(model: SiYueTianImageModel | SiYueTianUpstreamImageModel): SiYueTianUpstreamImageModel {
  return model === 'gpt-image-2-siyuetian' ? 'gpt-image-2' : model;
}

export function isSiYueTianImageChannel(
  channel: { baseUrl?: string | null } | null | undefined,
  model?: unknown,
): boolean {
  return isSiYueTianChannel(channel)
    && (model === undefined || isSiYueTianImageModel(model) || model === 'gpt-image-2');
}

export function siYueTianAspectRatioFromSize(size: unknown, fallback = '1:1'): string {
  if (typeof size !== 'string') return fallback;
  const normalized = size.trim().toLowerCase();
  const known: Record<string, string> = {
    '1024x1024': '1:1',
    '1280x720': '16:9',
    '720x1280': '9:16',
    '1024x768': '4:3',
    '768x1024': '3:4',
    '1080x720': '3:2',
    '720x1080': '2:3',
    '1680x720': '21:9',
  };
  return known[normalized] || fallback;
}

export function normalizeSiYueTianResolution(value: unknown): '1K' | '2K' | '4K' {
  const normalized = String(value || '2K').trim().toUpperCase();
  return normalized === '1K' || normalized === '4K' ? normalized : '2K';
}

type FetchLike = typeof fetch;

export type SiYueTianImageInput = {
  baseUrl: string;
  apiKey: string;
  model: SiYueTianImageModel | SiYueTianUpstreamImageModel;
  prompt: string;
  aspectRatio?: string;
  resolution?: unknown;
  referenceImages?: string[];
  quality?: string;
  watermark?: boolean;
  callbackUrl?: string;
  signal?: AbortSignal;
  pollIntervalMs?: number;
  timeoutMs?: number;
  maxAttempts?: number;
  retryBaseDelayMs?: number;
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  onSubmitted?: (taskId: string) => void;
  onWebReceipt?: (receipt: { taskId: string; pollPath?: string; rejected: boolean }) => void;
  onProgress?: (progress: number, status: string) => void;
  onRetry?: (attempt: number, maxAttempts: number, delayMs: number, message: string) => void;
};

export type SiYueTianImageResult = {
  imageUrl: string;
  reportedImageUrl: string;
  taskId: string;
  raw: any;
};

/**
 * The image task API and the binary content API use different hosts. The
 * /outputs URL reported by the task API is masked in production and resolves
 * to the gateway HTML shell, while this authenticated endpoint returns the
 * actual image bytes.
 */
export function siYueTianImageContentUrl(
  taskId: string,
  contentBaseUrl = SI_YUE_TIAN_IMAGE_CONTENT_BASE_URL,
): string {
  return `${contentBaseUrl.replace(/\/+$/, '')}/v1/videos/${encodeURIComponent(taskId)}/content`;
}

function abortError(message: string): Error {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

function upstreamError(body: any, fallback: string, secret: string, response?: Response): Error {
  return new Error(upstreamDiagnostic('四月天', fallback, body, secret, response?.status, response?.headers.get('x-request-id') || undefined));
}

async function readJson(response: Response, secret: string): Promise<any> {
  return diagnosticJson('四月天', '图片响应', response, secret);
}

async function runOnce(input: SiYueTianImageInput): Promise<SiYueTianImageResult> {
  const fetchImpl = input.fetchImpl || fetch;
  const sleep = input.sleep || ((ms: number) => new Promise(resolve => setTimeout(resolve, ms)));
  const baseUrl = input.baseUrl.replace(/\/+$/, '');
  const referenceImages = (input.referenceImages || []).filter(Boolean);
  const upstreamModel = siYueTianUpstreamImageModel(input.model);
  const supportsImageToImage = upstreamModel === 'gpt-image-2'
    || upstreamModel === 'gpt-image-2.5-sunburst'
    || upstreamModel === 'nano-banana-2'
    || upstreamModel === 'nano-banana-pro';
  if (referenceImages.length > 0 && !supportsImageToImage) {
    throw new Error(`${input.model} 不支持参考图，请改用支持图生图的模型`);
  }

  const payload: Record<string, any> = {
    model: upstreamModel,
    prompt: input.prompt,
    aspect_ratio: input.aspectRatio || '1:1',
    resolution: normalizeSiYueTianResolution(input.resolution),
  };
  if (referenceImages.length > 0) payload.reference_images = referenceImages;
  if (input.quality) payload.quality = input.quality;
  if (typeof input.watermark === 'boolean') payload.watermark = input.watermark;
  if (input.callbackUrl) payload.callback_url = input.callbackUrl;

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${input.apiKey}`,
  };
  const submitted = await fetchImpl(`${baseUrl}/v1/images/generations`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: input.signal,
  });
  const submitBody = await readJson(submitted, input.apiKey);
  if (input.onWebReceipt) {
    const taskId = String(submitBody?.task_id || submitBody?.taskId || submitBody?.id || '');
    const failed = submitted.ok && String(submitBody?.status || '').toLowerCase() === 'failed';
    const rejected = failed || (!taskId && Boolean(submitBody?.error?.message) &&
      [400, 401, 403, 404, 422, 429].includes(submitted.status));
    input.onWebReceipt({ taskId, pollPath: submitBody?.task_url, rejected });
    if (failed) throw upstreamError(submitBody, '四月天图片任务失败', input.apiKey, submitted);
  }
  if (!submitted.ok || submitBody?.error) {
    throw upstreamError(submitBody, `四月天图片任务提交失败 (HTTP ${submitted.status})`, input.apiKey, submitted);
  }

  const taskId = String(submitBody.task_id || submitBody.taskId || submitBody.id || '');
  const taskPath = String(submitBody.task_url || (taskId ? `/v1/images/generations/${encodeURIComponent(taskId)}` : ''));
  if (!taskId || !taskPath) throw upstreamError(submitBody, '四月天图片接口未返回任务 ID', input.apiKey, submitted);
  input.onSubmitted?.(taskId);

  const taskUrl = new URL(taskPath, `${baseUrl}/`).toString();
  if (input.onWebReceipt && new URL(taskUrl).origin !== new URL(baseUrl).origin) throw new Error('图片查询地址不属于原渠道');
  const pollIntervalMs = Math.max(1, input.pollIntervalMs ?? 12_000);
  const timeoutMs = Math.max(pollIntervalMs, input.timeoutMs ?? 900_000);
  const deadline = Date.now() + timeoutMs;

  while (Date.now() <= deadline) {
    if (input.signal?.aborted) throw abortError('图片生成已取消');
    const response = await fetchImpl(taskUrl, { headers: { Authorization: `Bearer ${input.apiKey}` }, signal: input.signal });
    const task = await readJson(response, input.apiKey);
    if (!response.ok || task?.error && !task?.status) {
      const error = upstreamError(task, `四月天图片任务查询失败 (HTTP ${response.status})`, input.apiKey, response);
      if (isRetryableSiYueTianImageFailure(error)) {
        input.onRetry?.(0, 0, pollIntervalMs, error.message);
        await sleep(pollIntervalMs);
        continue;
      }
      throw error;
    }

    const receiptId = task?.task_id ?? task?.taskId ?? task?.id;
    if (input.onWebReceipt && receiptId != null && String(receiptId) !== taskId) throw new Error('图片查询回执与原任务不一致');
    const status = String(task.status || '').toLowerCase();
    const progress = Math.max(0, Math.min(100, Number.parseInt(String(task.progress || '0'), 10) || 0));
    input.onProgress?.(progress, status);
    if (status === 'succeeded') {
      const reportedImageUrl = String(task?.result?.image_url || task?.result?.url || '');
      return {
        imageUrl: siYueTianImageContentUrl(taskId),
        reportedImageUrl,
        taskId,
        raw: task,
      };
    }
    if (status === 'failed') throw upstreamError(task, '四月天 图片生成失败 task_id=' + taskId, input.apiKey, response);
    await sleep(pollIntervalMs);
  }
  throw abortError(`四月天图片生成超时（${Math.ceil(timeoutMs / 1000)} 秒）`);
}

export async function generateSiYueTianImage(input: SiYueTianImageInput): Promise<SiYueTianImageResult> {
  const attempts = Math.max(1, Math.min(4, input.maxAttempts ?? 3));
  const sleep = input.sleep || ((ms: number) => new Promise(resolve => setTimeout(resolve, ms)));
  const retryBaseDelayMs = Math.max(1, input.retryBaseDelayMs ?? 10_000);
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await runOnce(input);
    } catch (error: any) {
      lastError = error;
      if (error?.name === 'AbortError' || attempt >= attempts || !isRetryableSiYueTianImageFailure(error)) throw error;
      const delayMs = Math.min(60_000, retryBaseDelayMs * Math.pow(3, attempt - 1));
      input.onRetry?.(attempt + 1, attempts, delayMs, String(error?.message || '上游暂时繁忙'));
      await sleep(delayMs);
    }
  }
  throw lastError;
}
import { upstreamDiagnostic, responseDiagnostic, transportDiagnostic, diagnosticJson } from './upstreamDiagnostic.js';
