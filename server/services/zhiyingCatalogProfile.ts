import { zhiyingTransport } from './zhiyingTransport.js';
import type { ZhiyingModelProfile } from '../../shared/zhiyingModelConfiguration.js';
import { ZHIYING_VIDEO_MODELS } from '../../shared/zhiyingVideo.js';
import { validateLimits } from './modelRoutingService.js';

// Older /v1/models rows omit create_endpoint. Only these documented unified
// contracts can omit it. An explicit endpoint always goes through zhiyingTransport.
const legacyUnified = new Set([...ZHIYING_VIDEO_MODELS, 'sd-2.5-fullblood-line3',
  'seedance-2.0-official', 'seedance-2.0-fast-official', 'seedance-2.5-official',
  'seedance-2.0-mini-discount', 'seedance-2.0-fast-discount', 'seedance-2.0-discount',
  'seedance-2.5-discount2', 'seedance-2.5-discount', 'seedance-2.5-dedicated-line1']);
const kinds = ['image', 'video', 'audio'] as const;
const MiB = 1024 ** 2;
const fail = (reason: string): never => { throw new Error(reason); };

function positive(value: unknown, field: string, integer = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || integer && !Number.isSafeInteger(value))
    throw new Error('目录' + field + '无效');
  return value;
}

function outputLimits(row: Record<string, any>) {
  const resolutions = Object.keys(row.resolutions ?? {});
  if (!resolutions.length || resolutions.length > 50 || resolutions.some(r => !/^(?:[1-9]\d{2,3}p|[1-9]\d?k)$/i.test(r))
    || new Set(resolutions.map(r => r.toLowerCase())).size !== resolutions.length)
    fail('目录清晰度缺失或包含尚未适配的格式');
  const resolution = row.default_resolution ?? resolutions[0];
  if (!resolutions.includes(resolution)) fail('目录默认清晰度无效');
  resolutions.sort((a, b) => Number(b === resolution) - Number(a === resolution));
  const byResolution: Record<string, number[]> = {};
  for (const key of resolutions) {
    const values = row.resolutions[key]?.durations;
    if (!Array.isArray(values) || !values.length || values.some(n => !Number.isSafeInteger(n) || n <= 0 || n > 3600))
      fail('目录缺少有效时长');
    byResolution[key] = [...new Set<number>(values)].sort((a, b) => a - b);
  }
  const values = [...new Set(Object.values(byResolution).flat())].sort((a, b) => a - b);
  const defaultSeconds = row.default_duration ?? byResolution[resolution][0];
  if (!byResolution[resolution].includes(defaultSeconds)) fail('目录默认时长与清晰度不匹配');
  if (!Array.isArray(row.aspect_ratios) || !row.aspect_ratios.length || row.aspect_ratios.some((r: unknown) =>
    typeof r !== 'string' || !/^(?:[1-9]\d{0,3}:[1-9]\d{0,3}|auto|adaptive)$/.test(r)))
    fail('目录宽高比缺失或包含尚未适配的格式');
  const ratios = [...new Set<string>(row.aspect_ratios)];
  if (row.default_aspect_ratio != null && !ratios.includes(row.default_aspect_ratio)) fail('目录默认比例无效');
  const ratio = row.default_aspect_ratio ?? '16:9';
  ratios.sort((a, b) => Number(b === ratio) - Number(a === ratio));
  const localDefaults: string[] = [];
  if (row.default_duration == null) localDefaults.push('默认时长');
  if (row.default_resolution == null) localDefaults.push('默认清晰度');
  return { resolutions, ratios, values, defaultSeconds, localDefaults,
    durationsByResolution: resolutions.some(key => byResolution[key].length !== values.length) ? byResolution : undefined };
}

// The adapter uses /v1/files even when the provider also accepts larger HTTPS links.
function referenceLimits(row: Record<string, any>, profile: ZhiyingModelProfile) {
  const file = row.reference_file_max_bytes, bytes = row.reference_limits_bytes;
  if (file != null && typeof file !== 'number' && (typeof file !== 'object' || Array.isArray(file))
    || bytes != null && (typeof bytes !== 'object' || Array.isArray(bytes))) fail('目录素材大小限制无效');
  for (const kind of kinds) {
    const count = row.reference_limits[kind + 's'];
    for (const types of [row.reference_input_types, row['reference_' + kind + '_input_types']]) {
      if (count && types != null && (!Array.isArray(types) || !types.includes('file_id')))
        fail('当前目录未支持 ' + kind + ' 素材的 file_id 引用');
    }
    const caps = [typeof file === 'number' ? file : file?.[kind], bytes?.[kind], bytes?.file_id].filter(n => n != null);
    if (caps.some(n => !Number.isSafeInteger(n) || n < 0 || count && n === 0)) fail('目录素材文件大小无效');
    if (caps.length) profile.fileMaxBytes[kind] = Math.min(...caps, 100 * MiB);
    const formats = row['reference_' + kind + '_formats'];
    if (formats == null || !count && Array.isArray(formats) && !formats.length) continue;
    if (!Array.isArray(formats) || !formats.length || formats.some(f => typeof f !== 'string' || !/^[a-z0-9]{2,8}$/i.test(f)))
      fail('目录素材格式无效');
    profile[`${kind}Formats`] =
      formats.map((f: string) => f.toLowerCase().replace(/^jpeg$/, 'jpg'));
  }
  if (row.reference_total_max_bytes != null) profile.totalBytes = positive(row.reference_total_max_bytes, '素材总大小', true);
  if (bytes?.images_total != null) profile.imagesTotalBytes = positive(bytes.images_total, '图片总大小', true);
  if (row.reference_av_duration_total_max != null) profile.avDurationMax = positive(row.reference_av_duration_total_max, '音视频合计时长');
  for (const kind of ['video', 'audio'] as const) {
    if (!row.reference_limits[kind + 's']) continue;
    const prefix = 'reference_' + kind;
    const billing = kind === 'video' ? row.reference_video_billing : undefined;
    const min = row[prefix + '_duration_min'] ?? row[prefix + '_min_seconds'] ?? billing?.min_seconds_per_item;
    const max = row[prefix + '_duration_max'] ?? row[prefix + '_max_seconds'];
    const total = row[prefix + '_duration_total_max'] ?? row[prefix + '_total_max_seconds'] ?? billing?.max_total_seconds;
    if (min != null) profile[`${kind}DurationMin`] = positive(min, '素材最短时长');
    if (max != null) profile[`${kind}DurationMax`] = positive(max, '素材最长时长');
    if (total != null) profile[`${kind}DurationTotalMax`] = positive(total, '素材合计时长');
  }
}

// A few restrictions exist only in the provider's request schemas/media notes.
// These are fallbacks for missing fields, never ceilings on newer structured limits.
function applyProtocolDefaults(row: Record<string, any>, profile: ZhiyingModelProfile) {
  const path = profile.transport!.createPath;
  const prime = path === '/v1/happywan-prime/generations';
  const full = path === '/v1/seedance26-line1-full/generations';
  if (prime || full || ['/v1/sd25-line1/generations', '/v1/seedance25-line-1/generations',
    '/v1/happywan-special/generations', '/v1/happywan-line1/generations'].includes(path)) {
    profile.videoFormats ??= prime ? ['mp4', 'mov'] : ['mp4'];
    profile.audioFormats ??= ['mp3', 'wav'];
  }
  if (prime || full) {
    profile.videoDurationMin ??= 2;
    profile.audioDurationMin ??= 2;
    profile.videoDurationTotalMax ??= 30;
    profile.audioDurationTotalMax ??= 30;
  }
  if (prime) {
    profile.adaptiveRequiresVideo = profile.limits.ratios.includes('adaptive');
    profile.imageFormats ??= ['jpg', 'png', 'webp'];
    profile.supportsAudioSwitch = row.generate_audio_supported ?? true;
  }
  if (full) profile.distinctReferences = true;
  if (path === '/v1/generations' && row.id === 'minimax-h3-line1') profile.videoDurationMin ??= 2;
  if (path === '/v1/generations' && row.id === 'happywan-rush') {
    // Older Rush catalogs only supplied the general file_id cap.
    if (row.reference_limits_bytes?.image == null && row.reference_file_max_bytes?.image == null)
      profile.fileMaxBytes.image = Math.min(profile.fileMaxBytes.image, 29999999);
    if (row.reference_limits_bytes?.audio == null && row.reference_file_max_bytes?.audio == null)
      profile.fileMaxBytes.audio = Math.min(profile.fileMaxBytes.audio, 15000000);
    profile.imageFormats ??= ['jpg', 'png', 'webp', 'gif'];
    profile.distinctReferences = true;
  }
  if ((profile.audioDurationMin ?? 0) > Math.min(profile.audioDurationMax ?? Infinity, profile.audioDurationTotalMax ?? Infinity)
    || (profile.videoDurationMin ?? 0) > Math.min(profile.videoDurationMax ?? Infinity, profile.videoDurationTotalMax ?? Infinity))
    fail('目录参考素材时长范围无效');
}

/** Build the server-owned snapshot from one authorized row during administration. */
export function zhiyingCatalogProfile(row: Record<string, any>): ZhiyingModelProfile {
  if (row.media_type !== 'video' || row.available === false || row.status !== undefined && row.status !== 'available')
    fail('当前目录未开放此视频模型');
  if (row.create_endpoint === undefined && !legacyUnified.has(row.id)) fail('目录未确认支持 /v1/generations 视频协议');
  const interval = positive(row.recommended_status_poll_interval_seconds?.minimum ?? 8, '查询间隔');
  const transport = zhiyingTransport(row.create_endpoint, row.status_endpoint, row.content_endpoint, Math.max(8, interval) * 1000);
  const promptMin = positive(row.prompt_min ?? 1, '提示词最短长度', true);
  const promptMax = positive(row.prompt_max ?? Math.max(20000, promptMin), '提示词最长长度', true);
  if (promptMax < promptMin || promptMax > 1000000) fail('目录提示词长度范围无效');
  const { resolutions, ratios, values, defaultSeconds, localDefaults, durationsByResolution } = outputLimits(row);
  const refs = row.reference_limits;
  if (!refs || !['images', 'videos', 'audios'].every(k => Number.isSafeInteger(refs[k]) && refs[k] >= 0)) fail('目录缺少素材数量限制');
  if (row.generate_audio_supported != null && typeof row.generate_audio_supported !== 'boolean') fail('目录声音开关无效');
  const profile: ZhiyingModelProfile = {
    limits: { minImages: 0, maxImages: refs.images, maxVideos: refs.videos, maxAudios: refs.audios,
      maxReferences: refs.total ?? refs.images + refs.videos + refs.audios, maxOutputs: 1,
      resolutions, ratios, defaultSeconds,
      duration: { mode: 'options', min: values[0], max: values[values.length - 1], step: 1, values },
      firstFrame: false, lastFrame: false, qualities: [] },
    promptMax, promptMin, localPromptLimit: row.prompt_max == null, localDefaults, transport,
    ...(durationsByResolution ? { durationsByResolution } : {}),
    supportsAudioSwitch: row.generate_audio_supported === true,
    // An input duration limit alone is not permission to send an extra request field.
    videoDurationTotal: transport.createPath === '/v1/generations' && refs.videos > 0
      && ['sd-2.5-fullblood', 'seedance-2.5-dedicated-line1'].includes(row.id),
    fileMaxBytes: { image: 20 * MiB, video: 100 * MiB, audio: 100 * MiB },
    referenceMode: Array.isArray(row.reference_modes) && row.reference_modes.includes('multi_reference'),
    directProcessing: Array.isArray(row.reference_image_processing) && row.reference_image_processing.includes('direct'),
  };
  if (row.prompt_max_non_ascii != null) {
    profile.promptMaxNonAscii = positive(row.prompt_max_non_ascii, '非 ASCII 提示词上限', true);
    if (profile.promptMaxNonAscii > 1000000) fail('目录非 ASCII 提示词上限无效');
    profile.promptMaxAscii = promptMax;
  }
  validateLimits(profile.limits);
  referenceLimits(row, profile);
  applyProtocolDefaults(row, profile);
  return profile;
}
