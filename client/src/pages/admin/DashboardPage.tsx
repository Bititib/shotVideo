import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { adminApi } from '../../api/admin';
import { getAdminStale } from '../../api/adminCache';
import AdminDrawer from '../../components/AdminDrawer';
import {
  Users,
  Activity,
  TrendingUp,
  Settings,
  Save,
  Check,
  Video,
  Image as ImageIcon,
  Mic2,
  ScanText,
  ArrowUpRight,
  ListChecks,
  Radio,
  ReceiptText,
  Wallet,
  ArrowDownLeft,
  ArrowUpRight as ArrowOut,
  RotateCcw,
  RefreshCw,
  ShieldCheck,
  AlertTriangle,
  Cpu,
  Flame,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

const USAGE_TYPES = [
  { type: 'video', label: '视频生成', color: '#6366f1', icon: Video },
  { type: 'image', label: '图片生成', color: '#0ea5e9', icon: ImageIcon },
  { type: 'audio', label: '语音生成', color: '#10b981', icon: Mic2 },
  { type: 'analysis', label: '分析工具', color: '#a855f7', icon: ScanText },
] as const;

const FINANCE_COLORS = {
  income: '#10b981',
  consumption: '#6366f1',
  refund: '#f43f5e',
  netRevenue: '#f59e0b',
};

const chartTooltipStyle = {
  backgroundColor: 'var(--lx-surface)',
  border: '1px solid var(--lx-border-strong)',
  borderRadius: 10,
  color: 'var(--lx-text)',
  fontSize: 12,
  boxShadow: '0 12px 32px rgba(0, 0, 0, 0.28)',
};

const INTERNAL_SETTING_PATTERN = /(?:_rate|_migrated|_migration|_v\d+|_ids$|_names$|_routes|_health|_cache|_state|_config|deleted_model|archived_|model_spec|price_monitor|redemption_store|renamed_)/i;

function isInternalSetting(s: { key: string; value?: string; label?: string }): boolean {
  if (INTERNAL_SETTING_PATTERN.test(s.key)) return true;
  if (s.label && /迁移|标记|内部|缓存|归档/.test(s.label)) return true;
  const v = String(s.value || '').trim();
  if ((v.startsWith('{') && v.endsWith('}')) || (v.startsWith('[') && v.endsWith(']'))) return true;
  return false;
}

function fmtMoney(v: number | undefined | null): string {
  const n = Number(v) || 0;
  return `¥${n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtCompactMoney(v: number | undefined | null): string {
  const n = Number(v) || 0;
  if (Math.abs(n) >= 10000) return `¥${(n / 10000).toFixed(2)}万`;
  return `¥${n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function DashboardPage() {
  const [days, setDays] = useState<7 | 14 | 30>(14);
  const [stats, setStats] = useState<any>(() => getAdminStale<any>('/admin/dashboard?days=14') || null);
  const [loading, setLoading] = useState(() => !getAdminStale('/admin/dashboard?days=14'));
  const [refreshing, setRefreshing] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsList, setSettingsList] = useState<any[]>(() => getAdminStale<any[]>('/admin/settings') || []);
  const [settingsForm, setSettingsForm] = useState<Record<string, string>>(() => {
    const cached = getAdminStale<any[]>('/admin/settings') || [];
    const form: Record<string, string> = {};
    cached.forEach((s: any) => { form[s.key] = s.value; });
    return form;
  });
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const fetchStats = useCallback(async (targetDays: 7 | 14 | 30, force = false) => {
    const stale = getAdminStale<any>(`/admin/dashboard?days=${targetDays}`);
    if (stale && !force) {
      setStats(stale);
      setLoading(false);
    }
    if (force || stale) setRefreshing(true); else setLoading(true);
    try {
      const data = await adminApi.getDashboard(targetDays, { force });
      setStats(data);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void fetchStats(days, false);
  }, [days, fetchStats]);

  useEffect(() => {
    adminApi.getSettings().then(list => {
      setSettingsList(list);
      const form: Record<string, string> = {};
      list.forEach((s: any) => { form[s.key] = s.value; });
      setSettingsForm(form);
    });
  }, []);

  const handleSaveSettings = async () => {
    setSaving(true);
    try {
      const items = settingsList
        .filter(s => !isInternalSetting(s))
        .map(s => ({ key: s.key, value: settingsForm[s.key] ?? '' }));
      await adminApi.updateSettings(items);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err: any) {
      alert(err.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  if (loading && !stats) {
    return (
      <div className="max-w-[1440px] mx-auto space-y-4 animate-pulse">
        <div className="h-10 w-64 rounded-xl bg-[var(--lx-pill)]" />
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
          {[1, 2, 3, 4, 5, 6].map(i => <div key={i} className="h-24 rounded-xl bg-[var(--lx-pill)]" />)}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-8 h-80 rounded-xl bg-[var(--lx-pill)]" />
          <div className="lg:col-span-4 h-80 rounded-xl bg-[var(--lx-pill)]" />
        </div>
      </div>
    );
  }

  const finance = stats?.finance || {};
  const finToday = finance.today || { income: 0, consumption: 0, refund: 0, netRevenue: 0 };
  const finPeriod = finance.period || { days, income: 0, consumption: 0, refund: 0, netRevenue: 0 };
  const finAll = finance.allTime || { income: 0, consumption: 0, refund: 0, netRevenue: 0, totalBalance: 0 };
  const finTrend: Array<{ date: string; income: number; consumption: number; refund: number; netRevenue: number }> = finance.dailyTrend || [];
  const ops = stats?.operations || {
    activeModels: 0, totalModels: 0, activeChannels: 0, totalChannels: 0,
    pendingReviews: 0, periodTasks: 0, periodCompleted: 0, periodFailed: 0, periodSuccessRate: 100, topModels: [],
  };

  const refundRate = finAll.consumption > 0 ? ((finAll.refund / finAll.consumption) * 100).toFixed(1) : '0.0';
  const periodCashGap = finPeriod.income - finPeriod.consumption;

  const financePieData = [
    { name: '充值入账', value: Math.max(0, Number(finPeriod.income || 0)), color: FINANCE_COLORS.income },
    { name: '消费扣费', value: Math.max(0, Number(finPeriod.consumption || 0)), color: FINANCE_COLORS.consumption },
    { name: '退款支出', value: Math.max(0, Number(finPeriod.refund || 0)), color: FINANCE_COLORS.refund },
  ].filter(item => item.value > 0);

  const visibleSettings = settingsList.filter(s => !isInternalSetting(s));
  const tierColors = ['#6366f1', '#0ea5e9', '#10b981', '#a855f7'];
  const maxTopCalls = Math.max(1, ...(ops.topModels || []).map((m: any) => Number(m.calls || 0)));

  return (
    <div className="max-w-[1440px] mx-auto space-y-4">
      {/* Command Center Header */}
      <header className="admin-panel px-4 py-3 flex flex-wrap items-center justify-between gap-3 relative overflow-hidden">
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-[2px]"
          style={{ background: 'linear-gradient(90deg, #6366f1, #0ea5e9, #10b981)' }}
        />
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          <div className="flex items-center gap-2">
            <span className="relative flex h-2.5 w-2.5 shrink-0">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500" />
            </span>
            <h1 className="text-[19px] font-semibold tracking-tight text-[var(--lx-text)]">运营数据大屏</h1>
          </div>
          <span className="hidden sm:inline-flex items-center rounded-full bg-[var(--lx-pill)] border border-[var(--lx-border)] px-2.5 py-0.5 text-[11px] text-[var(--lx-muted)] tabular-nums">
            实时账本 · 近 {days} 天态势
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Period Switcher */}
          <div className="inline-flex items-center p-0.5 rounded-lg border border-[var(--lx-border)] bg-[var(--lx-pill)]" role="group" aria-label="统计周期">
            {([7, 14, 30] as const).map(d => (
              <button
                key={d}
                type="button"
                aria-pressed={days === d}
                onClick={() => setDays(d)}
                className={`admin-compact-btn px-2.5 py-0.5 rounded-md text-xs font-medium transition-colors ${
                  days === d ? 'bg-[var(--lx-surface)] text-[var(--lx-text)] shadow-sm' : 'text-[var(--lx-muted)] hover:text-[var(--lx-text)]'
                }`}
              >
                近 {d} 天
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void fetchStats(days, true)}
            disabled={refreshing}
            className="admin-btn-ghost admin-compact-btn inline-flex items-center gap-1.5 px-2.5 py-1 text-xs"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            刷新
          </button>

          <Link to="/admin/model-overview" className="admin-btn-primary admin-compact-btn inline-flex items-center gap-1.5 px-3 py-1 text-xs">
            <ListChecks className="w-3.5 h-3.5" />
            模型总览
          </Link>

          <button
            type="button"
            onClick={() => setShowSettings(true)}
            className="admin-btn-ghost admin-compact-btn inline-flex items-center gap-1.5 px-2.5 py-1 text-xs"
          >
            <Settings className="w-3.5 h-3.5" />
            站点设置
          </button>
        </div>
      </header>

      {/* 6-Card Core Telemetry Bento Strip */}
      <section className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3" aria-label="核心收支与运行指标">
        {/* 1. 充值入账（总收入） */}
        <div className="admin-panel p-3.5 relative overflow-hidden">
          <div className="absolute inset-x-0 top-0 h-[2px] bg-emerald-500/80" />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[var(--lx-muted)]">累计充值入账</span>
            <ArrowDownLeft className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
          </div>
          <p className="mt-2 text-xl font-semibold tracking-tight tabular-nums text-[var(--lx-text)]">
            {fmtCompactMoney(finAll.income)}
          </p>
          <div className="mt-1.5 flex items-center justify-between text-[11px] tabular-nums">
            <span className="text-[var(--lx-muted)]">今日</span>
            <span className="text-emerald-500 font-medium">+{fmtMoney(finToday.income)}</span>
          </div>
        </div>

        {/* 2. 消费扣费（总支出/消耗） */}
        <div className="admin-panel p-3.5 relative overflow-hidden">
          <div className="absolute inset-x-0 top-0 h-[2px] bg-indigo-500/80" />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[var(--lx-muted)]">累计消费扣费</span>
            <ArrowOut className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
          </div>
          <p className="mt-2 text-xl font-semibold tracking-tight tabular-nums text-[var(--lx-text)]">
            {fmtCompactMoney(finAll.consumption)}
          </p>
          <div className="mt-1.5 flex items-center justify-between text-[11px] tabular-nums">
            <span className="text-[var(--lx-muted)]">今日</span>
            <span className="text-indigo-500 font-medium">{fmtMoney(finToday.consumption)}</span>
          </div>
        </div>

        {/* 3. 退款支出 */}
        <div className="admin-panel p-3.5 relative overflow-hidden">
          <div className="absolute inset-x-0 top-0 h-[2px] bg-rose-500/80" />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[var(--lx-muted)]">累计退款支出</span>
            <RotateCcw className="w-3.5 h-3.5 text-rose-500 shrink-0" />
          </div>
          <p className="mt-2 text-xl font-semibold tracking-tight tabular-nums text-[var(--lx-text)]">
            {fmtCompactMoney(finAll.refund)}
          </p>
          <div className="mt-1.5 flex items-center justify-between text-[11px] tabular-nums">
            <span className="text-[var(--lx-muted)]">退款率</span>
            <span className={Number(refundRate) > 10 ? 'text-rose-500 font-medium' : 'text-[var(--lx-muted)]'}>{refundRate}%</span>
          </div>
        </div>

        {/* 4. 净营收 & 余额池 */}
        <div className="admin-panel p-3.5 relative overflow-hidden">
          <div className="absolute inset-x-0 top-0 h-[2px] bg-amber-500/80" />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[var(--lx-muted)]">累计净营收</span>
            <Wallet className="w-3.5 h-3.5 text-amber-500 shrink-0" />
          </div>
          <p className="mt-2 text-xl font-semibold tracking-tight tabular-nums text-[var(--lx-text)]">
            {fmtCompactMoney(finAll.netRevenue)}
          </p>
          <div className="mt-1.5 flex items-center justify-between text-[11px] tabular-nums">
            <span className="text-[var(--lx-muted)]">余额池</span>
            <span className="text-amber-500 font-medium">{fmtCompactMoney(finAll.totalBalance)}</span>
          </div>
        </div>

        {/* 5. 注册用户与活跃 */}
        <div className="admin-panel p-3.5 relative overflow-hidden">
          <div className="absolute inset-x-0 top-0 h-[2px] bg-sky-500/80" />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[var(--lx-muted)]">注册用户</span>
            <Users className="w-3.5 h-3.5 text-sky-500 shrink-0" />
          </div>
          <p className="mt-2 text-xl font-semibold tracking-tight tabular-nums text-[var(--lx-text)]">
            {Number(stats?.totalUsers || 0).toLocaleString()}
          </p>
          <div className="mt-1.5 flex items-center justify-between text-[11px] tabular-nums">
            <span className="text-[var(--lx-muted)]">今日活跃</span>
            <span className="text-sky-500 font-medium">{Number(stats?.todayActiveUsers || 0).toLocaleString()} 人</span>
          </div>
        </div>

        {/* 6. 调用量与成功率 */}
        <div className="admin-panel p-3.5 relative overflow-hidden">
          <div className="absolute inset-x-0 top-0 h-[2px] bg-violet-500/80" />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[var(--lx-muted)]">历史调用总量</span>
            <TrendingUp className="w-3.5 h-3.5 text-violet-500 shrink-0" />
          </div>
          <p className="mt-2 text-xl font-semibold tracking-tight tabular-nums text-[var(--lx-text)]">
            {Number(stats?.totalCalls || 0).toLocaleString()}
          </p>
          <div className="mt-1.5 flex items-center justify-between text-[11px] tabular-nums">
            <span className="text-[var(--lx-muted)]">今日 {stats?.todayCalls || 0}</span>
            <span className="text-emerald-500 font-medium">成功率 {ops.periodSuccessRate}%</span>
          </div>
        </div>
      </section>

      {/* Primary Visual Row: Income vs Expenditure Comparison (8 + 4 Grid) */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4" aria-label="收入与支出可视化对比">
        {/* Left 8 cols: Income vs Expenditure Composed Chart */}
        <div className="admin-panel p-4 lg:col-span-8 flex flex-col">
          <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
            <div>
              <h2 className="text-sm font-semibold text-[var(--lx-text)] flex items-center gap-2">
                近 {days} 天收入与支出对比趋势
              </h2>
              <p className="text-[11px] text-[var(--lx-muted)] mt-0.5">
                充值入账（收入） vs 消费扣费（用户消耗） vs 退款支出，叠加净营收折线
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 text-emerald-500 font-medium">
                入账 {fmtMoney(finPeriod.income)}
              </span>
              <span className="inline-flex items-center gap-1 rounded-md bg-indigo-500/10 border border-indigo-500/20 px-2 py-0.5 text-indigo-500 font-medium">
                消费 {fmtMoney(finPeriod.consumption)}
              </span>
              <span className="inline-flex items-center gap-1 rounded-md bg-rose-500/10 border border-rose-500/20 px-2 py-0.5 text-rose-500 font-medium">
                退款 {fmtMoney(finPeriod.refund)}
              </span>
              <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 text-amber-500 font-medium">
                净营收 {fmtMoney(finPeriod.netRevenue)}
              </span>
            </div>
          </div>

          <div className="h-[270px] min-h-[270px] w-full">
            <ResponsiveContainer width="100%" height={270}>
              <ComposedChart data={finTrend} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid stroke="var(--lx-border)" strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="date"
                  tickFormatter={(v) => String(v).slice(5)}
                  tick={{ fill: 'var(--lx-muted)', fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tickFormatter={(v) => `¥${v}`}
                  tick={{ fill: 'var(--lx-muted)', fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={chartTooltipStyle}
                  labelFormatter={(v) => `日期 ${v}`}
                  formatter={(value: any, name: any) => [fmtMoney(Number(value)), name]}
                  cursor={{ fill: 'var(--lx-pill)' }}
                />
                <Legend iconType="circle" iconSize={7} wrapperStyle={{ fontSize: 11, color: 'var(--lx-muted)' }} />
                <Bar dataKey="income" name="充值入账" fill={FINANCE_COLORS.income} radius={[4, 4, 0, 0]} maxBarSize={18} />
                <Bar dataKey="consumption" name="消费扣费" fill={FINANCE_COLORS.consumption} radius={[4, 4, 0, 0]} maxBarSize={18} />
                <Bar dataKey="refund" name="退款支出" fill={FINANCE_COLORS.refund} radius={[4, 4, 0, 0]} maxBarSize={18} />
                <Line
                  type="monotone"
                  dataKey="netRevenue"
                  name="净营收"
                  stroke={FINANCE_COLORS.netRevenue}
                  strokeWidth={2}
                  dot={{ r: 2.5, fill: FINANCE_COLORS.netRevenue }}
                  activeDot={{ r: 4.5 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Right 4 cols: Income vs Expenditure Structure Donut & Cashflow Summary */}
        <div className="admin-panel p-4 lg:col-span-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[var(--lx-text)]">收支结构与资金池</h2>
                <p className="text-[11px] text-[var(--lx-muted)] mt-0.5">近 {days} 天资金流向占比</p>
              </div>
              <Link to="/admin/fund-ledger" className="text-[11px] text-[var(--earth-primary)] hover:underline inline-flex items-center gap-0.5">
                明细 <ArrowUpRight className="w-3 h-3" />
              </Link>
            </div>

            {financePieData.length > 0 ? (
              <div className="h-[170px] min-h-[170px] w-full mt-2">
                <ResponsiveContainer width="100%" height={170}>
                  <PieChart>
                    <Pie
                      data={financePieData}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={46}
                      outerRadius={70}
                      paddingAngle={3}
                    >
                      {financePieData.map((entry, idx) => (
                        <Cell key={idx} fill={entry.color} stroke="none" />
                      ))}
                    </Pie>
                    <Tooltip
                      contentStyle={chartTooltipStyle}
                      formatter={(value: any, name: any) => [fmtMoney(Number(value)), name]}
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="h-[170px] flex flex-col items-center justify-center text-xs text-[var(--lx-muted)]">
                <Wallet className="w-6 h-6 mb-2 opacity-40" />
                <span>近 {days} 天暂无资金变动记录</span>
              </div>
            )}
          </div>

          <div className="space-y-2 pt-2 border-t border-[var(--lx-border)] text-xs">
            <div className="flex items-center justify-between">
              <span className="text-[var(--lx-muted)]">周期收支差额（入账 - 消费）</span>
              <span className={`font-semibold tabular-nums ${periodCashGap >= 0 ? 'text-emerald-500' : 'text-amber-500'}`}>
                {periodCashGap >= 0 ? '+' : ''}{fmtMoney(periodCashGap)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[var(--lx-muted)]">平台总沉淀余额</span>
              <span className="font-semibold tabular-nums text-[var(--lx-text)]">{fmtMoney(finAll.totalBalance)}</span>
            </div>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <Link to="/admin/fund-ledger" className="admin-btn-ghost admin-compact-btn text-center py-1 text-xs inline-flex items-center justify-center gap-1">
                <ReceiptText className="w-3 h-3" /> 资金流水
              </Link>
              <Link to="/admin/billing-reviews" className="admin-btn-ghost admin-compact-btn text-center py-1 text-xs inline-flex items-center justify-center gap-1">
                <AlertTriangle className={`w-3 h-3 ${ops.pendingReviews > 0 ? 'text-amber-500' : ''}`} />
                异常核对{ops.pendingReviews > 0 ? ` (${ops.pendingReviews})` : ''}
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Secondary Visual Row: Modality Calls + Top Models Leaderboard (7 + 5 Grid) */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4" aria-label="调用趋势与热门模型">
        {/* Left 7 cols: Modality Stacked Trend */}
        <div className="admin-panel p-4 lg:col-span-7 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h2 className="text-sm font-semibold text-[var(--lx-text)]">近 {days} 天多模态调用趋势</h2>
              <p className="text-[11px] text-[var(--lx-muted)] mt-0.5">视频、图片、语音、分析四模态每日堆叠</p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              {USAGE_TYPES.map(item => {
                const count = Number(stats?.usageTypeDistribution?.find((r: any) => r.type === item.type)?.count || 0);
                return (
                  <span key={item.type} className="inline-flex items-center gap-1 text-[var(--lx-muted)] tabular-nums">
                    <span className="w-2 h-2 rounded-full" style={{ backgroundColor: item.color }} />
                    {item.label} <strong className="text-[var(--lx-text)]">{count.toLocaleString()}</strong>
                  </span>
                );
              })}
            </div>
          </div>

          {stats?.trend7DaysByType?.length ? (
            <div className="h-[235px] min-h-[235px] w-full">
              <ResponsiveContainer width="100%" height={235}>
                <BarChart data={stats.trend7DaysByType} margin={{ top: 6, right: 6, left: -20, bottom: 0 }}>
                  <CartesianGrid stroke="var(--lx-border)" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="date" tickFormatter={(v) => String(v).slice(5)} tick={{ fill: 'var(--lx-muted)', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <YAxis allowDecimals={false} tick={{ fill: 'var(--lx-muted)', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={chartTooltipStyle} labelFormatter={(v) => `日期 ${v}`} cursor={{ fill: 'var(--lx-pill)' }} />
                  {USAGE_TYPES.map((item, idx) => (
                    <Bar
                      key={item.type}
                      dataKey={item.type}
                      name={item.label}
                      stackId="calls"
                      fill={item.color}
                      maxBarSize={26}
                      radius={idx === USAGE_TYPES.length - 1 ? [4, 4, 0, 0] : [0, 0, 0, 0]}
                    />
                  ))}
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-[235px] flex items-center justify-center text-xs text-[var(--lx-muted)]">暂无调用趋势数据</div>
          )}
        </div>

        {/* Right 5 cols: Top Models Leaderboard */}
        <div className="admin-panel p-4 lg:col-span-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 mb-3">
              <div>
                <h2 className="text-sm font-semibold text-[var(--lx-text)] flex items-center gap-1.5">
                  <Flame className="w-4 h-4 text-amber-500" />
                  热门模型 Top 6（近 {days} 天）
                </h2>
                <p className="text-[11px] text-[var(--lx-muted)] mt-0.5">按任务调用量、创收额与成功率排行</p>
              </div>
              <Link to="/admin/models" className="text-[11px] text-[var(--earth-primary)] hover:underline inline-flex items-center gap-0.5">
                管理 <ArrowUpRight className="w-3 h-3" />
              </Link>
            </div>

            {ops.topModels?.length ? (
              <div className="space-y-2.5">
                {ops.topModels.map((m: any, idx: number) => {
                  const pct = Math.max(6, Math.round((Number(m.calls || 0) / maxTopCalls) * 100));
                  return (
                    <div key={m.modelId} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className={`w-4 h-4 rounded text-[10px] font-semibold inline-flex items-center justify-center shrink-0 ${
                            idx < 3 ? 'bg-[var(--earth-primary-soft)] text-[var(--earth-primary)]' : 'bg-[var(--lx-pill)] text-[var(--lx-muted)]'
                          }`}>
                            {idx + 1}
                          </span>
                          <span className="font-mono text-[11px] text-[var(--lx-text)] truncate" title={m.modelId}>{m.modelId}</span>
                        </div>
                        <div className="flex items-center gap-2.5 shrink-0 tabular-nums text-[11px]">
                          <span className="text-[var(--lx-text)] font-medium">{m.calls} 次</span>
                          <span className="text-amber-500">{fmtMoney(m.revenue)}</span>
                          <span className={m.successRate >= 90 ? 'text-emerald-500' : 'text-rose-500'}>{m.successRate}%</span>
                        </div>
                      </div>
                      <div className="h-1.5 rounded-full bg-[var(--lx-pill)] overflow-hidden">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${pct}%`,
                            background: idx === 0 ? 'linear-gradient(90deg, #6366f1, #0ea5e9)' : 'var(--earth-primary)',
                            opacity: Math.max(0.4, 1 - idx * 0.1),
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="py-16 text-center text-xs text-[var(--lx-muted)]">
                近 {days} 天暂无模型生成记录
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Bottom Operational Row: Tier Distribution + System Health (6 + 6 Grid) */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4" aria-label="用户结构与平台健康">
        {/* User Tiers */}
        <div className="admin-panel p-4 lg:col-span-6">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-[var(--lx-text)]">用户等级分布</h2>
            <Link to="/admin/users" className="text-[11px] text-[var(--earth-primary)] hover:underline inline-flex items-center gap-0.5">
              用户管理 <ArrowUpRight className="w-3 h-3" />
            </Link>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {stats?.tierDistribution?.map((d: any, i: number) => {
              const total = stats.tierDistribution.reduce((s: number, x: any) => s + x.count, 0) || 1;
              const pct = Math.round((d.count / total) * 100);
              return (
                <div key={i} className="admin-panel-subtle p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[var(--lx-text)] font-medium">{d.tierName || '未分组'}</span>
                    <span className="text-[var(--lx-muted)] tabular-nums">{d.count} 人 · {pct}%</span>
                  </div>
                  <div className="h-1.5 bg-[var(--lx-surface)] rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{ width: `${(d.count / total) * 100}%`, backgroundColor: tierColors[i % tierColors.length] }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Platform Health Matrix */}
        <div className="admin-panel p-4 lg:col-span-6">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-[var(--lx-text)] flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-emerald-500" />
              平台运行健康
            </h2>
            <Link to="/admin/channels" className="text-[11px] text-[var(--earth-primary)] hover:underline inline-flex items-center gap-0.5">
              渠道管理 <ArrowUpRight className="w-3 h-3" />
            </Link>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <Link to="/admin/models" className="admin-panel-subtle p-3 hover:border-[var(--lx-border-strong)] transition-colors">
              <div className="text-[11px] text-[var(--lx-muted)] flex items-center gap-1"><Cpu className="w-3 h-3 text-[var(--earth-primary)]" /> 启用模型</div>
              <div className="mt-1.5 text-lg font-semibold tabular-nums text-[var(--lx-text)]">
                {ops.activeModels} <span className="text-xs font-normal text-[var(--lx-muted)]">/ {ops.totalModels}</span>
              </div>
            </Link>
            <Link to="/admin/channels" className="admin-panel-subtle p-3 hover:border-[var(--lx-border-strong)] transition-colors">
              <div className="text-[11px] text-[var(--lx-muted)] flex items-center gap-1"><Radio className="w-3 h-3 text-sky-500" /> 启用渠道</div>
              <div className="mt-1.5 text-lg font-semibold tabular-nums text-[var(--lx-text)]">
                {ops.activeChannels} <span className="text-xs font-normal text-[var(--lx-muted)]">/ {ops.totalChannels}</span>
              </div>
            </Link>
            <Link to="/admin/contents" className="admin-panel-subtle p-3 hover:border-[var(--lx-border-strong)] transition-colors">
              <div className="text-[11px] text-[var(--lx-muted)] flex items-center gap-1"><Activity className="w-3 h-3 text-emerald-500" /> 周期任务</div>
              <div className="mt-1.5 text-lg font-semibold tabular-nums text-emerald-500">
                {ops.periodTasks} <span className="text-xs font-normal text-[var(--lx-muted)]">({ops.periodSuccessRate}%)</span>
              </div>
            </Link>
            <Link to="/admin/billing-reviews" className="admin-panel-subtle p-3 hover:border-[var(--lx-border-strong)] transition-colors">
              <div className="text-[11px] text-[var(--lx-muted)] flex items-center gap-1"><AlertTriangle className={`w-3 h-3 ${ops.pendingReviews > 0 ? 'text-amber-500' : 'text-[var(--lx-muted)]'}`} /> 待核对账单</div>
              <div className={`mt-1.5 text-lg font-semibold tabular-nums ${ops.pendingReviews > 0 ? 'text-amber-500' : 'text-[var(--lx-text)]'}`}>
                {ops.pendingReviews}
              </div>
            </Link>
          </div>
        </div>
      </section>

      {/* Site Settings Drawer (keeps the visual command center clean) */}
      {showSettings && (
        <AdminDrawer title="站点基础设置" blocked={saving} onClose={() => setShowSettings(false)}>
          <div className="p-5 space-y-5">
            <p className="text-xs text-[var(--lx-muted)]">
              配置站点名称、公告、自助注册开关等全局参数（系统内部迁移/JSON 配置已自动隐藏）。
            </p>
            <div className="space-y-4">
              {visibleSettings.map(s => (
                <div key={s.key} className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--lx-text)]">
                    {s.label || s.key}
                    <span className="ml-2 text-[10px] font-mono text-[var(--lx-muted)]">{s.key}</span>
                  </label>
                  {String(settingsForm[s.key] || '').length > 60 ? (
                    <textarea
                      rows={3}
                      value={settingsForm[s.key] ?? ''}
                      onChange={e => setSettingsForm(prev => ({ ...prev, [s.key]: e.target.value }))}
                      className="admin-input w-full px-3 py-2 text-xs"
                    />
                  ) : (
                    <input
                      type="text"
                      value={settingsForm[s.key] ?? ''}
                      onChange={e => setSettingsForm(prev => ({ ...prev, [s.key]: e.target.value }))}
                      className="admin-input w-full px-3 py-2 text-xs"
                    />
                  )}
                </div>
              ))}
            </div>
            <div className="pt-3 border-t border-[var(--lx-border)] flex items-center justify-end gap-2">
              <button type="button" onClick={() => setShowSettings(false)} className="admin-btn-ghost admin-compact-btn px-3.5 py-1.5 text-xs">
                关闭
              </button>
              <button
                type="button"
                onClick={handleSaveSettings}
                disabled={saving}
                className="admin-btn-primary admin-compact-btn inline-flex items-center gap-1.5 px-4 py-1.5 text-xs"
              >
                {saved ? <Check className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
                {saving ? '保存中…' : saved ? '已保存' : '保存设置'}
              </button>
            </div>
          </div>
        </AdminDrawer>
      )}
    </div>
  );
}
