// Use the published capabilities in the picker, quote and queue. Never infer
// a real model's duration from its display name or the simulation catalog.
export function durationValues(rule) {
  if (!rule) return [];
  let values = [];
  if (rule.mode === 'options') values = rule.values || [];
  else if (rule.mode === 'fixed') values = [rule.min];
  else if (rule.mode === 'range' && rule.min > 0 && rule.max >= rule.min) {
    const step = rule.step > 0 ? rule.step : 1;
    const size = Math.floor((rule.max - rule.min) / step + 1e-8) + 1;
    if (size > 10000) return [];
    values = Array.from({length:size}, (_,i) => Number((rule.min + i * step).toFixed(6)));
  }
  return [...new Set(values.filter(n => Number.isFinite(n) && n > 0))].sort((a,b)=>a-b);
}

export function segmentImageCount(part) {
  return new Set((part.references || []).map(ref => ref.number).filter(Boolean)).size;
}

function supports(limits, ratio, resolution) {
  return (!ratio || !limits.ratios?.length || limits.ratios.includes(ratio)) &&
    (!resolution || !limits.resolutions?.length || limits.resolutions.includes(resolution));
}

export function modelSeconds(model, ratio, resolution, part) {
  const limits = model?.segmentLimits;
  if (!limits || !supports(limits, ratio, resolution)) return [];
  const values = durationValues(limits.duration);
  if (!Array.isArray(limits.routes)) return values;
  const count = part && segmentImageCount(part);
  const candidates = new Set(limits.routes.filter(r => supports(r, ratio, resolution) && (!part ||
    (count >= (r.minImages || 0) && count <= Math.min(r.maxImages, r.maxReferences ?? Infinity) &&
     (!r.promptMax || Array.from(part.prompt || '').length <= r.promptMax))))
    .flatMap(r => durationValues(r.duration)));
  return values.filter(value => candidates.has(value));
}

export function durationLabel(model, ratio, resolution) {
  if (!model?.real && model?.id === 'local-segment-preview') return '原稿时长 · 本地预演';
  const values = modelSeconds(model,ratio,resolution);
  if (!values.length) return '当前规格无可用时长';
  if (values.length <= 6) return values.join(' / ') + ' 秒';
  const step = Number((values[1]-values[0]).toFixed(6));
  const regular = values.every((v,i) => Math.abs(v - values[0] - i*step)<1e-6);
  return regular ? values[0]+'–'+values.at(-1)+' 秒'+(step!==1?' · 每 '+step+' 秒一档':'') :
    values.length+' 档 · 最长 '+values.at(-1)+' 秒';
}

export function segmentSeconds(part, model, ratio, resolution) {
  if (model?.id === 'local-segment-preview' && !model.real) return part.target;
  return modelSeconds(model,ratio,resolution,part).find(n => n >= part.target - 1e-7) ?? null;
}

export function segmentProblem(part, model, ratio, resolution) {
  if (part?.directionReady === false) return part.qualityProblem || '请先生成本段导演稿';
  if (!part?.prompt?.trim() || !Number.isFinite(part.target) || part.target <= 0) return '请先补全本段导演稿和时长';
  if (!model) return '请选择分段视频模型';
  if (!model.real && model.id === 'local-segment-preview') return part.fitIssue || '';
  if (part.durationProblem || part.qualityProblem) return part.durationProblem || part.qualityProblem;
  const limits = model.segmentLimits;
  if (!model.real || !durationValues(limits?.duration).length || !Number.isFinite(limits.maxImages)) return '该模型未提供整段时长和参考图规格，请更换模型';
  const count = segmentImageCount(part);
  const max = Math.min(limits.maxImages, limits.maxReferences ?? Infinity);
  const issues = [];
  const longest = modelSeconds(model,ratio,resolution).at(-1);
  if (longest && part.target > longest+1e-7) issues.push('本段 ' + part.target + ' 秒，模型最长 ' + longest + ' 秒');
  if (count > max) issues.push(count + ' 张参考图，最多支持 ' + max + ' 张');
  if (count < limits.minImages) issues.push('至少需要 ' + limits.minImages + ' 张参考图');
  if (limits.ratios?.length && !limits.ratios.includes(ratio)) issues.push('不支持画幅 ' + ratio);
  if (limits.resolutions?.length && !limits.resolutions.includes(resolution)) issues.push('不支持此清晰度 ' + resolution);
  if (limits.promptMax && Array.from(part.prompt).length > limits.promptMax) issues.push('导演稿超过 ' + limits.promptMax + ' 字');
  if (!issues.length && !segmentSeconds(part, model,ratio,resolution)) issues.push('当前模型没有同时支持本段时长、参考图和画面规格的线路');
  return issues.join('，');
}

export function buildSegmentVideoPayload(input, referenceImages) {
  if (input.directionReady === false || !input.segment || !input.prompt ||
      referenceImages.length !== segmentImageCount(input) || referenceImages.some(image => !image)) {
    throw Error('本段导演稿或参考图不完整');
  }
  return {
    model: input.modelId, prompt: input.prompt, video_length: input.duration,
    aspect_ratio: input.aspectRatio, resolution: input.resolution,
    reference_images: referenceImages,
    ...(input.omniReference && referenceImages.length ? { function_mode: 'omni_reference' } : {}),
  };
}
