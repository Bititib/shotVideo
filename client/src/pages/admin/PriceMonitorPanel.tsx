import React, { useCallback, useEffect, useState } from 'react';
import { adminApi } from '../../api/admin';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  TrendingUp,
  XCircle,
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
  auto_raised: { label: '自动涨价', cls: 'bg-amber-500/15 text-amber-400 border-amber-500/30' },
  blocked_jump: { label: '涨幅熔断拦截', cls: 'bg-red-500/15 text-red-400 border-red-500/30' },
  price_dropped_kept: { label: '上游降价(保持原价)', cls: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30' },
  rolled_back: { label: '已回滚', cls: 'bg-zinc-500/15 text-zinc-400 border-zinc-500/30' },
};

export default function PriceMonitorPanel({ onPricesUpdated }: { onPricesUpdated?: () => void }) {
  const [data, setData] = useState<MonitorOverview | null>(null);
  const [config, setConfig] = useState<MonitorConfig | null>(null);
  const [markupDrafts, setMarkupDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [rollingBackId, setRollingBackId] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [snapshotFilter, setSnapshotFilter] = useState<'all' | 'monitored' | 'unmonitored'>('all');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res: MonitorOverview = await adminApi.getPriceMonitor();
      setData(res);
      setConfig(res.config);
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
      setNotice({ type: 'ok', text: '监控配置已保存' });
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

  if (loading && !data) {
    return (
      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-10 text-center text-sm text-zinc-400">
        正在加载上游价格监控数据...
      </div>
    );
  }

  const monitorableChannels = (data?.channels || []).filter(c => c.monitorable);
  const unmonitorableChannels = (data?.channels || []).filter(c => !c.monitorable);
  const filteredSnapshots = (data?.snapshots || []).filter(s => {
    if (snapshotFilter === 'monitored') return s.monitor_status === 'monitored';
    if (snapshotFilter === 'unmonitored') return s.monitor_status !== 'monitored';
    return true;
  });

  return (
    <div className="space-y-6">
      {notice && (
        <div
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${
            notice.type === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : 'border-red-500/30 bg-red-500/10 text-red-300'
          }`}
        >
          <span>{notice.text}</span>
          <button onClick={() => setNotice(null)} className="text-xs opacity-70 hover:opacity-100">
            关闭
          </button>
        </div>
      )}

      {/* 策略配置卡片 */}
      {config && (
        <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-zinc-800">
            <div>
              <h2 className="text-base font-semibold text-white flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-amber-400" />
                自动涨价策略（成本 + 固定金额 · 只涨不跌）
              </h2>
              <p className="text-xs text-zinc-400 mt-1">
                定时拉取支持报价接口的上游渠道价格。上游涨价时自动按「上游成本 + 固定加价」上调本站售价；上游降价时保持原售价不变。
              </p>
            </div>
            <div className="flex items-center gap-2.5 shrink-0">
              <button
                onClick={() => handleSaveConfig()}
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs font-medium border border-zinc-700 transition-colors disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? '保存中...' : '保存配置'}
              </button>
              <button
                onClick={handleScan}
                disabled={scanning}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition-colors disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
                {scanning ? '巡检中...' : '立即巡检'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mt-4">
            <label className="flex items-center justify-between rounded-xl border border-zinc-800 bg-zinc-950/60 px-3.5 py-3 cursor-pointer md:col-span-2">
              <div>
                <div className="text-xs font-medium text-zinc-200">开启自动跟随上游涨价（只涨不跌）</div>
                <div className="text-[11px] text-zinc-500">开启后按周期巡检并在上游涨价时自动按「成本 + 固定金额」上调售价；关闭后仅记录不改价</div>
              </div>
              <input
                type="checkbox"
                checked={config.enabled}
                onChange={e => setConfig({ ...config, enabled: e.target.checked })}
                className="h-4 w-4 accent-amber-500 shrink-0 ml-3"
              />
            </label>

            <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 px-3.5 py-2.5">
              <label className="block text-[11px] text-zinc-400 mb-1">按次默认固定加价 (¥/次)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={config.defaultMarkupAmount}
                onChange={e => setConfig({ ...config, defaultMarkupAmount: Number(e.target.value) })}
                className="w-full bg-transparent text-sm font-mono text-white focus:outline-none"
              />
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 px-3.5 py-2.5">
              <label className="block text-[11px] text-zinc-400 mb-1">Token 默认固定加价 (¥/百万T)</label>
              <input
                type="number"
                step="0.1"
                min="0"
                value={config.defaultTokenMarkupAmount}
                onChange={e => setConfig({ ...config, defaultTokenMarkupAmount: Number(e.target.value) })}
                className="w-full bg-transparent text-sm font-mono text-white focus:outline-none"
              />
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 px-3.5 py-2.5">
              <label className="block text-[11px] text-zinc-400 mb-1">美元换算汇率 (USD → CNY)</label>
              <input
                type="number"
                step="0.05"
                min="0.1"
                value={config.usdToCnyRate}
                onChange={e => setConfig({ ...config, usdToCnyRate: Number(e.target.value) })}
                className="w-full bg-transparent text-sm font-mono text-white focus:outline-none"
              />
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 px-3.5 py-2.5">
              <label className="block text-[11px] text-zinc-400 mb-1">单次最大涨幅熔断 (%)</label>
              <input
                type="number"
                step="10"
                min="10"
                value={config.maxJumpPercent}
                onChange={e => setConfig({ ...config, maxJumpPercent: Number(e.target.value) })}
                className="w-full bg-transparent text-sm font-mono text-white focus:outline-none"
              />
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 px-3.5 py-2.5">
              <label className="block text-[11px] text-zinc-400 mb-1">自动巡检间隔 (分钟)</label>
              <input
                type="number"
                step="5"
                min="5"
                value={config.intervalMinutes}
                onChange={e => setConfig({ ...config, intervalMinutes: Number(e.target.value) })}
                className="w-full bg-transparent text-sm font-mono text-white focus:outline-none"
              />
            </div>
          </div>
        </section>
      )}

      {/* 渠道监控覆盖率：明确区分可监控 vs 未监控及原因 */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              已纳入自动监控渠道（{monitorableChannels.length}）
            </h3>
            <span className="text-[11px] text-zinc-500">支持报价拉取</span>
          </div>
          {monitorableChannels.length === 0 ? (
            <p className="text-xs text-zinc-500 py-4">暂无启用中的可监控渠道。</p>
          ) : (
            <div className="space-y-2.5">
              {monitorableChannels.map(ch => (
                <div
                  key={ch.channelId}
                  className="rounded-xl border border-zinc-800/80 bg-zinc-950/50 px-3.5 py-2.5 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-medium text-zinc-100 truncate">{ch.channelName}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 font-mono">
                        {ch.channelType}
                      </span>
                    </div>
                    <p className="text-[11px] text-zinc-400 mt-1">{ch.reason}</p>
                  </div>
                  <div className="text-right shrink-0 text-[11px] tabular-nums">
                    <div className="text-emerald-400">监控 {ch.monitoredModels}</div>
                    {ch.unmonitoredModels > 0 && (
                      <div className="text-zinc-500">未匹配 {ch.unmonitoredModels}</div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400" />
              未监控渠道及原因（{unmonitorableChannels.length}）
            </h3>
            <span className="text-[11px] text-zinc-500">需人工核对报价</span>
          </div>
          {unmonitorableChannels.length === 0 ? (
            <p className="text-xs text-zinc-500 py-4">所有启用渠道均已支持自动监控。</p>
          ) : (
            <div className="space-y-2.5">
              {unmonitorableChannels.map(ch => (
                <div
                  key={ch.channelId}
                  className="rounded-xl border border-amber-500/20 bg-amber-500/5 px-3.5 py-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs font-medium text-zinc-100 truncate">{ch.channelName}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 font-mono">
                        {ch.channelType}
                      </span>
                    </div>
                    <span className="text-[11px] text-amber-400 shrink-0">未监控</span>
                  </div>
                  <p className="text-[11px] text-zinc-400 mt-1">{ch.reason}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* 模型监控快照与单独固定加价 */}
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <div>
            <h3 className="text-sm font-semibold text-white">模型上游成本快照</h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              可为单个模型设置专属固定加价（留空则使用全局默认固定加价）。
            </p>
          </div>
          <div className="flex items-center gap-1.5 text-xs">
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
                    ? 'border-blue-500/40 bg-blue-500/15 text-blue-300'
                    : 'border-zinc-800 bg-zinc-950/50 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {filteredSnapshots.length === 0 ? (
          <div className="text-center py-8 text-xs text-zinc-500">
            暂无快照记录，请点击右上角「立即巡检」拉取上游报价。
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-zinc-800 text-zinc-400">
                  <th className="py-2.5 pr-3 font-medium">渠道 / 模型</th>
                  <th className="py-2.5 px-3 font-medium">状态与说明</th>
                  <th className="py-2.5 px-3 font-medium text-right">上游成本</th>
                  <th className="py-2.5 px-3 font-medium text-right">当前售价</th>
                  <th className="py-2.5 px-3 font-medium">单模型固定加价 (¥)</th>
                  <th className="py-2.5 pl-3 font-medium text-right">最近巡检</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {filteredSnapshots.map(snap => (
                  <tr key={`${snap.channel_id}-${snap.model_id}`} className="hover:bg-zinc-800/30">
                    <td className="py-3 pr-3">
                      <div className="font-mono text-zinc-100">{snap.model_id}</div>
                      <div className="text-[11px] text-zinc-500 mt-0.5">
                        {snap.channel_name}
                        {snap.upstream_model && snap.upstream_model !== snap.model_id ? ` → ${snap.upstream_model}` : ''}
                      </div>
                    </td>
                    <td className="py-3 px-3 max-w-xs">
                      {snap.monitor_status === 'monitored' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                          <CheckCircle2 className="w-3 h-3" /> 监控中
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-amber-500/15 text-amber-400 border border-amber-500/30">
                          <XCircle className="w-3 h-3" /> 未监控
                        </span>
                      )}
                      <div className="text-[11px] text-zinc-400 mt-1">{snap.reason}</div>
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-zinc-200">
                      {fmtPrice(snap.upstream_cost, snap.billing_type)}
                      {snap.previous_cost !== null &&
                        snap.upstream_cost !== null &&
                        snap.upstream_cost !== snap.previous_cost && (
                          <div className="text-[10px] text-zinc-500">
                            上次 {fmtPrice(snap.previous_cost, snap.billing_type)}
                          </div>
                        )}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-white">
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
                          className="w-24 rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs font-mono text-white focus:border-blue-500 focus:outline-none"
                        />
                        <button
                          onClick={() => handleSaveModelMarkup(snap.model_id)}
                          disabled={saving}
                          className="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-200 border border-zinc-700"
                        >
                          保存
                        </button>
                      </div>
                    </td>
                    <td className="py-3 pl-3 text-right text-[11px] text-zinc-500 whitespace-nowrap">
                      {fmtTime(snap.last_checked_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 调价与异常告警日志 */}
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-blue-400" />
            调价与变动审计日志（最近 50 条）
          </h3>
          <span className="text-[11px] text-zinc-500 flex items-center gap-1">
            <Clock className="w-3 h-3" /> 支持一键回滚误涨记录
          </span>
        </div>

        {(data?.logs || []).length === 0 ? (
          <div className="text-center py-8 text-xs text-zinc-500">
            暂无价格变动或自动调价日志。
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-zinc-800 text-zinc-400">
                  <th className="py-2.5 pr-3 font-medium">时间</th>
                  <th className="py-2.5 px-3 font-medium">模型 / 渠道</th>
                  <th className="py-2.5 px-3 font-medium">动作</th>
                  <th className="py-2.5 px-3 font-medium text-right">成本变动</th>
                  <th className="py-2.5 px-3 font-medium text-right">售价变动</th>
                  <th className="py-2.5 px-3 font-medium">说明</th>
                  <th className="py-2.5 pl-3 font-medium text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {(data?.logs || []).map(log => {
                  const meta = actionMeta[log.action] || {
                    label: log.action,
                    cls: 'bg-zinc-800 text-zinc-300 border-zinc-700',
                  };
                  return (
                    <tr key={log.id} className="hover:bg-zinc-800/30">
                      <td className="py-3 pr-3 text-[11px] text-zinc-400 whitespace-nowrap">
                        {fmtTime(log.created_at)}
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-mono text-zinc-100">{log.model_id}</div>
                        <div className="text-[11px] text-zinc-500">{log.channel_name}</div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] border ${meta.cls}`}>
                          {log.action === 'auto_raised' && <ArrowUpRight className="w-3 h-3" />}
                          {meta.label}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-zinc-300 whitespace-nowrap">
                        {fmtPrice(log.old_cost, log.billing_type)} → {fmtPrice(log.new_cost, log.billing_type)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-white whitespace-nowrap">
                        {fmtPrice(log.old_sell_price, log.billing_type)} → {fmtPrice(log.new_sell_price, log.billing_type)}
                      </td>
                      <td className="py-3 px-3 text-[11px] text-zinc-400 max-w-xs">{log.reason}</td>
                      <td className="py-3 pl-3 text-right whitespace-nowrap">
                        {log.action === 'auto_raised' && !log.rolled_back_at ? (
                          <button
                            onClick={() => handleRollback(log)}
                            disabled={rollingBackId === log.id}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-200 disabled:opacity-50"
                          >
                            <RotateCcw className="w-3 h-3" />
                            {rollingBackId === log.id ? '回滚中...' : '回滚原价'}
                          </button>
                        ) : log.rolled_back_at ? (
                          <span className="text-[11px] text-zinc-500">已回滚</span>
                        ) : (
                          <span className="text-[11px] text-zinc-600">—</span>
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
  );
}
