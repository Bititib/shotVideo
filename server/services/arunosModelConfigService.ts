import { eq } from 'drizzle-orm';
import { arunosDefaultModelConfig, validateArunosModelConfig, type ArunosModelConfig } from '../../shared/arunos.js';
import { db } from '../db/index.js';
import { settings } from '../db/schema.js';

const SETTING_KEY = 'arunos_model_configurations_v1';

type StoredMap = Record<string, ArunosModelConfig>;

const compositeKey = (channelId: number, modelId: string) => `${channelId}:${modelId}`;

function readMap(): StoredMap {
  try {
    const row = db.select().from(settings).where(eq(settings.key, SETTING_KEY)).get();
    if (!row?.value) return Object.create(null);
    const parsed = JSON.parse(row.value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return Object.create(null);
    const out: StoredMap = Object.create(null);
    for (const [k, v] of Object.entries(parsed)) {
      try {
        out[k] = validateArunosModelConfig(v);
      } catch {
        // Ignore malformed legacy entry rather than crashing reads.
      }
    }
    return out;
  } catch {
    return Object.create(null);
  }
}

function writeMap(map: StoredMap): void {
  const value = JSON.stringify(map);
  const now = new Date().toISOString();
  const existing = db.select({ key: settings.key }).from(settings).where(eq(settings.key, SETTING_KEY)).get();
  if (existing) {
    db.update(settings).set({ value, updatedAt: now }).where(eq(settings.key, SETTING_KEY)).run();
  } else {
    db.insert(settings).values({ key: SETTING_KEY, value, label: 'Arunos 渠道模型推理与输出配置', updatedAt: now }).run();
  }
}

export function getArunosModelConfig(channelId: number, modelId: string): ArunosModelConfig | undefined {
  return readMap()[compositeKey(channelId, modelId)];
}

export function resolveArunosModelConfig(
  channelId: number,
  modelId: string,
  upstreamModel: string,
): ArunosModelConfig {
  return getArunosModelConfig(channelId, modelId) ?? arunosDefaultModelConfig(upstreamModel);
}

export function saveArunosModelConfig(channelId: number, modelId: string, config: ArunosModelConfig): ArunosModelConfig {
  const validated = validateArunosModelConfig(config);
  const map = readMap();
  map[compositeKey(channelId, modelId)] = validated;
  writeMap(map);
  return validated;
}

export function deleteArunosModelConfig(channelId: number, modelId?: string): void {
  const map = readMap();
  let changed = false;
  if (modelId !== undefined) {
    const key = compositeKey(channelId, modelId);
    if (Object.hasOwn(map, key)) {
      delete map[key];
      changed = true;
    }
  } else {
    const prefix = `${channelId}:`;
    for (const key of Object.keys(map)) {
      if (key.startsWith(prefix)) {
        delete map[key];
        changed = true;
      }
    }
  }
  if (changed) writeMap(map);
}
