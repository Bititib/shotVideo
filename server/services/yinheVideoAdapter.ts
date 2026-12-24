import { mediaFetch } from './mediaTransport.js';
import { createHash } from 'node:crypto';
import { YINHE_BASE_URL } from '../../shared/yinheVideo.js';
import { diagnosticJson, transportDiagnostic, upstreamDiagnostic } from './upstreamDiagnostic.js';

type Channel = { baseUrl: string; apiKey: string; timeout?: number };
export function yinheBase(value: string, requireShare = false) {
  const url = new URL(value || YINHE_BASE_URL);
  if (url.protocol !== 'https:' || url.username || url.password || url.searchParams.has('api_key')) {
    throw new Error('银河渠道地址须为 HTTPS，密钥请填入 API Key 栏');
  }
  const share = url.searchParams.get('sharecode');
  if (!share && requireShare) throw new Error('请将含 sharecode 的银河分享链接填入渠道地址');
  const base = new URL(url.origin);
  if (share) base.searchParams.set('sharecode', share);
  return base.href;
}
export const yinheCredential = (c: Channel) => createHash('sha256').update(JSON.stringify([yinheBase(c.baseUrl), c.apiKey])).digest('hex');
export function matchesYinheCredential(c: (Channel & { type?: string }) | null, expected: string) {
  if (!c || c.type !== 'yinhe' || !expected) return false;
  try { return yinheCredential(c) === expected; } catch { return false; }
}
export class YinheError extends Error {
  constructor(message: string, readonly status: number, readonly rejected = false) { super(message); }
}
async function request(c: Channel, path: string, stage: string, payload?: object, download = false, query?: Record<string,string>) {
  const url = new URL(yinheBase(c.baseUrl));
  url.pathname = '/v1/' + path;
  for (const [name,value] of Object.entries(query || {})) url.searchParams.set(name,value);
  url.searchParams.set('api_key', c.apiKey);
  try {
    return await (download ? mediaFetch : fetch)(url.href, { method: payload ? 'POST' : 'GET', redirect: 'error',
      signal: AbortSignal.timeout(download ? 300_000 : c.timeout || 120_000),
      ...(payload ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } : {}) });
  } catch (e) { throw new YinheError(transportDiagnostic('银河', stage, e, c.apiKey), 0); }
}
function taskId(raw: any): string {
  return typeof raw?.id === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(raw.id) ? raw.id : '';
}
function errorFrom(c: Channel, stage: string, raw: any, status: number) {
  const err = raw?.error;
  const message = typeof err === 'string' ? err : err?.message || raw?.message;
  const code = err?.code ?? raw?.code;
  const conflict = status === 409 && typeof message === 'string' && /报价.*(?:变更|变化|不匹配)/.test(message) && !/重复|处理中|订单号/.test(message);
  const rejected = !taskId(raw) && Boolean(message || code) && (
    [400,401,402,403,413,422,429].includes(status) || conflict ||
    code === 'INVALID_API_KEY' || code === 'RESOLUTION_NOT_ALLOWED' ||
    status === 502 && typeof message === 'string' && /提交失败.*上游 HTTP 413/.test(message));
  return new YinheError(upstreamDiagnostic('银河', stage, { error: { code, message: message || '上游未提供具体原因' }, request_id: raw?.request_id }, c.apiKey, status), status, rejected);
}
export async function yinheJson(c: Channel, path: string, stage: string, payload?: object) {
  const response = await request(c, path, stage, payload);
  const raw = await diagnosticJson('银河', stage, response, c.apiKey);
  if (!response.ok || raw?.error) throw errorFrom(c, stage, raw, response.status);
  return raw;
}
export async function submitYinhe(c: Channel, payload: object, reference: string, starting: () => void) {
  // Quote performs provider validation without creating an order or debiting the account.
  const quote = await yinheJson(c, 'videos/quote', '报价', payload);
  if (!Number.isFinite(quote?.price_units) || quote.price_units < 0) throw new Error('银河报价未返回有效 price_units');
  if (quote.sufficient === false) throw new Error('银河报价显示账户积分不足，报价 price_units=' + quote.price_units);
  starting();
  const response = await request(c, 'videos/generations', '提交', { ...payload, client_reference: reference });
  const raw = await diagnosticJson('银河', '提交', response, c.apiKey);
  const id = taskId(raw);
  if (id) return { id, raw };
  if (!response.ok || raw?.error) throw errorFrom(c, '提交', raw, response.status);
  throw new YinheError(upstreamDiagnostic('银河', '提交未返回任务编号', raw, c.apiKey, response.status), response.status);
}
export const yinheContentUrl = (c: Channel, id: string) => new URL('/v1/videos/' + encodeURIComponent(id) + '/content', yinheBase(c.baseUrl)).href;
export function yinheTask(c: Channel, raw: any, id: string) {
  const job = raw?.data ?? raw;
  if (job?.id !== id) throw new Error('银河查询回执编号与原任务不符');
  const status = job.status;
  if (!['queued','submitting','running','processing','completed','failed','canceled','needs_review'].includes(status)) {
    throw new Error(upstreamDiagnostic('银河', '查询任务 ' + id, { message: '未知状态 ' + String(status) }, c.apiKey));
  }
  return { status, progress: status === 'completed' ? 100 : undefined,
    resultUrl: status === 'completed' ? yinheContentUrl(c, id) : '',
    error: ['failed','canceled','needs_review'].includes(status) ? upstreamDiagnostic('银河', '任务 ' + id + ' ' + status,
      { error: job.error || { message: job.message || '上游未提供具体原因' } }, c.apiKey) : '' };
}
export async function pollYinhe(c: Channel, id: string) {
  const stage = '查询任务 ' + id;
  const response = await request(c, 'videos/' + encodeURIComponent(id), stage);
  const raw = await diagnosticJson('银河', stage, response, c.apiKey);
  if (!response.ok || raw?.error && !taskId(raw)) throw errorFrom(c, stage, raw, response.status);
  return yinheTask(c, raw, id);
}
/** Only an exact client_reference returned by the original account can attach a lost receipt. */
export async function findYinheReceipt(c: Channel, reference: string, offset: number) {
  const response = await request(c, 'videos', '核对原提交', undefined, false, { limit:'200', offset:String(offset) });
  const raw = await diagnosticJson('银河','核对原提交',response,c.apiKey);
  if (!response.ok) throw errorFrom(c,'核对原提交',raw,response.status);
  const rows = raw?.tasks ?? raw?.data;
  if (!Array.isArray(rows)) throw new Error('银河任务列表格式无效，无法核对原提交');
  const matches = rows.filter(row => row?.client_reference === reference);
  if (matches.length > 1) throw new Error('银河返回多个相同请求号，需核对原提交');
  return { id:matches.length ? taskId(matches[0]) : '', nextOffset:rows.length >= 200 ? offset + rows.length : 0 };
}
export async function downloadYinhe(c: Channel, id: string) {
  const response = await request(c, 'videos/' + encodeURIComponent(id) + '/content', '下载成片', undefined, true);
  if (!response.ok) throw errorFrom(c, '下载成片 ' + id, await diagnosticJson('银河', '下载', response, c.apiKey), response.status);
  return response;
}
