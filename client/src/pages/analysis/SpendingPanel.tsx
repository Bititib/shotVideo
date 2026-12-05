import React, { useEffect, useState } from 'react';
import { formatBeijingTime } from '../../../../shared/time';
import {
  ArrowDownCircle,
  ArrowUpCircle,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  TrendingDown,
  TrendingUp,
  Wallet,
  RefreshCw,
  Video,
  Image,
  Mic2,
  ScanText,
  PenTool,
  Clapperboard,
  HelpCircle,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  spendingApi,
  SpendingSummary,
  DailyTrend,
  TypeBreakdown,
  RecentSpending,
  BalanceHistoryItem,
} from '../../api/spending';

const TYPE_CONFIG: Record<string, { label: string; color: string; icon: React.ComponentType<any> }> = {
  video: { label: '视频生成', color: '#a95b38', icon: Video },
  image: { label: '图片生成', color: '#c18a45', icon: Image },
  audio: { label: '语音合成', color: '#65724a', icon: Mic2 },
  analysis: { label: '分析工具', color: '#7f6a99', icon: ScanText },
  copywriting: { label: '电商文案', color: '#5a7f99', icon: PenTool },
  comic_drama: { label: '漫剧工坊', color: '#99665a', icon: Clapperboard },
  tts: { label: '语音合成', color: '#65724a', icon: Mic2 },
  other: { label: '其他消费', color: '#888888', icon: HelpCircle },
};

function getTypeInfo(type: string) {
  return TYPE_CONFIG[type] || { label: type, color: '#888', icon: HelpCircle };
}

const tooltipStyle: React.CSSProperties = {
  backgroundColor: 'var(--earth-surface-raised)',
  border: '1px solid var(--earth-line-strong)',
  borderRadius: 12,
  color: 'var(--earth-ink)',
  fontSize: 11,
  padding: '8px 12px',
};

type TimeRange = 7 | 30;

export default function SpendingPanel() {
  const [summary, setSummary] = useState<SpendingSummary | null>(null);
  const [trend, setTrend] = useState<DailyTrend[]>([]);
  const [typeBreakdown, setTypeBreakdown] = useState<TypeBreakdown[]>([]);
  const [recent, setRecent] = useState<RecentSpending[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [range, setRange] = useState<TimeRange>(30);

  // Balance history state
  const [balanceHistory, setBalanceHistory] = useState<BalanceHistoryItem[]>([]);
  const [balancePage, setBalancePage] = useState(1);
  const [balanceTotal, setBalanceTotal] = useState(0);
  const [balanceLoading, setBalanceLoading] = useState(false);
  const balancePageSize = 15;

  const loadData = async (days: TimeRange) => {
    setLoading(true);
    setError('');
    try {
      const [s, t, tb, r] = await Promise.all([
        spendingApi.getSummary(),
        spendingApi.getDailyTrend(days),
        spendingApi.getByType(days),
        spendingApi.getRecent(10),
      ]);
      setSummary(s);
      setTrend(t);
      setTypeBreakdown(tb);
      setRecent(r);
    } catch (err: any) {
      setError(err.message || '加载消费数据失败');
    } finally {
      setLoading(false);
    }
  };

  const loadBalanceHistory = async (page: number) => {
    setBalanceLoading(true);
    try {
      const result = await spendingApi.getBalanceHistory(page, balancePageSize);
      setBalanceHistory(result.items);
      setBalanceTotal(result.total);
      setBalancePage(result.page);
    } catch {
      // silent — the section will show empty state
    } finally {
      setBalanceLoading(false);
    }
  };

  useEffect(() => { loadData(range); }, [range]);
  useEffect(() => { loadBalanceHistory(1); }, []);

  if (loading && !summary) {
    return (
      <div className="spending-loading">
        <RefreshCw className="w-5 h-5 animate-spin" />
        <span>正在加载消费数据…</span>
      </div>
    );
  }

  if (error && !summary) {
    return <div className="spending-error">{error}</div>;
  }

  const typeTotal = typeBreakdown.reduce((s, r) => s + r.total, 0) || 1;
  const balanceTotalPages = Math.ceil(balanceTotal / balancePageSize);

  return (
    <div className="spending-panel">
      {/* Summary Cards */}
      <div className="spending-summary-grid">
        <div className="spending-summary-card">
          <div className="spending-summary-icon"><Wallet className="w-4 h-4" /></div>
          <div>
            <span>累计消费</span>
            <strong>¥{(summary?.totalSpent ?? 0).toFixed(2)}</strong>
          </div>
        </div>
        <div className="spending-summary-card">
          <div className="spending-summary-icon is-amber"><TrendingDown className="w-4 h-4" /></div>
          <div>
            <span>今日消费</span>
            <strong>¥{(summary?.todaySpent ?? 0).toFixed(2)}</strong>
          </div>
        </div>
        <div className="spending-summary-card">
          <div className="spending-summary-icon is-moss"><TrendingUp className="w-4 h-4" /></div>
          <div>
            <span>近7天消费</span>
            <strong>¥{(summary?.last7DaysSpent ?? 0).toFixed(2)}</strong>
          </div>
        </div>
        <div className="spending-summary-card">
          <div className="spending-summary-icon is-clay"><BarChart3 className="w-4 h-4" /></div>
          <div>
            <span>近30天消费</span>
            <strong>¥{(summary?.last30DaysSpent ?? 0).toFixed(2)}</strong>
          </div>
        </div>
      </div>

      {/* Time Range Selector */}
      <div className="spending-range-bar">
        <h3>消费趋势</h3>
        <div className="spending-range-buttons">
          <button className={range === 7 ? 'is-active' : ''} onClick={() => setRange(7)}>近7天</button>
          <button className={range === 30 ? 'is-active' : ''} onClick={() => setRange(30)}>近30天</button>
        </div>
      </div>

      {/* Charts Row */}
      <div className="spending-charts-row">
        {/* Daily Trend Bar Chart */}
        <div className="spending-chart-card spending-chart-wide">
          <h4>每日消费金额</h4>
          {trend.length > 0 ? (
            <div className="spending-chart-container">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={trend} margin={{ top: 8, right: 4, left: -16, bottom: 0 }}>
                  <CartesianGrid stroke="var(--earth-line)" vertical={false} />
                  <XAxis
                    dataKey="date"
                    tickFormatter={v => String(v).slice(5)}
                    tick={{ fill: 'var(--earth-muted)', fontSize: 9 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    allowDecimals={true}
                    tickFormatter={v => `¥${v}`}
                    tick={{ fill: 'var(--earth-muted)', fontSize: 9 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    labelFormatter={v => `日期 ${v}`}
                    formatter={(value: any) => [`¥${Number(value).toFixed(2)}`, '消费']}
                  />
                  <Bar dataKey="total" name="消费金额" fill="var(--earth-primary)" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="spending-no-data">暂无消费数据</p>
          )}
        </div>

        {/* Type Distribution Pie Chart */}
        <div className="spending-chart-card">
          <h4>消费类型分布</h4>
          {typeBreakdown.length > 0 ? (
            <>
              <div className="spending-chart-container spending-pie-container">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={typeBreakdown}
                      dataKey="total"
                      nameKey="type"
                      innerRadius={50}
                      outerRadius={76}
                      paddingAngle={3}
                    >
                      {typeBreakdown.map(entry => (
                        <Cell key={entry.type} fill={getTypeInfo(entry.type).color} stroke="transparent" />
                      ))}
                    </Pie>
                    <Tooltip
                      contentStyle={tooltipStyle}
                      formatter={(value: any, _name: any, context: any) => [
                        `¥${Number(value).toFixed(2)}`,
                        getTypeInfo(context?.payload?.type).label,
                      ]}
                    />
                  </PieChart>
                </ResponsiveContainer>
                <div className="spending-pie-center">
                  <strong>¥{typeTotal.toFixed(2)}</strong>
                  <span>近{range}天</span>
                </div>
              </div>
              <div className="spending-type-legend">
                {typeBreakdown.map(entry => {
                  const info = getTypeInfo(entry.type);
                  const pct = (entry.total / typeTotal * 100).toFixed(1);
                  return (
                    <div key={entry.type} className="spending-type-row">
                      <span className="spending-type-dot" style={{ backgroundColor: info.color }} />
                      <span className="spending-type-label">{info.label}</span>
                      <span className="spending-type-value">¥{entry.total.toFixed(2)}</span>
                      <span className="spending-type-pct">{pct}%</span>
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <p className="spending-no-data">暂无消费数据</p>
          )}
        </div>
      </div>

      {/* Balance History — 余额变动流水 */}
      <div className="spending-recent-card">
        <div className="spending-range-bar" style={{ marginBottom: 10 }}>
          <h4 style={{ margin: 0 }}>余额变动记录</h4>
          {balanceTotal > 0 && (
            <span className="spending-history-count">共 {balanceTotal} 条</span>
          )}
        </div>

        {balanceLoading && balanceHistory.length === 0 ? (
          <div className="spending-loading"><RefreshCw className="w-4 h-4 animate-spin" /><span>加载中…</span></div>
        ) : balanceHistory.length > 0 ? (
          <>
            <div className="spending-history-list">
              {balanceHistory.map(item => {
                const isPositive = item.delta != null && item.delta > 0;
                const isNegative = item.delta != null && item.delta < 0;
                const typeInfo = item.contentType ? getTypeInfo(item.contentType) : null;
                return (
                  <div key={item.id} className="spending-history-item">
                    <div className={`spending-history-icon ${isPositive ? 'is-credit' : 'is-debit'}`}>
                      {isPositive ? <ArrowDownCircle className="w-3.5 h-3.5" /> : <ArrowUpCircle className="w-3.5 h-3.5" />}
                    </div>
                    <div className="spending-history-info">
                      <div className="spending-history-top">
                        <strong>{item.kindLabel}</strong>
                        {item.operation && <span className="spending-history-op">{item.operation}</span>}
                      </div>
                      <div className="spending-history-meta">
                        {typeInfo && <span className="spending-history-tag" style={{ color: typeInfo.color }}>{typeInfo.label}</span>}
                        {item.contentTitle && <span className="spending-history-title">{item.contentTitle}</span>}
                        <span>{formatBeijingTime(item.createdAt, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
                      </div>
                    </div>
                    <div className="spending-history-amount">
                      <strong className={isPositive ? 'is-credit' : isNegative ? 'is-debit' : ''}>
                        {item.delta != null ? (isPositive ? '+' : '') + '¥' + item.delta.toFixed(2) : '—'}
                      </strong>
                      <span>余额 ¥{item.balanceAfter.toFixed(2)}</span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Pagination */}
            {balanceTotalPages > 1 && (
              <div className="spending-pagination">
                <button
                  disabled={balancePage <= 1 || balanceLoading}
                  onClick={() => { loadBalanceHistory(balancePage - 1); }}
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span>{balancePage} / {balanceTotalPages}</span>
                <button
                  disabled={balancePage >= balanceTotalPages || balanceLoading}
                  onClick={() => { loadBalanceHistory(balancePage + 1); }}
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </>
        ) : (
          <p className="spending-no-data">暂无余额变动记录</p>
        )}
      </div>

      {/* Recent Content Records */}
      <div className="spending-recent-card">
        <h4>近期生成记录</h4>
        {recent.length > 0 ? (
          <div className="spending-recent-list">
            {recent.map(item => {
              const info = getTypeInfo(item.type);
              const Icon = info.icon;
              return (
                <div key={item.id} className="spending-recent-item">
                  <div className="spending-recent-icon" style={{ color: info.color }}>
                    <Icon className="w-3.5 h-3.5" />
                  </div>
                  <div className="spending-recent-info">
                    <strong>{item.title || info.label}</strong>
                    <span>{formatBeijingTime(item.createdAt, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
                  </div>
                  <div className="spending-recent-cost">
                    <strong>-¥{item.cost.toFixed(2)}</strong>
                    <span className={`spending-status-dot ${item.status === 'completed' ? 'is-ok' : item.status === 'failed' ? 'is-fail' : ''}`}>
                      {item.status === 'completed' ? '已完成' : item.status === 'failed' ? '失败' : '处理中'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="spending-no-data">暂无生成记录</p>
        )}
      </div>
    </div>
  );
}
