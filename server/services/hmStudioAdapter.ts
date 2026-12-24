import { renderMediaReferences } from '../../shared/mediaReferences.js';
import { publishUpstreamReference } from './publicReferenceService.js';
import { HmSubmissionError } from './hmStudioSubmission.js';
import { transportDiagnostic } from './upstreamDiagnostic.js';
import { isTaskIdPlaceholder } from '../../shared/upstreamTaskId.js';
import { isHmStudioDdlongVideoModel, HM_STUDIO_DDLONG_CHANNEL, HM_STUDIO_FAST803_MODEL, HM_STUDIO_FAST813_MODEL, HM_STUDIO_MINI503_MODEL, getHmStudioUpstreamVideoModel, isHmStudioNovaVideoModel, HM_STUDIO_MINIMAX_H3_UPSTREAM_MODEL, isHmStudioDefaultV20Model, getHmStudioPublicVideoModel, HM_STUDIO_SEEDANCE_V20_933_MODEL, validateHmStudioAdditionalVideoInput } from '../../shared/hmStudioVideo.js';

export const HM_STUDIO_CHANNEL_TYPE = 'hmstudio';
export const HM_STUDIO_UPSTREAM_FACE_ENABLED = true;
const HM_STUDIO_LUMEN_VIDEO_MODELS = new Set([
  HM_STUDIO_FAST803_MODEL, HM_STUDIO_FAST813_MODEL, HM_STUDIO_MINI503_MODEL,
]);

export type HmStudioVideoOptions = {
  model: string;
  prompt: string;
  duration: number;
  ratio: string;
  resolution: string;
  imageSources?: string[];
  videoSources?: string[];
  audioSources?: string[];
  firstFrame?: string;
  lastFrame?: string;
  functionMode?: string;
  upstreamChannel?: string;
  face?: unknown;
  localMediaBaseUrl?: string;
  /** Website positions count ordinary images first, then dedicated frames. */
  editorReferences?: boolean;
};

export type NormalizedHmStudioTask = {
  status: string;
  progress: number;
  progressText: string;
  resultUrl: string;
  error: string;
};

export type HmStudioImageOptions = {
  localMediaBaseUrl?: string;
  model: string;
  prompt: string;
  ratio: string;
  resolution?: string;
  imageSources?: string[];
  negativePrompt?: string;
  sampleStrength?: number;
  intelligentRatio?: boolean;
  upstreamChannel?: string;
  face?: unknown;
};

export function normalizeHmStudioFace(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
    if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  }
  return fallback;
}

export function isHmStudioChannel(channel: { type?: string } | null | undefined): boolean {
  return channel?.type === HM_STUDIO_CHANNEL_TYPE;
}

export function hmStudioCreateUrl(baseUrl: string, kind: 'image' | 'video'): string {
  const root = baseUrl.replace(/\/+$/, '');
  return `${root}/v1/${kind === 'video' ? 'videos' : 'images'}/generations`;
}

export function hmStudioTaskUrl(baseUrl: string, taskId: string): string {
  if (isTaskIdPlaceholder(taskId)) throw new Error('界面提示文字不是有效上游任务 ID');
  return `${baseUrl.replace(/\/+$/, '')}/v1/tasks/${encodeURIComponent(taskId)}`;
}

/**
 * HM Studio API credentials belong to the API origin, not to result URLs
 * returned by the service. Those results are commonly signed third-party CDN
 * links (for example, dola.com) and some CDN edges reject an unrelated Bearer
 * token with 401.
 */
export function shouldSendHmStudioAuthorization(targetUrl: string, baseUrl: string): boolean {
  try {
    return new URL(targetUrl, baseUrl).origin === new URL(baseUrl).origin;
  } catch {
    return false;
  }
}

function appendFileOrUrl(
  form: FormData, _fileField: string, urlField: string, source: string,
  _fallbackExtension: string, localMediaBaseUrl?: string,
): void {
  if (source) form.append(urlField, publishUpstreamReference(source, localMediaBaseUrl));
}

function replaceReferenceMarkers(prompt: string, options: HmPromptOptions): string {
  const counts={image:(options.imageSources || []).filter(Boolean).length,video:(options.videoSources || []).filter(Boolean).length,audio:(options.audioSources || []).filter(Boolean).length};
  return renderMediaReferences(prompt,{
    include:ref=>ref.syntax==='legacy' || ref.syntax==='canvas' && ref.index<=counts[ref.kind],
    index:ref=>ref.syntax==='legacy' ? ref.kind==='image' ? Math.max(1,Number(ref.rawIndex)) : ref.index || 1 : ref.index,
  });
}

function supportsHmStudioOmniReference(model: string): boolean {
  return isHmStudioDefaultV20Model(model) || isHmStudioNovaVideoModel(model)
    || /SD2\.0(?:Fast)?/i.test(model)
    || /^seedance_v2\.(?:0|5)(?:[-\u2014]\d+)?$/i.test(model)
    || /^MINIMAX-H3-(?:BF16|INF8)(?:-\d+)?$/i.test(model)
    || /^MINIMAX-H3-2\.(?:0|5)采样(?:-\d+)?$/i.test(model);
}

function appendOmniReferences(
  form: FormData,
  images: string[],
  videos: string[],
  audios: string[],
  localMediaBaseUrl?: string,
): void {
  const materials: Array<{ type: 'image' | 'video' | 'audio'; name: string; url?: string }> = [];

  const appendMaterial = (type: 'image' | 'video' | 'audio', source: string, index: number) => {
    const name = `${type === 'image' ? 'Image' : type === 'video' ? 'Video' : 'Audio'}${index + 1}`;
    if (source) materials.push({ type, name, url: publishUpstreamReference(source, localMediaBaseUrl) });
  };

  images.forEach((source, index) => appendMaterial('image', source, index));
  videos.forEach((source, index) => appendMaterial('video', source, index));
  audios.forEach((source, index) => appendMaterial('audio', source, index));
  if (materials.length > 0) form.append('materials', JSON.stringify(materials));
}

type HmPromptOptions = Pick<HmStudioVideoOptions, 'model' | 'prompt' | 'functionMode' | 'imageSources' | 'videoSources' | 'audioSources' | 'firstFrame' | 'lastFrame' | 'editorReferences'>;

// Validate before reservation and again when a queued website job is rebuilt.
// Dedicated frame fields cannot encode additional reference images. The
// multimodal protocol numbers *all* its images in materials order.
export function hmEditorMode(options: Omit<HmPromptOptions, 'prompt'>) {
  const images = options.imageSources?.length || 0;
  const frames = Number(!!options.firstFrame) + Number(!!options.lastFrame);
  const media = (options.videoSources?.length || 0) + (options.audioSources?.length || 0);
  const mixed = frames > 0 && images > 0;
  const mode = options.functionMode;
  if (mode && !['omni_reference','first_last_frames','multi_frame'].includes(mode))
    throw new Error('不支持此素材模式');
  if (mode === 'first_last_frames' && (mixed || images + frames > 2 || media))
    throw new Error('首尾帧模式不能混用普通参考素材，请切换为多模态参考');
  if (mode === 'multi_frame' && media)
    throw new Error('多帧模式不支持视频或音频，请切换为多模态参考');
  if (!mode && (mixed || media)) {
    if (!supportsHmStudioOmniReference(options.model) && !isHmStudioDdlongVideoModel(options.model))
      throw new Error('该型号不支持混合参考素材，请单独使用首尾帧或普通参考图');
    return 'omni_reference';
  }
  return mode;
}

function hmVideoMode(options: HmPromptOptions): string {
  const isNova = isHmStudioNovaVideoModel(options.model);
  const images = (options.imageSources || []).filter(Boolean);
  const videos = (options.videoSources || []).filter(Boolean);
  const audios = (options.audioSources || []).filter(Boolean);
  const explicitFrames = [options.firstFrame, options.lastFrame].filter(Boolean) as string[];

  let functionMode = (options.editorReferences ? hmEditorMode(options) : options.functionMode) || '';
  if (!functionMode) {
    if (getHmStudioPublicVideoModel(options.model) === HM_STUDIO_SEEDANCE_V20_933_MODEL || ((isNova || isHmStudioDefaultV20Model(options.model)) && (images.length || videos.length || audios.length))) {
      functionMode = 'omni_reference';
    } else if (videos.length > 0 || audios.length > 0 || images.length > 2) {
      functionMode = supportsHmStudioOmniReference(options.model) ? 'omni_reference' : 'multi_frame';
    } else if (explicitFrames.length > 0 || images.length > 0) {
      functionMode = 'first_last_frames';
    }
  }

  return functionMode;
}

/** Preserve existing marker formatting; prompt limits are decided by HM. */
function formatHmStudioVideoPrompt(options: HmPromptOptions): string {
  const raw = options.prompt.trim();
  const prompt = hmVideoMode(options) === 'omni_reference' ? replaceReferenceMarkers(raw, options) : raw;
  return prompt;
}

/** Shared field construction. Never serialize this form for video submission. */
export function buildHmStudioVideoForm(options: HmStudioVideoOptions): FormData {
  const prompt = formatHmStudioVideoPrompt(options);
  const functionMode = hmVideoMode(options);
  const isNova = isHmStudioNovaVideoModel(options.model);
  const images = (options.imageSources || []).filter(Boolean);
  const videos = (options.videoSources || []).filter(Boolean);
  const audios = (options.audioSources || []).filter(Boolean);
  const explicitFrames = [options.firstFrame, options.lastFrame].filter(Boolean) as string[];
  const form = new FormData();
  if (isHmStudioDefaultV20Model(options.model) || isHmStudioDdlongVideoModel(options.model)) {
    const error = validateHmStudioAdditionalVideoInput(getHmStudioPublicVideoModel(options.model), {
      seconds: options.duration, resolution: options.resolution, ratio: options.ratio,
      imageCount: images.length, videoCount: videos.length, audioCount: audios.length,
      hasFirstFrame: Boolean(options.firstFrame), hasLastFrame: Boolean(options.lastFrame), functionMode,
    });
    if (error) throw new Error(error);
  }
  if (getHmStudioUpstreamVideoModel(options.model) === HM_STUDIO_MINIMAX_H3_UPSTREAM_MODEL) {
    if (functionMode && !['first_last_frames', 'omni_reference'].includes(functionMode)) {
      throw new Error('MiniMax-H3 仅支持首尾帧或混合素材模式');
    }
    if (explicitFrames.length && (images.length || videos.length || audios.length)) {
      throw new Error('MiniMax-H3 首尾帧不能与普通参考素材混用');
    }
    if (functionMode === 'first_last_frames' && (images.length > 2 || videos.length || audios.length)) {
      throw new Error('MiniMax-H3 首尾帧模式不支持混合素材，请选择混合素材模式');
    }
  }
  form.append('model', (isNova || isHmStudioDefaultV20Model(options.model)) ? getHmStudioUpstreamVideoModel(options.model) : options.model);
  form.append('prompt', prompt);
  form.append('duration', String(options.duration));
  form.append('ratio', options.ratio);
  form.append('video_resolution', options.resolution);
  // HM channels use the upstream face pipeline exclusively. Keep this forced
  // at the adapter boundary so web, API, retry and recovery paths cannot drift.
  form.append('face', String(HM_STUDIO_UPSTREAM_FACE_ENABLED));
  if (functionMode) form.append('function_mode', functionMode);
  // Pin the replaced sd2.5 product to DDLONG; retain nova for MiniMax-H3.
  // Enforce this at the shared submission boundary (web/API/batch/retries),
  // including old queued payloads that explicitly persisted a default channel.
  const upstreamChannel = isHmStudioDdlongVideoModel(options.model) ? HM_STUDIO_DDLONG_CHANNEL : isHmStudioDefaultV20Model(options.model) ? 'default' : isNova
    ? 'nova'
    : HM_STUDIO_LUMEN_VIDEO_MODELS.has(options.model.trim().toUpperCase())
      ? 'lumen' : options.upstreamChannel;
  if (upstreamChannel) form.append('channel', upstreamChannel);

  const orderedImages = options.editorReferences ? [...images, ...explicitFrames] : [...explicitFrames, ...images];
  if (functionMode === 'omni_reference') {
    appendOmniReferences(form, orderedImages, videos, audios, options.localMediaBaseUrl);
  } else if (functionMode === 'multi_frame') {
    const frameUrls: string[] = [];
    orderedImages.forEach(source => {
      if (source) frameUrls.push(publishUpstreamReference(source, options.localMediaBaseUrl));
    });
    if (frameUrls.length > 0) form.append('multi_frames', JSON.stringify(frameUrls));
  } else {
    const first = options.firstFrame || images[0];
    const last = options.lastFrame || images[1];
    if (first) appendFileOrUrl(form, 'first_frame', 'first_frame_url', first, 'jpg', options.localMediaBaseUrl);
    if (last) appendFileOrUrl(form, 'end_frame', 'end_frame_url', last, 'jpg', options.localMediaBaseUrl);
  }

  return form;
}

/** URL-only HM video JSON protocol; preserve legacy upstream face processing. */
export function buildHmStudioVideoPayload(options: HmStudioVideoOptions): Record<string, unknown> {
  // This entire block is local preparation. A queue may already hold a submission
  // lock, but no paid request can have been sent by this payload builder.
  try {
    const fields = Object.fromEntries(buildHmStudioVideoForm(options).entries()) as Record<string, string>;
    return {
      ...fields,
      duration: options.duration,
      face: HM_STUDIO_UPSTREAM_FACE_ENABLED,
      ...(fields.materials ? { materials: JSON.parse(fields.materials) } : {}),
      ...(fields.multi_frames ? { multi_frames: JSON.parse(fields.multi_frames) } : {}),
    };
  } catch (error) {
    throw new HmSubmissionError(transportDiagnostic('HM Studio', '本地准备失败，未发送上游', error), 'rejected');
  }
}

/** Build the multipart request expected by HM Studio's compatible image API. */
export function buildHmStudioImageForm(options: HmStudioImageOptions): FormData {
  const form = new FormData();
  form.append('model', options.model);
  form.append('prompt', options.prompt);
  form.append('ratio', options.ratio);
  form.append('resolution', options.resolution || '2k');
  form.append('face', String(HM_STUDIO_UPSTREAM_FACE_ENABLED));
  if (options.negativePrompt) form.append('negative_prompt', options.negativePrompt);
  if (options.sampleStrength !== undefined) form.append('sample_strength', String(options.sampleStrength));
  if (options.intelligentRatio !== undefined) form.append('intelligent_ratio', String(options.intelligentRatio));
  if (options.upstreamChannel) form.append('channel', options.upstreamChannel);

  const imageUrls: string[] = [];
  for (const source of (options.imageSources || []).filter(Boolean).slice(0, 10)) {
    imageUrls.push(publishUpstreamReference(source, options.localMediaBaseUrl));
  }
  if (imageUrls.length === 1) form.append('image_url', imageUrls[0]);
  if (imageUrls.length > 1) form.append('image_urls', JSON.stringify(imageUrls));
  return form;
}

function parseProgress(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.min(100, value));
  const parsed = Number.parseInt(String(value ?? '0'), 10);
  return Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) : 0;
}

function resolveResultUrl(value: unknown, baseUrl: string): string {
  const url = typeof value === 'string' ? value : '';
  if (!url) return '';
  return url.startsWith('/') ? `${baseUrl.replace(/\/+$/, '')}${url}` : url;
}

/** Normalize HM Studio's asynchronous task response for both live and recovered polling. */
export function normalizeHmStudioTask(raw: any, baseUrl: string): NormalizedHmStudioTask {
  const payload = raw?.data && typeof raw.data === 'object' ? raw.data : raw || {};
  const status = String(payload.status || raw?.status || '').toLowerCase();
  const resultUrls = Array.isArray(payload.result_urls)
    ? payload.result_urls
    : Array.isArray(raw?.result_urls) ? raw.result_urls : [];
  const resultUrl = resolveResultUrl(
    resultUrls[0]
      || payload.video_url
      || payload.image_url
      || payload.result_url
      || payload.url
      || payload.result?.url,
    baseUrl,
  );
  const errorValue = payload.fail_reason || payload.failure_reason || payload.error || raw?.fail_reason || raw?.error;
  const error = typeof errorValue === 'object' && errorValue
    ? String(errorValue.message || JSON.stringify(errorValue))
    : String(errorValue || '');

  return {
    status,
    progress: status === 'success' || status === 'completed'
      ? 100
      : parseProgress(payload.progress_pct ?? raw?.progress_pct ?? payload.progress ?? raw?.progress),
    progressText: String(payload.progress_text || raw?.progress_text || ''),
    resultUrl,
    error: error ? upstreamDiagnostic('HM Studio', '任务失败', { error: errorValue, error_code: payload.error_code ?? raw?.error_code }) : '',
  };
}

export async function waitForHmStudioTask(options: {
  baseUrl: string;
  taskId: string;
  apiKey?: string;
  timeoutMs?: number;
  pollIntervalMs?: number;
  onProgress?: (task: NormalizedHmStudioTask) => void;
}): Promise<NormalizedHmStudioTask> {
  const deadline = Date.now() + (options.timeoutMs || 10 * 60_000);
  const headers: Record<string, string> = {};
  if (options.apiKey) headers.Authorization = `Bearer ${options.apiKey}`;

  while (Date.now() < deadline) {
    const response = await fetch(hmStudioTaskUrl(options.baseUrl, options.taskId), {
      headers,
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      throw new Error(await responseDiagnostic('HM Studio', '任务查询 task_id=' + options.taskId, response, options.apiKey));
    }

    const task = normalizeHmStudioTask(await diagnosticJson('HM Studio', '任务查询 task_id=' + options.taskId, response, options.apiKey), options.baseUrl);
    options.onProgress?.(task);
    if (task.status === 'success' || task.status === 'completed') {
      if (!task.resultUrl) throw new Error('HM Studio task succeeded without a result URL');
      return task;
    }
    if (task.status === 'failed' || task.status === 'failure') {
      throw new Error(task.error || 'HM Studio task failed');
    }
    await new Promise(resolve => setTimeout(resolve, options.pollIntervalMs || 3000));
  }

  throw new Error('HM Studio task polling timed out');
}
import { upstreamDiagnostic, responseDiagnostic, diagnosticJson } from './upstreamDiagnostic.js';
