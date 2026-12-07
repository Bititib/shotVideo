import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { adminApi } from '../../api/admin';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Cpu,
  Radar,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldAlert,
  TrendingUp,
  XCircle,
  Zap,
} from 'lucide-react';

interface ModelMarkupOverride {
  markupAmount?: number;
  outputMarkupAmount?: number;
  enabled?: boolean;
}

interface MonitorConfig {
  enabled: boolean;
  autoRaiseOnly: boolean;
  intervalMinutes: number;
  usdToCnyRate: number;
  yinheCreditToCnyRate: number;
  defaultMarkupAmount: number;
  defaultTokenMarkupAmount: number;
  maxJumpPercent: number;
  modelMarkups: Record<string, ModelMarkupOverride>;
}

interface ChannelCoverage {
  channelId: number;
  channelName: string;
  channelType: string;
  monitorable: boolean;
  reason: string;
  monitoredModels: number;
  unmonitoredModels: number;
}

interface PriceSnapshot {
  id: number;
  channel_id: number;
  channel_name: string;
  channel_type: string;
  model_id: string;
  upstream_model: string;
  monitor_status: string;
  reason: string;
  billing_type: string;
  upstream_cost: number | null;
  upstream_output_cost: number | null;
  previous_cost: number | null;
  current_sell_price: number | null;
  current_output_sell_price: number | null;
  last_checked_at: string;
}

interface PriceLog {
  id: number;
  channel_id: number;
  channel_name: string;
  model_id: string;
  upstream_model: string;
  action: string;
  billing_type: string;
  old_cost: number | null;
  new_cost: number | null;
  old_sell_price: number | null;
  new_sell_price: number | null;
  old_output_sell_price: number | null;
  new_output_sell_price: number | null;
  markup_amount: number | null;
  reason: string;
  rolled_back_at: string | null;
  created_at: string;
}

interface MonitorOverview {
  config: MonitorConfig;
  channels: ChannelCoverage[];
  snapshots: PriceSnapshot[];
  logs: PriceLog[];
}

const fmtPrice = (value: number | null | undefined, billingType?: string) => {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const unit = billingType === 'per_token' ? '/百万T' : '/次';
  return `¥${Number(value).toFixed(4).replace(/\.?0+$/, '')}${unit}`;
};

const fmtTime = (raw?: string | null) => {
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleString('zh-CN', { hour12: false });
};

const actionMeta: Record<string, { label: string; cls: string }> = {
  auto_raised: { label: '自动涨价', cls: 'bg-amber-500/15 text-amber-300 border-amber-400/40 shadow-[0_0_12px_rgba(245,158,11,0.18)]' },
  blocked_jump: { label: '涨幅熔断拦截', cls: 'bg-rose-500/15 text-rose-300 border-rose-400/40 shadow-[0_0_12px_rgba(244,63,94,0.2)]' },
  price_dropped_kept: { label: '上游降价 · 保持原价', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-400/40' },
  rolled_back: { label: '已回滚原价', cls: 'bg-slate-500/15 text-slate-300 border-slate-500/40' },
};

export default function PriceMonitorPanel({
  onPricesUpdated,
  standalone = false,
}: {
  onPricesUpdated?: () => void;
  standalone?: boolean;
}) {
  const [data, setData] = useState<MonitorOverview | null>(null);
  const [config, setConfig] = useState<MonitorConfig | null>(null);
  const [markupDrafts, setMarkupDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [rollingBackId, setRollingBackId] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [snapshotFilter, setSnapshotFilter] = useState<'all' | 'monitored' | 'unmonitored'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res: MonitorOverview = await adminApi.getPriceMonitor();
      setData(res);
      setConfig({
        ...res.config,
        yinheCreditToCnyRate: res.config.yinheCreditToCnyRate ?? 0.01,
      });
      const drafts: Record<string, string> = {};
      for (const [k, v] of Object.entries(res.config.modelMarkups || {})) {
        if (v && v.markupAmount !== undefined) {
          drafts[k] = String(v.markupAmount);
        }
      }
      setMarkupDrafts(drafts);
    } catch (err: any) {
      setNotice({ type: 'err', text: err.message || '加载上游价格监控失败' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleSaveConfig = async (overrideMarkups?: Record<string, ModelMarkupOverride>) => {
    if (!config || saving) return;
    setSaving(true);
    setNotice(null);
    try {
      const nextConfig: MonitorConfig = {
        ...config,
        modelMarkups: overrideMarkups ?? config.modelMarkups,
      };
      const saved = await adminApi.updatePriceMonitorConfig(nextConfig);
      setConfig(saved);
      setNotice({ type: 'ok', text: '监控策略配置已保存并立即生效' });
      await load();
    } catch (err: any) {
      setNotice({ type: 'err', text: err.message || '保存配置失败' });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveModelMarkup = async (modelId: string) => {
    if (!config) return;
    const raw = (markupDrafts[modelId] ?? '').trim();
    const nextMarkups: Record<string, ModelMarkupOverride> = { ...(config.modelMarkups || {}) };
    if (raw === '') {
      delete nextMarkups[modelId];
    } else {
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < 0) {
        setNotice({ type: 'err', text: `${modelId} 的固定加价必须为非负数字` });
        return;
      }
      nextMarkups[modelId] = { ...(nextMarkups[modelId] || {}), markupAmount: parsed };
    }
    await handleSaveConfig(nextMarkups);
  };

  const handleScan = async () => {
    if (scanning) return;
    setScanning(true);
    setNotice(null);
    try {
      const res = await adminApi.scanUpstreamPrices();
      setNotice({
        type: 'ok',
        text: `巡检完成：已监控 ${res.monitoredCount} 个模型，未监控 ${res.unmonitoredCount} 个，自动涨价 ${res.raisedCount} 个，熔断拦截 ${res.blockedCount} 个。`,
      });
      await load();
      if (res.raisedCount > 0) onPricesUpdated?.();
    } catch (err: any) {
      setNotice({ type: 'err', text: err.message || '巡检执行失败' });
    } finally {
      setScanning(false);
    }
  };

  const handleRollback = async (log: PriceLog) => {
    if (rollingBackId !== null) return;
    if (!confirm(`确定将 ${log.model_id} 的售价从 ${fmtPrice(log.new_sell_price, log.billing_type)} 回滚至 ${fmtPrice(log.old_sell_price, log.billing_type)} 吗？`)) {
      return;
    }
    setRollingBackId(log.id);
    setNotice(null);
    try {
      await adminApi.rollbackPriceAdjustment(log.id);
      setNotice({ type: 'ok', text: `已将 ${log.model_id} 回滚至原售价` });
      await load();
      onPricesUpdated?.();
    } catch (err: any) {
      setNotice({ type: 'err', text: err.message || '回滚失败' });
    } finally {
      setRollingBackId(null);
    }
  };

  const monitorableChannels = useMemo(() => (data?.channels || []).filter(c => c.monitorable), [data]);
  const unmonitorableChannels = useMemo(() => (data?.channels || []).filter(c => !c.monitorable), [data]);
  const monitoredModelsCount = useMemo(
    () => (data?.snapshots || []).filter(s => s.monitor_status === 'monitored').length,
    [data],
  );
  const raisedLogsCount = useMemo(
    () => (data?.logs || []).filter(l => l.action === 'auto_raised').length,
    [data],
  );
  const blockedLogsCount = useMemo(
    () => (data?.logs || []).filter(l => l.action === 'blocked_jump').length,
    [data],
  );

  const filteredSnapshots = useMemo(() => {
    const kw = searchQuery.trim().toLowerCase();
    return (data?.snapshots || []).filter(s => {
      if (snapshotFilter === 'monitored' && s.monitor_status !== 'monitored') return false;
      if (snapshotFilter === 'unmonitored' && s.monitor_status === 'monitored') return false;
      if (kw) {
        return (
          s.model_id.toLowerCase().includes(kw)
          || s.channel_name.toLowerCase().includes(kw)
          || s.upstream_model.toLowerCase().includes(kw)
        );
      }
      return true;
    });
  }, [data, snapshotFilter, searchQuery]);

  if (loading && !data) {
    return (
      <div className="rounded-2xl border border-cyan-500/20 bg-[#070d1b] p-12 text-center text-sm font-mono text-cyan-300/80">
        <RefreshCw className="w-5 h-5 mx-auto mb-3 animate-spin text-cyan-400" />
        INITIALIZING PRICE TELEMETRY...
      </div>
    );
  }

  return (
    <div
      className="relative rounded-3xl border border-cyan-500/20 bg-[#060b16] text-slate-100 overflow-hidden shadow-[0_24px_80px_rgba(0,0,0,0.55)]"
      style={{
        backgroundImage:
          'radial-gradient(circle at 12% 0%, rgba(6,182,212,0.14), transparent 36%), radial-gradient(circle at 88% 8%, rgba(99,102,241,0.14), transparent 38%), linear-gradient(rgba(34,211,238,0.03) 1px, transparent 1px), linear-gradient(90deg, rgba(34,211,238,0.03) 1px, transparent 1px)',
        backgroundSize: '100% 100%, 100% 100%, 32px 32px, 32px 32px',
      }}
    >
      <div className={`${standalone ? 'p-5 md:p-8' : 'p-5 md:p-6'} space-y-6`}>
        {/* 科技风顶部指挥台 */}
        <header className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-5 border-b border-cyan-500/15">
          <div>
            <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full border border-cyan-400/30 bg-cyan-500/10 text-[11px] font-mono tracking-wider text-cyan-300 mb-2.5">
              <span className="relative flex h-2 w-2">
                <span className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${config?.enabled ? 'bg-cyan-400' : 'bg-slate-400'}`} />
                <span className={`relative inline-flex rounded-full h-2 w-2 ${config?.enabled ? 'bg-cyan-400' : 'bg-slate-500'}`} />
              </span>
              {config?.enabled ? `TELEMETRY ONLINE · 每 ${config.intervalMinutes} 分钟自动巡检` : 'STANDBY · 仅记录不自动改价'}
            </div>
            <h1 className="text-xl md:text-2xl font-bold tracking-tight text-white flex items-center gap-2.5">
              <Radar className="w-6 h-6 text-cyan-400 shrink-0" />
              上游价格监控中心
            </h1>
            <p className="text-xs md:text-sm text-slate-400 mt-1.5">
              实时追踪 NewAPI / Image2Pro / 银河等上游报价 · 策略：<span className="text-cyan-300 font-medium">成本 + 固定金额</span> · <span className="text-amber-300 font-medium">只涨不跌</span> · 异常涨幅自动熔断
            </p>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              onClick={() => handleSaveConfig()}
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 text-slate-100 text-xs font-semibold border border-slate-700/80 transition-all disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5 text-cyan-400" />
              {saving ? '保存中...' : '保存策略'}
            </button>
            <button
              onClick={handleScan}
              disabled={scanning}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-slate-950 font-bold text-xs tracking-wide shadow-[0_0_24px_rgba(6,182,212,0.38)] transition-all disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
              {scanning ? '全量巡检中...' : '立即全量巡检'}
            </button>
          </div>
        </header>

        {notice && (
          <div
            className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs md:text-sm backdrop-blur ${
              notice.type === 'ok'
                ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-400/35 bg-rose-500/10 text-rose-200'
            }`}
          >
            <span>{notice.text}</span>
            <button onClick={() => setNotice(null)} className="text-xs opacity-70 hover:opacity-100 shrink-0">
              关闭
            </button>
          </div>
        )}

        {/* 4 格科技遥测 KPI */}
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          {[
            {
              label: '已监控模型数',
              value: monitoredModelsCount,
              sub: `总快照 ${data?.snapshots.length ?? 0}`,
              icon: Cpu,
              accent: 'border-cyan-500/25 from-cyan-500/10 text-cyan-300',
            },
            {
              label: '已覆盖渠道',
              value: `${monitorableChannels.length}/${data?.channels.length ?? 0}`,
              sub: `未监控 ${unmonitorableChannels.length} 个`,
              icon: Activity,
              accent: 'border-emerald-500/25 from-emerald-500/10 text-emerald-300',
            },
            {
              label: '自动涨价记录',
              value: raisedLogsCount,
              sub: '只涨不跌 · 可回滚',
              icon: TrendingUp,
              accent: 'border-amber-500/25 from-amber-500/10 text-amber-300',
            },
            {
              label: '熔断拦截告警',
              value: blockedLogsCount,
              sub: `阈值 > +${config?.maxJumpPercent ?? 200}%`,
              icon: ShieldAlert,
              accent: 'border-rose-500/25 from-rose-500/10 text-rose-300',
            },
          ].map(card => {
            const Icon = card.icon;
            return (
              <div
                key={card.label}
                className={`rounded-2xl border bg-gradient-to-br ${card.accent} to-slate-950/80 p-4 backdrop-blur-sm`}
              >
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>{card.label}</span>
                  <Icon className="w-4 h-4 opacity-80" />
                </div>
                <div className="mt-2.5 flex items-baseline justify-between gap-2">
                  <strong className="text-2xl md:text-3xl font-mono font-bold tabular-nums text-white">
                    {card.value}
                  </strong>
                  <span className="text-[11px] font-mono text-slate-400">{card.sub}</span>
                </div>
              </div>
            );
          })}
        </section>

        {/* 策略参数控制台 */}
        {config && (
          <section className="rounded-2xl border border-slate-800/90 bg-slate-950/70 p-5 backdrop-blur-sm">
            <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-cyan-300 mb-4">
              <Zap className="w-3.5 h-3.5" />
              AUTO-PRICING ENGINE PARAMETERS
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3.5">
              <label className="flex items-center justify-between rounded-xl border border-cyan-500/25 bg-cyan-500/5 px-4 py-3 cursor-pointer md:col-span-2">
                <div>
                  <div className="text-xs font-semibold text-white">开启自动跟随上游涨价（只涨不跌）</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    上游涨价时按「上游成本 + 固定金额」自动上调售价；降价时保持原价不变
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={config.enabled}
                  onChange={e => setConfig({ ...config, enabled: e.target.checked })}
                  className="h-4 w-4 accent-cyan-400 shrink-0 ml-3"
                />
              </label>

              <div className="rounded-xl border border-slate-800 bg-slate-900/70 px-3.5 py-2.5 focus-within:border-cyan-500/50">
                <label className="block text-[11px] text-slate-400 mb-1">按次默认固定加价 (¥/次)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={config.defaultMarkupAmount}
                  onChange={e => setConfig({ ...config, defaultMarkupAmount: Number(e.target.value) })}
                  className="w-full bg-transparent text-sm font-mono text-cyan-200 focus:outline-none"
                />
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-900/70 px-3.5 py-2.5 focus-within:border-cyan-500/50">
                <label className="block text-[11px] text-slate-400 mb-1">Token 默认固定加价 (¥/百万T)</label>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  value={config.defaultTokenMarkupAmount}
                  onChange={e => setConfig({ ...config, defaultTokenMarkupAmount: Number(e.target.value) })}
                  className="w-full bg-transparent text-sm font-mono text-cyan-200 focus:outline-none"
                />
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-900/70 px-3.5 py-2.5 focus-within:border-cyan-500/50">
                <label className="block text-[11px] text-slate-400 mb-1">美元换算汇率 (USD → CNY)</label>
                <input
                  type="number"
                  step="0.05"
                  min="1"
                  value={config.usdToCnyRate}
                  onChange={e => setConfig({ ...config, usdToCnyRate: Number(e.target.value) })}
                  className="w-full bg-transparent text-sm font-mono text-cyan-200 focus:outline-none"
                />
              </div>

              <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/5 px-3.5 py-2.5 focus-within:border-indigo-400">
                <label className="block text-[11px] text-indigo-300 mb-1">银河积分换算 (¥/积分)</label>
                <input
                  type="number"
                  step="0.001"
                  min="0.0001"
                  value={config.yinheCreditToCnyRate}
                  onChange={e => setConfig({ ...config, yinheCreditToCnyRate: Number(e.target.value) })}
                  className="w-full bg-transparent text-sm font-mono text-indigo-200 focus:outline-none"
                />
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-900/70 px-3.5 py-2.5 focus-within:border-rose-500/50">
                <label className="block text-[11px] text-slate-400 mb-1">单次最大涨幅熔断 (%)</label>
                <input
                  type="number"
                  step="10"
                  min="10"
                  value={config.maxJumpPercent}
                  onChange={e => setConfig({ ...config, maxJumpPercent: Number(e.target.value) })}
                  className="w-full bg-transparent text-sm font-mono text-rose-200 focus:outline-none"
                />
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-900/70 px-3.5 py-2.5 focus-within:border-cyan-500/50">
                <label className="block text-[11px] text-slate-400 mb-1">自动巡检间隔 (分钟)</label>
                <input
                  type="number"
                  step="5"
                  min="5"
                  value={config.intervalMinutes}
                  onChange={e => setConfig({ ...config, intervalMinutes: Number(e.target.value) })}
                  className="w-full bg-transparent text-sm font-mono text-cyan-200 focus:outline-none"
                />
              </div>
            </div>
          </section>
        )}

        {/* 渠道雷达覆盖矩阵 */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-2xl border border-emerald-500/20 bg-slate-950/75 p-5">
            <div className="flex items-center justify-between mb-3.5">
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                已接入自动监控渠道（{monitorableChannels.length}）
              </h3>
              <span className="text-[11px] font-mono text-emerald-400/80">ACTIVE FEED</span>
            </div>
            {monitorableChannels.length === 0 ? (
              <p className="text-xs text-slate-500 py-4">暂无启用中的可监控渠道。</p>
            ) : (
              <div className="space-y-2.5">
                {monitorableChannels.map(ch => (
                  <div
                    key={ch.channelId}
                    className="rounded-xl border border-emerald-500/15 bg-slate-900/60 px-3.5 py-2.5 flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399]" />
                        <span className="text-xs font-semibold text-slate-100 truncate">{ch.channelName}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded border border-cyan-500/25 bg-cyan-500/10 text-cyan-300 font-mono">
                          {ch.channelType}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1">{ch.reason}</p>
                    </div>
                    <div className="text-right shrink-0 text-[11px] font-mono tabular-nums">
                      <div className="text-emerald-300">监控 {ch.monitoredModels}</div>
                      {ch.unmonitoredModels > 0 && (
                        <div className="text-slate-500">未匹配 {ch.unmonitoredModels}</div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-amber-500/20 bg-slate-950/75 p-5">
            <div className="flex items-center justify-between mb-3.5">
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400" />
                未监控渠道及原因（{unmonitorableChannels.length}）
              </h3>
              <span className="text-[11px] font-mono text-amber-400/80">MANUAL ONLY</span>
            </div>
            {unmonitorableChannels.length === 0 ? (
              <p className="text-xs text-slate-500 py-4">所有启用渠道均已支持自动监控。</p>
            ) : (
              <div className="space-y-2.5">
                {unmonitorableChannels.map(ch => (
                  <div
                    key={ch.channelId}
                    className="rounded-xl border border-amber-500/20 bg-amber-500/5 px-3.5 py-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                        <span className="text-xs font-semibold text-slate-100 truncate">{ch.channelName}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 font-mono">
                          {ch.channelType}
                        </span>
                      </div>
                      <span className="text-[10px] font-mono text-amber-300 shrink-0">未监控</span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1">{ch.reason}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* 模型上游成本遥测表 */}
        <section className="rounded-2xl border border-slate-800/90 bg-slate-950/75 p-5">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-4">
            <div>
              <h3 className="text-sm font-semibold text-white">模型上游成本遥测</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                可为任意模型设置专属固定加价（留空则继承全局默认固定加价）。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="搜索模型 / 渠道..."
                  className="pl-8 pr-3 py-1.5 rounded-lg border border-slate-800 bg-slate-900/90 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500/60 focus:outline-none w-44"
                />
              </div>
              <div className="flex items-center gap-1 text-xs">
                {([
                  ['all', '全部'],
                  ['monitored', '监控中'],
                  ['unmonitored', '未监控'],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => setSnapshotFilter(key)}
                    className={`px-3 py-1.5 rounded-lg border transition-colors ${
                      snapshotFilter === key
                        ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
                        : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {filteredSnapshots.length === 0 ? (
            <div className="text-center py-10 text-xs font-mono text-slate-500">
              暂无匹配快照，请点击右上角「立即全量巡检」拉取实时报价。
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400 font-mono text-[11px]">
                    <th className="py-2.5 pr-3 font-medium">渠道 / 模型</th>
                    <th className="py-2.5 px-3 font-medium">监控状态与报价来源</th>
                    <th className="py-2.5 px-3 font-medium text-right">上游成本</th>
                    <th className="py-2.5 px-3 font-medium text-right">当前售价</th>
                    <th className="py-2.5 px-3 font-medium">单模型固定加价 (¥)</th>
                    <th className="py-2.5 pl-3 font-medium text-right">最近巡检</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {filteredSnapshots.map(snap => (
                    <tr key={`${snap.channel_id}-${snap.model_id}`} className="hover:bg-cyan-500/[0.04] transition-colors">
                      <td className="py-3 pr-3">
                        <div className="font-mono font-medium text-slate-100">{snap.model_id}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {snap.channel_name}
                          {snap.upstream_model && snap.upstream_model !== snap.model_id ? ` → ${snap.upstream_model}` : ''}
                        </div>
                      </td>
                      <td className="py-3 px-3 max-w-xs">
                        {snap.monitor_status === 'monitored' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-emerald-500/15 text-emerald-300 border border-emerald-400/35">
                            <CheckCircle2 className="w-3 h-3" /> 监控中
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-amber-500/15 text-amber-300 border border-amber-400/35">
                            <XCircle className="w-3 h-3" /> 未监控
                          </span>
                        )}
                        <div className="text-[11px] text-slate-400 mt-1">{snap.reason}</div>
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-cyan-200">
                        {fmtPrice(snap.upstream_cost, snap.billing_type)}
                        {snap.previous_cost !== null &&
                          snap.upstream_cost !== null &&
                          snap.upstream_cost !== snap.previous_cost && (
                            <div className="text-[10px] text-slate-500">
                              上次 {fmtPrice(snap.previous_cost, snap.billing_type)}
                            </div>
                          )}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-white font-semibold">
                        {fmtPrice(snap.current_sell_price, snap.billing_type)}
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            placeholder={
                              snap.billing_type === 'per_token'
                                ? `默认 ${config?.defaultTokenMarkupAmount ?? 0}`
                                : `默认 ${config?.defaultMarkupAmount ?? 0}`
                            }
                            value={markupDrafts[snap.model_id] ?? ''}
                            onChange={e =>
                              setMarkupDrafts(prev => ({ ...prev, [snap.model_id]: e.target.value }))
                            }
                            className="w-24 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-mono text-cyan-200 focus:border-cyan-400 focus:outline-none"
                          />
                          <button
                            onClick={() => handleSaveModelMarkup(snap.model_id)}
                            disabled={saving}
                            className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-cyan-500/20 hover:border-cyan-400/40 text-[11px] text-slate-200 border border-slate-700 transition-colors"
                          >
                            保存
                          </button>
                        </div>
                      </td>
                      <td className="py-3 pl-3 text-right text-[11px] font-mono text-slate-500 whitespace-nowrap">
                        {fmtTime(snap.last_checked_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* 调价与熔断审计日志 */}
        <section className="rounded-2xl border border-slate-800/90 bg-slate-950/75 p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-cyan-400" />
              调价与熔断审计日志（最近 50 条）
            </h3>
            <span className="text-[11px] font-mono text-slate-400 flex items-center gap-1">
              <Clock className="w-3 h-3 text-cyan-400" /> ONE-CLICK ROLLBACK READY
            </span>
          </div>

          {(data?.logs || []).length === 0 ? (
            <div className="text-center py-8 text-xs font-mono text-slate-500">
              暂无价格变动或自动调价日志。
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400 font-mono text-[11px]">
                    <th className="py-2.5 pr-3 font-medium">时间</th>
                    <th className="py-2.5 px-3 font-medium">模型 / 渠道</th>
                    <th className="py-2.5 px-3 font-medium">动作</th>
                    <th className="py-2.5 px-3 font-medium text-right">成本变动</th>
                    <th className="py-2.5 px-3 font-medium text-right">售价变动</th>
                    <th className="py-2.5 px-3 font-medium">原因说明</th>
                    <th className="py-2.5 pl-3 font-medium text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {(data?.logs || []).map(log => {
                    const meta = actionMeta[log.action] || {
                      label: log.action,
                      cls: 'bg-slate-800 text-slate-300 border-slate-700',
                    };
                    return (
                      <tr key={log.id} className="hover:bg-cyan-500/[0.04] transition-colors">
                        <td className="py-3 pr-3 text-[11px] font-mono text-slate-400 whitespace-nowrap">
                          {fmtTime(log.created_at)}
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-mono text-slate-100">{log.model_id}</div>
                          <div className="text-[11px] text-slate-500">{log.channel_name}</div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] border ${meta.cls}`}>
                            {log.action === 'auto_raised' && <ArrowUpRight className="w-3 h-3" />}
                            {meta.label}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-cyan-200 whitespace-nowrap">
                          {fmtPrice(log.old_cost, log.billing_type)} → {fmtPrice(log.new_cost, log.billing_type)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-white font-semibold whitespace-nowrap">
                          {fmtPrice(log.old_sell_price, log.billing_type)} → {fmtPrice(log.new_sell_price, log.billing_type)}
                        </td>
                        <td className="py-3 px-3 text-[11px] text-slate-400 max-w-xs">{log.reason}</td>
                        <td className="py-3 pl-3 text-right whitespace-nowrap">
                          {log.action === 'auto_raised' && !log.rolled_back_at ? (
                            <button
                              onClick={() => handleRollback(log)}
                              disabled={rollingBackId === log.id}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-cyan-500/35 bg-cyan-500/10 hover:bg-cyan-500/20 text-[11px] text-cyan-200 disabled:opacity-50 transition-colors"
                            >
                              <RotateCcw className="w-3 h-3" />
                              {rollingBackId === log.id ? '回滚中...' : '回滚原价'}
                            </button>
                          ) : log.rolled_back_at ? (
                            <span className="text-[11px] text-slate-500">已回滚</span>
                          ) : (
                            <span className="text-[11px] text-slate-600">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
