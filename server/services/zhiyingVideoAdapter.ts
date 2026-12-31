import { mediaFetch, edgeTransport } from './mediaTransport.js';
import { originalZhiyingTransport } from './zhiyingTransport.js';
import { compressReferenceImage } from './referenceImageCompression.js';
import type { ZhiyingTransport } from '../../shared/zhiyingModelConfiguration.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { sanitizedGenerationReason } from '../../shared/generationErrorPrivacy.js';
import type { ZhiyingModelProfile } from '../../shared/zhiyingModelConfiguration.js';
import type { RoutingInput } from '../../shared/modelRouting.js';
import {
  isZhiyingVideoModel, validateZhiyingVideoInput, zhiyingApiBase, zhiyingVideoSpec, type ZhiyingVideoModel,
} from '../../shared/zhiyingVideo.js';
import { detectedMediaMime } from './privateMediaStore.js';
import { downloadPublicMedia } from './publicImageDownload.js';
import { publicReferenceRoot } from './publicReferenceService.js';
import { ownsUpload, uploadPath } from './uploadAccess.js';
import { upstreamDiagnostic } from './upstreamDiagnostic.js';
import { probeVideoBufferDuration, probeAudioBufferDuration } from './videoDurationProbe.js';

type Channel = { baseUrl: string; apiKey: string; timeout?: number | null; type?: string };
import { normalizeZhiyingReferencePrompt } from '../../shared/zhiyingReferences.js';
type Kind = 'image' | 'video' | 'audio';
type Stage = '上传素材' | '创建任务' | '查询原任务' | '保存原结果';
type Input = Partial<Omit<RoutingInput, 'images' | 'videos' | 'audios'>> & { images?: string[]; videos?: string[]; audios?: string[] };
type Request = { model: string; prompt: string; input: Input; publicBaseUrl?: string };
type Payload = {
  model: string; prompt: string; duration: number; resolution: string; aspect_ratio: string;
  reference_images?: string[]; reference_videos?: string[]; reference_audios?: string[];
  reference_video_duration_total?: number;
  generate_audio?: boolean;
  reference_mode?: 'multi_reference'; reference_image_processing?: 'direct';
};
export type ZhiyingVideoTask = {
  taskId: string; status: 'pending' | 'processing' | 'completed' | 'failed'; upstreamStatus: string;
  progress?: number; error?: string; resultUrl?: string; costPoints?: number; chargedPoints?: number;
  refundedPoints?: number; refunded?: boolean;
};
const MiB = 1024 * 1024;
const maxResultBytes = 256 * MiB;
const extensions: Record<string, string> = {
  'image/png': 'png', 'image/gif': 'gif', 'image/jpeg': 'jpg', 'image/avif': 'avif', 'image/webp': 'webp',
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'audio/webm': 'webm',
  'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'audio/aac': 'aac',
};

export class ZhiyingApiError extends Error {
  readonly uncertain: boolean;
  constructor(message: string, readonly status = 0, readonly confirmedFailure = false,
    readonly code?: string, readonly requestId?: string, readonly retryAfterMs?: number) {
    super(message);
    this.name = 'ZhiyingApiError';
    this.uncertain = !confirmedFailure;
  }
}
export function isZhiyingChannel(channel: { type?: string } | undefined | null) {
  return channel?.type === 'zhiying';
}

function cleanScalar(value: unknown, key: string): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return;
  const text = key ? value.split(key).join('[密钥已隐藏]') : value;
  return sanitizedGenerationReason(text).slice(0, 250);
}
function retryDelay(response: Response): number | undefined {
  const raw = response.headers.get('retry-after');
  if (!raw) return;
  const ms = /^\d+$/.test(raw) ? Number(raw) * 1000 : Date.parse(raw) - Date.now();
  if (Number.isFinite(ms) && ms > 0) return Math.min(ms, 2_147_483_647);
}

function failure(channel: Channel, stage: Stage, response: Response, raw: any, reason: string, confirmed = false) {
  const envelope = raw?.error;
  const code = cleanScalar(envelope?.code ?? (typeof raw?.code === 'string' ? raw.code : undefined), channel.apiKey);
  const id = cleanScalar(envelope?.request_id || raw?.request_id || response.headers.get('x-request-id'), channel.apiKey);
  const upstreamMsg = [envelope?.message, raw?.message, raw?.msg, raw?.detail]
    .find((v): v is string => typeof v === 'string' && v.trim().length > 0);
  const detail = { code, message: upstreamMsg ?? reason,
    detail: cleanScalar(envelope?.type, channel.apiKey) };
  return new ZhiyingApiError(upstreamDiagnostic('智赢', stage, detail, channel.apiKey, response.status, id),
    response.status, confirmed, code, id, retryDelay(response));
}

async function api(channel: Channel, stage: Stage, endpoint: string, init: RequestInit = {}) {
  const base = zhiyingApiBase(channel.baseUrl);
  if (!channel.apiKey?.trim()) throw new ZhiyingApiError('智赢渠道尚未设置 API Key', 0, stage !== '查询原任务');
  const headers = new Headers(init.headers);
  headers.set('Authorization', 'Bearer ' + channel.apiKey);
  let response: Response;
  try {
    response = await fetch(base + endpoint, { ...init, headers, redirect: 'error', cache: 'no-store',
      signal: AbortSignal.timeout(channel.timeout || 60_000) });
  } catch (err: any) {
    throw new ZhiyingApiError(upstreamDiagnostic('智赢', stage, { message: err?.message, code: err?.cause?.code || err?.name }, channel.apiKey),
      0, stage === '上传素材');
  }
  let raw;
  try { raw = await response.json(); }
  catch {
    const hint = stage === '创建任务' && response.status === 404 ? '，请核对当前上游目录中的型号和提交路径' : '';
    throw failure(channel, stage, response, null, '响应正文不完整或不是 JSON' + hint, stage === '上传素材');
  }
  return { response, raw };
}

async function boundedLocalFile(rootDir: string, relative: string, limit: number): Promise<Buffer> {
  if (!relative || relative.includes('\\') || relative.includes('\0') || relative.includes(':') ||
    relative.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('参考素材路径无效');
  const root = await fs.realpath(rootDir);
  let file: string;
  try { file = await fs.realpath(path.resolve(root, relative)); } catch { throw new Error('本站参考素材已不存在'); }
  if (!file.startsWith(root + path.sep)) throw new Error('参考素材路径无效');
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || !stat.size || stat.size > limit) throw new Error('参考素材为空或超过大小限制');
    return await handle.readFile();
  } finally { await handle.close(); }
}

async function readReference(source: string, kind: Kind, limit: number, publicBase?: string, userId?: number) {
  if (typeof source !== 'string' || !source.length) throw new Error('参考素材地址无效');
  let bytes: Buffer;
  let declared = '';
  if (source.startsWith('data:')) {
    const comma = source.indexOf(',');
    const header = comma > 0 && comma < 100 ? /^data:([^;,]+);base64$/i.exec(source.slice(0, comma)) : null;
    if (!header || source.length - comma - 1 > Math.ceil(limit / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(source.slice(comma + 1))) throw new Error('内联素材格式无效或超过大小限制');
    declared = header[1].toLowerCase();
    if (!declared.startsWith(kind + '/')) throw new Error('参考素材声明类型与位置不符');
    bytes = Buffer.from(source.slice(comma + 1), 'base64');
  } else {
    const site = process.env.BACKEND_URL || publicBase;
    const relative = /^\/(?!\/)/.test(source);
    if (!relative && !/^https?:\/\//i.test(source)) throw new Error('参考素材必须为本站素材或公网 HTTP/HTTPS 链接');
    const parsed = new URL(source, 'https://local.invalid');
    if (parsed.username || parsed.password) throw new Error('参考素材地址不能包含账号密码');
    const local = relative || (site && parsed.origin === new URL(site).origin);
    const resource = local ? uploadPath(parsed.pathname) : null;
    const ext = path.extname(parsed.pathname).toLowerCase().slice(1);
    declared = Object.keys(extensions).find(mime => mime.startsWith(kind + '/') && extensions[mime] === ext) || '';
    if (local && parsed.pathname.startsWith('/api/media/')) {
      const id = /^\/api\/media\/([a-f0-9-]{36})$/.exec(parsed.pathname)?.[1];
      const { privateMediaStore } = await import('../routes/media.js');
      const store = privateMediaStore(), media = id ? store.get(id) : undefined;
      if (!media || !userId || media.user_id !== userId) throw new Error('参考素材不存在或无权访问');
      declared = media.mime;
      const file = await (await import('./r2PrivateFiles.js')).ensurePrivateFile(store.filePath(media));
      bytes = await boundedLocalFile(path.dirname(file), path.basename(file), limit);
    } else if (resource) {
      if (!(userId && ownsUpload(userId, resource))) {
        const { validMediaSignature } = await import('./mediaSignature.js');
        if (!validMediaSignature(resource, parsed.searchParams.get('expires'), parsed.searchParams.get('signature'))) {
          throw new Error('参考素材不存在或无权访问');
        }
      }
      await (await import('./r2WorkingFiles.js')).prepareStoredReference(resource);
      bytes = await boundedLocalFile(path.resolve('data/uploads'), resource.slice('/uploads/'.length), limit);
    } else if (local && parsed.pathname.startsWith('/reference-assets/')) {
      const filename = parsed.pathname.slice('/reference-assets/'.length);
      if (!/^[0-9a-f-]{36}\.[a-z0-9]{2,5}$/i.test(filename)) throw new Error('本站公开素材地址无效');
      await (await import('./r2WorkingFiles.js')).ensureWorkingFile('/reference-assets/'+filename);
      bytes = await boundedLocalFile(publicReferenceRoot(), filename, limit);
    } else {
      if (relative) throw new Error('无法识别本站参考素材地址');
      bytes = await downloadPublicMedia(source, AbortSignal.timeout(60_000), limit, kind);
    }
  }
  let mime = detectedMediaMime(bytes, declared);
  if (mime === 'video/mp4' && bytes.subarray(8, 12).toString() === 'qt  ') mime = 'video/quicktime';
  if (bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0) mime = 'audio/aac';
  if (!bytes.length || bytes.length > limit || !mime?.startsWith(kind + '/') || !extensions[mime]) throw new Error('参考素材内容类型与位置不符、为空或超过大小限制');
  return { bytes, mime };
}

/** Upload only user-authorized bytes. No upstream file ID supplied by a user may cross the shared channel account. */
export async function prepareZhiyingVideo(channel: Channel, request: Request, options: { userId?: number; profile?: ZhiyingModelProfile; website?: boolean } = {}): Promise<Payload> {
  const { model, prompt, input } = request;
  if (!options.profile && !isZhiyingVideoModel(model)) throw new Error('智赢未接入该型号');
  const profile = options.profile;
  const { limits } = profile ?? zhiyingVideoSpec(model as ZhiyingVideoModel);
  const defaultDuration = limits.defaultSeconds;
  const images = input.images ?? [], videos = input.videos ?? [], audios = input.audios ?? [];
  for (const group of [images, videos, audios]) if (!Array.isArray(group) || group.some(item => typeof item !== 'string' || !item)) throw new Error('参考素材列表无效');
  const requestedResolution = input.resolution ?? limits.resolutions[0];
  const resolution = limits.resolutions.find(r => r.toLowerCase() === requestedResolution.toLowerCase()) ?? requestedResolution;
  const duration = input.seconds ?? defaultDuration, ratio = input.ratio ?? limits.ratios[0];
  const invalid = validateZhiyingVideoInput(model, prompt, { ...input, seconds: duration, resolution, ratio, outputs: input.outputs ?? 1,
    firstFrame: input.firstFrame ?? false, lastFrame: input.lastFrame ?? false, images: images.length, videos: videos.length, audios: audios.length }, profile);
  if (invalid.length) throw new Error(invalid.join('；'));
  const payload: Payload = { model, prompt: normalizeZhiyingReferencePrompt(prompt), resolution, duration, aspect_ratio: ratio };
  let videoSeconds = 0, audioSeconds = 0, avSeconds = 0, totalBytes = 0;
  if (profile?.distinctReferences && [images, videos, audios].some(values => new Set(values).size !== values.length))
    throw new Error('同类参考素材不能重复');
  // Model-specific file caps can be tighter than the site's upload store.
  // Keep direct processing byte-for-byte when it already fits. Remote media
  // still passes the original ownership, download and cumulative checks.
  let remaining = profile?.totalBytes ?? Infinity;
  if (options.website && images.length && Number.isFinite(remaining)) {
    for (const src of [...videos, ...audios]) {
      if (src.startsWith('data:')) remaining -= Buffer.byteLength(src.slice(src.indexOf(',') + 1), 'base64');
    }
  }
  // Images are uploaded first. Their own combined cap need not include audio or video.
  remaining = Math.min(remaining, profile?.imagesTotalBytes ?? Infinity);
  for (const [kind, values, field] of [
    ['image', images, 'reference_images'], ['video', videos, 'reference_videos'], ['audio', audios, 'reference_audios'],
  ] as const) {
    if (!values.length) continue;
    const fileIds: string[] = [];
    const maxBytes = profile?.fileMaxBytes[kind] ?? (kind === 'image' ? 20 * MiB : 100 * MiB);
    for (const [index, source] of values.entries()) {
      try {
        const fitImage = kind === 'image' && options.website;
        let { bytes, mime } = await readReference(source, kind, fitImage ? Math.max(maxBytes, 20 * MiB) : maxBytes, request.publicBaseUrl, options.userId);
        if (fitImage) {
          const cap = Math.min(maxBytes, Math.floor((remaining - totalBytes) / (images.length - index)));
          if (cap <= 0) throw new Error('参考素材合计大小超过该型号上限');
          const allowed = profile?.imageFormats;
          if (bytes.length > cap || (allowed && !allowed.includes(extensions[mime]))) {
            const format = (['jpeg', 'webp', 'png'] as const).find(f => !allowed || allowed.includes(extensions['image/' + f]));
            if (!format) throw new Error('此型号要求参考素材格式为 ' + allowed!.join(' / '));
            try {
              bytes = (await compressReferenceImage(bytes, 4096, cap, format)).data;
              mime = 'image/' + format;
            } catch { throw new Error('参考图片无法转换为 ' + format + ' 或压缩至该型号限制的 ' + cap + ' 字节以内'); }
          }
        }
        totalBytes += bytes.length;
        if (kind === 'image' && profile?.imagesTotalBytes && totalBytes > profile.imagesTotalBytes)
          throw new Error('参考图片合计大小超过该型号上限');
        if (profile?.totalBytes && totalBytes > profile.totalBytes) throw new Error('参考素材合计大小超过该型号上限');
        const formats = kind === 'audio' ? profile?.audioFormats : kind === 'video' ? profile?.videoFormats : profile?.imageFormats;
        if (formats && !formats.includes(extensions[mime])) throw new Error('此型号要求参考素材格式为 ' + formats.join(' / '));
        if (kind === 'audio' && (profile?.audioDurationMin || profile?.audioDurationMax || profile?.audioDurationTotalMax)
          || kind === 'video' && ((profile?.videoDurationTotal ?? model === 'sd-2.5-fullblood') || profile?.videoDurationMin !== undefined || profile?.videoDurationMax !== undefined || profile?.videoDurationTotalMax !== undefined) || kind !== 'image' && profile?.avDurationMax) {
          // Probe the bytes being uploaded, never a second fetch of a possibly changed URL.
          const seconds = await (kind === 'audio' ? probeAudioBufferDuration(bytes) : probeVideoBufferDuration(bytes));
          if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('无法确认参考素材时长');
          if (kind === 'video' && profile?.videoDurationMin !== undefined && seconds < profile.videoDurationMin)
            throw new Error('每段参考视频不能少于 ' + profile.videoDurationMin + ' 秒');
          if (kind === 'video' && profile?.videoDurationMax !== undefined && seconds > profile.videoDurationMax)
            throw new Error('每段参考视频不能超过 ' + profile.videoDurationMax + ' 秒');
          if (kind === 'audio') {
            audioSeconds += seconds;
            if (profile?.audioDurationMin && seconds < profile.audioDurationMin) throw new Error('每段参考音频不能少于 ' + profile.audioDurationMin + ' 秒');
            if (profile?.audioDurationMax && seconds > profile.audioDurationMax) throw new Error('每段参考音频不能超过 ' + profile.audioDurationMax + ' 秒');
            if (profile?.audioDurationTotalMax && audioSeconds > profile.audioDurationTotalMax) throw new Error('参考音频总时长不能超过 ' + profile.audioDurationTotalMax + ' 秒');
          }
          if (kind === 'video') videoSeconds += seconds;
          if (profile?.videoDurationTotalMax !== undefined && videoSeconds > profile.videoDurationTotalMax)
            throw new Error('参考视频总时长不能超过 ' + profile.videoDurationTotalMax + ' 秒');
          avSeconds += seconds;
          if (profile?.avDurationMax && avSeconds > profile.avDurationMax) throw new Error('参考音视频总时长不能超过 ' + profile.avDurationMax + ' 秒');
        }
        const form = new FormData();
        form.set('file', new Blob([new Uint8Array(bytes)], { type: mime }), 'reference.' + extensions[mime]);
        const { response, raw } = await api(channel, '上传素材', '/v1/files', { method: 'POST', body: form });
        // The upload operation documents the file_ ID but omits the JSON response schema.
        const ids = [raw?.id, raw?.file_id].filter(id => id !== undefined);
        if (response.status !== 201 || raw?.error || !ids.length || ids.some(id =>
          typeof id !== 'string' || id !== ids[0] || !/^file_[A-Za-z0-9_-]{1,250}$/.test(id))) {
          throw failure(channel, '上传素材', response, raw, '上传未取得已验收文件 ID', true);
        }
        if (profile?.distinctReferences && fileIds.includes(ids[0])) throw new Error('同类参考文件编号重复');
        fileIds.push(ids[0]);
      } catch (error: any) {
        throw new ZhiyingApiError(field + '[' + (index + 1) + '] ' + sanitizedGenerationReason(error.message, [channel.apiKey]),
          error.status, true, error.code, error.requestId, error.retryAfterMs);
      }
    }
    payload[field] = fileIds;
  }
  if (videoSeconds > 0 && (profile?.videoDurationTotal ?? model === 'sd-2.5-fullblood')) payload.reference_video_duration_total = Math.round(videoSeconds * 1000) / 1000;
  return payload;
}

function validTaskId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,255}$/.test(id) && !/^(image|file)_/.test(id);
}
// Rush may return its dedicated download path from the unified task query.
function rushContentPath(taskId: string, transport: ZhiyingTransport, model?: string) {
  if (model === 'happywan-rush' && transport.createPath === '/v1/generations'
    && /^video_happywanrush_[A-Za-z0-9_-]{24}$/.test(taskId))
    return '/v1/happywan-rush/generations/' + taskId + '/content';
}
function signedResult(raw: unknown, base: string, taskId: string, transport: ZhiyingTransport, model?: string): string | undefined {
  if (typeof raw !== 'string' || !raw) return;
  try {
    const url = new URL(raw, base);
    if (url.protocol !== 'https:' || url.username || url.password) return;
    const expected = transport.queryPath.replace('{task_id}', taskId) + '/content';
    const rush = rushContentPath(taskId, transport, model);
    if (rush && url.origin === new URL(base).origin && url.pathname === rush
      && (raw.split('?')[0] === rush || raw.split('?')[0] === base + rush)) return url.href;
    if (!/^https:\/\//i.test(raw) && (raw.split('?')[0] !== expected || url.origin !== new URL(base).origin)) return;
    if (url.origin === new URL(base).origin && url.pathname.endsWith('/content') && url.pathname !== expected) return;
    return url.href;
  } catch { return; }
}
function parseTask(channel: Channel, stage: Stage, response: Response, raw: any, expectedId?: string, model?: string, transport = originalZhiyingTransport()): ZhiyingVideoTask {
  const full26 = transport.createPath === '/v1/seedance26-line1-full/generations';
  if (full26 && raw?.id != null && raw?.task_id != null && raw.id !== raw.task_id)
    throw failure(channel, stage, response, raw, '回执 id 与 task_id 冲突，需核实原任务');
  const id = raw?.id ?? (full26 && /^video_sd26f1_[A-Za-z0-9_-]{24}$/.test(raw?.task_id) ? raw.task_id : undefined);
  const identified = validTaskId(id) && (!expectedId || id === expectedId) && (!raw.object || raw.object === 'video') &&
    (!raw.model || (model ? raw.model === model : isZhiyingVideoModel(raw.model)));
  // An upstream or gateway error may carry a valid task envelope. Retain the receipt and ask
  // that task for its authoritative state. A 409 may name a different request with the same key.
  if (stage === '创建任务' && identified && !response.ok && response.status !== 409 && raw.object === 'video' && typeof raw.status === 'string') {
    return { taskId: id, upstreamStatus: '创建响应待核实', status: 'pending',
      error: failure(channel, stage, response, raw, '创建回执含有效任务编号及异常 HTTP 状态，继续查询原任务').message };
  }
  if (!identified || !response.ok) {
    // A structured rejection and no competing task evidence. Conflict can refer to a prior accepted task.
    const errCode = typeof raw?.error?.code === 'string' ? raw.error.code.trim() : '';
    const errMsg = typeof raw?.error?.message === 'string' ? raw.error.message.trim() : '';
    const documentedRejection = [400, 402, 403, 404, 413, 415, 422, 429].includes(response.status)
      || (response.status === 401 && Boolean(errCode))
      || (response.status === 503 && (
        ['通道暂不可用', '暂不可用', '服务暂不可用', '模型暂不可用'].includes(errMsg)
        || ['origin_draining', 'channel_unavailable', 'service_unavailable', 'no_available_channel', 'model_unavailable'].includes(errCode)
      ));
    const rejection = stage === '创建任务' && documentedRejection && !id && !raw?.task_id && !raw?.data?.id && !raw?.data?.task_id && !raw?.submission_id && !raw?.data?.status && !raw?.submission_uncertain &&
      !raw?.status && !!raw?.error && Boolean(errCode) && Boolean(errMsg);
    throw failure(channel, stage, response, raw, expectedId ? '查询回执缺少或不匹配原视频任务标识' : '创建回执缺少可确认的视频任务标识', rejection);
  }
  const state = typeof raw.status === 'string' ? raw.status : '';
  const upstreamStatus = cleanScalar(state, channel.apiKey) || '未提供状态';
  const task: ZhiyingVideoTask = { taskId: id, upstreamStatus, status: 'pending' };
  if (['failed','canceled'].includes(state)) {
    task.status = 'failed';
    task.error = failure(channel, stage, response, raw,
      state === 'canceled' ? '原视频任务已取消，上游未提供具体原因' : '原视频任务失败，上游未提供具体原因').message;
  } else if (state === 'succeeded') {
    task.status = 'completed';
    task.progress = 100;
    if (!['retrieving','delayed'].includes(raw.delivery_status)) {
      const link = raw.result_url || transport.contentPath?.replace('{task_id}', id);
      task.resultUrl = signedResult(link, zhiyingApiBase(channel.baseUrl), id, transport, model || raw.model);
    }
  } else if (state === 'processing' || state === 'review') {
    task.status = 'processing';
  } else if (state !== 'queued' && state !== 'created') {
    task.error = failure(channel, stage, response, raw, '生成回执状态待核实：' + upstreamStatus).message;
  }
  for (const [from, to] of [['cost_points','costPoints'], ['charged_points','chargedPoints'], ['refunded_points','refundedPoints']] as const) {
    if (Number.isSafeInteger(raw[from]) && raw[from] >= 0) task[to] = raw[from];
  }
  if (typeof raw.refunded === 'boolean') task.refunded = raw.refunded;
  return task;
}

export async function createZhiyingVideo(channel: Channel, payload: Payload, key: string, approvedModel?: string, snapshot?: ZhiyingTransport) {
  if ((!isZhiyingVideoModel(payload?.model) && (!approvedModel || payload?.model !== approvedModel)) || typeof payload?.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,239}$/.test(payload.model) || typeof key !== 'string' || !/^[\x21-\x7e]{8,200}$/.test(key)) throw new ZhiyingApiError('智赢提交型号或幂等键无效', 0, true);
  const transport = originalZhiyingTransport(snapshot);
  const { response, raw } = await api(channel, '创建任务', transport.createPath, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(payload),
  });
  return parseTask(channel, '创建任务', response, raw, undefined, payload.model, transport);
}
export async function pollZhiyingVideo(channel: Channel, taskId: string, expectedModel?: string, snapshot?: ZhiyingTransport) {
  if (!validTaskId(taskId)) throw new ZhiyingApiError('智赢原任务编号无效');
  const transport = originalZhiyingTransport(snapshot);
  const { response, raw } = await api(channel, '查询原任务', transport.queryPath.replace('{task_id}', taskId));
  return parseTask(channel, '查询原任务', response, raw, taskId, expectedModel, transport);
}

export async function fetchZhiyingVideoContent(channel: Channel, taskId: string, resultUrl?: string, model?: string, snapshot?: ZhiyingTransport): Promise<Buffer> {
  if (!validTaskId(taskId)) throw new ZhiyingApiError('智赢原任务编号无效');
  const transport = originalZhiyingTransport(snapshot);
  const base = zhiyingApiBase(channel.baseUrl);
  const refresh = async () => {
    const task = await pollZhiyingVideo(channel, taskId, model, transport);
    if (task.status !== 'completed' || !task.resultUrl) throw new ZhiyingApiError('原视频尚未返回可保存的签名链接');
    return task.resultUrl;
  };
  const source = resultUrl ? signedResult(resultUrl, base, taskId, transport, model) : await refresh();
  if (!source) throw new ZhiyingApiError('原视频结果链接格式无效');
  const download = async (url: string) => {
    // Only the exact provider content endpoint can receive the channel key.
    // Never forward it to a CDN or an arbitrary result URL.
    const rush = rushContentPath(taskId, transport, model);
    if ((transport.contentPath && url === base + transport.contentPath.replace('{task_id}', taskId))
      || (rush && url === base + rush)) {
      const res = await mediaFetch(url, { headers: { Authorization: 'Bearer ' + channel.apiKey },
        redirect: 'manual', signal: AbortSignal.timeout(60_000) });
      const location = res.headers.get('location');
      await res.body?.cancel();
      if (res.status !== 307 || !location) throw new ZhiyingApiError('智赢成片下载未返回有效跳转，HTTP ' + res.status, res.status);
      const target = new URL(location, url);
      if (target.protocol !== 'https:' || target.username || target.password) throw new ZhiyingApiError('智赢成片跳转地址无效');
      url = target.href;
    }
    if (edgeTransport.getStore()) {
      const res = await mediaFetch(url, {signal:AbortSignal.timeout(300_000)});
      if (!res.ok) throw new ZhiyingApiError('智赢成片下载 HTTP '+res.status,res.status);
      return Buffer.alloc(0);
    }
    return downloadPublicMedia(url, AbortSignal.timeout(300_000), maxResultBytes, 'video', true);
  };
  try {
    return await download(source);
  } catch (error: any) {
    const status = error instanceof ZhiyingApiError ? error.status : error?.httpStatus;
    if (![401,403,404,410].includes(status)) throw error;
    const fresh = await refresh();
    if (fresh === source) throw error;
    return download(fresh);
  }
}
