import { mediaFetch } from './mediaTransport.js';
import { randomUUID } from 'node:crypto';
import {
  inferMaxforaiKind,
  MAXFORAI_BASE_URL,
  MAXFORAI_CHANNEL_TYPE,
  type MaxforaiModelKind,
} from '../../shared/maxforai.js';
import { diagnosticJson, transportDiagnostic, upstreamDiagnostic } from './upstreamDiagnostic.js';

type ChannelLike = { type?: string; baseUrl: string; apiKey: string; timeout?: number };

export function isMaxforaiChannel(c: { type?: string } | null | undefined): boolean {
  return c?.type === MAXFORAI_CHANNEL_TYPE;
}

/** Normalize MaxForAI base URL to origin (endpoints already include /v1). */
export function maxforaiBase(value?: string): string {
  const raw = (value || MAXFORAI_BASE_URL).trim();
  const url = new URL(raw);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('MaxForAI 渠道地址须为有效的 HTTP/HTTPS 地址');
  }
  const cleanPath = url.pathname
    .replace(/\/+$/, '')
    .replace(/\/developer$/i, '')
    .replace(/\/v1$/i, '');
  url.pathname = cleanPath || '';
  url.search = '';
  url.hash = '';
  return url.href.replace(/\/+$/, '');
}

export class MaxforaiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly rejected = false,
    readonly uncertain = false,
    readonly retryAfterMs = 0,
  ) {
    super(message);
  }
}

function extractTaskId(raw: any): string {
  const candidate = raw?.id ?? raw?.task_id ?? raw?.data?.task_id ?? raw?.data?.id;
  return typeof candidate === 'string' && /^[a-zA-Z0-9._:-]{1,200}$/.test(candidate.trim())
    ? candidate.trim()
    : '';
}

function extractErrorDetail(raw: any): { code?: string; message?: string; type?: string } {
  const err = raw?.error;
  if (typeof err === 'string' && err.trim()) return { message: err.trim() };
  if (err && typeof err === 'object') {
    const message = typeof err.message === 'string' ? err.message.trim() : undefined;
    const code = err.code !== null && err.code !== undefined ? String(err.code) : undefined;
    const type = typeof err.type === 'string' ? err.type.trim() : undefined;
    if (message || code) return { code, message, type };
  }
  const message = typeof raw?.message === 'string' ? raw.message.trim() : undefined;
  const code = raw?.code !== null && raw?.code !== undefined ? String(raw.code) : undefined;
  return { code, message };
}

function parseRetryAfterMs(headers?: Headers): number {
  const raw = headers?.get('retry-after')?.trim() || '';
  if (!raw) return 0;
  if (/^\d+$/.test(raw)) return Math.min(Number(raw) * 1000, 60_000);
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(0, Math.min(date - Date.now(), 60_000)) : 0;
}

function errorFrom(c: ChannelLike, stage: string, raw: any, status: number, headers?: Headers): MaxforaiError {
  const { code, message } = extractErrorDetail(raw);
  const hasId = Boolean(extractTaskId(raw));
  // Explicit rejections: 400/401/402/403/404/422/429 without task ID, or explicit reference_check_unavailable 503 pre-check failure.
  const explicitPrecheck = status === 503 && code === 'reference_check_unavailable';
  const rejected = !hasId && (([400, 401, 402, 403, 404, 422, 429].includes(status) && Boolean(message || code)) || explicitPrecheck);
  const uncertain = !rejected && !hasId;
  const diag = upstreamDiagnostic(
    'MaxForAI',
    stage,
    { error: { code, message: message || '上游未提供具体原因' }, request_id: raw?.request_id },
    c.apiKey,
    status,
  );
  return new MaxforaiError(diag, status, rejected, uncertain, parseRetryAfterMs(headers));
}

async function request(
  c: ChannelLike,
  path: string,
  stage: string,
  options: { payload?: object; idempotencyKey?: string; timeoutMs?: number } = {},
): Promise<Response> {
  const base = maxforaiBase(c.baseUrl);
  const url = `${base}/${path.replace(/^\/+/, '')}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${c.apiKey.trim()}`,
    Accept: 'application/json',
  };
  if (options.payload) headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
  try {
    return await fetch(url, {
      method: options.payload ? 'POST' : 'GET',
      redirect: 'error',
      headers,
      ...(options.payload ? { body: JSON.stringify(options.payload) } : {}),
      signal: AbortSignal.timeout(options.timeoutMs ?? c.timeout ?? 120_000),
    });
  } catch (error) {
    throw new MaxforaiError(transportDiagnostic('MaxForAI', stage, error, c.apiKey), 0, false, true);
  }
}

export interface MaxforaiCatalogModel {
  id: string;
  name: string;
  category: MaxforaiModelKind;
}

export async function maxforaiCatalog(c: ChannelLike): Promise<MaxforaiCatalogModel[]> {
  if (!c.apiKey?.trim()) throw new Error('请先为 MaxForAI 渠道填写 API Key');
  const response = await request(c, 'v1/models', '读取模型目录', { timeoutMs: 25_000 });
  const raw = await diagnosticJson('MaxForAI', '读取模型目录', response, c.apiKey);
  if (!response.ok || raw?.error) throw errorFrom(c, '读取模型目录', raw, response.status, response.headers);
  const rows = Array.isArray(raw) ? raw : raw?.data ?? raw?.models;
  if (!Array.isArray(rows)) throw new Error('MaxForAI 模型目录格式无效，原配置已保留');
  const out: MaxforaiCatalogModel[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const id = typeof row === 'string' ? row.trim() : String(row?.id || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const category = inferMaxforaiKind(id, row?.category || row?.type);
    out.push({ id, name: typeof row?.name === 'string' && row.name.trim() ? row.name.trim() : id, category });
  }
  return out;
}

export async function maxforaiBalance(c: ChannelLike): Promise<{ balance: number; currency: string } | null> {
  try {
    const response = await request(c, 'v1/balance', '查询余额', { timeoutMs: 10_000 });
    if (!response.ok) return null;
    const raw = await response.json();
    const balance = Number(raw?.balance);
    if (!Number.isFinite(balance)) return null;
    return { balance, currency: String(raw?.currency || 'CNY') };
  } catch {
    return null;
  }
}

export function buildMaxforaiVideoPayload(input: {
  model: string;
  prompt: string;
  seconds: number;
  resolution?: string;
  ratio?: string;
  images?: string[];
  videos?: string[];
  audios?: string[];
  firstFrame?: string;
  lastFrame?: string;
}): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    model: input.model,
    prompt: input.prompt,
    duration: input.seconds,
  };
  if (input.resolution && input.resolution !== 'default') {
    payload.resolution = input.resolution;
  }
  if (input.ratio) {
    payload.aspect_ratio = input.ratio;
  }
  if (input.images?.length) payload.images = input.images;
  if (input.videos?.length) payload.videos = input.videos;
  if (input.audios?.length) payload.audios = input.audios;
  if (input.firstFrame) payload.first_frame = input.firstFrame;
  if (input.lastFrame) payload.last_frame = input.lastFrame;
  return payload;
}

export function normalizeMaxforaiVideoTask(c: ChannelLike, raw: any, id: string) {
  const job = raw?.data && !Array.isArray(raw.data) ? raw.data : raw;
  const rawStatus = String(job?.status || '').toLowerCase();
  const deliveryStatus = String(job?.delivery_status || '').toLowerCase();
  const base = maxforaiBase(c.baseUrl);

  if (['queued', 'in_progress', 'processing', 'pending', 'submitting', 'running'].includes(rawStatus)) {
    const rawProg = job?.progress;
    const progress = typeof rawProg === 'number' && Number.isFinite(rawProg)
      ? rawProg
      : typeof rawProg === 'string' && /^\d+%?$/.test(rawProg.trim())
        ? Number(rawProg.replace('%', ''))
        : undefined;
    return { status: 'processing' as const, progress, resultUrl: '', error: '' };
  }

  if (rawStatus === 'completed' || rawStatus === 'success' || rawStatus === 'succeeded') {
    const explicitUrl = String(
      job?.r2_url
      || job?.official_url
      || job?.url
      || job?.video_url
      || job?.result_url
      || job?.metadata?.url
      || '',
    ).trim();
    // Per MaxForAI docs: wait for delivery_status === 'ready' when delivery is still preparing and no URL is ready yet
    if (deliveryStatus && deliveryStatus !== 'ready' && !explicitUrl) {
      return { status: 'processing' as const, progress: 99, resultUrl: '', error: '' };
    }
    const resultUrl = explicitUrl || `${base}/v1/videos/${encodeURIComponent(id)}/content`;
    return { status: 'completed' as const, progress: 100, resultUrl, error: '' };
  }

  if (rawStatus === 'failed' || rawStatus === 'failure' || rawStatus === 'error' || rawStatus === 'canceled') {
    const { code, message } = extractErrorDetail(job);
    const error = upstreamDiagnostic(
      'MaxForAI',
      `任务 ${id} ${rawStatus}`,
      { error: { code, message: message || '上游未提供具体原因' } },
      c.apiKey,
    );
    return { status: 'failed' as const, progress: undefined, resultUrl: '', error };
  }

  throw new MaxforaiError(
    upstreamDiagnostic('MaxForAI', `查询任务 ${id}`, { message: `未知状态 ${rawStatus || 'empty'}` }, c.apiKey),
    200,
    false,
    true,
  );
}

export async function submitMaxforaiVideo(c: ChannelLike, payload: Record<string, unknown>, idempotencyKey?: string) {
  const key = idempotencyKey || `mf-${randomUUID()}`;
  const response = await request(c, 'v1/videos', '提交视频任务', { payload, idempotencyKey: key });
  const raw = await diagnosticJson('MaxForAI', '提交视频任务', response, c.apiKey);
  const id = extractTaskId(raw);
  if (id) return { id, idempotencyKey: key, raw };
  if (!response.ok || raw?.error) throw errorFrom(c, '提交视频任务', raw, response.status, response.headers);
  throw new MaxforaiError(
    upstreamDiagnostic('MaxForAI', '提交视频任务未返回任务编号', raw, c.apiKey, response.status),
    response.status,
    false,
    true,
  );
}

export async function pollMaxforaiVideo(c: ChannelLike, id: string) {
  const stage = `查询视频任务 ${id}`;
  const response = await request(c, `v1/videos/${encodeURIComponent(id)}`, stage, { timeoutMs: 30_000 });
  const raw = await diagnosticJson('MaxForAI', stage, response, c.apiKey);
  if (!response.ok || (raw?.error && !extractTaskId(raw))) {
    throw errorFrom(c, stage, raw, response.status, response.headers);
  }
  return normalizeMaxforaiVideoTask(c, raw, id);
}

export async function fetchMaxforaiVideoContent(c: ChannelLike, id: string, resultUrl: string): Promise<Response> {
  const base = maxforaiBase(c.baseUrl);
  const baseOrigin = new URL(base).origin;
  const targetUrl = resultUrl && /^https?:\/\//i.test(resultUrl)
    ? resultUrl
    : `${base}/v1/videos/${encodeURIComponent(id)}/content`;
  const sameOrigin = new URL(targetUrl).origin === baseOrigin;
  const response = await mediaFetch(targetUrl, {
    method: 'GET',
    headers: sameOrigin ? { Authorization: `Bearer ${c.apiKey.trim()}` } : undefined,
    signal: AbortSignal.timeout(300_000),
  });
  if (!response.ok) {
    throw new MaxforaiError(`MaxForAI 下载成片失败 (HTTP ${response.status})`, response.status);
  }
  return response;
}

export function buildMaxforaiImagePayload(input: {
  model: string;
  prompt: string;
  ratio?: string;
  resolution?: string;
  images?: string[];
}): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    model: input.model,
    prompt: input.prompt,
    n: 1,
    response_format: 'url',
  };
  if (input.ratio) payload.aspect_ratio = input.ratio;
  if (input.resolution && input.resolution !== 'default') payload.resolution = input.resolution;
  if (input.images?.length) payload.images = input.images;
  return payload;
}

export async function generateMaxforaiImage(
  c: ChannelLike,
  payload: Record<string, unknown>,
  idempotencyKey?: string,
) {
  const key = idempotencyKey || `mf-img-${randomUUID()}`;
  const response = await request(c, 'v1/images/generations', '生成图片', {
    payload,
    idempotencyKey: key,
    timeoutMs: Math.max(c.timeout || 120_000, 120_000),
  });

  if (response.status === 202) {
    // Poll GET /v1/images/generations/{idempotency_key} until 200
    const deadline = Date.now() + 180_000;
    let delayMs = parseRetryAfterMs(response.headers) || 3000;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, delayMs));
      const pollRes = await request(c, `v1/images/generations/${encodeURIComponent(key)}`, '查询图片任务', { timeoutMs: 30_000 });
      if (pollRes.status === 202) {
        delayMs = parseRetryAfterMs(pollRes.headers) || 3000;
        continue;
      }
      const pollRaw = await diagnosticJson('MaxForAI', '查询图片任务', pollRes, c.apiKey);
      if (!pollRes.ok || pollRaw?.error) throw errorFrom(c, '查询图片任务', pollRaw, pollRes.status, pollRes.headers);
      const url = String(pollRaw?.data?.[0]?.url || pollRaw?.url || '').trim();
      if (url) return { imageUrl: url, taskId: extractTaskId(pollRaw) || key, raw: pollRaw };
      throw new MaxforaiError('MaxForAI 图片任务已完成但未返回图片地址', 200, false, true);
    }
    throw new MaxforaiError(`MaxForAI 图片任务查询超时（幂等键 ${key}），请核对原任务`, 408, false, true);
  }

  const raw = await diagnosticJson('MaxForAI', '生成图片', response, c.apiKey);
  if (!response.ok || raw?.error) throw errorFrom(c, '生成图片', raw, response.status, response.headers);
  const imageUrl = String(raw?.data?.[0]?.url || raw?.url || '').trim();
  if (!imageUrl) {
    throw new MaxforaiError(
      upstreamDiagnostic('MaxForAI', '生成图片未返回图片地址', raw, c.apiKey, response.status),
      response.status,
      false,
      true,
    );
  }
  return { imageUrl, taskId: extractTaskId(raw) || key, raw };
}
