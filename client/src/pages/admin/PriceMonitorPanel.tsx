import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { adminApi } from '../../api/admin';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Cpu,
  History,
  Layers,
  Radar,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldAlert,
  SlidersHorizontal,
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
  yinheCreditToCnyRate: number;
  maxJumpPercent: number;
  defaultMarkupAmount: number;
  defaultTokenMarkupAmount: number;
  channelMultipliers: Record<string, number>;
  modelMarkups: Record<string, ModelMarkupOverride>;
}

interface ChannelCoverage {
  channelId: number;
  channelName: string;
  channelType: string;
  monitorable: boolean;
  multiplier?: number;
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

type WorkspaceTab = 'models' | 'channels' | 'logs';

const fmtRmb = (value: number | null | undefined, billingType?: string) => {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const num = Number(value).toFixed(4).replace(/\.?0+$/, '');
  return billingType === 'per_token' ? `¥${num}/百万T` : `¥${num}`;
};

const fmtTime = (raw?: string | null) => {
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
};

const actionMeta: Record<string, { label: string; cls: string }> = {
  auto_raised: { label: '自动涨价', cls: 'bg-amber-500/15 text-amber-300 border-amber-400/35' },
  blocked_jump: { label: '熔断拦截', cls: 'bg-rose-500/15 text-rose-300 border-rose-400/35' },
  price_dropped_kept: { label: '降价保原价', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-400/35' },
  rolled_back: { label: '已回滚', cls: 'bg-slate-700/40 text-slate-300 border-slate-600' },
};

export default function PriceMonitorPanel({
  onPricesUpdated,
}: {
  onPricesUpdated?: () => void;
  standalone?: boolean;
}) {
  const [data, setData] = useState<MonitorOverview | null>(null);
  const [config, setConfig] = useState<MonitorConfig | null>(null);
  const [markupDrafts, setMarkupDrafts] = useState<Record<string, string>>({});
  const [multiplierDrafts, setMultiplierDrafts] = useState<Record<string, string>>({});
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('models');
  const [showStrategy, setShowStrategy] = useState(true);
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
      setConfig(res.config);
      const drafts: Record<string, string> = {};
      for (const [k, v] of Object.entries(res.config.modelMarkups || {})) {
        if (v && v.markupAmount !== undefined) {
          drafts[k] = String(v.markupAmount);
        }
      }
      setMarkupDrafts(drafts);
      const mDrafts: Record<string, string> = {};
      for (const ch of res.channels || []) {
        mDrafts[String(ch.channelId)] = String(
          res.config.channelMultipliers?.[String(ch.channelId)] ?? ch.multiplier ?? 1,
        );
      }
      setMultiplierDrafts(mDrafts);
    } catch (err: any) {
      setNotice({ type: 'err', text: err.message || '加载价格监控数据失败' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleSaveConfig = async (
    overrideMarkups?: Record<string, ModelMarkupOverride>,
    overrideMultipliers?: Record<string, number>,
  ) => {
    if (!config || saving) return;
    setSaving(true);
    setNotice(null);
    try {
      const nextConfig: MonitorConfig = {
        ...config,
        usdToCnyRate: 1,
        yinheCreditToCnyRate: 1,
        channelMultipliers: overrideMultipliers ?? config.channelMultipliers ?? {},
        modelMarkups: overrideMarkups ?? config.modelMarkups,
      };
      const saved = await adminApi.updatePriceMonitorConfig(nextConfig);
      setConfig(saved);
      setNotice({ type: 'ok', text: '策略配置已保存（各渠道独立换算后统一人民币结算）' });
      await load();
    } catch (err: any) {
      setNotice({ type: 'err', text: err.message || '保存配置失败' });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveChannelMultiplier = async (channelId: number, channelName: string) => {
    if (!config) return;
    const key = String(channelId);
    const raw = (multiplierDrafts[key] ?? '').trim();
    const nextMultipliers = { ...(config.channelMultipliers || {}) };
    if (raw === '' || Number(raw) === 1) {
      delete nextMultipliers[key];
    } else {
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        setNotice({ type: 'err', text: `「${channelName}」的换算系数必须大于 0` });
        return;
      }
      nextMultipliers[key] = parsed;
    }
    await handleSaveConfig(undefined, nextMultipliers);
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
        text: `巡检完成 · 监控 ${res.monitoredCount} / 未监控 ${res.unmonitoredCount} / 自动涨价 ${res.raisedCount} / 熔断拦截 ${res.blockedCount}`,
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
    if (!confirm(`确定将 ${log.model_id} 售价从 ${fmtRmb(log.new_sell_price, log.billing_type)} 回滚至 ${fmtRmb(log.old_sell_price, log.billing_type)}？`)) {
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
      <div className="rounded-2xl border border-slate-800 bg-[#0b1120] p-14 text-center">
        <RefreshCw className="w-5 h-5 mx-auto mb-3 animate-spin text-cyan-400" />
        <p className="text-xs font-mono tracking-widest text-slate-400">LOADING TELEMETRY...</p>
      </div>
    );
  }

  return (
    <div
      className="rounded-2xl border border-slate-800/90 bg-[#090f1d] text-slate-100 overflow-hidden shadow-2xl"
      style={{
        backgroundImage:
          'radial-gradient(ellipse 60% 35% at 50% 0%, rgba(14,165,233,0.12), transparent 70%)',
      }}
    >
      {/* 顶部精简导航与核心动作 */}
      <div className="px-5 md:px-7 py-5 border-b border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center shrink-0 shadow-[0_0_20px_rgba(6,182,212,0.18)]">
            <Radar className="w-5 h-5 text-cyan-400" />
          </div>
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-lg md:text-xl font-bold tracking-tight text-white">上游价格监控中心</h1>
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-mono border border-cyan-500/30 bg-cyan-500/10 text-cyan-300">
                <span className={`h-1.5 w-1.5 rounded-full ${config?.enabled ? 'bg-cyan-400 animate-pulse' : 'bg-slate-500'}`} />
                {config?.enabled ? '自动巡检中' : '仅监控'}
              </span>
              <span className="text-[11px] font-mono text-slate-400">¥ 人民币结算 · 只涨不跌</span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              成本 + 固定金额自动跟随上游涨价，异常飙价自动熔断并支持一键回滚
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => setShowStrategy(v => !v)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium border transition-colors ${
              showStrategy
                ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-200'
                : 'border-slate-700/80 bg-slate-900/80 text-slate-300 hover:text-white'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            策略参数
          </button>
          <button
            onClick={handleScan}
            disabled={scanning}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs shadow-[0_0_20px_rgba(6,182,212,0.3)] transition-all disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
            {scanning ? '巡检中...' : '立即巡检'}
          </button>
        </div>
      </div>

      {/* 状态提示条 */}
      {notice && (
        <div
          className={`mx-5 md:mx-7 mt-4 flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-xs ${
            notice.type === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
          }`}
        >
          <span>{notice.text}</span>
          <button onClick={() => setNotice(null)} className="opacity-70 hover:opacity-100">关闭</button>
        </div>
      )}

      {/* 4 格精简遥测指标条 */}
      <div className="px-5 md:px-7 pt-5 grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { label: '已监控模型', value: monitoredModelsCount, sub: `总计 ${data?.snapshots.length ?? 0}`, icon: Cpu, bar: 'bg-cyan-400', text: 'text-cyan-300' },
          { label: '覆盖渠道', value: `${monitorableChannels.length}/${data?.channels.length ?? 0}`, sub: `未监控 ${unmonitorableChannels.length}`, icon: Activity, bar: 'bg-emerald-400', text: 'text-emerald-300' },
          { label: '自动涨价', value: raisedLogsCount, sub: '可一键回滚', icon: TrendingUp, bar: 'bg-amber-400', text: 'text-amber-300' },
          { label: '熔断拦截', value: blockedLogsCount, sub: `>${config?.maxJumpPercent ?? 200}% 拦截`, icon: ShieldAlert, bar: 'bg-rose-400', text: 'text-rose-300' },
        ].map(item => {
          const Icon = item.icon;
          return (
            <div key={item.label} className="relative rounded-xl border border-slate-800/90 bg-slate-900/60 px-4 py-3.5 overflow-hidden">
              <div className={`absolute top-0 left-0 right-0 h-[2px] ${item.bar} opacity-70`} />
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>{item.label}</span>
                <Icon className={`w-3.5 h-3.5 ${item.text}`} />
              </div>
              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="text-2xl font-mono font-bold tabular-nums text-white">{item.value}</span>
                <span className="text-[11px] font-mono text-slate-500">{item.sub}</span>
              </div>
            </div>
          );
        })}
      </div>

      {/* 紧凑单行人民币策略控制栏 */}
      {showStrategy && config && (
        <div className="mx-5 md:mx-7 mt-4 rounded-xl border border-slate-800 bg-slate-900/75 px-4 py-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2.5 pr-3 border-r border-slate-800 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={config.enabled}
                onChange={e => setConfig({ ...config, enabled: e.target.checked })}
                className="h-4 w-4 accent-cyan-400"
              />
              <span className="text-xs font-medium text-slate-200">自动涨价（只涨不跌）</span>
            </label>

            <div className="flex items-center gap-1.5 text-xs">
              <span className="text-slate-400">按次加价</span>
              <div className="flex items-center rounded-lg border border-slate-700/90 bg-slate-950 px-2 py-1 focus-within:border-cyan-400">
                <span className="text-slate-500 font-mono mr-1">¥</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={config.defaultMarkupAmount}
                  onChange={e => setConfig({ ...config, defaultMarkupAmount: Number(e.target.value) })}
                  className="w-16 bg-transparent font-mono text-cyan-200 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex items-center gap-1.5 text-xs">
              <span className="text-slate-400">Token 加价</span>
              <div className="flex items-center rounded-lg border border-slate-700/90 bg-slate-950 px-2 py-1 focus-within:border-cyan-400">
                <span className="text-slate-500 font-mono mr-1">¥</span>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  value={config.defaultTokenMarkupAmount}
                  onChange={e => setConfig({ ...config, defaultTokenMarkupAmount: Number(e.target.value) })}
                  className="w-16 bg-transparent font-mono text-cyan-200 focus:outline-none"
                />
                <span className="text-[10px] text-slate-500 ml-1">/百万T</span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 text-xs">
              <span className="text-slate-400">熔断上限</span>
              <div className="flex items-center rounded-lg border border-slate-700/90 bg-slate-950 px-2 py-1 focus-within:border-rose-400">
                <input
                  type="number"
                  step="10"
                  min="10"
                  value={config.maxJumpPercent}
                  onChange={e => setConfig({ ...config, maxJumpPercent: Number(e.target.value) })}
                  className="w-14 bg-transparent font-mono text-rose-200 focus:outline-none"
                />
                <span className="text-slate-500 font-mono ml-0.5">%</span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 text-xs">
              <span className="text-slate-400">巡检周期</span>
              <div className="flex items-center rounded-lg border border-slate-700/90 bg-slate-950 px-2 py-1 focus-within:border-cyan-400">
                <input
                  type="number"
                  step="5"
                  min="5"
                  value={config.intervalMinutes}
                  onChange={e => setConfig({ ...config, intervalMinutes: Number(e.target.value) })}
                  className="w-14 bg-transparent font-mono text-cyan-200 focus:outline-none"
                />
                <span className="text-slate-500 ml-1">分</span>
              </div>
            </div>

            <button
              onClick={() => handleSaveConfig()}
              disabled={saving}
              className="ml-auto inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-cyan-500/20 hover:border-cyan-400/50 border border-slate-700 text-xs font-medium text-slate-100 transition-colors disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5 text-cyan-400" />
              {saving ? '保存中...' : '保存策略'}
            </button>
          </div>
        </div>
      )}

      {/* 分页工作台导航 */}
      <div className="px-5 md:px-7 mt-5 border-b border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          {([
            ['models', '模型价格监控', Layers, data?.snapshots.length ?? 0],
            ['channels', '渠道覆盖状态', Radar, data?.channels.length ?? 0],
            ['logs', '调价与熔断日志', History, data?.logs.length ?? 0],
          ] as const).map(([key, label, Icon, count]) => {
            const active = activeTab === key;
            return (
              <button
                key={key}
                onClick={() => setActiveTab(key)}
                className={`relative inline-flex items-center gap-2 px-4 py-3 text-xs font-semibold transition-colors ${
                  active ? 'text-cyan-300' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {label}
                <span className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono ${active ? 'bg-cyan-500/20 text-cyan-200' : 'bg-slate-800 text-slate-400'}`}>
                  {count}
                </span>
                {active && <span className="absolute bottom-0 left-2 right-2 h-[2px] bg-cyan-400 rounded-full shadow-[0_0_8px_#22d3ee]" />}
              </button>
            );
          })}
        </div>

        {activeTab === 'models' && (
          <div className="flex items-center gap-2 pb-2.5 sm:pb-0">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="筛选模型或渠道..."
                className="pl-8 pr-3 py-1.5 rounded-lg border border-slate-800 bg-slate-950 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500/60 focus:outline-none w-44"
              />
            </div>
            <div className="inline-flex rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-[11px]">
              {([
                ['all', '全部'],
                ['monitored', '监控中'],
                ['unmonitored', '未监控'],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  onClick={() => setSnapshotFilter(key)}
                  className={`px-2.5 py-1 rounded-md transition-colors ${
                    snapshotFilter === key ? 'bg-cyan-500/20 text-cyan-200 font-medium' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* 主工作区内容 */}
      <div className="p-5 md:p-7">
        {/* TAB 1: 模型价格遥测表 */}
        {activeTab === 'models' && (
          filteredSnapshots.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 py-14 text-center">
              <Radar className="w-7 h-7 mx-auto mb-2.5 text-slate-600" />
              <p className="text-xs text-slate-400">暂无模型价格快照，点击右上角「立即巡检」开始同步上游价格。</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800/90 text-[11px] font-mono text-slate-400">
                    <th className="py-2.5 pr-4 font-medium">模型 / 渠道</th>
                    <th className="py-2.5 px-3 font-medium">状态与来源</th>
                    <th className="py-2.5 px-3 font-medium text-right">上游成本 (¥)</th>
                    <th className="py-2.5 px-3 font-medium text-right">本站售价 (¥)</th>
                    <th className="py-2.5 px-3 font-medium text-right">当前毛利</th>
                    <th className="py-2.5 px-3 font-medium">单模型固定加价 (¥)</th>
                    <th className="py-2.5 pl-3 font-medium text-right">巡检时间</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {filteredSnapshots.map(snap => {
                    const margin =
                      snap.upstream_cost !== null && snap.current_sell_price !== null
                        ? snap.current_sell_price - snap.upstream_cost
                        : null;
                    return (
                      <tr key={`${snap.channel_id}-${snap.model_id}`} className="hover:bg-slate-800/35 transition-colors">
                        <td className="py-3 pr-4">
                          <div className="font-mono font-semibold text-slate-100">{snap.model_id}</div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {snap.channel_name}
                            {snap.upstream_model && snap.upstream_model !== snap.model_id ? ` → ${snap.upstream_model}` : ''}
                          </div>
                        </td>
                        <td className="py-3 px-3 max-w-xs">
                          <div className="flex items-center gap-2">
                            {snap.monitor_status === 'monitored' ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0">
                                <CheckCircle2 className="w-3 h-3" /> 监控中
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0">
                                <XCircle className="w-3 h-3" /> 未监控
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400 mt-1 truncate" title={snap.reason}>{snap.reason}</div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-cyan-200 whitespace-nowrap">
                          {fmtRmb(snap.upstream_cost, snap.billing_type)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-white font-semibold whitespace-nowrap">
                          {fmtRmb(snap.current_sell_price, snap.billing_type)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                          {margin === null ? (
                            <span className="text-slate-600">—</span>
                          ) : (
                            <span className={margin >= 0 ? 'text-emerald-300' : 'text-rose-400'}>
                              {margin >= 0 ? '+' : ''}¥{margin.toFixed(4).replace(/\.?0+$/, '')}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-1.5">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              placeholder={`默认 ${snap.billing_type === 'per_token' ? config?.defaultTokenMarkupAmount ?? 0 : config?.defaultMarkupAmount ?? 0}`}
                              value={markupDrafts[snap.model_id] ?? ''}
                              onChange={e => setMarkupDrafts(prev => ({ ...prev, [snap.model_id]: e.target.value }))}
                              className="w-24 rounded-lg border border-slate-700/90 bg-slate-950 px-2 py-1 text-xs font-mono text-cyan-200 focus:border-cyan-400 focus:outline-none"
                            />
                            <button
                              onClick={() => handleSaveModelMarkup(snap.model_id)}
                              disabled={saving}
                              className="px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-800/80 hover:border-cyan-400/50 hover:text-cyan-200 text-[11px] text-slate-300 transition-colors"
                            >
                              保存
                            </button>
                          </div>
                        </td>
                        <td className="py-3 pl-3 text-right text-[11px] font-mono text-slate-500 whitespace-nowrap">
                          {fmtTime(snap.last_checked_at)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        )}

        {/* TAB 2: 渠道覆盖雷达 */}
        {activeTab === 'channels' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div>
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-semibold text-emerald-300 flex items-center gap-1.5 uppercase tracking-wider">
                  <CheckCircle2 className="w-3.5 h-3.5" /> 已纳入自动监控（{monitorableChannels.length}）
                </h3>
                <span className="text-[11px] text-slate-500">支持按上游单独设置人民币换算系数</span>
              </div>
              {monitorableChannels.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-500">
                  暂无已监控渠道
                </div>
              ) : (
                <div className="space-y-2.5">
                  {monitorableChannels.map(ch => (
                    <div
                      key={ch.channelId}
                      className="rounded-xl border border-emerald-500/20 bg-slate-900/60 px-4 py-3 space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="h-2 w-2 rounded-full bg-emerald-400" />
                            <span className="text-xs font-semibold text-white truncate">{ch.channelName}</span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/10 border border-cyan-500/25 text-cyan-300 font-mono">
                              {ch.channelType}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400 mt-1">{ch.reason}</p>
                        </div>
                        <div className="text-right shrink-0 font-mono text-[11px]">
                          <div className="text-emerald-300">{ch.monitoredModels} 监控中</div>
                          {ch.unmonitoredModels > 0 && <div className="text-slate-500">{ch.unmonitoredModels} 未匹配</div>}
                        </div>
                      </div>
                      <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="text-slate-400">
                          单渠道人民币换算：<span className="text-slate-500">上游报价 × 系数 = 人民币成本</span>
                        </span>
                        <div className="flex items-center gap-1.5">
                          <span className="text-slate-500 font-mono">×</span>
                          <input
                            type="number"
                            step="0.01"
                            min="0.0001"
                            value={multiplierDrafts[String(ch.channelId)] ?? '1'}
                            onChange={e =>
                              setMultiplierDrafts(prev => ({ ...prev, [String(ch.channelId)]: e.target.value }))
                            }
                            className="w-20 rounded-lg border border-slate-700/90 bg-slate-950 px-2 py-1 text-xs font-mono text-cyan-200 focus:border-cyan-400 focus:outline-none"
                          />
                          <button
                            onClick={() => handleSaveChannelMultiplier(ch.channelId, ch.channelName)}
                            disabled={saving}
                            className="px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-800/80 hover:border-cyan-400/50 hover:text-cyan-200 text-[11px] text-slate-300 transition-colors"
                          >
                            保存
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-semibold text-amber-300 flex items-center gap-1.5 uppercase tracking-wider">
                  <AlertTriangle className="w-3.5 h-3.5" /> 未监控渠道及原因（{unmonitorableChannels.length}）
                </h3>
              </div>
              {unmonitorableChannels.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-500">
                  全部启用渠道均已覆盖
                </div>
              ) : (
                <div className="space-y-2.5">
                  {unmonitorableChannels.map(ch => (
                    <div
                      key={ch.channelId}
                      className="rounded-xl border border-amber-500/20 bg-amber-500/[0.04] px-4 py-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="h-2 w-2 rounded-full bg-amber-400" />
                          <span className="text-xs font-semibold text-white truncate">{ch.channelName}</span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 font-mono">
                            {ch.channelType}
                          </span>
                        </div>
                        <span className="text-[10px] font-mono text-amber-300 shrink-0">需人工维护</span>
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1">{ch.reason}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 3: 调价与熔断日志 */}
        {activeTab === 'logs' && (
          (data?.logs || []).length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 py-14 text-center text-xs text-slate-500">
              暂无价格变动或自动调价日志
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800/90 text-[11px] font-mono text-slate-400">
                    <th className="py-2.5 pr-3 font-medium">时间</th>
                    <th className="py-2.5 px-3 font-medium">模型 / 渠道</th>
                    <th className="py-2.5 px-3 font-medium">动作</th>
                    <th className="py-2.5 px-3 font-medium text-right">成本变动</th>
                    <th className="py-2.5 px-3 font-medium text-right">售价变动</th>
                    <th className="py-2.5 px-3 font-medium">说明</th>
                    <th className="py-2.5 pl-3 font-medium text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {(data?.logs || []).map(log => {
                    const meta = actionMeta[log.action] || {
                      label: log.action,
                      cls: 'bg-slate-800 text-slate-300 border-slate-700',
                    };
                    return (
                      <tr key={log.id} className="hover:bg-slate-800/35 transition-colors">
                        <td className="py-3 pr-3 text-[11px] font-mono text-slate-400 whitespace-nowrap">
                          {fmtTime(log.created_at)}
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-mono text-slate-100">{log.model_id}</div>
                          <div className="text-[11px] text-slate-500">{log.channel_name}</div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] border ${meta.cls}`}>
                            {log.action === 'auto_raised' && <ArrowUpRight className="w-3 h-3" />}
                            {meta.label}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-cyan-200 whitespace-nowrap">
                          {fmtRmb(log.old_cost, log.billing_type)} → {fmtRmb(log.new_cost, log.billing_type)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-white font-semibold whitespace-nowrap">
                          {fmtRmb(log.old_sell_price, log.billing_type)} → {fmtRmb(log.new_sell_price, log.billing_type)}
                        </td>
                        <td className="py-3 px-3 text-[11px] text-slate-400 max-w-xs">{log.reason}</td>
                        <td className="py-3 pl-3 text-right whitespace-nowrap">
                          {log.action === 'auto_raised' && !log.rolled_back_at ? (
                            <button
                              onClick={() => handleRollback(log)}
                              disabled={rollingBackId === log.id}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-cyan-500/35 bg-cyan-500/10 hover:bg-cyan-500/20 text-[11px] text-cyan-200 disabled:opacity-50"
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
          )
        )}
      </div>
    </div>
  );
}
