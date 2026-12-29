// Both the UI and queue use the same capability checks. A segment is indivisible.
export function segmentImageCount(part) {
  return new Set(part.references.map(ref => ref.number).filter(Boolean)).size;
}

export function segmentSeconds(part, model) {
  if (model?.id === 'local-segment-preview' && !model.real) return part.target;
  const rule = model?.segmentLimits?.duration;
  if (!rule) return null;
  if (rule.mode === 'options') {
    return [...rule.values].sort((a, b) => a - b).find(n => n >= part.target) ?? null;
  }
  if (rule.mode === 'fixed') return rule.min >= part.target ? rule.min : null;
  const step = rule.step || 1;
  const seconds = rule.min + Math.max(0, Math.ceil((part.target - rule.min) / step)) * step;
  return seconds <= rule.max ? seconds : null;
}

export function segmentProblem(part, model, ratio, resolution) {
  if (!part?.prompt?.trim() || !Number.isFinite(part.target) || part.target <= 0) return '请先补全本段导演稿和时长';
  if (!model) return '请选择分段视频模型';
  if (!model.real && model.id === 'local-segment-preview') return '';
  const limits = model.segmentLimits;
  if (!model.real || !limits?.duration || !Number.isFinite(limits.maxImages)) return '该模型未提供整段时长和参考图规格，请更换模型';
  const count = segmentImageCount(part);
  const max = Math.min(limits.maxImages, limits.maxReferences ?? Infinity);
  const issues = [];
  if (!segmentSeconds(part, model)) issues.push('本段 ' + part.target + ' 秒，模型最长 ' + limits.duration.max + ' 秒');
  if (count > max) issues.push(count + ' 张参考图，最多支持 ' + max + ' 张');
  if (count < limits.minImages) issues.push('至少需要 ' + limits.minImages + ' 张参考图');
  if (limits.ratios?.length && !limits.ratios.includes(ratio)) issues.push('不支持画幅 ' + ratio);
  if (limits.resolutions?.length && !limits.resolutions.includes(resolution)) issues.push('不支持此清晰度');
  if (limits.promptMax && Array.from(part.prompt).length > limits.promptMax) issues.push('导演稿超过 ' + limits.promptMax + ' 字');
  return issues.join('，');
}

export function buildSegmentVideoPayload(input, referenceImages) {
  if (!input.segment || !input.prompt || referenceImages.length !== segmentImageCount(input) || referenceImages.some(image => !image)) {
    throw Error('本段导演稿或参考图不完整');
  }
  return {
    model: input.modelId, prompt: input.prompt, video_length: input.duration,
    aspect_ratio: input.aspectRatio, resolution: input.resolution,
    reference_images: referenceImages,
    ...(input.omniReference && referenceImages.length ? { function_mode: 'omni_reference' } : {}),
  };
}
