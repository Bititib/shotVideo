import { allowsDuration, defaultRoutingLimits, type MediaKind, type ModelInputLimits } from './modelRouting.js';

export const FUNAI_BASE_URL = 'https://ztyunjuan.com';
export type FunAiConfiguration = { protocol: 'images' | 'gemini' | 'videos' };
export const FUNAI_MODEL_PREFIX = 'funai-';
export const FUNAI_OMNI_FLASH_11_MODEL = 'omniomni-flash-1.1';
export const FUNAI_OMNI_FLASH_ENTRY = 'gemini-omni-flash';
/** Keep the existing sale/API identity while changing only its execution model. */
export function funAiSaleModel(model: string) {
  return model === FUNAI_OMNI_FLASH_11_MODEL ? FUNAI_OMNI_FLASH_ENTRY : model;
}
export function isFunAiOmniFlash(model: string) {
  return model === FUNAI_OMNI_FLASH_ENTRY || model === FUNAI_OMNI_FLASH_11_MODEL;
}
export const FUNAI_IMAGE_MODELS = [
  'gpt-image-2', 'gpt-image-medium', 'nano-banana', 'gemini-2.5-flash-image',
  'nano-banana-pro', 'gemini-3-pro-image', 'gemini-3-pro-image-preview',
  'nano-banana2', 'gemini-3.1-flash-image-preview',
] as const;
export const FUNAI_VIDEO_MODELS = [
  'minimax-h3', 'kling-o3', 'kling-o3-pro-v2v-reference', 'kling-o3-standard-v2v-reference',
  'kling-v3', 'kling-v3-omni-v2v-create', 'runway-gen4-turbo', 'runway-gen4.5',
  'happy-horse', 'happy-horse-1.1', 'sora-2', 'sora-2-pro', 'gemini-omni', 'gemini-omni-flash',
  'veo-3.1', 'veo-3.1-fast', 'veo-3.1-lite', 'veo-3.1-fl', 'veo-3.1-fast-fl',
] as const;
const imageRatios = ['1:1', '5:4', '9:16', '21:9', '16:9', '3:2', '4:3', '4:5', '3:4', '2:3'];
const wideRatios = ['16:9', '9:16'];
export function funAiModelKind(model: string): 'image' | 'video' | null {
  if (model === FUNAI_OMNI_FLASH_11_MODEL) return 'video';
  return (FUNAI_IMAGE_MODELS as readonly string[]).includes(model) ? 'image'
    : (FUNAI_VIDEO_MODELS as readonly string[]).includes(model) ? 'video' : null;
}
export function isFunAiGeminiImage(model: string) {
  return funAiModelKind(model) === 'image' && !model.startsWith('gpt-image-');
}

/** Only explicit admin routes may use a model outside the synchronized catalog. */
export function validateFunAiConfiguration(model: string, kind: MediaKind, config: FunAiConfiguration | undefined, limits: ModelInputLimits) {
  const protocol = config?.protocol;
  const known = funAiModelKind(model);
  if (kind === 'video' ? protocol !== 'videos' : protocol !== 'images' && protocol !== 'gemini') {
    throw new Error('请选择与生成类型对应的 FunAI 接口');
  }
  if (known && (known !== kind || isFunAiGeminiImage(model) !== (protocol === 'gemini'))) {
    throw new Error('所选接口与该 FunAI 上游型号的已知协议不符');
  }
  if (limits.outputsPerTask !== undefined || limits.maxReferences !== undefined && limits.maxReferences < limits.minImages) {
    throw new Error('FunAI 每个上游任务只返回一份结果，素材合计上限不能小于最少参考图数');
  }
  if (limits.ratios.some(ratio => !/^[1-9]\d{0,3}:[1-9]\d{0,3}$/.test(ratio))) throw new Error('请填写有效画幅，例如 16:9');
  const supported = known ? funAiModelLimits(model) : undefined;
  if (kind === 'image') {
    if (limits.firstFrame || limits.lastFrame || limits.maxVideos || limits.maxAudios || limits.maxOutputs > 4) {
      throw new Error('FunAI 图片只接受图片参考，最多输出 4 张');
    }
    const maxImages = protocol === 'gemini' ? 14 : 16;
    if (limits.maxImages > maxImages) throw new Error('此图片协议最多支持 ' + maxImages + ' 张参考图');
    if (limits.resolutions.some(r => !['1K', '2K', '4K'].includes(r))) throw new Error('图片分辨率支持 1K、2K、4K');
    const qualities = protocol === 'gemini' ? [] : supported?.qualities ?? ['low', 'medium', 'high'];
    if (limits.qualities.some(q => !qualities.includes(q))) throw new Error('此图片协议不支持所选质量档位');
  } else {
    const d = limits.duration;
    if (limits.maxOutputs !== 1 || limits.qualities.length || ![d.min, d.max, d.step, ...d.values].every(Number.isSafeInteger)) {
      throw new Error('FunAI 视频每次输出一条，时长须为整数秒，不支持图片质量档位');
    }
    if (limits.firstFrame && limits.maxImages < 1 || limits.lastFrame && (!limits.firstFrame || limits.maxImages < 2)) {
      throw new Error('首帧至少需要 1 张图片额度，尾帧须同时支持首帧且至少有 2 张图片额度');
    }
    if (!known && (limits.maxVideos || limits.maxAudios)) throw new Error('通用视频接口仅支持图片参考，音视频参考需使用已适配的专用型号');
    if (supported) {
      const seconds = d.mode === 'options' ? d.values : d.mode === 'fixed' ? [d.min]
        : Array.from({length: Math.floor((d.max - d.min) / d.step) + 1}, (_, i) => d.min + i * d.step);
      if (seconds.some(n => !allowsDuration(supported.duration, n))) throw new Error('所选时长超出该 FunAI 型号支持的范围');
    }
  }
  if (supported && (limits.minImages < supported.minImages || limits.maxImages > supported.maxImages
    || limits.maxVideos > supported.maxVideos || limits.maxAudios > supported.maxAudios
    || limits.firstFrame && !supported.firstFrame || limits.lastFrame && !supported.lastFrame
    || limits.ratios.some(r => !supported.ratios.includes(r)) || limits.resolutions.some(r => !supported.resolutions.includes(r)))) {
    throw new Error('画幅、分辨率或素材设置超出该 FunAI 型号支持的范围');
  }
}
/** Public docs checked 2026-10-12; discovery controls availability, never guessed IDs. */
export function funAiModelLimits(model: string): ModelInputLimits {
  // These are the retained sale's input restrictions, not a claim that the
  // newly listed upstream has independently verified identical capabilities.
  model = funAiSaleModel(model);
  const kind = funAiModelKind(model);
  if (!kind) throw new Error('FunAI 尚未适配此模型，请核对文档');
  const l = defaultRoutingLimits();
  if (kind === 'image') return { ...l, maxImages: isFunAiGeminiImage(model) ? 14 : 16,
    maxOutputs: 4, resolutions: ['1K', '2K', '4K'], ratios: [...imageRatios],
    qualities: model === 'gpt-image-2' ? ['low', 'medium', 'high'] : model === 'gpt-image-medium' ? ['medium'] : [] };
  const result: ModelInputLimits = { ...l, ratios: [...wideRatios] };
  const range = (min: number, max: number) => { result.duration = { mode: 'range', min, max, step: 1, values: [] }; };
  const options = (values: number[]) => { result.duration = { mode: values.length === 1 ? 'fixed' : 'options', min: values[0], max: values.at(-1)!, step: 1, values }; };
  if (model === 'minimax-h3') {
    range(5, 15); result.maxImages = 5; result.maxAudios = 3; result.firstFrame = result.lastFrame = true;
    result.resolutions = ['1440p']; result.ratios = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
  } else if (model.startsWith('kling-')) {
    range(3, 15);
    if (model === 'kling-o3' || model === 'kling-v3') {
      result.maxImages = model === 'kling-o3' ? 6 : 2;
      result.maxVideos = model === 'kling-o3' ? 1 : 0;
      result.firstFrame = result.lastFrame = true;
      result.ratios = ['16:9', '1:1', '9:16']; result.resolutions = ['720p', '1080p', '4K'];
    } else {
      result.maxImages = model === 'kling-v3-omni-v2v-create' ? 6 : 4; result.maxVideos = 1;
      result.firstFrame = result.lastFrame = model !== 'kling-v3-omni-v2v-create';
    }
  } else if (model.startsWith('runway-')) {
    options(model === 'runway-gen4-turbo' ? [5, 10] : [5, 8, 10]); result.maxImages = 1; result.firstFrame = true;
    result.minImages = model === 'runway-gen4-turbo' ? 1 : 0;
  } else if (model.startsWith('happy-horse')) {
    range(3, 15); result.maxImages = 9; result.maxVideos = model === 'happy-horse' ? 1 : 0;
    result.firstFrame = true; result.resolutions = ['720p', '1080p']; result.ratios = ['16:9', '9:16', '1:1', '4:3', '3:4'];
  } else if (model.startsWith('sora-')) {
    options([4, 8, 12]); result.maxImages = 1; result.firstFrame = true;
  } else if (model.startsWith('gemini-omni')) {
    range(3, 10);
    // Flash docs conflict about ordinary references. Use the explicit role protocol
    // and its smaller element limit until the provider confirms broader support.
    result.maxImages = model === 'gemini-omni' ? 5 : 3;
    result.maxVideos = model === 'gemini-omni' ? 0 : 1; result.firstFrame = model !== 'gemini-omni';
  } else {
    options(model.includes('-fast') ? [8] : [4, 6, 8]); result.resolutions = ['720p', '1080p'];
    const frames = model.endsWith('-fl') || model === 'veo-3.1-lite';
    result.maxImages = frames ? 2 : 3; result.firstFrame = result.lastFrame = frames;
  }
  return result;
}
