import { mediaFetch } from './mediaTransport.js';
import { POKOO_BASE_URL, POKOO_CHANNEL_TYPE } from '../../shared/pokoo.js';
import { diagnosticJson, transportDiagnostic, upstreamDiagnostic } from './upstreamDiagnostic.js';

type ChannelLike = { type?: string; baseUrl: string; apiKey: string; timeout?: number };

export function isPokooChannel(c: { type?: string } | null | undefined): boolean {
  return c?.type === POKOO_CHANNEL_TYPE;
}

export function pokooBase(value?: string): string {
  const raw = (value || POKOO_BASE_URL).trim();
  const url = new URL(raw);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Pokoo 渠道地址须为有效的 HTTP/HTTPS 地址');
  }
  const cleanPath = url.pathname.replace(/\/+$/, '');
  if (!cleanPath || cleanPath === '/api-docs') {
    url.pathname = '/v1';
  } else if (/\/(?:openapi\/)?v1$/i.test(cleanPath)) {
    url.pathname = cleanPath;
  } else {
    url.pathname = cleanPath + '/v1';
  }
  url.search = '';
  url.hash = '';
  return url.href.replace(/\/+$/, '');
}

export class PokooError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly rejected = false,
    readonly uncertain = false,
  ) {
    super(message);
  }
}

function extractTaskId(raw: any): string {
  const candidate = raw?.id ?? raw?.task_id ?? raw?.data?.id;
  return typeof candidate === 'string' && /^[a-zA-Z0-9._-]{1,200}$/.test(candidate.trim())
    ? candidate.trim()
    : '';
}

function extractErrorMessage(raw: any): { code?: string; message?: string } {
  const err = raw?.error;
  if (typeof err === 'string' && err.trim()) return { message: err.trim() };
  if (err && typeof err === 'object') {
    const message = typeof err.message === 'string' ? err.message.trim() : undefined;
    const code = typeof err.code === 'string' || typeof err.code === 'number' ? String(err.code) : undefined;
    if (message || code) return { code, message };
  }
  const msg = typeof raw?.message === 'string' ? raw.message.trim() : typeof raw?.detail === 'string' ? raw.detail.trim() : undefined;
  const code = typeof raw?.code === 'string' || typeof raw?.code === 'number' ? String(raw.code) : undefined;
  return { code, message: msg };
}

function errorFrom(c: ChannelLike, stage: string, raw: any, status: number): PokooError {
  const { code, message } = extractErrorMessage(raw);
  const hasId = Boolean(extractTaskId(raw));
  // Per pokoo.wiki/api-docs: 400/401/402/404 are explicit rejections with automatic refund / no charge.
  // 5xx or missing JSON without ID stays uncertain so we never blindly retry or double-charge.
  const rejected = !hasId && [400, 401, 402, 403, 404, 422, 429].includes(status) && Boolean(message || code);
  const uncertain = !rejected && !hasId;
  const diag = upstreamDiagnostic(
    'Pokoo',
    stage,
    { error: { code, message: message || '上游未提供具体原因' }, request_id: raw?.request_id },
    c.apiKey,
    status,
  );
  return new PokooError(diag, status, rejected, uncertain);
}

async function request(c: ChannelLike, path: string, stage: string, payload?: object, timeoutMs?: number): Promise<Response> {
  const base = pokooBase(c.baseUrl);
  const url = `${base}/${path.replace(/^\/+/, '')}`;
  try {
    return await fetch(url, {
      method: payload ? 'POST' : 'GET',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${c.apiKey.trim()}`,
        Accept: 'application/json',
        ...(payload ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
      signal: AbortSignal.timeout(timeoutMs ?? c.timeout ?? 120_000),
    });
  } catch (error) {
    throw new PokooError(transportDiagnostic('Pokoo', stage, error, c.apiKey), 0, false, true);
  }
}

export interface PokooCatalogModel {
  id: string;
  name: string;
  category: 'video' | 'image';
}

export async function pokooCatalog(c: ChannelLike): Promise<PokooCatalogModel[]> {
  if (!c.apiKey?.trim()) throw new Error('请先为 Pokoo 渠道填写 API Key');
  const response = await request(c, 'models', '读取模型目录', undefined, 25_000);
  const raw = await diagnosticJson('Pokoo', '读取模型目录', response, c.apiKey);
  if (!response.ok || raw?.error) throw errorFrom(c, '读取模型目录', raw, response.status);
  const rows = Array.isArray(raw) ? raw : raw?.data ?? raw?.models;
  if (!Array.isArray(rows)) throw new Error('Pokoo 模型目录格式无效，原配置已保留');
  const out: PokooCatalogModel[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const id = typeof row === 'string' ? row.trim() : String(row?.id || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const cat = String(row?.category || row?.type || '').toLowerCase();
    const category: 'video' | 'image' = cat === 'image' || /img|seedream|banana|mj|muse/i.test(id) ? 'image' : 'video';
    out.push({ id, name: typeof row?.name === 'string' && row.name.trim() ? row.name.trim() : id, category });
  }
  return out;
}

export function buildPokooVideoPayload(input: {
  model: string;
  prompt: string;
  seconds: number;
  resolution?: string;
  ratio?: string;
  images?: string[];
  videos?: string[];
  audios?: string[];
}): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    model: input.model,
    prompt: input.prompt,
    duration: input.seconds,
  };
  if (input.resolution && input.resolution !== 'default') {
    payload.resolution = input.resolution.toUpperCase();
  }
  if (input.ratio) {
    payload.ratio = input.ratio;
  }
  if (input.images?.length) payload.images = input.images;
  if (input.videos?.length) payload.videos = input.videos;
  if (input.audios?.length) payload.audios = input.audios;
  return payload;
}

export function normalizePokooVideoTask(c: ChannelLike, raw: any, id: string) {
  const job = raw?.data && !Array.isArray(raw.data) ? raw.data : raw;
  const rawStatus = String(job?.status || '').toLowerCase();
  const base = pokooBase(c.baseUrl);
  const fallbackContentUrl = `${base}/videos/${encodeURIComponent(id)}/content?download=1`;

  if (['submitting', 'running', 'queued', 'processing', 'pending'].includes(rawStatus)) {
    const progress = typeof job?.progress === 'number' && Number.isFinite(job.progress) ? job.progress : undefined;
    return { status: 'processing' as const, progress, resultUrl: '', error: '' };
  }
  if (rawStatus === 'completed' || rawStatus === 'succeeded') {
    const resultUrl = String(
      job?.video_url
      || job?.download_url
      || job?.url
      || job?.content_url
      || job?.output?.url
      || raw?.data?.url
      || fallbackContentUrl,
    ).trim();
    return { status: 'completed' as const, progress: 100, resultUrl, error: '' };
  }
  if (rawStatus === 'failed' || rawStatus === 'error' || rawStatus === 'canceled') {
    const { code, message } = extractErrorMessage(job);
    const error = upstreamDiagnostic(
      'Pokoo',
      `任务 ${id} ${rawStatus}`,
      { error: { code, message: message || '上游未提供具体原因' } },
      c.apiKey,
    );
    return { status: 'failed' as const, progress: undefined, resultUrl: '', error };
  }
  throw new PokooError(
    upstreamDiagnostic('Pokoo', `查询任务 ${id}`, { message: `未知状态 ${rawStatus || 'empty'}` }, c.apiKey),
    200,
    false,
    true,
  );
}

export async function submitPokooVideo(c: ChannelLike, payload: Record<string, unknown>) {
  const response = await request(c, 'videos', '提交视频任务', payload);
  const raw = await diagnosticJson('Pokoo', '提交视频任务', response, c.apiKey);
  const id = extractTaskId(raw);
  if (id) return { id, raw };
  if (!response.ok || raw?.error) throw errorFrom(c, '提交视频任务', raw, response.status);
  throw new PokooError(
    upstreamDiagnostic('Pokoo', '提交视频任务未返回任务编号', raw, c.apiKey, response.status),
    response.status,
    false,
    true,
  );
}

export async function pollPokooVideo(c: ChannelLike, id: string) {
  const stage = `查询视频任务 ${id}`;
  const response = await request(c, `videos/${encodeURIComponent(id)}`, stage, undefined, 30_000);
  const raw = await diagnosticJson('Pokoo', stage, response, c.apiKey);
  if (!response.ok || (raw?.error && !extractTaskId(raw))) {
    throw errorFrom(c, stage, raw, response.status);
  }
  return normalizePokooVideoTask(c, raw, id);
}

export async function fetchPokooVideoContent(c: ChannelLike, id: string, resultUrl: string): Promise<Response> {
  const base = pokooBase(c.baseUrl);
  const baseOrigin = new URL(base).origin;
  const targetUrl = resultUrl && /^https?:\/\//i.test(resultUrl)
    ? resultUrl
    : `${base}/videos/${encodeURIComponent(id)}/content?download=1`;
  const sameOrigin = new URL(targetUrl).origin === baseOrigin;
  const response = await mediaFetch(targetUrl, {
    method: 'GET',
    headers: sameOrigin ? { Authorization: `Bearer ${c.apiKey.trim()}` } : undefined,
    signal: AbortSignal.timeout(300_000),
  });
  if (!response.ok) {
    throw new PokooError(`Pokoo 下载成片失败 (HTTP ${response.status})`, response.status);
  }
  return response;
}

export function buildPokooImagePayload(input: {
  model: string;
  prompt: string;
  ratio?: string;
  resolution?: string;
  images?: string[];
}): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    model: input.model,
    prompt: input.prompt,
  };
  if (input.ratio) payload.ratio = input.ratio;
  if (input.resolution && input.resolution !== 'default') payload.resolution = input.resolution;
  if (input.images?.length) payload.images = input.images;
  return payload;
}

export async function generatePokooImage(c: ChannelLike, payload: Record<string, unknown>) {
  const response = await request(c, 'images/generations', '生成图片', payload, Math.max(c.timeout || 120_000, 120_000));
  const raw = await diagnosticJson('Pokoo', '生成图片', response, c.apiKey);
  if (!response.ok || raw?.error) throw errorFrom(c, '生成图片', raw, response.status);
  const imageUrl = String(raw?.data?.[0]?.url || raw?.url || raw?.image_url || '').trim();
  const id = extractTaskId(raw);
  if (!imageUrl) {
    throw new PokooError(
      upstreamDiagnostic('Pokoo', '生成图片未返回图片地址', raw, c.apiKey, response.status),
      response.status,
      false,
      true,
    );
  }
  return { imageUrl, taskId: id || undefined, raw };
}
