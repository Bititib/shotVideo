import type { ChannelModelCatalogEntry } from '../../shared/channelModelConfiguration.js';
import { defaultRoutingLimits, type DurationRule, type ModelInputLimits } from '../../shared/modelRouting.js';
import { diagnosticJson, transportDiagnostic, upstreamDiagnostic } from './upstreamDiagnostic.js';

// The public video matrix at /docs/ uses this feed. Never send channel credentials to the docs host.
const catalogUrl = 'https://pro666.top/docs-api/export.json';
const stage = '读取公开视频目录';
const badGateway = (message: string) => Object.assign(new Error(message), { status: 502 });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function integer(value: unknown, field: string, min: number, max: number) {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error('晚风目录缺少有效的' + field);
  }
  return n;
}

function durationRule(c: Record<string, unknown>): DurationRule {
  const allowed = c.allowed_durations ?? [];
  if (!Array.isArray(allowed)) throw new Error('晚风目录的可选时长格式异常');
  const values = [...new Set(allowed.map(s => integer(s, '可选时长', 1, 3600)))].sort((a, b) => a - b);
  const min = values[0] ?? integer(c.duration_min_seconds, '最短时长', 1, 3600);
  const max = values.at(-1) ?? integer(c.duration_max_seconds, '最长时长', 1, 3600);
  if (min > max) throw new Error('晚风目录的时长范围无效');
  return { mode: min === max ? 'fixed' : values.length ? 'options' : 'range',
    min, max, step: 1, values: values.length > 1 ? values : [] };
}

function options(value: unknown, pattern: RegExp, label: string): string[] {
  if (!Array.isArray(value) || !value.length || value.length > 50
    || !value.every(v => typeof v === 'string' && v.length <= 80 && pattern.test(v))) {
    throw new Error('晚风目录缺少有效的' + label);
  }
  return [...new Set(value)];
}

function limitsFor(row: Record<string, unknown>): ModelInputLimits {
  const c = row.capabilities;
  if (!isRecord(c)) throw new Error('晚风目录未提供模型参数');
  const maxImages = integer(c.max_reference_images, '参考图上限', 0, 100);
  const modes = c.generation_modes;
  const description = typeof row.source_description === 'string' ? row.source_description : '';
  // The export currently publishes combined caps and required image counts only in the description.
  const combined = description.match(/(?:素材合计最多|合计最高)\s*(\d+)\s*个/)?.[1];
  const minimum = description.match(/至少需要\s*(\d+)\s*张参考图/)?.[1];
  const minImages = minimum ? integer(minimum, '最少参考图数', 0, maxImages) : 0;
  if (Array.isArray(modes) && modes.length && !modes.includes('text-to-video') && !minImages) {
    throw new Error('晚风未明确该模式必需的参考素材，暂无法自动配置');
  }
  // The unified protocol accepts first_image / last_image separately from reference arrays.
  return {
    ...defaultRoutingLimits(), minImages, maxImages,
    maxVideos: integer(c.max_reference_videos, '参考视频上限', 0, 100),
    maxAudios: integer(c.max_reference_audios, '参考音频上限', 0, 100),
    ...(combined ? { maxReferences: integer(combined, '素材合计上限', minImages, 300) } : {}),
    resolutions: options(c.resolutions, /^[a-z0-9][a-z0-9._-]*$/i, '分辨率'),
    ratios: options(c.aspect_ratios, /^[1-9]\d{0,3}:[1-9]\d{0,3}$/, '画幅'),
    duration: durationRule(c), firstFrame: maxImages > 0, lastFrame: maxImages > 1,
  };
}

function parseCatalog(data: unknown[]): ChannelModelCatalogEntry[] {
  const entries = new Map<string, ChannelModelCatalogEntry>();
  for (const row of data) {
    if (!isRecord(row) || row.source_status !== 'active') continue;
    const id = row.model_name;
    if (typeof id !== 'string' || !id || id !== id.trim() || id.length > 160 || /[\x00-\x1f\x7f*]/.test(id)) continue;
    const entry: ChannelModelCatalogEntry = { id, kind: 'video' };
    if (entries.has(id)) entry.unavailableReason = '晚风目录返回了重复的型号，无法确定参数';
    else {
      try { entry.limits = limitsFor(row); }
      catch (error) { entry.unavailableReason = (error as Error).message; }
    }
    entries.set(id, entry);
  }
  if (!entries.size) throw badGateway('晚风公开视频目录未返回有效的在用型号，已保留原配置');
  return [...entries.values()];
}

export async function wanfengVideoCatalog(): Promise<ChannelModelCatalogEntry[]> {
  let response: Response;
  try {
    response = await fetch(catalogUrl, {
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { Accept: 'application/json', 'User-Agent': 'ShotVideo/1.0' },
    });
  } catch (error) {
    throw badGateway(transportDiagnostic('晚风', stage, error));
  }
  const payload = await diagnosticJson('晚风', stage, response)
    .catch(error => { throw badGateway(error.message); });
  if (!response.ok || payload?.success === false || payload?.error || !Array.isArray(payload?.data)) {
    throw badGateway(upstreamDiagnostic('晚风', stage, payload?.error || payload?.message ? payload
      : { message: '晚风公开视频目录未返回有效的 data 数组' }, '', response.status,
      response.headers.get('x-request-id') ?? undefined));
  }
  return parseCatalog(payload.data);
}
