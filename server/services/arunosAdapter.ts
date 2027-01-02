import {
  ARUNOS_BASE_URL,
  ARUNOS_CHANNEL_TYPE,
  arunosAllowedReasoningEfforts,
  arunosDisplayName,
  arunosMaxOutputTokens,
  isArunosGpt63AstraModel,
} from '../../shared/arunos.js';
import { diagnosticJson, transportDiagnostic, upstreamDiagnostic } from './upstreamDiagnostic.js';

type ChannelLike = { type?: string; baseUrl: string; apiKey: string; timeout?: number };

export function isArunosChannel(channel: { type?: string } | null | undefined): boolean {
  return channel?.type === ARUNOS_CHANNEL_TYPE;
}

export function arunosApiKey(value: string | null | undefined): string {
  return String(value || '').trim().replace(/^Bearer\s+/i, '').trim();
}

/** Normalize Arunos base URL to origin (API paths append /v1/...). */
export function arunosBase(value?: string): string {
  const raw = (value || ARUNOS_BASE_URL).trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Arunos 渠道地址须为有效的 HTTP/HTTPS 地址');
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Arunos 渠道地址须为有效的 HTTP/HTTPS 地址，且不能包含账号密码');
  }
  const cleanPath = url.pathname
    .replace(/\/+$/, '')
    .replace(/\/docs(?:\/[^/]+|\.html)?$/i, '')
    .replace(/\/v1\/chat\/completions$/i, '')
    .replace(/\/v1\/responses$/i, '')
    .replace(/\/v1\/messages$/i, '')
    .replace(/\/v1$/i, '');
  url.pathname = cleanPath || '';
  url.search = '';
  url.hash = '';
  return url.href.replace(/\/+$/, '');
}

export function arunosChatUrl(baseUrl?: string): string {
  return `${arunosBase(baseUrl)}/v1/chat/completions`;
}

export class ArunosError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly rejected = false,
    readonly uncertain = false,
    readonly code?: string,
    readonly type?: string,
  ) {
    super(message);
  }
}

export interface ArunosChatErrorClassification {
  rejected: boolean;
  diagnostic: string;
  requestId?: string;
  errorPayload: {
    message: string;
    type: string;
    code?: string | null;
  };
}

/**
 * Validate Arunos Chat Completions parameters locally before deducting balance
 * or sending a request upstream.
 * Protocol reference: https://a.arunos.com/#/docs, /docs/astra, /docs/gpt.
 */
export function arunosChatParameterError(body: Record<string, any>, upstreamModel: string): string | undefined {
  if (!Array.isArray(body.messages) || !body.messages.length) {
    return 'Arunos messages 必须为非空消息数组';
  }
  if (body.stream !== undefined && typeof body.stream !== 'boolean') {
    return 'Arunos stream 必须为布尔值';
  }
  if (body.max_tokens !== undefined && body.max_completion_tokens !== undefined) {
    return 'Arunos max_tokens 与 max_completion_tokens 不能同时传入';
  }
  const rawLimit = body.max_completion_tokens ?? body.max_tokens;
  const maxOutput = arunosMaxOutputTokens(upstreamModel);
  if (rawLimit !== undefined) {
    const limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > maxOutput) {
      return `Arunos ${upstreamModel} 最大输出长度须为 1 至 ${maxOutput} 的整数`;
    }
  }
  if (body.reasoning_effort !== undefined) {
    const allowed = arunosAllowedReasoningEfforts(upstreamModel);
    if (typeof body.reasoning_effort !== 'string' || !allowed.includes(body.reasoning_effort)) {
      const noNoneHint = isArunosGpt63AstraModel(upstreamModel) || /^gpt-6(?:\.|$|-)/i.test(upstreamModel)
        ? '（GPT-6 系列不支持 none；不传则由上游默认处理）'
        : '';
      return `Arunos ${upstreamModel} 的 reasoning_effort 仅支持 ${allowed.join(' / ')}${noNoneHint}`;
    }
  }
  for (const [field, min, max] of [
    ['temperature', 0, 2],
    ['top_p', 0, 1],
    ['frequency_penalty', -2, 2],
    ['presence_penalty', -2, 2],
  ] as const) {
    if (body[field] !== undefined && (typeof body[field] !== 'number' || !Number.isFinite(body[field]) || body[field] < min || body[field] > max)) {
      return `Arunos ${field} 必须为 ${min} 至 ${max} 的数字`;
    }
  }
  if (body.seed !== undefined && !Number.isSafeInteger(body.seed)) {
    return 'Arunos seed 必须为安全整数';
  }
  if (body.stop !== undefined && !(typeof body.stop === 'string' || (Array.isArray(body.stop) && body.stop.length <= 4 && body.stop.every((v: unknown) => typeof v === 'string')))) {
    return 'Arunos stop 须为字符串或最多四个字符串';
  }
  if (body.response_format !== undefined && (!body.response_format || !['text', 'json_object', 'json_schema'].includes(body.response_format.type))) {
    return 'Arunos response_format.type 须为 text、json_object 或 json_schema';
  }
  return undefined;
}

/**
 * Independent Arunos error classification for non-200 HTTP responses.
 * Arunos documents OpenAI-style `{"error":{"message":"...","type":"...","code":null}}`
 * with statuses 400/401/402/403/404/429/502 and explicitly guarantees:
 * "只有 HTTP 200 扣费；4xx/5xx 不扣费".
 * Non-JSON gateway errors, unlisted 5xx, and transport failures remain uncertain (review).
 */
export function classifyArunosChatError(
  status: number,
  bodyText: string,
  headers: Headers | undefined,
  apiKey: string,
): ArunosChatErrorClassification {
  let raw: any;
  try {
    raw = JSON.parse(bodyText);
  } catch {
    raw = undefined;
  }
  const requestId = headers?.get('x-request-id')?.trim()
    || headers?.get('request-id')?.trim()
    || (typeof raw?.request_id === 'string' ? raw.request_id.trim() : undefined)
    || undefined;
  const errObj = raw?.error && typeof raw.error === 'object' ? raw.error : undefined;
  const errMessage = typeof errObj?.message === 'string' ? errObj.message.trim() : '';
  const errType = typeof errObj?.type === 'string' ? errObj.type.trim() : '';
  const errCode = errObj?.code !== undefined && errObj?.code !== null ? String(errObj.code).trim() : null;
  const hasUsageOrChoices = Boolean(raw?.usage || (Array.isArray(raw?.choices) && raw.choices.length));

  const explicit4xx = [400, 401, 402, 403, 404, 422, 429].includes(status) && Boolean(errMessage);
  const explicitArunos502 = status === 502 && Boolean(errMessage) && Boolean(errType);
  const rejected = !hasUsageOrChoices && (explicit4xx || explicitArunos502);

  const diagnostic = upstreamDiagnostic(
    'Arunos',
    '文本提交',
    raw ?? { message: bodyText ? '非 JSON 响应' : '上游返回空响应' },
    arunosApiKey(apiKey),
    status,
    requestId,
  );
  return {
    rejected,
    diagnostic,
    requestId,
    errorPayload: {
      message: diagnostic,
      type: errType || 'upstream_error',
      code: errCode,
    },
  };
}

export interface ArunosCatalogModel {
  id: string;
  name: string;
  ownedBy?: string;
  contextWindow?: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;
}

export interface ArunosBalance {
  currency: string;
  balance: number;
  available: number | null;
  used: number | null;
  unlimited: boolean;
}

async function arunosGet(channel: ChannelLike, path: string, stage: string, timeoutMs: number): Promise<Response> {
  const key = arunosApiKey(channel.apiKey);
  if (!key) throw new ArunosError('请先为 Arunos 渠道填写 API Key', 400, true, false);
  const url = `${arunosBase(channel.baseUrl)}/${path.replace(/^\/+/, '')}`;
  try {
    return await fetch(url, {
      method: 'GET',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
        'Cache-Control': 'no-cache',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new ArunosError(transportDiagnostic('Arunos', stage, error, key), 0, false, true);
  }
}

export async function arunosCatalog(channel: ChannelLike): Promise<ArunosCatalogModel[]> {
  const key = arunosApiKey(channel.apiKey);
  const response = await arunosGet(channel, 'v1/models', '读取模型目录', Math.min(channel.timeout || 25_000, 30_000));
  if (!response.ok) {
    const bodyText = await response.text().catch(() => '');
    const classified = classifyArunosChatError(response.status, bodyText, response.headers, key);
    throw new ArunosError(
      classified.diagnostic.replace(' 文本提交]', ' 读取模型目录]'),
      response.status,
      classified.rejected,
      !classified.rejected,
      classified.errorPayload.code ?? undefined,
      classified.errorPayload.type,
    );
  }
  const raw = await diagnosticJson('Arunos', '读取模型目录', response, key);
  if (raw?.error) {
    throw new ArunosError(
      upstreamDiagnostic('Arunos', '读取模型目录', raw, key, response.status),
      response.status,
      false,
      true,
    );
  }
  const rows = Array.isArray(raw) ? raw : raw?.data ?? raw?.models;
  if (!Array.isArray(rows)) {
    throw new ArunosError('Arunos 模型目录格式无效，原配置已保留', 502, false, true);
  }
  const out: ArunosCatalogModel[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const id = typeof row === 'string' ? row.trim() : String(row?.id || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = typeof row?.name === 'string' && row.name.trim()
      ? row.name.trim()
      : arunosDisplayName(id);
    const contextWindow = Number(row?.context_window ?? row?.context_length);
    const maxInputTokens = Number(row?.max_input_tokens);
    const maxOutputTokens = Number(row?.max_output_tokens);
    out.push({
      id,
      name,
      ...(typeof row?.owned_by === 'string' && row.owned_by.trim() ? { ownedBy: row.owned_by.trim() } : {}),
      ...(Number.isSafeInteger(contextWindow) && contextWindow > 0 ? { contextWindow } : {}),
      ...(Number.isSafeInteger(maxInputTokens) && maxInputTokens > 0 ? { maxInputTokens } : {}),
      ...(Number.isSafeInteger(maxOutputTokens) && maxOutputTokens > 0 ? { maxOutputTokens } : {}),
    });
  }
  return out;
}

export async function arunosBalance(channel: ChannelLike): Promise<ArunosBalance | null> {
  try {
    const response = await arunosGet(channel, 'v1/balance', '查询余额', 10_000);
    if (!response.ok) return null;
    const raw = await response.json();
    const balance = Number(raw?.balance);
    if (!Number.isFinite(balance)) return null;
    const available = Number(raw?.available);
    const used = Number(raw?.used);
    return {
      currency: typeof raw?.currency === 'string' && raw.currency.trim() ? raw.currency.trim() : 'CNY',
      balance,
      available: Number.isFinite(available) ? available : null,
      used: Number.isFinite(used) ? used : null,
      unlimited: Boolean(raw?.unlimited),
    };
  } catch {
    return null;
  }
}
