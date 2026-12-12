import { gte, inArray, isNotNull, and } from 'drizzle-orm';
import { db } from '../db/index.js';
import { contents, models as modelsTable } from '../db/schema.js';
import { parseUtcTimestamp } from '../../shared/time.js';
import { callableModelId } from './modelAccessService.js';
import {
  normalizeSuccessRateWindow,
  type ModelSuccessRateResponse,
  type ModelSuccessRateSummary,
  type SuccessRateBucket,
  type SuccessRateWindow,
} from '../../shared/modelSuccessRate.js';

export interface ContentOutcomeRecord {
  modelId: string | null;
  type?: string | null;
  status: string | null;
  resultUrl?: string | null;
  createdAt: string | null;
}

const WINDOW_CONFIG: Record<SuccessRateWindow, { durationMs: number; bucketCount: number }> = {
  '1h': { durationMs: 60 * 60 * 1000, bucketCount: 12 },          // 5 min per bucket
  '6h': { durationMs: 6 * 60 * 60 * 1000, bucketCount: 12 },      // 30 min per bucket
  '24h': { durationMs: 24 * 60 * 60 * 1000, bucketCount: 12 },    // 2 hours per bucket
  '7d': { durationMs: 7 * 24 * 60 * 60 * 1000, bucketCount: 14 }, // 12 hours per bucket
};

const TERMINAL_STATUSES = ['completed', 'success', 'failed', 'error'] as const;
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatBeijingRange(startMs: number, endMs: number, window: SuccessRateWindow): string {
  const s = new Date(startMs + BEIJING_OFFSET_MS);
  const e = new Date(endMs + BEIJING_OFFSET_MS);
  if (window === '7d') {
    const sm = pad2(s.getUTCMonth() + 1);
    const sd = pad2(s.getUTCDate());
    const sh = pad2(s.getUTCHours());
    const eh = pad2(e.getUTCHours());
    return `${sm}/${sd} ${sh}:00–${eh}:00`;
  }
  return `${pad2(s.getUTCHours())}:${pad2(s.getUTCMinutes())}–${pad2(e.getUTCHours())}:${pad2(e.getUTCMinutes())}`;
}

function roundRate(succeeded: number, total: number): number | null {
  if (total <= 0) return null;
  return Math.round((succeeded / total) * 1000) / 10;
}

function isRecordSucceeded(record: ContentOutcomeRecord): boolean {
  const okStatus = record.status === 'completed' || record.status === 'success';
  if (!okStatus) return false;
  if (record.type === 'video') {
    return Boolean(record.resultUrl && record.resultUrl.trim());
  }
  return true;
}

function toSqliteUtcString(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

export function aggregateModelSuccessRates(
  records: readonly ContentOutcomeRecord[],
  windowInput: SuccessRateWindow = '24h',
  now = Date.now(),
  aliasMap?: ReadonlyMap<string, string>,
): ModelSuccessRateResponse {
  const window = normalizeSuccessRateWindow(windowInput);
  const { durationMs, bucketCount } = WINDOW_CONFIG[window];
  const bucketMs = durationMs / bucketCount;
  const startMs = now - durationMs;

  const bucketTemplates = Array.from({ length: bucketCount }, (_, i) => {
    const bStart = startMs + i * bucketMs;
    const bEnd = startMs + (i + 1) * bucketMs;
    return {
      startAt: new Date(bStart).toISOString(),
      endAt: new Date(bEnd).toISOString(),
      label: formatBeijingRange(bStart, bEnd, window),
    };
  });

  const acc = new Map<string, { succeeded: number[]; failed: number[] }>();

  for (const row of records) {
    const rawId = row.modelId?.trim();
    if (!rawId) continue;
    if (!row.status || !(TERMINAL_STATUSES as readonly string[]).includes(row.status)) continue;
    const ts = parseUtcTimestamp(row.createdAt);
    if (!Number.isFinite(ts) || ts < startMs || ts > now) continue;
    const rawIdx = Math.floor((ts - startMs) / bucketMs);
    const idx = Math.max(0, Math.min(bucketCount - 1, rawIdx));
    const ok = isRecordSucceeded(row);

    const keys = new Set<string>([rawId]);
    const alias = aliasMap?.get(rawId);
    if (alias) keys.add(alias);

    for (const key of keys) {
      let entry = acc.get(key);
      if (!entry) {
        entry = {
          succeeded: new Array(bucketCount).fill(0),
          failed: new Array(bucketCount).fill(0),
        };
        acc.set(key, entry);
      }
      if (ok) entry.succeeded[idx] += 1;
      else entry.failed[idx] += 1;
    }
  }

  const models: Record<string, ModelSuccessRateSummary> = {};
  for (const [modelId, counts] of acc.entries()) {
    let total = 0;
    let succeeded = 0;
    let failed = 0;
    const buckets: SuccessRateBucket[] = bucketTemplates.map((tpl, i) => {
      const s = counts.succeeded[i];
      const f = counts.failed[i];
      const t = s + f;
      total += t;
      succeeded += s;
      failed += f;
      return {
        ...tpl,
        total: t,
        succeeded: s,
        failed: f,
        rate: roundRate(s, t),
      };
    });
    models[modelId] = {
      modelId,
      window,
      total,
      succeeded,
      failed,
      rate: roundRate(succeeded, total),
      buckets,
    };
  }

  return {
    window,
    checkedAt: new Date(now).toISOString(),
    models,
  };
}

const CACHE_TTL_MS = 30_000;
const cache = new Map<SuccessRateWindow, { expiresAt: number; data: ModelSuccessRateResponse }>();

export function getModelSuccessRates(windowInput: unknown = '24h', now = Date.now()): ModelSuccessRateResponse {
  const window = normalizeSuccessRateWindow(windowInput);
  const hit = cache.get(window);
  if (hit && hit.expiresAt > now) return hit.data;

  const { durationMs } = WINDOW_CONFIG[window];
  const cutoffStr = toSqliteUtcString(now - durationMs - 60_000);

  const rows = db
    .select({
      modelId: contents.modelId,
      type: contents.type,
      status: contents.status,
      resultUrl: contents.resultUrl,
      createdAt: contents.createdAt,
    })
    .from(contents)
    .where(
      and(
        isNotNull(contents.modelId),
        gte(contents.createdAt, cutoffStr),
        inArray(contents.status, [...TERMINAL_STATUSES]),
      ),
    )
    .all();

  const aliasMap = new Map<string, string>();
  try {
    const catalogModels = db.select().from(modelsTable).all();
    for (const m of catalogModels) {
      const pubId = callableModelId(m as any);
      if (pubId && pubId !== m.modelId) aliasMap.set(m.modelId, pubId);
    }
  } catch {
    // ignore alias lookup errors
  }

  const data = aggregateModelSuccessRates(rows, window, now, aliasMap);
  cache.set(window, { expiresAt: now + CACHE_TTL_MS, data });
  return data;
}
