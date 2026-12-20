import { lookup } from 'node:dns/promises';
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { request as httpsRequest } from 'node:https';
import { funAiModelKind, funAiModelLimits, isFunAiGeminiImage, isFunAiOmniFlash } from '../../shared/funAi.js';
import { routingMismatches, type ModelRoute } from '../../shared/modelRouting.js';
import { parseMediaReferences, renderMediaReferences } from '../../shared/mediaReferences.js';
import { detectedMediaMime } from './privateMediaStore.js';
import type { SpecificationRequest } from './specificationAdapters.js';

export type FunAiChannel = { type?: string; baseUrl: string; apiKey: string; timeout?: number };
export function isFunAiChannel(channel: { type?: string; baseUrl?: string } | null | undefined) {
  if (channel?.type === 'funai') return true;
  try { return new URL(channel?.baseUrl || '').hostname === 'ztyunjuan.com'; } catch { return false; }
}
export function funAiBaseUrl(value: string) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('FunAI 接口地址无效，请填写服务根地址');
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1(?:beta)?$/i, '');
  return url.href.replace(/\/$/, '');
}
export function funAiTaskUrl(base: string, id: string) { return funAiBaseUrl(base) + '/v1/videos/' + encodeURIComponent(id); }
export function funAiCredential(channel: FunAiChannel) {
  return createHash('sha256').update(JSON.stringify([funAiBaseUrl(channel.baseUrl), channel.apiKey])).digest('hex');
}
export function shouldSendFunAiAuthorization(source: string, base: string) {
  try { return new URL(source).origin === new URL(base).origin; } catch { return false; }
}
export class FunAiApiError extends Error {
  constructor(message: string, readonly status = 0, readonly uncertain = false, readonly confirmedFailure = false) { super(message); }
}
function safeMessage(value: unknown, channel: FunAiChannel) {
  const text = String(value || '接口暂不可用');
  return (channel.apiKey ? text.split(channel.apiKey).join('[REDACTED]') : text).replace(/sk-[\w-]+/g, '[REDACTED]').slice(0, 400);
}
export async function fetchFunAiModels(channel: FunAiChannel) {
  const response = await fetch(funAiBaseUrl(channel.baseUrl) + '/v1/models', {
    headers: { Authorization: 'Bearer ' + channel.apiKey }, signal: AbortSignal.timeout(channel.timeout || 30_000), redirect: 'error',
  });
  if (!response.ok) throw new FunAiApiError(await responseDiagnostic('FunAI', '模型查询', response, channel.apiKey), response.status);
  const payload = await diagnosticJson('FunAI', '模型查询', response, channel.apiKey);
  if (payload?.error) throw new FunAiApiError(upstreamDiagnostic('FunAI', '模型查询', payload, channel.apiKey, response.status), response.status);
  const entries = Array.isArray(payload) ? payload : payload?.data;
  if (!Array.isArray(entries) || entries.some(item => typeof item === 'string' ? !item.trim() : typeof item?.id !== 'string' || !item.id.trim())) throw new FunAiApiError('FunAI 模型列表格式无效', 502);
  return [...new Set<string>(entries.map(item => (typeof item === 'string' ? item : item.id).trim()))].filter(Boolean);
}
function reference(value: string) {
  if (/^data:(?:image|video|audio)\/[\w.+-]+;base64,[A-Za-z0-9+/=\s]+$/.test(value)) return value;
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('FunAI 参考素材地址无效');
  return value;
}
export function validateFunAiReferenceMode(model: string, request: SpecificationRequest) {
  if (model === 'kling-o3' && parseMediaReferences(request.prompt,'adapter').some(ref =>
    ref.syntax === 'mention' && ref.kind === 'image' && (ref.index < 1 || ref.index > Math.min(3, request.images.length)))) {
    throw new Error('FunAI Kling O3 的 @Image 标记只能引用已上传的前三张元素图，第四张起为风格参考，请调整引用。');
  }
  const mode = request.body.reference_mode;
  if (mode === undefined) return;
  if (!isFunAiOmniFlash(model) || !['frame', 'style', 'element'].includes(mode)) throw new Error('此模型的参考图用途不支持');
  if (request.firstFrame && mode !== 'frame') throw new Error('独立首帧不能同时指定风格或元素参考用途');
  if (!request.images.length && !request.firstFrame) throw new Error('选择参考图用途后必须提供图片');
  if (mode === 'frame' && request.images.length > 1) throw new Error('Omni Flash 首帧模式最多 1 张图片');
}
type ConfiguredRoute = Pick<ModelRoute, 'funai' | 'limits'>;

export function buildFunAiVideoPayload(model: string, request: SpecificationRequest, route?: ConfiguredRoute, preflight = false) {
  validateFunAiReferenceMode(model, request);
  const known = funAiModelKind(model);
  if (known === 'image' || (route?.funai ? route.funai.protocol !== 'videos' : !known)) throw new Error('FunAI 视频模型未适配');
  const i = request.input, limits = route?.funai ? route.limits : funAiModelLimits(model);
  const mismatch = routingMismatches(limits, { ...i, images: request.images.length, videos: request.videos.length, audios: request.audios.length,
    firstFrame: Boolean(request.firstFrame), lastFrame: Boolean(request.lastFrame), outputs: 1 }, 'video');
  if (mismatch.length) throw new Error('FunAI：' + mismatch.join('；'));
  if (request.lastFrame && !request.firstFrame) throw new Error('FunAI 尾帧必须搭配首帧');
  if ((request.firstFrame || request.lastFrame) && request.images.length) throw new Error('FunAI 首尾帧不能与普通参考图同时使用');
  // Local files are validated and published between preflight and actual submission.
  const ref = preflight ? (value: string) => value : reference;
  const images = request.images.map(ref), videos = request.videos.map(ref), audios = request.audios.map(ref);
  const first = request.firstFrame ? ref(request.firstFrame) : '', last = request.lastFrame ? ref(request.lastFrame) : '';
  // FunAI's Kling O3 names only the first three element images. Further
  // ordinary images are style references, not @Image4..6. Other models have
  // distinct role fields and must not inherit Kling's mention syntax.
  const prompt = model === 'kling-o3' ? renderMediaReferences(request.prompt, {
    include: ref=>ref.syntax==='canvas' && ref.kind==='image' && ref.index<=Math.min(3,images.length),
  }) : request.prompt;
  const payload: Record<string, any> = { model, prompt, seconds: i.seconds, aspect_ratio: i.ratio,
    resolution: model === 'minimax-h3' ? '1440P' : i.resolution, n: 1 };
  if (request.body.audio !== undefined) {
    if (typeof request.body.audio !== 'boolean') throw new Error('FunAI audio 必须为布尔值');
    if (!['minimax-h3', 'happy-horse-1.1', 'veo-3.1', 'veo-3.1-lite'].includes(model)) throw new Error('此 FunAI 模型没有开放结果音轨开关');
    if (model === 'minimax-h3' && request.body.audio === false) throw new Error('MiniMax H3 固定生成原生音频');
    payload.audio = request.body.audio;
  }
  if (!known) {
    // A new ID does not inherit the vendor-specific fields of similarly named models.
    if (videos.length || audios.length) throw new Error('FunAI 通用视频接口仅支持图片参考');
    if (first || images.length) payload.images = first ? [first, ...(last ? [last] : [])] : images;
  } else if (model === 'minimax-h3') {
    if (audios.length && (!images.length || first || last)) throw new Error('MiniMax 音频参考必须搭配普通参考图');
    if (first) payload.start_frame = first;
    if (last) payload.end_frame = last;
    if (images.length) payload.reference_images = images;
    if (audios.length) payload.audio_reference = audios;
  } else if (model === 'kling-o3' || model === 'kling-v3') {
    if (videos.length && (first || last || i.resolution.toLowerCase() === '4k')) throw new Error('Kling 源视频不能搭配首尾帧或 4K');
    if (first) payload.start_frame = first;
    if (last) payload.end_frame = last;
    if (images.length && model === 'kling-v3') {
      payload.start_frame = images[0]; if (images[1]) payload.end_frame = images[1];
    } else if (images.length) payload.reference_images = images;
    if (videos.length) { payload.input_video = videos[0]; delete payload.seconds; }
  } else if (model.startsWith('kling-')) {
    if (model !== 'kling-v3-omni-v2v-create' && images.length + Number(Boolean(first)) + Number(Boolean(last)) + videos.length > 4) throw new Error('Kling Reference 素材合计最多 4 项');
    // The first three ordinary images are elements; further images are styles.
    if (images.length) payload.element_references = images.slice(0, 3);
    if (images.length > 3) payload.style_references = images.slice(3);
    if (first) payload.images = [first, ...(last ? [last] : [])];
    if (videos.length) payload.input_video = videos[0];
  } else if (model.startsWith('happy-horse')) {
    if (videos.length && (images.length || first)) throw new Error('Happy Horse 参考视频不能与图片模式混用');
    if (first) payload.start_frame = first;
    if (images.length) payload.reference_images = images;
    if (videos.length) { payload.video_references = videos; delete payload.seconds; }
  } else if (model === 'gemini-omni') {
    if (images.length) payload.reference_images = images;
  } else if (isFunAiOmniFlash(model)) {
    const mode = request.body.reference_mode;
    if (images.length + Number(Boolean(first)) + videos.length > 4) throw new Error('Omni Flash 参考素材合计最多 4 项');
    if (first) payload.input_reference = first;
    if (images.length) {
      if (mode === 'frame') payload.input_reference = images[0];
      else if (mode === 'style') payload.style_references = images;
      else payload.element_references = images;
    }
    if (videos.length) payload.input_video = videos[0];
  } else if (images.length || first) {
    payload.images = first ? [first, ...(last ? [last] : [])] : images;
  }
  return payload;
}
export function funAiReceiptId(raw: any) {
  const valid = (value: unknown) => typeof value === 'string' && value.trim() || typeof value === 'number' && Number.isSafeInteger(value);
  const id = valid(raw?.id) ? String(raw.id).trim() : '';
  const alias = valid(raw?.task_id) ? String(raw.task_id).trim() : '';
  if (id && alias && id !== alias) throw new FunAiApiError('FunAI 任务回执 id 与 task_id 不一致，请核实原请求', 502, true);
  return id || alias;
}

/** Public media gateway errors are separate from a job's own failure object. */
function funAiSubmissionError(raw: any, status: number, headers: Headers, channel: FunAiChannel, stage: string) {
  const state = String(raw?.status || '').toLowerCase();
  const hasReceipt = Boolean(raw?.id || raw?.task_id || raw?.data?.id || raw?.data?.task_id || headers.get('x-task-id'));
  const rejection = ['failed', 'cancelled'].includes(state) || !state && (raw?.error?.type === 'invalid_request_error'
    || raw?.error?.code === 'insufficient_user_quota' || [400, 401, 403, 404, 422, 429, 451].includes(status));
  const confirmed = !hasReceipt && rejection;
  return new FunAiApiError(upstreamDiagnostic('FunAI', stage, raw, channel.apiKey, status, headers.get('x-request-id') || undefined),
    status, !confirmed, confirmed);
}

export async function readFunAiSubmission(response: Response, channel: FunAiChannel, stage: string, gemini = false) {
  let raw: any;
  try {
    const text = await response.text();
    try { raw = JSON.parse(text); } catch { raw = text || '上游返回空响应'; }
  } catch (error: any) {
    throw new FunAiApiError(transportDiagnostic('FunAI', stage + '响应读取失败', error, channel.apiKey), response.status, true);
  }
  // A gateway error can accompany an accepted job. Always keep a valid receipt for polling.
  if (gemini ? response.ok : funAiReceiptId(raw)) return raw;
  throw funAiSubmissionError(raw, response.status, response.headers, channel, stage + (gemini ? '' : '未取得有效任务回执'));
}

export function normalizeFunAiTask(raw: any, channel: FunAiChannel, id: string, kind: 'image' | 'video' = 'video') {
  const reported = funAiReceiptId(raw);
  if (reported && reported !== id) throw new FunAiApiError('FunAI 查询返回了不同的任务编号，请核实原任务', 502, true);
  const status = String(raw?.status || '').toLowerCase();
  if (!['queued', 'processing', 'in_progress', 'completed', 'failed', 'cancelled'].includes(status)) {
    throw new FunAiApiError(upstreamDiagnostic('FunAI', '任务响应缺少有效状态 task_id=' + id,
      { error: raw?.error, code: raw?.error_code, message: raw?.message || status || '未提供任务状态' }, channel.apiKey), 502, true);
  }
  const item = raw.data?.[0];
  let resultUrl = status === 'completed' ? raw.url || item?.url || '' : '';
  if (status === 'completed' && !resultUrl && item?.b64_json && kind === 'image') resultUrl = 'data:image/png;base64,' + item.b64_json;
  if (status === 'completed' && !resultUrl && kind === 'video') resultUrl = funAiTaskUrl(channel.baseUrl, id) + '/content';
  if (resultUrl && !resultUrl.startsWith('data:image/')) {
    const url = new URL(resultUrl, funAiBaseUrl(channel.baseUrl) + '/');
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new FunAiApiError('FunAI 返回了无效结果地址', 502, true);
    resultUrl = url.href;
  }
  return { status: status === 'in_progress' ? 'processing' : status, progress: Math.min(100, Math.max(0, Number(raw.progress) || 0)),
    resultUrl: status === 'completed' ? resultUrl : '', error: raw.error || ['failed','cancelled'].includes(status)
      ? upstreamDiagnostic('FunAI', '任务 ' + status + ' task_id=' + id, { error: raw.error, error_code: raw.error_code,
        message: raw.message || (raw.error ? undefined : '上游未提供失败原因'), request_id: raw.request_id }, channel.apiKey) : '' };
}
export async function pollFunAiTask(channel: FunAiChannel, id: string, fetchImpl: typeof fetch = fetch, kind: 'image' | 'video' = 'video') {
  const response = await fetchImpl(funAiTaskUrl(channel.baseUrl, id), {
    headers: { Authorization: 'Bearer ' + channel.apiKey }, signal: AbortSignal.timeout(30_000), redirect: 'error',
  });
  if (!response.ok) throw new FunAiApiError(await responseDiagnostic('FunAI', '任务查询 task_id=' + id, response, channel.apiKey), response.status, true);
  return normalizeFunAiTask(await diagnosticJson('FunAI', '任务查询 task_id=' + id, response, channel.apiKey), channel, id, kind);
}

function blockedAddress(address: string) {
  if (isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 100 && b >= 64 && b <= 127 || a === 198 && [18, 19].includes(b) || a >= 224;
  }
  return !/^[23][0-9a-f]{3}:/i.test(address); // Only globally routable IPv6 space.
}
function downloadPublicImage(url: URL, address: string, max: number): Promise<{ status: number; location: string; mime: string; bytes: Buffer }> {
  // Pin the validated DNS address for the actual connection, including every redirect.
  return new Promise((resolve, reject) => {
    const request = httpsRequest(url, { lookup: ((_host: string, options: any, callback: any) => {
      const record = { address, family: isIP(address) };
      if (options?.all) callback(null, [record]); else callback(null, record.address, record.family);
    }) as any }, response => {
      const status = response.statusCode || 0, location = String(response.headers.location || ''), mime = String(response.headers['content-type'] || '');
      if (status >= 300 && status < 400) { response.resume(); resolve({ status, location, mime, bytes: Buffer.alloc(0) }); return; }
      if (status < 200 || status >= 300 || Number(response.headers['content-length']) > max) {
        response.destroy(); reject(new Error('参考图下载失败或超过 25 MiB')); return;
      }
      let size = 0; const chunks: Buffer[] = [];
      response.on('data', chunk => {
        size += chunk.length;
        if (size > max) { response.destroy(new Error('参考图超过 25 MiB')); return; }
        chunks.push(Buffer.from(chunk));
      });
      response.on('end', () => resolve({ status, location, mime, bytes: Buffer.concat(chunks) }));
      response.on('error', reject);
    });
    const timer = setTimeout(() => request.destroy(new Error('参考图下载超时')), 60_000);
    request.on('close', () => clearTimeout(timer)); request.on('error', reject); request.end();
  });
}
/** Gemini requires bytes, so read public HTTPS references without any channel credentials. */
export async function funAiInlineImage(source: string) {
  const max = 25 * 1024 * 1024;
  let bytes: Buffer, declared = '';
  if (source.startsWith('data:')) {
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(source);
    if (!match || match[2].length > Math.ceil(max / 3) * 4) throw new Error('FunAI 图片格式无效或超过 25 MiB');
    declared = match[1]; bytes = Buffer.from(match[2], 'base64');
  } else {
    let url = new URL(source); let downloaded: Buffer | undefined;
    for (let count = 0; count < 4; count++) {
      const host = url.hostname.replace(/^\[|\]$/g, '');
      if (url.protocol !== 'https:' || url.username || url.password || /(^|\.)(localhost|local)$/i.test(host)) throw new Error('Gemini 参考图需要公网 HTTPS 地址或上传图片');
      const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
      if (!addresses.length || addresses.some(a => blockedAddress(a.address))) throw new Error('不能读取内网参考图');
      const response = await downloadPublicImage(url, addresses[0].address, max);
      if (response.status >= 300 && response.status < 400) {
        if (!response.location) throw new Error('参考图重定向无效');
        url = new URL(response.location, url); continue;
      }
      downloaded = response.bytes; declared = response.mime; break;
    }
    if (!downloaded) throw new Error('参考图重定向次数过多');
    bytes = downloaded;
  }
  const mime = detectedMediaMime(bytes, declared);
  if (!bytes.length || bytes.length > max || !['image/png', 'image/jpeg', 'image/webp'].includes(mime || '')) throw new Error('FunAI 参考图必须是有效的 PNG、JPEG 或 WebP');
  return { mimeType: mime!, data: bytes.toString('base64') };
}

export function validateFunAiImageRequest(model: string, request: SpecificationRequest, route?: ConfiguredRoute) {
  const known = funAiModelKind(model);
  const protocol = route?.funai?.protocol;
  if (known === 'video' || (route?.funai ? protocol !== 'images' && protocol !== 'gemini' : !known)) throw new Error('FunAI 图片模型未适配');
  const limits = route?.funai ? route.limits : funAiModelLimits(model);
  const mismatch = routingMismatches(limits, { ...request.input, images: request.images.length }, 'image');
  if (mismatch.length) throw new Error('FunAI：' + mismatch.join('；'));
  const gemini = protocol ? protocol === 'gemini' : isFunAiGeminiImage(model);
  if (gemini && request.input.quality) throw new Error('Gemini 图片不支持 quality 参数');
  if (route?.funai && request.input.quality && !limits.qualities.includes(request.input.quality)) throw new Error('当前图片模型未开放此质量档位');
  if (request.body.output_format !== undefined && (gemini || !['png', 'jpeg', 'webp'].includes(request.body.output_format))) {
    throw new Error('此 FunAI 图片请求不支持该 output_format');
  }
  return gemini;
}

export function buildFunAiImageRequest(model: string, request: SpecificationRequest, inline: { mimeType: string; data: string }[], route?: ConfiguredRoute) {
  const gemini = validateFunAiImageRequest(model, request, route);
  if (gemini && inline.length !== request.images.length) throw new Error('Gemini 参考图数量不一致');
  const parts = [{ text: request.prompt }, ...inline.map(inlineData => ({ inlineData }))];
  const defaults = route?.funai ? route.limits.qualities : ['medium'];
  const quality = request.input.quality || (defaults.includes('medium') ? 'medium' : defaults[0]);
  const payload: any = gemini ? { contents: [{ role: 'user', parts }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'],
    imageConfig: { aspectRatio: request.input.ratio, imageSize: request.input.resolution.toUpperCase() } } }
    : { model, prompt: request.prompt, aspect_ratio: request.input.ratio, output_resolution: request.input.resolution.toUpperCase(),
      ...(quality ? { quality } : {}), n: 1, ...(request.images.length ? { images: request.images.map(reference) } : {}) };
  if (request.body.output_format !== undefined) payload.output_format = request.body.output_format;
  return { path: gemini ? '/v1beta/models/' + encodeURIComponent(model) + ':generateContent' : '/v1/videos', body: payload };
}

export async function generateFunAiImage(channel: FunAiChannel, model: string, request: SpecificationRequest,
  fetchImpl: typeof fetch, onSubmitted: (id: string) => void, wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
  route?: ConfiguredRoute) {
  const gemini = validateFunAiImageRequest(model, request, route);
  const inline = [];
  if (gemini) for (const source of request.images) inline.push(await funAiInlineImage(source));
  const { path, body: payload } = buildFunAiImageRequest(model, request, inline, route);
  const response = await fetchImpl(funAiBaseUrl(channel.baseUrl) + path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + channel.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(channel.timeout || 120_000), redirect: 'error',
  });
  const raw = await readFunAiSubmission(response, channel, '图片提交', gemini);
  if (gemini) {
    const image = raw?.candidates?.[0]?.content?.parts?.find((part: any) => part.inlineData?.data)?.inlineData;
    if (!image && raw?.error) throw funAiSubmissionError(raw, response.status, response.headers, channel, 'Gemini 图片提交');
    if (!image) throw new FunAiApiError('Gemini 未返回图片，请核实原请求', 502, true);
    const valid = await funAiInlineImage('data:' + image.mimeType + ';base64,' + image.data);
    const imageUrl = 'data:' + valid.mimeType + ';base64,' + valid.data;
    return { imageUrl, reportedImageUrl: '[inline image]', taskId: '', raw: {} };
  }
  const id = funAiReceiptId(raw);
  onSubmitted(id);
  if (['failed', 'cancelled', 'completed'].includes(raw.status)) {
    const task = normalizeFunAiTask(raw, channel, id, 'image');
    if (task.status !== 'completed') throw new FunAiApiError(task.error || 'FunAI 图片任务 ' + id + ' 已结束，未提供失败详情', 0, false, true);
    if (task.resultUrl) return { imageUrl: task.resultUrl, reportedImageUrl: task.resultUrl, taskId: id, raw: {} };
  }
  const deadline = Date.now() + 20 * 60_000; let failures = 0;
  while (Date.now() < deadline) {
    let task: ReturnType<typeof normalizeFunAiTask>;
    try { task = await pollFunAiTask(channel, id, fetchImpl, 'image'); failures = 0; }
    catch (error: any) {
      if (error instanceof FunAiApiError && ![429, 500, 502, 503].includes(error.status)) throw error;
      if (++failures > 5) throw new FunAiApiError(transportDiagnostic('FunAI', '图片查询；保留原任务继续查询', error, channel.apiKey), 502, true);
      await wait(Math.min(30_000, 1000 * 2 ** failures) + Math.random() * 500); continue;
    }
    if (['failed', 'cancelled'].includes(task.status)) throw new FunAiApiError(task.error || 'FunAI 图片生成失败', 0, false, true);
    if (task.status === 'completed' && task.resultUrl) return { imageUrl: task.resultUrl, reportedImageUrl: task.resultUrl, taskId: id, raw: {} };
    await wait(5000);
  }
  throw new FunAiApiError('FunAI 图片原任务仍在处理中', 0, true);
}
import { responseDiagnostic, upstreamDiagnostic, diagnosticJson, transportDiagnostic } from './upstreamDiagnostic.js';
