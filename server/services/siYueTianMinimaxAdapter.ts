import { createHash } from 'node:crypto';
import { siYueTianManagedVideoSpec, siYueTianManagedVideoInputErrors, siYueTianManagedVideoUpstreamModel } from '../../shared/siYueTianManagedVideo.js';
import { SI_YUE_TIAN_MINIMAX_MODEL, siYueTianMinimaxInputErrors, isSiYueTianVideoHost } from '../../shared/siYueTianMinimax.js';
import type { SpecificationRequest } from './specificationAdapters.js';
import { fetchVideoTaskResponse } from './videoPollDeadline.js';
import { upstreamDiagnostic, transportDiagnostic } from './upstreamDiagnostic.js';
import { videoErrorTaskId, videoRequestNotSent } from './videoSubmissionErrors.js';
import { submissionTransportTrace } from './submissionTransportTrace.js';
import type { SiYueTianSubmissionTrace } from '../../shared/siYueTianSubmissionTrace.js';

const base = (url: string) => url.replace(/\/+$/, '').replace(/\/v1$/i, '');
const dataOf = (raw: any) => raw?.data && !Array.isArray(raw.data) ? raw.data : raw;
export function siYueTianVideoOrigin(baseUrl: string): string | undefined {
  if (!isSiYueTianVideoHost(baseUrl)) return;
  const url = new URL(baseUrl);
  if (url.protocol === 'https:' && !url.username && !url.password && !url.port
    && /^\/(?:v1\/?)?$/i.test(url.pathname) && !url.search && !url.hash) return url.origin;
}
export function siYueTianVideoCredential(channel: { baseUrl: string; apiKey: string }) {
  return createHash('sha256').update(JSON.stringify([siYueTianVideoOrigin(channel.baseUrl), channel.apiKey])).digest('hex');
}
export function siYueTianMinimaxTaskId(raw: any): string {
  const data = dataOf(raw);
  const ids = [...new Set([raw?.task_id, raw?.taskId, raw?.id, data?.task_id, data?.taskId, data?.id].filter(id => typeof id === 'string' && /^task_[\w-]+$/.test(id)))];
  if (ids.length > 1) throw new Error('四月天响应的任务编号不一致，需核实原提交');
  return ids[0] || '';
}
export class SiYueTianMinimaxError extends Error {
  constructor(message: string, public uncertain: boolean, public status = 0,
    public rejectionKind?: 'route_not_found') { super(message); }
}
export function buildSiYueTianMinimaxPayload(request: SpecificationRequest, publish: (url: string) => string, model = SI_YUE_TIAN_MINIMAX_MODEL) {
  const errors = siYueTianManagedVideoInputErrors(model, request.input);
  if (errors.length) throw new SiYueTianMinimaxError(errors.join('；'), false);
  return buildSiYueTianVideoPayload(request, publish, siYueTianManagedVideoUpstreamModel(model), Boolean(siYueTianManagedVideoSpec(model)?.followImageRatio));
}
export function buildSiYueTianVideoPayload(request: SpecificationRequest, publish: (url: string) => string, upstreamModel: string, followImageRatio = false) {
  return { model: upstreamModel, prompt: request.prompt, duration: request.input.seconds,
    // The fixed-2K model follows the supplied image's ratio; no competing ratio is sent.
    ...(!followImageRatio || !request.images.length && !request.firstFrame && !request.lastFrame ? { aspect_ratio: request.input.ratio } : {}),
    ...(request.images.length ? { image_refs: request.images.map(publish) } : {}),
    ...(request.videos.length ? { video_refs: request.videos.map(publish) } : {}),
    ...(request.audios.length ? { audio_refs: request.audios.map(publish) } : {}),
    ...(request.firstFrame ? { first_frame: publish(request.firstFrame) } : {}),
    ...(request.lastFrame ? { last_frame: publish(request.lastFrame) } : {}) };
}
export function normalizeSiYueTianMinimaxTask(raw: any, channel: any, taskId: string) {
  const returnedId = siYueTianMinimaxTaskId(raw);
  if (returnedId && returnedId !== taskId) throw new Error('四月天查询返回了不同任务编号，继续核实原任务');
  const data = dataOf(raw), status = String(data?.status || raw?.status || '').toLowerCase();
  const failure = ['failed', 'error', 'cancelled', 'canceled', 'failure'].includes(status);
  const success = ['completed', 'succeeded', 'success', 'done'].includes(status);
  const progress = Number(String(data?.progress ?? '').replace('%', ''));
  const source = data?.url || data?.video_url || data?.result_url || data?.output?.url || data?.output?.video_url
    || data?.result?.url || data?.result?.video_url || '';
  const diagnostic = upstreamDiagnostic('四月天视频', '任务 task_id=' + taskId, data, channel.apiKey);
  if (!status || !failure && data?.error) throw new Error(diagnostic);
  return { status, progress: success ? 100 : progress, progressKnown: success || data?.progress !== undefined && Number.isFinite(progress),
    resultUrl: success ? source ? new URL(source, base(channel.baseUrl) + '/').href : base(channel.baseUrl) + '/v1/videos/' + encodeURIComponent(taskId) + '/content' : '',
    error: failure ? diagnostic : '' };
}
export async function submitSiYueTianMinimax(channel: any, request: SpecificationRequest,
  publish: (url: string) => string, onStarting: (meta?: Record<string, unknown>) => void, model = SI_YUE_TIAN_MINIMAX_MODEL,
  configuredUpstreamModel?: string, observe?: (trace: SiYueTianSubmissionTrace) => void) {
  if (!isSiYueTianVideoHost(channel.baseUrl)) throw new SiYueTianMinimaxError('此线路须使用四月天渠道', false);
  const origin = configuredUpstreamModel ? siYueTianVideoOrigin(channel.baseUrl) : base(channel.baseUrl);
  if (!origin) throw new SiYueTianMinimaxError('请使用四月天 HTTPS 渠道地址', false);
  const payload = configuredUpstreamModel
    ? buildSiYueTianVideoPayload(request, publish, configuredUpstreamModel)
    : buildSiYueTianMinimaxPayload(request, publish, model);
  const body = JSON.stringify(payload), timeout = channel.timeout || 120_000;
  onStarting(configuredUpstreamModel ? { siYueTianVideoCredential: siYueTianVideoCredential(channel) } : undefined);
  const trace = submissionTransportTrace(timeout, Buffer.byteLength(body));
  const safeId = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(value)
    && !/^(sk-|sess-|bearer|gh[pousr]_|github_pat_)/i.test(value) && !(channel.apiKey && value.includes(channel.apiKey)) ? value : undefined;
  const record = (stage: SiYueTianSubmissionTrace['stage'], raw?: any) => {
    try {
      const t = trace.snapshot();
      observe?.({stage, at:t.startedAt, endpoint:new URL(origin).origin + '/v1/videos',
        elapsedMs:t.elapsedMs, bodySentMs:t.requestBodySentMs, httpStatus:t.httpStatus,
        requestId:safeId(t.requestId) || safeId(raw?.request_id ?? raw?.requestId ?? raw?.error?.request_id ?? raw?.data?.request_id),
        code:safeId(raw?.error?.code ?? raw?.error_code ?? raw?.code ?? t.transportCode)});
    } catch { /* Diagnostics must not affect generation, receipt persistence or settlement. */ }
  };
  record('dispatch_started');
  let response: Response;
  let text: string;
  try {
    response = await trace.run(() => fetchVideoTaskResponse(origin + '/v1/videos', { method: 'POST', redirect: 'error',
      headers: { Authorization: 'Bearer ' + channel.apiKey, 'Content-Type': 'application/json' }, body }, timeout));
    trace.response(response);
    text = await response.text();
    trace.bodyComplete();
  } catch (error: any) {
    record('transport_error');
    throw new SiYueTianMinimaxError(transportDiagnostic('四月天视频', '提交', error, channel.apiKey), !videoRequestNotSent(error));
  } finally { trace.close(); }
  let raw: any;
  try { raw = JSON.parse(text); }
  catch {
    // Observed SiYueTian POST /v1/videos router rejection, not a generic HTTP rule.
    // Only a complete, exact plain-text response without receipt headers qualifies.
    // Query 404s, HTML, truncated bodies and conflicting receipts remain separate.
    if (response.status === 404 && text.trim() === '404 page not found'
      && !videoErrorTaskId(undefined, response.headers)) {
      record('rejected');
      throw new SiYueTianMinimaxError(upstreamDiagnostic('四月天视频', '提交接口路由不存在，本次提交被拒绝',
        text, channel.apiKey, response.status, response.headers.get('x-request-id') || undefined), false, response.status, 'route_not_found');
    }
    record('response_unreadable');
    throw new SiYueTianMinimaxError(upstreamDiagnostic('四月天视频', '提交响应非 JSON，受理结果未知', text,
      channel.apiKey, response.status, response.headers.get('x-request-id') || undefined), true, response.status);
  }
  let taskId: string;
  try { taskId = siYueTianMinimaxTaskId(raw); }
  catch (error: any) { record('response_uncertain', raw); throw new SiYueTianMinimaxError(error.message, true, response.status); }
  // Save the original receipt before interpreting a gateway HTTP error or a terminal task state.
  if (taskId) {
    const state = String(dataOf(raw)?.status || '').toLowerCase();
    onStarting({ videoId: taskId, upstreamTaskId: taskId,
      ...(['completed', 'succeeded', 'success', 'done', 'failed', 'error', 'cancelled', 'canceled', 'failure'].includes(state)
        ? { siYueTianMinimaxInitialTask: raw } : {}) });
    record('task_received', raw);
    return taskId;
  }
  const data = dataOf(raw);
  const explicitError = typeof data?.error === 'string' && Boolean(data.error.trim())
    || typeof data?.error?.message === 'string' && Boolean(data.error.message.trim());
  const terminal = ['failed', 'error', 'cancelled', 'canceled', 'failure'].includes(String(data?.status || '').toLowerCase());
  // Follow the existing channel's OpenAI error envelope; HTTP status alone proves neither acceptance nor rejection.
  // SiYueTian can put the rejection code beside message, or wrap
  // it in error while data is empty. A receipt always takes precedence above.
  const code = raw?.error?.code ?? raw?.error_code ?? raw?.code;
  let rejected = terminal || explicitError && response.status < 500 && response.status !== 408;
  if (code === 'duplicate_failed_request') {
    const evidence = [raw, ...(Array.isArray(raw?.data) ? raw.data : [data]), raw?.result, raw?.output];
    const conflicting = videoErrorTaskId(raw, response.headers) || evidence.some(item =>
      item?.id || item?.task_id || item?.taskId || item?.submission_uncertain || item?.accepted ||
      item?.success === true || item?.video_url || item?.result_url || item?.url ||
      ['accepted', 'pending', 'queued', 'processing', 'running', 'in_progress', 'completed', 'success', 'succeeded', 'done']
        .includes(String(item?.status || item?.state).trim().toLowerCase()));
    rejected = response.status === 400 && !conflicting;
  }
  record(rejected ? 'rejected' : 'response_uncertain', raw);
  throw new SiYueTianMinimaxError(upstreamDiagnostic('四月天视频', rejected ? '提交被拒绝' : '提交未取得任务编号，受理结果未知', raw, channel.apiKey, response.status), !rejected, response.status);
}
export async function pollSiYueTianMinimax(channel: any, taskId: string) {
  const response = await fetchVideoTaskResponse(base(channel.baseUrl) + '/v1/videos/' + encodeURIComponent(taskId), {
    headers: { Authorization: 'Bearer ' + channel.apiKey, 'Cache-Control': 'no-cache, no-store' }, cache: 'no-store', redirect: 'error' });
  const text = await response.text();
  let raw: any; try { raw = JSON.parse(text); } catch { raw = text; }
  if (!response.ok || typeof raw !== 'object' || !raw) throw Object.assign(
    new Error(upstreamDiagnostic('四月天视频', '查询原任务 task_id=' + taskId, raw, channel.apiKey, response.status)),
    { upstreamStatus: response.status },
  );
  return normalizeSiYueTianMinimaxTask(raw, channel, taskId);
}
