import { eq } from 'drizzle-orm';
import { db, sqlite } from '../db/index.js';
import { channels, modelPricing, models, settings } from '../db/schema.js';
import { ensurePriceMonitorTables } from '../db/priceMonitorTable.js';
import { image2proModels } from './image2proAdapter.js';
import { image2proUpstreamPricing } from './image2proUpstreamPricing.js';
import { yinheBase } from './yinheVideoAdapter.js';

export const PRICE_MONITOR_CONFIG_KEY = 'upstream_price_monitor_config_v1';

export interface ModelMarkupOverride {
  markupAmount?: number;
  outputMarkupAmount?: number;
  enabled?: boolean;
}

export interface PriceMonitorConfig {
  enabled: boolean;
  autoRaiseOnly: boolean;
  intervalMinutes: number;
  defaultMarkupAmount: number;
  defaultTokenMarkupAmount: number;
  usdToCnyRate: number;
  yinheCreditToCnyRate: number;
  maxJumpPercent: number;
  channelMultipliers: Record<string, number>;
  modelMarkups: Record<string, ModelMarkupOverride>;
}

export interface UpstreamQuote {
  upstreamModel: string;
  billingType: 'per_call' | 'per_token';
  cost: number;
  outputCost?: number;
  rawUnitNote?: string;
}

export interface ChannelMonitorSummary {
  channelId: number;
  channelName: string;
  channelType: string;
  monitorable: boolean;
  reason: string;
  monitoredModels: number;
  unmonitoredModels: number;
}

export interface PriceMonitorScanResult {
  scannedAt: string;
  channels: ChannelMonitorSummary[];
  monitoredCount: number;
  unmonitoredCount: number;
  raisedCount: number;
  blockedCount: number;
}

const DEFAULT_CONFIG: PriceMonitorConfig = {
  enabled: true,
  autoRaiseOnly: true,
  intervalMinutes: 30,
  defaultMarkupAmount: 0.5,
  defaultTokenMarkupAmount: 1,
  usdToCnyRate: 1,
  yinheCreditToCnyRate: 1,
  maxJumpPercent: 200,
  channelMultipliers: {},
  modelMarkups: {},
};

/** 明确不提供实时价格查询接口的渠道与原因说明 */
export const UNMONITORABLE_CHANNEL_REASONS: Record<string, string> = {
  gemini: 'Google 原生 Gemini API 不提供实时价格查询接口，按官方文档阶梯计价，需人工维护',
  hmstudio: 'HM Studio 上游未开放价格查询 API，按固定协议价人工维护',
  'wx-haidiyue': 'wx-海底月上游未提供价格查询接口，按协议固定价维护',
  huss: 'HUSS 仅开放模型与参数能力目录，接口未公布实时价格字段',
  haya: 'Haya AI 未提供实时价格查询接口，需按上游公告人工维护',
  funai: 'FunAI 未提供实时价格查询接口，需人工维护',
  mj: 'MJ 渠道未提供实时价格查询接口，需人工维护',
  'async-video': 'Vx-乐异步视频渠道未提供实时价格查询接口，需人工维护',
  wanfeng: '晚风渠道仅提供公开模型目录，未提供实时报价接口',
  zhiying: '智赢渠道未提供实时价格查询接口，需人工维护',
  apipath: 'Vx-魅影未提供实时价格查询接口，需人工维护',
  minikey: 'miniKey 未提供实时价格查询接口，需人工维护',
  suno: 'Suno 音乐渠道未提供实时价格查询接口，需人工维护',
  muye: '牧野目录按积分和模式报价，本站售价由管理员单独配置',
  pokoo: 'Pokoo 官方 API 文档暂未提供公开实时价格查询接口，仅提供 /v1/models 模型目录，需人工核对报价',
  maxforai: 'MaxForAI 公开 API 未提供统一报价接口（仅开发者中心模型广场展示价格），需人工核对报价',
  xdeal: 'Xdeal 官方 API 未提供公开实时价格查询接口（仅控制台模型页展示价格），需人工核对报价',
  arunos: 'Arunos 公开 API 仅提供 /v1/models 与 /v1/balance 余额查询，未开放实时单价接口（文档参考价：gpt-6.3-astra 输入 ¥1.20 / 输出 ¥6.00 每百万 tokens），需人工核对报价',
};

const NEWAPI_COMPATIBLE_TYPES = new Set([
  'openai', 'newapi', 'siyuetian', 'newtoken', 'mjnewapi', 'julun', 'snumom',
  'longxia', 'miaowu', 'sudashui', 'megaby', 'pidoi', 'mingfei', 'zongheng-v6k', 'custom',
]);

function roundPrice(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.round(value * 10000) / 10000;
}

function parseJsonObject<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

function sanitizeChannelMultipliers(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const num = Number(v);
    if (k && Number.isFinite(num) && num > 0) {
      out[String(k)] = Math.max(0.0001, Math.min(1000, Math.round(num * 100000) / 100000));
    }
  }
  return out;
}

export function getPriceMonitorConfig(): PriceMonitorConfig {
  ensurePriceMonitorTables(sqlite);
  const row = db.select().from(settings).where(eq(settings.key, PRICE_MONITOR_CONFIG_KEY)).get();
  if (!row?.value) return { ...DEFAULT_CONFIG, channelMultipliers: {}, modelMarkups: {} };
  const parsed = parseJsonObject<Partial<PriceMonitorConfig>>(row.value, {});
  return {
    enabled: parsed.enabled !== false,
    autoRaiseOnly: true, // 固定只涨不跌
    intervalMinutes: Math.max(5, Math.min(1440, Number(parsed.intervalMinutes) || DEFAULT_CONFIG.intervalMinutes)),
    defaultMarkupAmount: Math.max(0, Number(parsed.defaultMarkupAmount ?? DEFAULT_CONFIG.defaultMarkupAmount) || 0),
    defaultTokenMarkupAmount: Math.max(0, Number(parsed.defaultTokenMarkupAmount ?? DEFAULT_CONFIG.defaultTokenMarkupAmount) || 0),
    usdToCnyRate: Math.max(0.01, Math.min(20, Number(parsed.usdToCnyRate) || DEFAULT_CONFIG.usdToCnyRate)),
    yinheCreditToCnyRate: Math.max(0.0001, Math.min(100, Number(parsed.yinheCreditToCnyRate) || DEFAULT_CONFIG.yinheCreditToCnyRate)),
    maxJumpPercent: Math.max(10, Math.min(1000, Number(parsed.maxJumpPercent) || DEFAULT_CONFIG.maxJumpPercent)),
    channelMultipliers: sanitizeChannelMultipliers(parsed.channelMultipliers),
    modelMarkups: parsed.modelMarkups && typeof parsed.modelMarkups === 'object' ? parsed.modelMarkups : {},
  };
}

export function savePriceMonitorConfig(patch: Partial<PriceMonitorConfig>): PriceMonitorConfig {
  ensurePriceMonitorTables(sqlite);
  const current = getPriceMonitorConfig();
  const next: PriceMonitorConfig = {
    ...current,
    ...(typeof patch.enabled === 'boolean' ? { enabled: patch.enabled } : {}),
    autoRaiseOnly: true,
    ...(patch.intervalMinutes !== undefined ? { intervalMinutes: Math.max(5, Math.min(1440, Number(patch.intervalMinutes) || 30)) } : {}),
    ...(patch.defaultMarkupAmount !== undefined ? { defaultMarkupAmount: Math.max(0, Number(patch.defaultMarkupAmount) || 0) } : {}),
    ...(patch.defaultTokenMarkupAmount !== undefined ? { defaultTokenMarkupAmount: Math.max(0, Number(patch.defaultTokenMarkupAmount) || 0) } : {}),
    ...(patch.usdToCnyRate !== undefined ? { usdToCnyRate: Math.max(0.01, Math.min(20, Number(patch.usdToCnyRate) || 1)) } : {}),
    ...(patch.yinheCreditToCnyRate !== undefined ? { yinheCreditToCnyRate: Math.max(0.0001, Math.min(100, Number(patch.yinheCreditToCnyRate) || 1)) } : {}),
    ...(patch.maxJumpPercent !== undefined ? { maxJumpPercent: Math.max(10, Math.min(1000, Number(patch.maxJumpPercent) || 200)) } : {}),
    ...(patch.channelMultipliers && typeof patch.channelMultipliers === 'object' ? { channelMultipliers: sanitizeChannelMultipliers(patch.channelMultipliers) } : {}),
    ...(patch.modelMarkups && typeof patch.modelMarkups === 'object' ? { modelMarkups: { ...patch.modelMarkups } } : {}),
  };
  const now = new Date().toISOString();
  db.insert(settings).values({
    key: PRICE_MONITOR_CONFIG_KEY,
    value: JSON.stringify(next),
    label: '上游价格自动监控配置',
    updatedAt: now,
  }).onConflictDoUpdate({
    target: settings.key,
    set: { value: JSON.stringify(next), updatedAt: now },
  }).run();
  return next;
}

/** 从 NewAPI / OneAPI 标准 /api/pricing 接口解析所有模型实时成本（人民币） */
export function parseNewApiPricingPayload(payload: any, usdToCnyRate: number): Map<string, UpstreamQuote> {
  const quotes = new Map<string, UpstreamQuote>();
  const list = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload) ? payload : [];
  const groupRatios = payload?.group_ratio && typeof payload.group_ratio === 'object' ? payload.group_ratio : {};
  const defaultGroupRatio = Number(groupRatios.default) > 0 ? Number(groupRatios.default) : 1;

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.model_name || item.model || item.id || '').trim();
    if (!name) continue;
    const quotaType = Number(item.quota_type);
    const modelPrice = Number(item.model_price);
    const modelRatio = Number(item.model_ratio);
    const completionRatio = Number(item.completion_ratio) > 0 ? Number(item.completion_ratio) : 1;

    if (quotaType === 1 && Number.isFinite(modelPrice) && modelPrice > 0) {
      quotes.set(name, {
        upstreamModel: name,
        billingType: 'per_call',
        cost: roundPrice(modelPrice * defaultGroupRatio * usdToCnyRate),
        rawUnitNote: usdToCnyRate === 1 ? `上游直报 ¥${modelPrice}/次` : `上游 ${modelPrice}/次 × ${usdToCnyRate}`,
      });
    } else if ((quotaType === 0 || Number.isNaN(quotaType)) && Number.isFinite(modelRatio) && modelRatio > 0) {
      // NewAPI / OneAPI 约定：model_ratio * 2 = 百万输入 Token 基准价
      const inputCny = roundPrice(modelRatio * 2 * defaultGroupRatio * usdToCnyRate);
      const outputCny = roundPrice(inputCny * completionRatio);
      quotes.set(name, {
        upstreamModel: name,
        billingType: 'per_token',
        cost: inputCny,
        outputCost: outputCny,
        rawUnitNote: `倍率 ${modelRatio}（输出×${completionRatio}，人民币结算）`,
      });
    }
  }
  return quotes;
}

function extractYinheCredits(value: any): { credits: number; detail?: string } | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return { credits: value };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  for (const key of ['price_units', 'credits', 'price', 'cost', 'base_credits', 'default']) {
    const num = Number(value[key]);
    if (Number.isFinite(num) && num > 0) return { credits: num };
  }
  if (value.pricing && typeof value.pricing === 'object') {
    const nested = extractYinheCredits(value.pricing);
    if (nested) return nested;
  }
  const tierObj = value.resolutions && typeof value.resolutions === 'object' ? value.resolutions : value;
  const tiers = Object.entries(tierObj)
    .map(([k, v]) => [k, Number(v)] as const)
    .filter(([, n]) => Number.isFinite(n) && n > 0);
  if (!tiers.length) return null;
  const preferred = tiers.find(([k]) => /720p/i.test(k)) ?? tiers.sort((a, b) => a[1] - b[1])[0];
  return {
    credits: preferred[1],
    detail: tiers.map(([k, n]) => `${k}:${n}`).join(' / '),
  };
}

/** 解析银河 /v1/prices 或 /v1/models 返回的积分报价并按汇率换算为人民币 */
export function parseYinhePricesPayload(payload: any, creditToCnyRate: number): Map<string, UpstreamQuote> {
  const quotes = new Map<string, UpstreamQuote>();
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.prices)
      ? payload.prices
      : Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload?.models)
          ? payload.models
          : null;

  if (list) {
    for (const item of list) {
      const id = String(item?.id || item?.model || item?.model_id || item?.model_name || '').trim();
      if (!id) continue;
      const parsed = extractYinheCredits(item);
      if (!parsed) continue;
      quotes.set(id, {
        upstreamModel: id,
        billingType: 'per_call',
        cost: roundPrice(parsed.credits * creditToCnyRate),
        rawUnitNote: creditToCnyRate === 1
          ? `银河直报 ¥${parsed.credits}/次${parsed.detail ? ` (${parsed.detail})` : ''}`
          : `${parsed.credits} × ¥${creditToCnyRate}${parsed.detail ? ` (${parsed.detail})` : ''}`,
      });
    }
    return quotes;
  }

  const mapSource = (payload?.prices && typeof payload.prices === 'object' && !Array.isArray(payload.prices))
    ? payload.prices
    : (payload?.data && typeof payload.data === 'object' && !Array.isArray(payload.data))
      ? payload.data
      : (payload && typeof payload === 'object' && !Array.isArray(payload))
        ? payload
        : null;

  if (mapSource) {
    for (const [id, raw] of Object.entries(mapSource)) {
      if (!id || ['ok', 'success', 'status', 'currency', 'unit', 'updated_at', 'error'].includes(id)) continue;
      const parsed = extractYinheCredits(raw);
      if (!parsed) continue;
      quotes.set(id, {
        upstreamModel: id,
        billingType: 'per_call',
        cost: roundPrice(parsed.credits * creditToCnyRate),
        rawUnitNote: creditToCnyRate === 1
          ? `银河直报 ¥${parsed.credits}/次${parsed.detail ? ` (${parsed.detail})` : ''}`
          : `${parsed.credits} × ¥${creditToCnyRate}${parsed.detail ? ` (${parsed.detail})` : ''}`,
      });
    }
  }
  return quotes;
}

async function fetchChannelQuotes(
  channel: { id: number; name: string; type: string; baseUrl: string; apiKey: string },
  config: Pick<PriceMonitorConfig, 'usdToCnyRate' | 'yinheCreditToCnyRate' | 'channelMultipliers'>,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; quotes: Map<string, UpstreamQuote>; source: string } | { ok: false; reason: string }> {
  const type = String(channel.type || '').toLowerCase();
  const perChannelMultiplier = config.channelMultipliers?.[String(channel.id)];
  const usdToCnyRate = perChannelMultiplier ?? config.usdToCnyRate;
  const yinheCreditToCnyRate = perChannelMultiplier ?? config.yinheCreditToCnyRate;
  const image2proMultiplier = perChannelMultiplier ?? 1;
  if (UNMONITORABLE_CHANNEL_REASONS[type]) {
    return { ok: false, reason: UNMONITORABLE_CHANNEL_REASONS[type] };
  }

  if (type === 'yinhe') {
    if (!channel.apiKey?.trim()) {
      return { ok: false, reason: '银河渠道未配置 API Key（需通过 ?api_key= 查询报价）' };
    }
    let baseHref: string;
    try {
      baseHref = yinheBase(channel.baseUrl);
    } catch (error: any) {
      return { ok: false, reason: error?.message || '银河渠道 Base URL 格式无效' };
    }
    const endpoints: { path: string; source: string }[] = [
      { path: '/v1/prices', source: '银河 /v1/prices' },
      { path: '/v1/models', source: '银河 /v1/models' },
    ];
    let lastReason = '银河报价接口未返回可解析的价格数据';
    for (const ep of endpoints) {
      try {
        const url = new URL(baseHref);
        url.pathname = ep.path;
        url.searchParams.set('api_key', channel.apiKey.trim());
        const res = await fetchImpl(url.href, {
          method: 'GET',
          signal: AbortSignal.timeout(12_000),
        });
        if (!res.ok) {
          lastReason = `${ep.source} 返回 HTTP ${res.status}`;
          continue;
        }
        const text = await res.text();
        let payload: any;
        try { payload = JSON.parse(text); } catch {
          lastReason = `${ep.source} 返回非 JSON 内容`;
          continue;
        }
        const quotes = parseYinhePricesPayload(payload, yinheCreditToCnyRate);
        if (quotes.size > 0) {
          return { ok: true, quotes, source: ep.source };
        }
        lastReason = `${ep.source} 未返回可解析的模型积分报价`;
      } catch (error: any) {
        lastReason = `连接 ${ep.source} 失败：${error?.cause?.code || error?.message || '网络异常'}`;
      }
    }
    return { ok: false, reason: lastReason };
  }

  if (type === 'image2pro') {
    try {
      const list = await image2proModels(channel as any);
      const quotes = new Map<string, UpstreamQuote>();
      for (const m of list) {
        const pricing = image2proUpstreamPricing(m.metadata);
        const rawPrice = m.metadata.type === 'video'
          ? pricing.video
          : m.metadata.type === 'image'
            ? pricing.textToImage
            : pricing.textPerRequest;
        if (typeof rawPrice === 'number' && Number.isFinite(rawPrice) && rawPrice > 0) {
          quotes.set(m.id, {
            upstreamModel: m.id,
            billingType: 'per_call',
            cost: roundPrice(rawPrice * image2proMultiplier),
            rawUnitNote: image2proMultiplier === 1
              ? `Image2Pro 公开目录 (${pricing.unit})`
              : `Image2Pro ${rawPrice} × ${image2proMultiplier} (${pricing.unit})`,
          });
        }
      }
      if (!quotes.size) return { ok: false, reason: 'Image2Pro 授权目录中未公布可用数字报价' };
      return { ok: true, quotes, source: 'Image2Pro 公开能力目录' };
    } catch (error: any) {
      return { ok: false, reason: `读取 Image2Pro 价格失败：${error?.message || '请求异常'}` };
    }
  }

  if (!NEWAPI_COMPATIBLE_TYPES.has(type)) {
    return { ok: false, reason: `渠道类型「${type || 'unknown'}」暂未接入价格采集适配器` };
  }
  if (!channel.baseUrl?.trim()) {
    return { ok: false, reason: '渠道未配置 Base URL' };
  }

  let origin: string;
  try {
    origin = new URL(channel.baseUrl.trim()).origin;
  } catch {
    return { ok: false, reason: '渠道 Base URL 格式无效' };
  }

  try {
    const res = await fetchImpl(`${origin}/api/pricing`, {
      method: 'GET',
      headers: {
        ...(channel.apiKey?.trim() ? { Authorization: `Bearer ${channel.apiKey.trim()}` } : {}),
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) {
      return { ok: false, reason: `上游未提供 /api/pricing 公开报价接口 (HTTP ${res.status})` };
    }
    const text = await res.text();
    let payload: any;
    try {
      payload = JSON.parse(text);
    } catch {
      return { ok: false, reason: '上游 /api/pricing 返回非 JSON 内容（可能未开放价格接口）' };
    }
    const quotes = parseNewApiPricingPayload(payload, usdToCnyRate);
    if (!quotes.size) {
      return { ok: false, reason: '上游 /api/pricing 未返回可解析的模型报价数据' };
    }
    return { ok: true, quotes, source: '/api/pricing' };
  } catch (error: any) {
    return { ok: false, reason: `连接上游 /api/pricing 失败：${error?.cause?.code || error?.message || '网络异常'}` };
  }
}

function upsertSnapshot(row: {
  channelId: number;
  channelName: string;
  channelType: string;
  modelId: string;
  upstreamModel: string;
  monitorStatus: 'monitored' | 'unmonitored' | 'error';
  reason: string;
  billingType: string;
  upstreamCost: number | null;
  upstreamOutputCost: number | null;
  previousCost: number | null;
  currentSellPrice: number | null;
  currentOutputSellPrice: number | null;
  checkedAt: string;
}) {
  sqlite.prepare(`
    INSERT INTO upstream_price_snapshots (
      channel_id, channel_name, channel_type, model_id, upstream_model,
      monitor_status, reason, billing_type, upstream_cost, upstream_output_cost,
      previous_cost, current_sell_price, current_output_sell_price, checked_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(channel_id, model_id) DO UPDATE SET
      channel_name = excluded.channel_name,
      channel_type = excluded.channel_type,
      upstream_model = excluded.upstream_model,
      monitor_status = excluded.monitor_status,
      reason = excluded.reason,
      billing_type = excluded.billing_type,
      upstream_cost = excluded.upstream_cost,
      upstream_output_cost = excluded.upstream_output_cost,
      previous_cost = excluded.previous_cost,
      current_sell_price = excluded.current_sell_price,
      current_output_sell_price = excluded.current_output_sell_price,
      checked_at = excluded.checked_at
  `).run(
    row.channelId, row.channelName, row.channelType, row.modelId, row.upstreamModel,
    row.monitorStatus, row.reason, row.billingType, row.upstreamCost, row.upstreamOutputCost,
    row.previousCost, row.currentSellPrice, row.currentOutputSellPrice, row.checkedAt,
  );
}

/** 立即执行一次全渠道上游价格巡检；上游涨价时按「成本 + 固定金额」自动上调售价（只涨不跌） */
export async function runUpstreamPriceScan(fetchImpl: typeof fetch = fetch): Promise<PriceMonitorScanResult> {
  ensurePriceMonitorTables(sqlite);
  const config = getPriceMonitorConfig();
  const scannedAt = new Date().toISOString();

  const activeChannels = db.select().from(channels).all().filter(c => c.status === 1);
  const pricingRows = db.select().from(modelPricing).all();
  const pricingByPattern = new Map(pricingRows.map(r => [r.modelPattern, r]));
  const activeModelSet = new Set(db.select().from(models).all().map(m => m.modelId));

  const channelSummaries: ChannelMonitorSummary[] = [];
  let monitoredCount = 0;
  let unmonitoredCount = 0;
  let raisedCount = 0;
  let blockedCount = 0;

  for (const ch of activeChannels) {
    const supported: string[] = parseJsonObject<string[]>(ch.supportedModels, []);
    const mapping: Record<string, string> = parseJsonObject<Record<string, string>>(ch.modelMapping, {});
    const boundModels = [...new Set([...supported, ...Object.keys(mapping)])]
      .filter(id => id && id !== '*' && activeModelSet.has(id));

    const fetched = await fetchChannelQuotes(ch, config, fetchImpl);
    if (fetched.ok === false) {
      channelSummaries.push({
        channelId: ch.id,
        channelName: ch.name,
        channelType: ch.type,
        monitorable: false,
        reason: fetched.reason,
        monitoredModels: 0,
        unmonitoredModels: boundModels.length,
      });
      for (const modelId of boundModels) {
        const pr = pricingByPattern.get(modelId);
        upsertSnapshot({
          channelId: ch.id,
          channelName: ch.name,
          channelType: ch.type,
          modelId,
          upstreamModel: mapping[modelId] || modelId,
          monitorStatus: 'unmonitored',
          reason: fetched.reason,
          billingType: pr?.billingType || 'per_call',
          upstreamCost: null,
          upstreamOutputCost: null,
          previousCost: null,
          currentSellPrice: pr ? pr.inputPrice : null,
          currentOutputSellPrice: pr ? pr.outputPrice : null,
          checkedAt: scannedAt,
        });
        unmonitoredCount++;
      }
      continue;
    }

    let chMonitored = 0;
    let chUnmonitored = 0;

    for (const modelId of boundModels) {
      const upstreamModel = mapping[modelId] || modelId;
      const quote = fetched.quotes.get(upstreamModel) || fetched.quotes.get(modelId);
      const pr = pricingByPattern.get(modelId);

      if (!quote) {
        upsertSnapshot({
          channelId: ch.id,
          channelName: ch.name,
          channelType: ch.type,
          modelId,
          upstreamModel,
          monitorStatus: 'unmonitored',
          reason: `上游 ${fetched.source} 报价目录中未找到型号「${upstreamModel}」`,
          billingType: pr?.billingType || 'per_call',
          upstreamCost: null,
          upstreamOutputCost: null,
          previousCost: null,
          currentSellPrice: pr ? pr.inputPrice : null,
          currentOutputSellPrice: pr ? pr.outputPrice : null,
          checkedAt: scannedAt,
        });
        chUnmonitored++;
        unmonitoredCount++;
        continue;
      }

      const prevSnap = sqlite.prepare(
        'SELECT upstream_cost, upstream_output_cost FROM upstream_price_snapshots WHERE channel_id = ? AND model_id = ?',
      ).get(ch.id, modelId) as { upstream_cost: number | null; upstream_output_cost: number | null } | undefined;

      const previousCost = prevSnap?.upstream_cost ?? null;
      const override = config.modelMarkups[modelId] || {};
      const modelAutoEnabled = config.enabled && override.enabled !== false;
      const isToken = (pr?.billingType || quote.billingType) === 'per_token';
      const markupAmount = override.markupAmount ?? (isToken ? config.defaultTokenMarkupAmount : config.defaultMarkupAmount);
      const outputMarkupAmount = override.outputMarkupAmount ?? markupAmount;

      let currentSellPrice = pr ? pr.inputPrice : null;
      let currentOutputSellPrice = pr ? pr.outputPrice : null;

      if (pr && modelAutoEnabled) {
        const targetInputPrice = roundPrice(quote.cost + markupAmount);
        const targetOutputPrice = isToken && quote.outputCost !== undefined
          ? roundPrice(quote.outputCost + outputMarkupAmount)
          : pr.outputPrice;

        const upstreamRaised = previousCost !== null && quote.cost > previousCost + 1e-6;
        const upstreamDropped = previousCost !== null && quote.cost < previousCost - 1e-6;
        const sellBelowTarget = targetInputPrice > pr.inputPrice + 1e-6
          || (isToken && targetOutputPrice > pr.outputPrice + 1e-6);

        if (upstreamDropped) {
          sqlite.prepare(`
            INSERT INTO upstream_price_logs (
              channel_id, channel_name, model_id, upstream_model, action, billing_type,
              old_cost, new_cost, old_sell_price, new_sell_price,
              old_output_sell_price, new_output_sell_price, markup_amount, reason
            ) VALUES (?, ?, ?, ?, 'price_dropped_kept', ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            ch.id, ch.name, modelId, upstreamModel, pr.billingType,
            previousCost, quote.cost, pr.inputPrice, pr.inputPrice,
            pr.outputPrice, pr.outputPrice, markupAmount,
            '上游降价，按「只涨不跌」策略保持原售价不变',
          );
        } else if (sellBelowTarget && (upstreamRaised || previousCost === null || pr.inputPrice < quote.cost)) {
          const costJumpPercent = previousCost && previousCost > 0
            ? ((quote.cost - previousCost) / previousCost) * 100
            : 0;
          const sellJumpPercent = pr.inputPrice > 0
            ? ((targetInputPrice - pr.inputPrice) / pr.inputPrice) * 100
            : 0;
          const jumpPercent = Math.max(costJumpPercent, sellJumpPercent);
          if (jumpPercent > config.maxJumpPercent) {
            blockedCount++;
            sqlite.prepare(`
              INSERT INTO upstream_price_logs (
                channel_id, channel_name, model_id, upstream_model, action, billing_type,
                old_cost, new_cost, old_sell_price, new_sell_price,
                old_output_sell_price, new_output_sell_price, markup_amount, reason
              ) VALUES (?, ?, ?, ?, 'blocked_jump', ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
              ch.id, ch.name, modelId, upstreamModel, pr.billingType,
              previousCost, quote.cost, pr.inputPrice, targetInputPrice,
              pr.outputPrice, targetOutputPrice, markupAmount,
              `单次涨幅 ${jumpPercent.toFixed(1)}% 超过熔断阈值 ${config.maxJumpPercent}%，已拦截自动调价，请人工核实`,
            );
          } else {
            const oldInputPrice = pr.inputPrice;
            const oldOutputPrice = pr.outputPrice;
            const nextInputPrice = Math.max(oldInputPrice, targetInputPrice);
            const nextOutputPrice = isToken ? Math.max(oldOutputPrice, targetOutputPrice) : oldOutputPrice;
            db.update(modelPricing)
              .set({ inputPrice: nextInputPrice, outputPrice: nextOutputPrice })
              .where(eq(modelPricing.id, pr.id))
              .run();
            pr.inputPrice = nextInputPrice;
            pr.outputPrice = nextOutputPrice;
            currentSellPrice = nextInputPrice;
            currentOutputSellPrice = nextOutputPrice;
            raisedCount++;

            sqlite.prepare(`
              INSERT INTO upstream_price_logs (
                channel_id, channel_name, model_id, upstream_model, action, billing_type,
                old_cost, new_cost, old_sell_price, new_sell_price,
                old_output_sell_price, new_output_sell_price, markup_amount, reason
              ) VALUES (?, ?, ?, ?, 'auto_raised', ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
              ch.id, ch.name, modelId, upstreamModel, pr.billingType,
              previousCost, quote.cost, oldInputPrice, nextInputPrice,
              oldOutputPrice, nextOutputPrice, markupAmount,
              upstreamRaised
                ? `上游成本由 ¥${previousCost} 涨至 ¥${quote.cost}，按「成本 + ¥${markupAmount}」自动上调售价`
                : `当前售价低于「上游成本 ¥${quote.cost} + ¥${markupAmount}」，已自动上调售价`,
            );
          }
        }
      }

      upsertSnapshot({
        channelId: ch.id,
        channelName: ch.name,
        channelType: ch.type,
        modelId,
        upstreamModel,
        monitorStatus: 'monitored',
        reason: quote.rawUnitNote || `已通过 ${fetched.source} 监控`,
        billingType: pr?.billingType || quote.billingType,
        upstreamCost: quote.cost,
        upstreamOutputCost: quote.outputCost ?? null,
        previousCost,
        currentSellPrice,
        currentOutputSellPrice,
        checkedAt: scannedAt,
      });
      chMonitored++;
      monitoredCount++;
    }

    channelSummaries.push({
      channelId: ch.id,
      channelName: ch.name,
      channelType: ch.type,
      monitorable: true,
      reason: `已接入 ${fetched.source} 实时报价监控`,
      monitoredModels: chMonitored,
      unmonitoredModels: chUnmonitored,
    });
  }

  return {
    scannedAt,
    channels: channelSummaries,
    monitoredCount,
    unmonitoredCount,
    raisedCount,
    blockedCount,
  };
}

export function getPriceMonitorOverview() {
  ensurePriceMonitorTables(sqlite);
  const config = getPriceMonitorConfig();
  const activeChannels = db.select().from(channels).all().filter(c => c.status === 1);
  const snapshots = sqlite.prepare(
    'SELECT * FROM upstream_price_snapshots ORDER BY monitor_status ASC, channel_name ASC, model_id ASC',
  ).all() as any[];
  const logs = sqlite.prepare(
    'SELECT * FROM upstream_price_logs ORDER BY id DESC LIMIT 50',
  ).all() as any[];

  const channelStatus = activeChannels.map(ch => {
    const type = String(ch.type || '').toLowerCase();
    const chSnaps = snapshots.filter(s => s.channel_id === ch.id);
    const monitoredModels = chSnaps.filter(s => s.monitor_status === 'monitored').length;
    const unmonitoredModels = chSnaps.filter(s => s.monitor_status !== 'monitored').length;
    const staticReason = UNMONITORABLE_CHANNEL_REASONS[type];
    const monitorable = !staticReason && (NEWAPI_COMPATIBLE_TYPES.has(type) || type === 'image2pro' || type === 'yinhe');
    const latestReason = chSnaps.find(s => s.reason)?.reason
      || staticReason
      || (monitorable ? '支持自动监控（点击「立即巡检」拉取实时报价）' : `渠道类型「${type}」暂不支持自动价格监控`);
    return {
      channelId: ch.id,
      channelName: ch.name,
      channelType: ch.type,
      monitorable: monitorable && (chSnaps.length === 0 || monitoredModels > 0),
      multiplier: config.channelMultipliers?.[String(ch.id)] ?? 1,
      reason: latestReason,
      monitoredModels,
      unmonitoredModels,
    };
  });

  return { config, channels: channelStatus, snapshots, logs };
}

export function rollbackPriceAdjustment(logId: number) {
  ensurePriceMonitorTables(sqlite);
  const row = sqlite.prepare('SELECT * FROM upstream_price_logs WHERE id = ?').get(logId) as any;
  if (!row) throw Object.assign(new Error('调价记录不存在'), { status: 404 });
  if (row.action !== 'auto_raised') throw Object.assign(new Error('仅自动涨价记录支持回滚'), { status: 400 });
  if (row.rolled_back_at) throw Object.assign(new Error('该记录已回滚'), { status: 400 });

  const pr = db.select().from(modelPricing).where(eq(modelPricing.modelPattern, row.model_id)).get();
  if (!pr) throw Object.assign(new Error('对应的模型计费规则不存在'), { status: 404 });

  const now = new Date().toISOString();
  sqlite.transaction(() => {
    db.update(modelPricing)
      .set({
        inputPrice: Number(row.old_sell_price ?? pr.inputPrice),
        outputPrice: Number(row.old_output_sell_price ?? pr.outputPrice),
      })
      .where(eq(modelPricing.id, pr.id))
      .run();
    sqlite.prepare('UPDATE upstream_price_logs SET rolled_back_at = ? WHERE id = ?').run(now, logId);
    sqlite.prepare(`
      INSERT INTO upstream_price_logs (
        channel_id, channel_name, model_id, upstream_model, action, billing_type,
        old_cost, new_cost, old_sell_price, new_sell_price,
        old_output_sell_price, new_output_sell_price, markup_amount, reason
      ) VALUES (?, ?, ?, ?, 'rolled_back', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      row.channel_id, row.channel_name, row.model_id, row.upstream_model, row.billing_type,
      row.old_cost, row.new_cost, row.new_sell_price, row.old_sell_price,
      row.new_output_sell_price, row.old_output_sell_price, row.markup_amount,
      `管理员手动回滚记录 #${logId} 至原售价 ¥${row.old_sell_price}`,
    );
  })();

  return { rolledBack: true, modelId: row.model_id, restoredPrice: row.old_sell_price };
}

let monitorTimer: ReturnType<typeof setTimeout> | null = null;

export function startUpstreamPriceMonitorScheduler() {
  if (monitorTimer) return;
  const scheduleNext = () => {
    const config = getPriceMonitorConfig();
    const delayMs = Math.max(5, config.intervalMinutes) * 60_000;
    monitorTimer = setTimeout(async () => {
      try {
        const latest = getPriceMonitorConfig();
        if (latest.enabled) {
          const result = await runUpstreamPriceScan();
          if (result.raisedCount > 0 || result.blockedCount > 0) {
            console.log(`[price-monitor] 巡检完成: 监控 ${result.monitoredCount} 模型, 自动涨价 ${result.raisedCount} 项, 熔断拦截 ${result.blockedCount} 项`);
          }
        }
      } catch (err: any) {
        console.warn('[price-monitor] 定时巡检失败:', err?.message || err);
      } finally {
        scheduleNext();
      }
    }, delayMs);
    monitorTimer.unref?.();
  };
  scheduleNext();
}
