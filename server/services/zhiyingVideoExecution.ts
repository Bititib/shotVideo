import { createHash } from 'node:crypto';
import type { RouteCandidate } from './modelRoutingService.js';
import { publicApiErrorReason } from './publicApiDiagnostics.js';
import { isConfiguredZhiyingModel as isZhiyingVideoModel, configuredZhiyingProfile } from './zhiyingModelRegistry.js';
import { isZhiyingVideoModel as isBuiltin } from '../../shared/zhiyingVideo.js';
import { zhiyingCatalogProfile } from './zhiyingCatalogProfile.js';
import { zhiyingTransport } from './zhiyingTransport.js';
import { fetchZhiyingVideoModels, assertZhiyingCatalogCompatibility } from './zhiyingCatalogService.js';

// Share concurrent reads only. Never reuse a prior quote's directory when dispatching a batch.
const reading = new Map<string, ReturnType<typeof fetchZhiyingVideoModels>>();
function currentCatalog(channel: RouteCandidate['channel']) {
  const key = channel.id + ':' + zhiyingCredentialFingerprint(channel);
  let pending = reading.get(key);
  if (!pending) {
    pending = fetchZhiyingVideoModels(channel, true).finally(() => reading.delete(key));
    reading.set(key, pending);
  }
  return pending;
}

// New work only. Recovery always uses the original receipt and transport snapshot.
export async function checkZhiyingRoutes(candidates: RouteCandidate[]) {
  if (!candidates.length) return candidates;
  const results = await Promise.allSettled(candidates.map(async ({channel, route}) => {
    if (channel.type !== 'zhiying') return;
    const { available, rows } = await currentCatalog(channel).catch(error => {
      const reason = publicApiErrorReason(error.message, [route.upstreamModel, channel.name, '智赢'].filter(Boolean));
      throw Object.assign(new Error('读取视频型号目录失败，本次未提交生成。' + reason), { status: 502 });
    });
    const matches = rows.filter(row => row.id === route.upstreamModel);
    const saved = configuredZhiyingProfile(route.executionModel, channel.id, route.upstreamModel);
    const unavailable = (reason: string) => Object.assign(new Error('当前目录已无法确认该视频专线，' + reason + '。请联系管理员核对配置，本次未提交生成。'), { status: 503 });
    if (!available.includes(route.upstreamModel)) throw unavailable('原型号未列入可用视频目录');
    if (matches.length !== 1) throw unavailable('目录返回重复型号');
    if (!saved) throw unavailable('本站映射已变更');
    const row = matches[0];
    try {
      if (isBuiltin(route.executionModel)) {
        // The original two sync-only products can have sparse rows and use only the unified API.
        if (zhiyingTransport(row.create_endpoint, row.status_endpoint, row.content_endpoint).createPath !== '/v1/generations')
          throw new Error('原接口已变更');
      } else assertZhiyingCatalogCompatibility(zhiyingCatalogProfile(row), saved);
    } catch { throw unavailable('当前接口或参数与已保存的规格不兼容'); }
  }));
  const valid = candidates.filter((_, i) => results[i].status === 'fulfilled');
  if (!valid.length) {
    const failure = results.find(r => r.status === 'rejected');
    if (failure) throw failure.reason;
  }
  return valid;
}

const referenceAliases = {
  reference_images: ['reference_images', 'image_urls', 'image_url', 'images', 'image_refs', 'reference_image_urls', 'Ingredients_images'],
  reference_videos: ['reference_videos', 'reference_video', 'video_urls', 'video_url', 'videos', 'video_refs', 'reference_video_urls'],
  audio_urls: ['audio_urls', 'audio_url', 'reference_audios', 'audios', 'audio_refs', 'reference_audio_urls'],
};
const permittedFields = new Set([
  'model', 'prompt', 'resolution', 'output_resolution', 'ratio', 'aspect_ratio', 'duration', 'duration_seconds', 'seconds', 'video_length', 'n',
  'canvasRequestId', 'expectedCost', 'local_face_processed', // local client bookkeeping
  ...Object.values(referenceAliases).flat(),
]);

/** Normalize the supported models before adding defaults or merging multipart uploads. */
export function normalizeZhiyingRequest(body: Record<string, any>, defaultSeconds?: number): void {
  if (!isZhiyingVideoModel(body.model)) return;
  const profile = configuredZhiyingProfile(body.model);
  if (body.reference_mode !== undefined && !profile?.referenceMode || body.reference_image_processing !== undefined && !profile?.directProcessing) throw new Error('当前上游型号未声明支持该素材处理参数');
  if (body.resolution === undefined && body.output_resolution === undefined) body.resolution = profile?.limits.resolutions[0];
  if (body.ratio === undefined && body.aspect_ratio === undefined) body.aspect_ratio = profile?.limits.ratios[0];
  for (const field of Object.keys(body)) {
    if (field === 'generate_audio' && profile?.supportsAudioSwitch) {
      if (body[field] === 'true' || body[field] === 'false') body[field] = body[field] === 'true';
      if (typeof body[field] !== 'boolean') throw new Error('generate_audio 必须为布尔值');
      continue;
    }
    if (field === 'reference_mode' && body[field] === 'multi_reference'
      || field === 'reference_image_processing' && body[field] === 'direct') continue;
    if (body[field] !== undefined && !permittedFields.has(field)) throw new Error('该视频型号不支持参数：' + field);
  }
  if (body.prompt !== undefined && typeof body.prompt !== 'string') throw new Error('提示词必须为文本');
  const durations = ['duration', 'duration_seconds', 'seconds', 'video_length'].filter(key => body[key] !== undefined);
  if (durations.length) {
    if (durations.some(key => !['number','string'].includes(typeof body[key]) || !Number.isSafeInteger(Number(body[key])) || Number(body[key]) <= 0)
      || new Set(durations.map(key => Number(body[key]))).size !== 1) throw new Error('视频时长字段必须一致且为正整数秒');
    body.video_length = Number(body[durations[0]]);
  } else body.video_length = defaultSeconds ?? configuredZhiyingProfile(body.model)?.limits.defaultSeconds;
  for (const key of ['aspect_ratio','ratio','resolution','output_resolution']) {
    if (body[key] !== undefined && (typeof body[key] !== 'string' || !body[key].trim())) throw new Error(key + ' 必须为有效文本');
  }
  if (body.aspect_ratio !== undefined && body.ratio !== undefined && body.aspect_ratio !== body.ratio) throw new Error('aspect_ratio 与 ratio 不一致');
  if (body.resolution !== undefined && body.output_resolution !== undefined && String(body.resolution).toLowerCase() !== String(body.output_resolution).toLowerCase()) throw new Error('resolution 与 output_resolution 不一致');
  for (const [field, aliases] of Object.entries(referenceAliases)) {
    const used = aliases.filter(key => body[key] !== undefined && (!Array.isArray(body[key]) || body[key].length));
    if (used.length > 1) throw new Error('同类素材必须使用一个字段：' + used.join(' / '));
    if (used.length && (body[used[0]] === null || body[used[0]] === '')) throw new Error('参考素材字段不能为空，请省略该字段或传入数组');
    if (used.length) body[field] = body[used[0]];
    for (const alias of aliases) if (alias !== field) delete body[alias];
  }
}

export function zhiyingCredentialFingerprint(channel: { baseUrl: string; apiKey: string }) {
  return createHash('sha256').update(JSON.stringify([channel.baseUrl.replace(/\/+$/, ''), channel.apiKey])).digest('hex');
}

/** Include the key as well as the exact uploaded file list and its order. */
export function zhiyingPayloadHash(key: string, payload: unknown, transport?: unknown): string {
  return createHash('sha256').update(JSON.stringify(transport === undefined ? [key, payload] : [key, payload, transport])).digest('hex');
}

export function assertZhiyingOriginalChannel(channel: any, metadata: Record<string, any>): void {
  if (!channel || channel.type !== 'zhiying' || !channel.apiKey || channel.id !== metadata.channelId
    || zhiyingCredentialFingerprint(channel) !== metadata.zhiyingCredential) {
    throw new Error('智赢原渠道或执行密钥已变更，保留原任务和预扣，请恢复原凭据后继续');
  }
}
