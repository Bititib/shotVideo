import type { RequestHandler } from 'express';
import { publicApiDiagnostics, publicApiErrorReason } from '../services/publicApiDiagnostics.js';

// Only the authenticated model list can expose input limits. Keep routing*
// diagnostics private even when nested inside the source specification.
function publicInputLimits(value: Record<string, unknown>, names: readonly string[]) {
  const limits: Record<string, unknown> = {};
  for (const key of ['maxImages', 'maxVideos', 'maxAudios', 'maxOutputs', 'minImages', 'maxReferences', 'outputsPerTask', 'defaultSeconds']) {
    if (Number.isFinite(value[key])) limits[key] = value[key];
  }
  for (const key of ['firstFrame', 'lastFrame']) {
    if (typeof value[key] === 'boolean') limits[key] = value[key];
  }
  for (const key of ['resolutions', 'ratios', 'qualities']) {
    const options = value[key];
    if (Array.isArray(options)) limits[key] = options.filter(item =>
      typeof item === 'string' && publicApiErrorReason(item, names) === item);
  }
  const rule = value.duration;
  if (rule && typeof rule === 'object' && !Array.isArray(rule)) {
    const { mode, min, max, step, values } = rule as Record<string, unknown>;
    if (typeof mode === 'string' && ['fixed', 'range', 'options'].includes(mode)
      && [min, max, step].every(Number.isFinite) && Array.isArray(values)) {
      limits.duration = { mode, min, max, step, values: values.filter(Number.isFinite) };
    }
  }
  return limits;
}

/** User API boundary only; saved diagnostics and admin responses are untouched. */
export function publicApiErrorResponse(privateNames: () => readonly string[]): RequestHandler {
  return (req, res, next) => {
    const json = res.json;
    res.json = function (body: any) {
      const names = privateNames();
      const safe = publicApiDiagnostics(body, names);
      if (req.method === 'GET' && req.route?.path === '/models' && res.statusCode === 200
        && body?.object === 'list' && !body.error && Array.isArray(body.data)) {
        body.data.forEach((model: any, index: number) => {
          const limits = model?.routingLimits;
          if (model?.object === 'model' && model.capabilityVersion === 1 && !model.error
            && limits && typeof limits === 'object' && !Array.isArray(limits)) {
            safe.data[index].routingLimits = publicInputLimits(limits, names);
          }
        });
      }
      return json.call(this, safe);
    };
    next();
  };
}
