import { zhiyingTransport } from './zhiyingTransport.js';
import type { ZhiyingModelProfile } from '../../shared/zhiyingModelConfiguration.js';
import { validateLimits } from './modelRoutingService.js';

const officialModels = ['seedance-2.0-official', 'seedance-2.0-fast-official', 'seedance-2.5-official'];
// Exact branches verified in the provider's 2026-11-17 OpenAPI. These rows may
// omit create_endpoint; an explicit conflicting endpoint must still be rejected.
const discountModels = ['seedance-2.0-mini-discount', 'seedance-2.0-fast-discount', 'seedance-2.0-discount',
  'seedance-2.5-discount2', 'seedance-2.5-discount'];
/** Only file-reference video models using the unified or matching dedicated task protocol. */
export function zhiyingCatalogProfile(row: any): ZhiyingModelProfile {
  const fail = (reason: string): never => { throw new Error(reason); };
  if (row.media_type !== 'video' || row.available === false || row.status !== undefined && row.status !== 'available')
    fail('当前目录未开放此视频模型');
  const official = officialModels.includes(row.id), line3 = row.id === 'sd-2.5-fullblood-line3';
  const discount = discountModels.includes(row.id);
  // Verified against the provider's 2026-11-28 model-specific request schemas.
  const minimax = row.id === 'minimax-h3-line1';
  const full26 = row.id === 'seedance-2.6-line1-full';
  const prime = row.id === 'happywan-prime';
  const fastVideo = ['fast-video-seedance25', 'fast-video-magi2'].includes(row.id);
  const documented = official || line3 || discount || row.id === 'seedance-2.5-dedicated-line1';
  if (row.create_endpoint === undefined && !documented) fail('目录未确认支持 /v1/generations 视频协议');
  const interval = row.recommended_status_poll_interval_seconds?.minimum ?? 8;
  if (!Number.isFinite(interval) || interval <= 0) fail('目录查询间隔无效');
  const transport = zhiyingTransport(row.create_endpoint, row.status_endpoint, row.content_endpoint, Math.max(8, interval) * 1000);
  const dedicated = transport.createPath !== '/v1/generations';
  if (prime && transport.createPath !== '/v1/happywan-prime/generations')
    fail('HappyWan Prime 提交路径与已核对协议不匹配');
  if (row.reference_input_types !== undefined && (!Array.isArray(row.reference_input_types) || !row.reference_input_types.includes('file_id')))
    fail('此型号未声明支持本站上传的文件 ID');
  if (full26 && (transport.createPath !== '/v1/seedance26-line1-full/generations'
    || !Array.isArray(row.reference_input_types) || !row.reference_input_types.includes('file_id')))
    fail('Seedance 2.6 满参专线的提交路径或文件引用协议不匹配');
  if (dedicated && (documented || fastVideo || minimax)) fail('目录接口与已核对的型号协议冲突');
  // A missing limit (e.g. Muse) is distinct from an invalid declared limit.
  const localPromptLimit = row.prompt_max == null;
  const promptMin = row.prompt_min ?? 1;
  const promptMax = row.prompt_max ?? (discount ? 10000 : Math.max(20000, promptMin));
  if (!Number.isSafeInteger(promptMin) || promptMin < 1 || !Number.isSafeInteger(promptMax)
    || promptMax < promptMin || promptMax > 1000000) fail('目录提示词长度范围无效');
  const resolutions = Object.keys(row.resolutions || {});
  if (!resolutions.length || resolutions.some(r => !/^(?:[1-9]\d{2,3}p|[24]k)$/.test(r))) fail('目录清晰度缺失或包含尚未适配的格式');
  const durations = resolutions.map(r => row.resolutions[r]?.durations);
  if (durations.some(values => !Array.isArray(values) || !values.length || values.some((n: any) => !Number.isSafeInteger(n) || n <= 0 || n > 3600)))
    fail('目录缺少有效时长');
  // A single sales specification must describe a Cartesian product. Do not silently truncate the provider range.
  const values = [...new Set<number>(durations[0])].sort((a, b) => a - b);
  if (durations.some(items => JSON.stringify([...new Set<number>(items)].sort((a, b) => a - b)) !== JSON.stringify(values)))
    fail('各清晰度时长不同，需分别适配规格后开放');
  const refs = row.reference_limits;
  if (!refs || !['images', 'videos', 'audios'].every(k => Number.isSafeInteger(refs[k]) && refs[k] >= 0)) fail('目录缺少素材数量限制');
  if (discount && (refs.images > 9 || refs.videos !== 0 || refs.audios !== 0 || promptMax > 10000
    || resolutions.some(r => r !== '720p') || values.some(n => n < 4 || n > (row.id.startsWith('seedance-2.5-') ? 30 : 15))))
    fail('目录参数超出已核对的特价型号协议，请重新确认上游规格');
  // These are wire values, not aliases. Never translate adaptive into auto.
  if (!Array.isArray(row.aspect_ratios) || !row.aspect_ratios.length) fail('目录缺少宽高比列表');
  if (row.aspect_ratios.some((r: unknown) => typeof r !== 'string' || !/^(?:[1-9]\d{0,3}:[1-9]\d{0,3}|auto|adaptive)$/.test(r)))
    fail('目录包含尚未适配的宽高比格式');
  // Only fill optional defaults from advertised choices. Never invent ranges or authorization.
  const defaultDuration = row.default_duration ?? values[0];
  const defaultResolution = row.default_resolution ?? resolutions[0];
  const localDefaults: string[] = [];
  if (row.default_duration == null) localDefaults.push('默认时长');
  if (row.default_resolution == null) localDefaults.push('默认清晰度');
  if (!values.includes(defaultDuration) || !resolutions.includes(defaultResolution)) fail('目录默认时长或清晰度无效');
  resolutions.sort((a, b) => Number(b === defaultResolution) - Number(a === defaultResolution));
  const ratios: string[] = [...row.aspect_ratios];
  if (prime && (!row.reference_input_types || resolutions.some(r => !['480p','720p','1080p'].includes(r))
    || values.some(n => n < 2 || n > 45) || promptMax > 25000
    || ratios.some(r => !['16:9','9:16','1:1','21:9','4:3','3:4','adaptive'].includes(r))
    || refs.images > 50 || refs.videos > 10 || refs.audios > 10 || (refs.total ?? 70) > 70))
    fail('目录参数超出已核对的 HappyWan Prime 范围');
  if (full26 && (resolutions.some(r => !['720p','1080p','2k','4k'].includes(r))
    || values.some(n => n < 4 || n > 30) || promptMax > 45000
    || ratios.some(r => !['21:9','16:9','4:3','1:1','3:4','9:16'].includes(r))
    || refs.images > 30 || refs.videos > 10 || refs.audios > 10 || !Number.isSafeInteger(refs.total) || refs.total > 30))
    fail('目录参数超出已核对的 Seedance 2.6 满参专线范围');
  if (row.default_aspect_ratio && !ratios.includes(row.default_aspect_ratio)) fail('目录默认比例无效');
  ratios.sort((a, b) => Number(b === (row.default_aspect_ratio || '16:9')) - Number(a === (row.default_aspect_ratio || '16:9')));
  const profile: ZhiyingModelProfile = {
    limits: { minImages: 0, maxImages: refs.images, maxVideos: refs.videos, maxAudios: refs.audios,
      maxReferences: refs.total ?? refs.images + refs.videos + refs.audios, maxOutputs: 1,
      resolutions, ratios, defaultSeconds: defaultDuration,
      duration: { mode: 'options', min: values[0], max: values[values.length - 1], step: 1, values },
      firstFrame: false, lastFrame: false, qualities: [] },
    promptMax, promptMin, localPromptLimit, localDefaults, transport,
    supportsAudioSwitch: row.generate_audio_supported === true,
    videoDurationTotal: !dedicated && !row.reference_video_duration_total_max && refs.videos > 0 && !official && !line3 && !discount && !minimax && !fastVideo && row.id !== 'sd-2.5-fullblood-line2',
    fileMaxBytes: { image: 20 * 1024 ** 2, video: 100 * 1024 ** 2, audio: 100 * 1024 ** 2 },
    referenceMode: !discount && Array.isArray(row.reference_modes) && row.reference_modes.includes('multi_reference'),
    directProcessing: !discount && Array.isArray(row.reference_image_processing) && row.reference_image_processing.includes('direct'),
  };
  if (minimax) {
    // The H3 schema accepts only references, not reference_video_duration_total.
    // Measure locally to enforce its per-clip and combined video limits instead.
    if (![row.reference_video_max_seconds, row.reference_video_total_max_seconds].every(n => Number.isFinite(n) && n >= 2 && n <= 15))
      fail('Minimax 目录参考视频时长限制缺失或超出已核对范围');
    profile.videoDurationMin = 2;
    profile.videoDurationMax = row.reference_video_max_seconds;
    profile.videoDurationTotalMax = row.reference_video_total_max_seconds;
  }
  for (const kind of ['image', 'video', 'audio'] as const) {
    let bytes = typeof row.reference_file_max_bytes === 'number' ? row.reference_file_max_bytes : row.reference_file_max_bytes?.[kind];
    // Files are always uploaded. The HTTPS URL allowance can be much larger.
    const count = refs[kind === 'image' ? 'images' : kind === 'video' ? 'videos' : 'audios'];
    if (count && (full26 || prime || row.reference_limits_bytes != null)) {
      const caps = [bytes, row.reference_limits_bytes?.[kind], row.reference_limits_bytes?.file_id];
      const declared = caps.filter(n => n !== undefined);
      if ((full26 || prime) && declared.length !== 3 || !declared.length || declared.some(n => !Number.isSafeInteger(n) || n <= 0))
        fail('目录缺少有效的素材或文件 ID 大小限制');
      bytes = Math.min(...declared);
      if (full26 || prime) bytes = Math.min(bytes, 32 * 1024 ** 2, { image: 29999999, video: 200000000, audio: 15000000 }[kind]);
    }
    if (bytes !== undefined) {
      if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes === 0 && count > 0 || bytes > 100 * 1024 ** 2)
        fail('目录素材文件大小超出本站已支持范围');
      profile.fileMaxBytes[kind] = bytes;
    }
  }
  if (row.reference_av_duration_total_max !== undefined) {
    if (!Number.isFinite(row.reference_av_duration_total_max) || row.reference_av_duration_total_max <= 0) fail('目录音视频合计时长限制无效');
    profile.avDurationMax = row.reference_av_duration_total_max;
  }
  const positive = (value: unknown, field: string) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error('目录' + field + '无效');
    return value;
  };
  if (row.reference_total_max_bytes != null) profile.totalBytes = positive(row.reference_total_max_bytes, '素材总大小');
  if (row.reference_video_duration_total_max != null) profile.videoDurationTotalMax = positive(row.reference_video_duration_total_max, '参考视频总时长');
  if (row.reference_audio_duration_total_max != null) profile.audioDurationTotalMax = positive(row.reference_audio_duration_total_max, '参考音频总时长');
  if (row.reference_audio_duration_min != null) profile.audioDurationMin = positive(row.reference_audio_duration_min, '参考音频最短时长');
  if (row.reference_audio_duration_max != null) profile.audioDurationMax = positive(row.reference_audio_duration_max, '参考音频最长时长');
  if (profile.audioDurationMin && profile.audioDurationMax && profile.audioDurationMin > profile.audioDurationMax) fail('目录音频时长范围无效');
  for (const kind of ['image','video','audio'] as const) {
    const formats = row['reference_' + kind + '_formats'];
    if (formats == null) continue;
    if (!Array.isArray(formats) || !formats.length || formats.some(f => typeof f !== 'string' || !/^[a-z0-9]{2,8}$/i.test(f)))
      fail('目录素材格式无效');
    profile[(kind + 'Formats') as 'imageFormats' | 'audioFormats' | 'videoFormats'] = formats.map(f => f.toLowerCase());
  }
  // These contracts further constrain the generic per-file limit in their media notes.
  if (['/v1/sd25-line1/generations','/v1/happywan-special/generations','/v1/happywan-line1/generations'].includes(transport.createPath)) {
    profile.videoFormats ??= ['mp4'];
    profile.audioFormats ??= ['mp3','wav'];
  }
  if (full26 || prime) {
    profile.videoFormats = (profile.videoFormats ?? ['mp4']).filter(f => f === 'mp4');
    profile.audioFormats = (profile.audioFormats ?? ['mp3','wav']).filter(f => f === 'mp3' || f === 'wav');
    if (!profile.videoFormats.length || !profile.audioFormats.length) fail('专线音视频格式与协议不匹配');
    profile.videoDurationMin = 2;
    profile.audioDurationMin = Math.max(2, profile.audioDurationMin ?? 2);
    profile.videoDurationTotalMax = Math.min(30, profile.videoDurationTotalMax ?? 30);
    profile.audioDurationTotalMax = Math.min(30, profile.audioDurationTotalMax ?? 30);
    profile.distinctReferences = true;
    profile.referenceMode = profile.directProcessing = false;
    profile.supportsAudioSwitch = prime && row.generate_audio_supported !== false;
    if (prime) {
      profile.adaptiveRequiresVideo = true;
      profile.imageMaxPixels = 36000000;
      profile.imageFormats = ['jpg','png','webp','gif'].filter(f => !profile.imageFormats || profile.imageFormats.includes(f));
      if (!profile.imageFormats.length) fail('专线图片格式与协议不匹配');
    }
  }
  if (row.id === 'happywan-rush') {
    profile.fileMaxBytes.image = Math.min(profile.fileMaxBytes.image, 30000000 - 1);
    profile.fileMaxBytes.audio = Math.min(profile.fileMaxBytes.audio, 15000000);
    profile.imageFormats = ['jpg','png','webp','gif'];
    profile.distinctReferences = true;
  }
  validateLimits(profile.limits);
  return profile;
}
