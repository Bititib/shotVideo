import { mediaFetch } from './mediaTransport.js';
import { createHash } from 'node:crypto';
import { MUYE_BASE_URL, type MuyeProfile } from '../../shared/muye.js';
import { defaultRoutingLimits, type ModelInputLimits, type MediaKind } from '../../shared/modelRouting.js';
import { upstreamDiagnostic } from './upstreamDiagnostic.js';

type Channel = { baseUrl: string; apiKey: string };
export function muyeBase(value: string) {
  if (value && !/^https:\/\/muye\.si(?:\/v1)?\/?$/i.test(value.trim())) throw new Error('牧野仅支持 https://muye.si 或 https://muye.si/v1');
  return MUYE_BASE_URL;
}
export function muyeCredential(c: Channel) {
  return createHash('sha256').update(muyeBase(c.baseUrl) + '\n' + c.apiKey.trim()).digest('hex');
}

export class MuyeError extends Error {
  constructor(message: string, readonly status = 0, readonly rejected = false) { super(message); }
}
const rejectedCodes: Record<number, string[]> = {
  400: ['invalid_parameter', 'model_not_found'],
  401: ['invalid_api_key'],
  402: ['insufficient_credits', 'key_credit_limit_reached'],
  403: ['key_disabled', 'key_expired', 'ip_not_allowed', 'model_not_allowed', 'account_disabled', 'open_api_disabled', 'forbidden'],
  429: ['rate_limited', 'too_many_active_tasks'],
};
function validId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-z0-9_-]{1,160}$/i.test(id);
}
function resultUrl(value: unknown) {
  if (typeof value !== 'string') throw new MuyeError('牧野尚未提供成品地址');
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.') ||
      /(?:^|\.)localhost$|\.local$|^[\d.]+$/.test(url.hostname)) throw new MuyeError('牧野成品地址无效');
  return url.href;
}

type Creation = { path: string; body: Record<string, unknown> };
async function request(c: Channel, path: string, post?: { key: string; body: Creation['body'] }) {
  const url = muyeBase(c.baseUrl) + path;
  const action = post ? '提交' : '查询';
  let res: Response, raw: any;
  try {
    res = await fetch(url, {
      method: post ? 'POST' : 'GET', redirect: 'error',
      headers: { Authorization: 'Bearer ' + c.apiKey.trim(), ...(post ? { 'Content-Type': 'application/json', 'Idempotency-Key': post.key } : {}) },
      body: post ? JSON.stringify(post.body) : undefined,
      signal: AbortSignal.timeout(post && path.startsWith('/images/') ? 210_000 : post ? 120_000 : 30_000),
    });
    raw = await res.json();
  } catch {
    throw new MuyeError('牧野' + action + '未收到有效 JSON 回执');
  }
  if (res.ok && raw && (!raw.error || (validId(raw.id) && ['failed','canceled','cancelled'].includes(raw.status)))) return raw;
  const code = raw?.error?.code;
  const message = String(raw?.error?.message || '');
  const hint = message.match(/(?:\/v1\/tasks\/|(?:任务编号|任务\s*ID|task[_ ]?id)\s*[:：=]\s*["'\x60]?)([a-z0-9_-]{4,160})(?![a-z0-9_-])/i)?.[1];
  const receipt = raw?.task_id ?? raw?.taskId ?? raw?.error?.task_id ?? raw?.error?.taskId ??
    raw?.error?.details?.taskId ?? raw?.error?.details?.task_id ?? raw?.data?.task_id ?? hint;
  if (post && path.startsWith('/images/') && res.status === 504 && code === 'task_timeout' && validId(receipt)) {
    return { task_id: receipt };
  }
  // Only a documented rejection of this POST without evidence of acceptance can release the reservation.
  const evidence = receipt || raw?.id || raw?.video_id || raw?.data || raw?.status || raw?.error?.id || raw?.task ||
    raw?.error?.task || raw?.error?.video_id || raw?.error?.data || raw?.taskId || raw?.video_url || raw?.url || res.headers.get('location') || res.headers.get('x-task-id');
  const rejected = !!post && !evidence && !!rejectedCodes[res.status]?.includes(code);
  throw new MuyeError(upstreamDiagnostic('牧野', rejected ? '明确拒绝' : action, raw, c.apiKey, res.status,
    res.headers.get('x-request-id') || raw?.error?.request_id), res.status, rejected);
}

const strings = (x: unknown): string[] => Array.isArray(x) ? [...new Set(x.filter(v => typeof v === 'string' && v.trim() && v.length <= 80))] : [];
function profileFor(row: any): MuyeProfile {
  const p = row.parameters || {};
  const count = (n:unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
  const modes: MuyeProfile['modes'] = {};
  for (const [key, value] of Object.entries(row.constraints || {})) {
    const c = value as any;
    const mode = c?.mode || key;
    if (!['text-to-video','image-to-video','first-last-frame-to-video','reference-to-video'].includes(mode) || !c) continue;
    modes[mode] = {
      ratios:strings(c.supportedAspectRatios),
      seconds:Array.isArray(c.supportedDurationSeconds) ? c.supportedDurationSeconds.filter((v:number) => count(v) && v <= 3600) : [],
      minSeconds:count(c.minimumDurationSeconds ?? c.minDurationSeconds), maxSeconds:count(c.maximumDurationSeconds ?? c.maxDurationSeconds),
      minImages:count(c.minimumImageCount), maxImages:count(c.maximumImageCount),
      minVideos:count(c.minimumVideoCount), maxVideos:count(c.maximumVideoCount),
      minAudios:count(c.minimumAudioCount), maxAudios:count(c.maximumAudioCount),
    };
  }
  return {capabilities:strings(row.capabilities), modes, promptMaxLength:count(p.promptMaxLength) || undefined, ratios:strings(p.aspectRatios)};
}

function limitsFor(row: any): ModelInputLimits {
  const limits = defaultRoutingLimits(), p = row.parameters || {}, modes = strings(row.capabilities);
  const video = row.type === 'video';
  const constraints: any[] = Object.values(row.constraints || {}).filter(v => v && typeof v === 'object');
  const values = (key: string) => constraints.flatMap(c => Array.isArray(c[key]) ? c[key] : [c[key]])
    .filter(n => Number.isSafeInteger(n) && n > 0 && n <= 3600);
  const ratios = strings([...strings(p.aspectRatios), ...constraints.flatMap(c => strings(c.supportedAspectRatios))]);
  if (ratios.length) limits.ratios = ratios;
  const resolutions = strings(p.resolutions);
  limits.resolutions = resolutions.length ? resolutions : ['default'];
  if (!video) {
    limits.minImages = modes.includes('image-to-image') && !modes.includes('text-to-image') ? 1 : 0;
    limits.maxImages = modes.includes('image-to-image') ? 1 : 0;
    return limits;
  }
  const seconds = [...new Set(values('supportedDurationSeconds'))].sort((a,b) => a-b);
  const mins = [...values('minimumDurationSeconds'), ...values('minDurationSeconds')];
  const maxes = [...values('maximumDurationSeconds'), ...values('maxDurationSeconds')];
  const discrete = seconds.length && constraints.every(c => c.supportedDurationSeconds?.length);
  if (discrete) limits.duration = { mode: seconds.length === 1 ? 'fixed' : 'options', min: seconds[0], max: seconds[seconds.length-1], step: 1, values: seconds };
  else if (mins.length && maxes.length) limits.duration = { mode: 'range', min: Math.min(...mins, ...seconds), max: Math.max(...maxes, ...seconds), step: 1, values: [] };
  limits.lastFrame = modes.includes('first-last-frame-to-video');
  limits.firstFrame = limits.lastFrame || modes.includes('image-to-video');
  limits.minImages = modes.includes('text-to-video') || modes.includes('reference-to-video') ? 0 : modes.includes('image-to-video') ? 1 : limits.lastFrame ? 2 : 0;
  limits.maxImages = Math.min(100, Math.max(limits.lastFrame ? 2 : limits.firstFrame || modes.includes('reference-to-video') ? 1 : 0, ...values('maximumImageCount')));
  limits.maxVideos = Math.min(100, Math.max(0, ...values('maximumVideoCount')));
  if (modes.includes('audio-input')) limits.maxAudios = Math.min(100, Math.max(1, ...values('maximumAudioCount'), Number(p.audioLimits?.maximumCount) || 0));
  return limits;
}

export async function muyeCatalog(c: Channel) {
  if (!c.apiKey.trim()) throw new Error('请先保存牧野 API Key');
  const payload = await request(c, '/models');
  if (!Array.isArray(payload?.data)) throw new Error('牧野模型目录格式异常');
  const seen = new Set<string>();
  const rows: {id: string; name: string; kind: MediaKind; muye: MuyeProfile; limits: ModelInputLimits}[] = [];
  for (const row of payload.data) {
    if (!['image', 'video'].includes(row?.type) || typeof row.id !== 'string' || !/^[\w][\w.:-]{0,159}$/.test(row.id)
      || Object.hasOwn(Object.prototype, row.id) || row.id === 'prototype') continue;
    if (seen.has(row.id)) throw new Error('牧野目录型号重复，请核对上游');
    seen.add(row.id);
    rows.push({id:row.id, name: typeof row.name === 'string' ? row.name.trim().slice(0,120) : row.id, kind:row.type, muye:profileFor(row), limits:limitsFor(row)});
  }
  return rows;
}

type Input = { model:string; prompt:string; ratio:string; resolution:string; seconds:number;
  images:string[]; videos:string[]; audios:string[]; firstFrame?:string; lastFrame?:string; options?:Record<string,unknown> };
function validateMode(kind: MediaKind, i: Input, profile: MuyeProfile) {
  if (profile.promptMaxLength && Array.from(i.prompt).length > profile.promptMaxLength)
    throw new Error('提示词长度超过上限 ' + profile.promptMaxLength);
  const caps = profile.capabilities;
  const images = i.images.length + Number(!!i.firstFrame) + Number(!!i.lastFrame);
  const videos = i.videos.length, audios = i.audios.length;
  const modes = kind === 'image' ? [images ? 'image-to-image' : 'text-to-image']
    : i.lastFrame ? ['first-last-frame-to-video'] : i.firstFrame ? ['image-to-video']
    : videos || audios ? ['reference-to-video'] : !images ? ['text-to-video']
    : images === 1 ? ['image-to-video','reference-to-video'] : ['reference-to-video','image-to-video'];
  if (audios && !caps.includes('audio-input')) throw new Error('此型号不支持参考音频');
  if (profile.ratios.length && !profile.ratios.includes(i.ratio)) throw new Error('该型号不支持所选画幅');
  for (const mode of modes) {
    if (caps.length && !caps.includes(mode)) continue;
    const m = profile.modes[mode];
    if (!m) return mode;
    if (m.ratios.length && !m.ratios.includes(i.ratio) || m.seconds.length && !m.seconds.includes(i.seconds)) continue;
    const within = (v:number, min?:number, max?:number) => v >= (min ?? 0) && v <= (max ?? Infinity);
    if (within(images,m.minImages,m.maxImages) && within(videos,m.minVideos,m.maxVideos) &&
        within(audios,m.minAudios,m.maxAudios) && within(i.seconds,m.minSeconds,m.maxSeconds)) return mode;
  }
  throw new Error('当前生成模式不支持所选素材、时长或画幅');
}

export function buildMuyeRequest(kind: MediaKind, input: Input, profile?: MuyeProfile): Creation {
  const { model, prompt, ratio, resolution, seconds, images, videos, audios, firstFrame, lastFrame, options = {} } = input;
  const body: Creation['body'] = { model, prompt, aspect_ratio: ratio };
  const mode = profile && validateMode(kind,input,profile);
  if (options.mode && options.mode !== mode) throw new Error('所选生成模式与素材不匹配');
  if (options.quality || options.mask || options.background || options.output_format || options.output_compression)
    throw new Error('牧野当前未配置该可选参数，请检查质量、蒙版、背景或输出格式');
  if (kind === 'video' && mode) body.mode = mode;
  if (resolution && resolution !== 'default') body.resolution = resolution;
  if (images.length) body.images = images;
  if (kind === 'image') {
    if (videos.length || audios.length || firstFrame || lastFrame) throw new Error('牧野图片只接受参考图片');
    return { path: images.length ? '/images/edits' : '/images/generations', body: { ...body, n: 1, response_format: 'url' } };
  }
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 3600) throw new Error('牧野视频时长须为 1–3600 整数秒');
  if (lastFrame && !firstFrame) throw new Error('使用尾帧时必须提供首帧');
  if ((firstFrame || lastFrame) && (images.length || videos.length || audios.length)) throw new Error('首尾帧不能与全能参考素材混用');
  body.seconds = seconds;
  if (firstFrame) body.first_frame = firstFrame;
  if (lastFrame) body.last_frame = lastFrame;
  if (videos.length) body.videos = videos;
  if (audios.length) body.audios = audios;
  if (options.generateAudio !== undefined && options.generate_audio !== undefined && options.generateAudio !== options.generate_audio) throw new Error('音频开关不一致');
  for (const [key,value] of Object.entries({ generate_audio: options.generate_audio ?? options.generateAudio, watermark: options.watermark })) {
    if (value === undefined) continue;
    if (typeof value !== 'boolean') throw new Error(key + ' 必须是布尔值');
    body[key] = value;
  }
  return {path:'/videos', body};
}

export async function createMuye(c: Channel, creation: Creation, key: string) {
  const raw = await request(c, creation.path, {key,body:creation.body});
  if (creation.path === '/videos') {
    if (!validId(raw.id)) throw new MuyeError('牧野视频缺少有效任务编号');
    return {taskId:raw.id, initial:raw};
  }
  const taskId = raw.task_id ?? raw.id;
  const url = raw.data?.[0]?.url;
  if (url) return {taskId:validId(taskId) ? taskId : '', imageUrl:resultUrl(url)};
  if (!validId(taskId)) throw new MuyeError('牧野图片缺少结果和有效任务编号');
  return {taskId};
}

export function normalizeMuyeVideo(c: Channel, raw: any, taskId: string) {
  if (!validId(taskId) || raw?.id !== taskId) throw new MuyeError('牧野视频任务编号不符');
  const status = raw.status;
  if (['failed','canceled','cancelled'].includes(status)) return {taskId,status:'failed',error:upstreamDiagnostic('牧野','生成失败',raw.error || status,c.apiKey)};
  if (status === 'completed') {
    const url = raw.video_url || raw.url;
    return {taskId,status,progress:100,resultUrl:url ? resultUrl(url) : muyeBase(c.baseUrl) + '/videos/' + taskId + '/content'};
  }
  if (!['queued','in_progress'].includes(status)) throw new MuyeError('牧野视频状态未知');
  return {taskId,status:status === 'queued' ? status : 'processing',progress:typeof raw.progress === 'number' ? raw.progress : undefined};
}

export async function pollMuyeVideo(c: Channel, id: string) {
  if (!validId(id)) throw new MuyeError('牧野任务编号无效');
  return normalizeMuyeVideo(c, await request(c,'/videos/' + id), id);
}
export async function pollMuyeImage(c: Channel, id: string) {
  if (!validId(id)) throw new MuyeError('牧野任务编号无效');
  const raw = await request(c, '/tasks/' + id);
  if (raw?.id !== id || raw.type && raw.type !== 'image') throw new MuyeError('牧野图片任务信息不符');
  if (['failed','canceled'].includes(raw.status)) return {status:'failed',error:upstreamDiagnostic('牧野','生成失败',raw.error || raw.status,c.apiKey)};
  if (raw.status === 'success') return {status:'completed',imageUrl:resultUrl(raw.outputs?.find((o:any)=>o?.type === 'image' || !o?.type)?.url)};
  return {status:'processing'};
}

export async function fetchMuyeContent(c: Channel, id: string, source: string): Promise<Response> {
  if (!validId(id)) throw new MuyeError('牧野任务编号无效');
  const endpoint = muyeBase(c.baseUrl) + '/videos/' + id + '/content';
  const signal = AbortSignal.timeout(300_000);
  if (source !== endpoint) {
    const file = await mediaFetch(resultUrl(source), {redirect:'manual', signal});
    if (file.ok) return file;
    await file.body?.cancel();
  }
  // Only the fixed API endpoint receives the key, never an object-store URL.
  const res = await mediaFetch(endpoint,{headers:{Authorization:'Bearer ' + c.apiKey.trim()},redirect:'manual',signal});
  if (res.ok) return res;
  await res.body?.cancel();
  if (res.status !== 302) throw new MuyeError('牧野成片暂不可下载',res.status);
  return mediaFetch(resultUrl(res.headers.get('location')), {redirect:'error',signal});
}
