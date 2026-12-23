import React, { useEffect, useState } from 'react';
import { formatBeijingTime } from '../../../../shared/time';
import {
  ArrowDownLeft,
  ArrowUpRight,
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
  ReceiptText,
  History,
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

const OPERATION_LABELS: Record<string, string> = {
  api_call: 'API 调用',
  specification_generate_prededuct: '模型生成',
  video_batch_prededuct: '批量视频',
  website_chat: 'AI 对话',
  api_chat: 'API 对话',
  chat_completion: 'AI 对话',
  video_generation: '视频生成',
  video_generate: '视频生成',
  video_batch: '批量视频',
  image_generation: '图片生成',
  image_gen: '图片生成',
  tts: '语音合成',
  analysis: '智能分析',
  copywriting: '电商文案',
  comic_drama: '漫剧制作',
  admin_recharge: '管理员充值',
  recharge: '账户充值',
  admin_adjust: '余额调整',
  refund: '任务退款',
  video_refund: '视频退款',
  image_refund: '图片退款',
};

function getTypeInfo(type: string) {
  return TYPE_CONFIG[type] || { label: type, color: '#888', icon: HelpCircle };
}

function formatOperationLabel(op?: string | null): string {
  if (!op) return '';
  const key = op.trim().toLowerCase();
  if (OPERATION_LABELS[key]) return OPERATION_LABELS[key];
  if (key.includes('refund')) return '失败退款';
  if (key.includes('recharge') || key.includes('topup')) return '账户充值';
  if (key.includes('chat')) return 'AI 对话';
  if (key.includes('video')) return '视频生成';
  if (key.includes('image')) return '图片生成';
  if (key.includes('tts') || key.includes('audio')) return '语音合成';
  return op;
}

function formatAmount(value: number, signed = false): string {
  const abs = Math.abs(value);
  const formatted = abs > 0 && abs < 0.01
    ? abs.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')
    : abs.toFixed(2);
  if (!signed) return `¥${formatted}`;
  if (value > 0) return `+¥${formatted}`;
  if (value < 0) return `-¥${formatted}`;
  return `¥0.00`;
}

const tooltipStyle: React.CSSProperties = {
  backgroundColor: 'var(--earth-surface-raised)',
  border: '1px solid var(--earth-line-strong)',
  borderRadius: 10,
  color: 'var(--earth-ink)',
  fontSize: 12,
  padding: '8px 12px',
  boxShadow: '0 8px 24px rgba(0,0,0,0.08)',
};

type TimeRange = 7 | 30;
type SubTab = 'ledger' | 'recent' | 'charts';

export default function SpendingPanel() {
  const [summary, setSummary] = useState<SpendingSummary | null>(null);
  const [trend, setTrend] = useState<DailyTrend[]>([]);
  const [typeBreakdown, setTypeBreakdown] = useState<TypeBreakdown[]>([]);
  const [recent, setRecent] = useState<RecentSpending[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [range, setRange] = useState<TimeRange>(30);
  const [subTab, setSubTab] = useState<SubTab>('ledger');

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
        spendingApi.getRecent(20),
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
      // silent — empty state shown
    } finally {
      setBalanceLoading(false);
    }
  };

  useEffect(() => { void loadData(range); }, [range]);
  useEffect(() => { void loadBalanceHistory(1); }, []);

  if (loading && !summary) {
    return (
      <div className="spending-card">
        <div className="spending-loading">
          <RefreshCw className="w-4 h-4 animate-spin" />
          <span>正在加载消费账单…</span>
        </div>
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
      {/* KPI Summary Cards */}
      <div className="spending-summary-grid">
        <div className="spending-summary-card">
          <div className="spending-summary-icon"><Wallet className="w-4 h-4" /></div>
          <div className="min-w-0">
            <span>累计消费</span>
            <strong>{formatAmount(summary?.totalSpent ?? 0)}</strong>
          </div>
        </div>
        <div className="spending-summary-card">
          <div className="spending-summary-icon is-amber"><TrendingDown className="w-4 h-4" /></div>
          <div className="min-w-0">
            <span>今日消费</span>
            <strong>{formatAmount(summary?.todaySpent ?? 0)}</strong>
          </div>
        </div>
        <div className="spending-summary-card">
          <div className="spending-summary-icon is-moss"><TrendingUp className="w-4 h-4" /></div>
          <div className="min-w-0">
            <span>近 7 天</span>
            <strong>{formatAmount(summary?.last7DaysSpent ?? 0)}</strong>
          </div>
        </div>
        <div className="spending-summary-card">
          <div className="spending-summary-icon is-clay"><BarChart3 className="w-4 h-4" /></div>
          <div className="min-w-0">
            <span>近 30 天</span>
            <strong>{formatAmount(summary?.last30DaysSpent ?? 0)}</strong>
          </div>
        </div>
      </div>

      {/* Main Billing Ledger Card */}
      <section className="spending-card">
        <div className="spending-card-header">
          <div className="spending-subtabs" role="tablist" aria-label="账单视图">
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'ledger'}
              className={subTab === 'ledger' ? 'is-active' : ''}
              onClick={() => setSubTab('ledger')}
            >
              <ReceiptText className="w-3.5 h-3.5" />
              余额变动明细
              {balanceTotal > 0 && <span className="spending-subtab-badge">{balanceTotal}</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'recent'}
              className={subTab === 'recent' ? 'is-active' : ''}
              onClick={() => setSubTab('recent')}
            >
              <History className="w-3.5 h-3.5" />
              近期生成记录
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'charts'}
              className={subTab === 'charts' ? 'is-active' : ''}
              onClick={() => setSubTab('charts')}
            >
              <BarChart3 className="w-3.5 h-3.5" />
              消费趋势
            </button>
          </div>

          <div className="spending-header-actions">
            {subTab === 'charts' && (
              <div className="spending-range-buttons">
                <button type="button" className={range === 7 ? 'is-active' : ''} onClick={() => setRange(7)}>近 7 天</button>
                <button type="button" className={range === 30 ? 'is-active' : ''} onClick={() => setRange(30)}>近 30 天</button>
              </div>
            )}
            <button
              type="button"
              className="spending-refresh-btn"
              disabled={loading || balanceLoading}
              onClick={() => {
                void loadData(range);
                void loadBalanceHistory(balancePage);
              }}
              title="刷新账单"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading || balanceLoading ? 'animate-spin' : ''}`} />
              <span>刷新</span>
            </button>
          </div>
        </div>

        {/* View 1: Balance History Table */}
        {subTab === 'ledger' && (
          <>
            {balanceLoading && balanceHistory.length === 0 ? (
              <div className="spending-loading"><RefreshCw className="w-4 h-4 animate-spin" /><span>加载流水中…</span></div>
            ) : balanceHistory.length > 0 ? (
              <>
                <p className="spending-ledger-note">预扣会暂时减少可用余额。结算后原记录更新为扣费，不会再次扣款。退款单独列出。</p>
                <div className="spending-table-wrap ph-ledger">
                  <table className="spending-table">
                    <thead>
                      <tr>
                        <th>时间（北京时间）</th>
                        <th>变动类型</th>
                        <th>业务说明 / 模型</th>
                        <th className="is-right">金额变动</th>
                        <th className="is-right">变动后余额</th>
                      </tr>
                    </thead>
                    <tbody>
                      {balanceHistory.map(item => {
                        const isPositive = item.delta != null && item.delta > 0;
                        const isNegative = item.delta != null && item.delta < 0;
                        const typeInfo = item.contentType ? getTypeInfo(item.contentType) : null;
                        const opLabel = item.operation === 'specification_generate_prededuct' && typeInfo ? typeInfo.label : formatOperationLabel(item.operation);
                        const pending = item.kindLabel !== '预扣已退' && (item.kindLabel.includes('预扣') || item.kindLabel === '待核实');
                        const primaryDesc = item.contentTitle || typeInfo?.label || opLabel || item.kindLabel;
                        return (
                          <tr key={item.id}>
                            <td className="spending-cell-time">
                              {formatBeijingTime(item.createdAt, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                            </td>
                            <td>
                              <span className={`spending-kind-pill ${pending ? 'is-pending' : isPositive ? 'is-credit' : isNegative ? 'is-debit' : ''}`}>
                                {isPositive ? <ArrowDownLeft className="w-3 h-3" /> : <ArrowUpRight className="w-3 h-3" />}
                                {item.kindLabel}
                              </span>
                            </td>
                            <td className="spending-cell-desc">
                              <div className="spending-desc-main" title={primaryDesc}>{primaryDesc}</div>
                              {(item.contentModel || (opLabel && opLabel !== primaryDesc)) && (
                                <div className="spending-desc-sub">
                                  {opLabel && opLabel !== primaryDesc && <span>{opLabel}</span>}
                                  {item.contentModel && <code>{item.contentModel}</code>}
                                </div>
                              )}
                            </td>
                            <td className={`spending-cell-amount is-right ${isPositive ? 'is-credit' : isNegative ? 'is-debit' : ''}`}>
                              {item.delta != null ? formatAmount(item.delta, true) : '—'}
                            </td>
                            <td className="spending-cell-balance is-right">
                              {formatAmount(item.balanceAfter)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {balanceTotalPages > 1 && (
                  <div className="spending-pagination">
                    <span className="spending-page-summary">
                      第 {balancePage} / {balanceTotalPages} 页 · 共 {balanceTotal} 条
                    </span>
                    <div className="spending-page-controls">
                      <button
                        type="button"
                        disabled={balancePage <= 1 || balanceLoading}
                        onClick={() => void loadBalanceHistory(balancePage - 1)}
                      >
                        <ChevronLeft className="w-4 h-4" /> 上一页
                      </button>
                      <button
                        type="button"
                        disabled={balancePage >= balanceTotalPages || balanceLoading}
                        onClick={() => void loadBalanceHistory(balancePage + 1)}
                      >
                        下一页 <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <p className="spending-no-data">暂无余额变动记录</p>
            )}
          </>
        )}

        {/* View 2: Recent Content Generation Table */}
        {subTab === 'recent' && (
          recent.length > 0 ? (
            <div className="spending-table-wrap">
              <table className="spending-table">
                <thead>
                  <tr>
                    <th>时间（北京时间）</th>
                    <th>类型</th>
                    <th>生成内容 / 模型</th>
                    <th>状态</th>
                    <th className="is-right">费用</th>
                  </tr>
                </thead>
                <tbody>
                  {recent.map(item => {
                    const info = getTypeInfo(item.type);
                    const Icon = info.icon;
                    return (
                      <tr key={item.id}>
                        <td className="spending-cell-time">
                          {formatBeijingTime(item.createdAt, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                        </td>
                        <td>
                          <span className="spending-type-chip" style={{ color: info.color }}>
                            <Icon className="w-3.5 h-3.5" />
                            {info.label}
                          </span>
                        </td>
                        <td className="spending-cell-desc">
                          <div className="spending-desc-main" title={item.title || info.label}>{item.title || info.label}</div>
                          {item.modelId && <div className="spending-desc-sub"><code>{item.modelId}</code></div>}
                        </td>
                        <td>
                          <span className={`spending-status-pill ${item.status === 'completed' ? 'is-ok' : item.status === 'failed' ? 'is-fail' : ''}`}>
                            {item.status === 'completed' ? '已完成' : item.status === 'failed' ? '失败' : '处理中'}
                          </span>
                        </td>
                        <td className="spending-cell-amount is-right is-debit">
                          {item.cost > 0 ? formatAmount(-item.cost, true) : '¥0.00'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="spending-no-data">暂无生成记录</p>
          )
        )}

        {/* View 3: Charts */}
        {subTab === 'charts' && (
          <div className="spending-charts-row">
            <div className="spending-chart-card spending-chart-wide">
              <h4>每日消费金额</h4>
              {trend.length > 0 ? (
                <div className="spending-chart-container">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={trend} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                      <CartesianGrid stroke="var(--earth-line)" vertical={false} />
                      <XAxis
                        dataKey="date"
                        tickFormatter={v => String(v).slice(5)}
                        tick={{ fill: 'var(--earth-muted)', fontSize: 11 }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <YAxis
                        allowDecimals={true}
                        tickFormatter={v => `¥${v}`}
                        tick={{ fill: 'var(--earth-muted)', fontSize: 11 }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        contentStyle={tooltipStyle}
                        labelFormatter={v => `日期 ${v}`}
                        formatter={(value: any) => [formatAmount(Number(value)), '消费']}
                      />
                      <Bar dataKey="total" name="消费金额" fill="var(--earth-primary)" radius={[5, 5, 0, 0]} maxBarSize={28} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <p className="spending-no-data">暂无消费数据</p>
              )}
            </div>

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
                          innerRadius={54}
                          outerRadius={80}
                          paddingAngle={3}
                        >
                          {typeBreakdown.map(entry => (
                            <Cell key={entry.type} fill={getTypeInfo(entry.type).color} stroke="transparent" />
                          ))}
                        </Pie>
                        <Tooltip
                          contentStyle={tooltipStyle}
                          formatter={(value: any, _name: any, context: any) => [
                            formatAmount(Number(value)),
                            getTypeInfo(context?.payload?.type).label,
                          ]}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                    <div className="spending-pie-center">
                      <strong>{formatAmount(typeTotal)}</strong>
                      <span>近 {range} 天</span>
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
                          <span className="spending-type-value">{formatAmount(entry.total)}</span>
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
        )}
      </section>
    </div>
  );
}
