import type { RequestHandler } from 'express';
import { publicApiDiagnostics, publicApiErrorReason } from '../services/publicApiDiagnostics.js';
import type { ModelInputLimits } from '../../shared/modelRouting.js';

// The plugin's public routingLimits share a prefix with internal routing diagnostics.
// Project only documented input fields from the local GET /models response.
function publicLimits(limits: ModelInputLimits, names: readonly string[]) {
  const { duration, maxImages, maxVideos, maxAudios, minImages, maxOutputs, maxReferences, outputsPerTask,
    defaultSeconds, resolutions, ratios, qualities, firstFrame, lastFrame } = limits;
  const number = (v?: number) => Number.isFinite(v) ? v : undefined;
  const strings = (v: string[]) => Array.isArray(v) ? v.filter(item => typeof item === 'string' && publicApiErrorReason(item, names) === item) : undefined;
  return {
    maxImages: number(maxImages), maxVideos: number(maxVideos), maxAudios: number(maxAudios),
    minImages: number(minImages), maxOutputs: number(maxOutputs), maxReferences: number(maxReferences),
    outputsPerTask: number(outputsPerTask), defaultSeconds: number(defaultSeconds),
    resolutions: strings(resolutions), ratios: strings(ratios), qualities: strings(qualities),
    firstFrame: typeof firstFrame === 'boolean' ? firstFrame : undefined,
    lastFrame: typeof lastFrame === 'boolean' ? lastFrame : undefined,
    duration: duration && ['fixed','range','options'].includes(duration.mode) ? {
      mode: duration.mode, min: number(duration.min), max: number(duration.max), step: number(duration.step),
      values: Array.isArray(duration.values) ? duration.values.filter(Number.isFinite) : [],
    } : undefined,
  };
}

/** User API boundary only; saved diagnostics and admin responses are untouched. */
export function publicApiErrorResponse(privateNames: () => readonly string[]): RequestHandler {
  return (req, res, next) => {
    const json = res.json;
    res.json = function (body: any) {
      const names = privateNames();
      const safe = publicApiDiagnostics(body, names);
      if (req.method === 'GET' && req.route?.path === '/models' && res.statusCode === 200
        && !body?.error && safe?.object === 'list' && Array.isArray(safe.data)) {
        safe.data.forEach((model: any, i: number) => {
          const raw = body.data[i];
          const limits = raw?.routingLimits;
          if (model?.object === 'model' && model.capabilityVersion === 1 && !raw.error
            && limits && typeof limits === 'object' && !Array.isArray(limits)) {
            model.routingLimits = publicLimits(limits, names);
          }
        });
      }
      return json.call(this, safe);
    };
    next();
  };
}
