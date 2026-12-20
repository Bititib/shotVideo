import React, { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { FUND_ACCOUNTS, FUND_KINDS, type FundEntry, type FundLedgerResult, type FundTask } from '../../../../shared/fundLedger';
import { formatBeijingTime } from '../../../../shared/time';

const initial = { scope: 'wallet', accountType: '', accountId: '', userId: '', contentId: '', kind: '', search: '', from: '', to: '' };
const views = [
  { id: 'wallet', label: '钱包收支', description: '记录用户与组织的真实余额变动（充值、扣费、退款、调账）。' },
  { id: 'usage', label: 'Token 用量', description: 'API Token 的累计用量统计（非二次扣款；扣费记为增加，退款记为减少）。' },
  { id: 'quota', label: 'Token 剩余额度', description: '查看有限额 API Token 的剩余额度变动。' },
];
const money = (value: number) => value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
const inputClass = 'admin-input h-9 !min-h-[36px] px-2.5 py-1 text-xs';
const labelClass = 'flex flex-col gap-1 text-xs text-[var(--lx-muted)]';
const operationLabels: Record<string, string> = {
  api_call: 'API 消费', token_charge: 'Token 消费登记', token_refund: 'Token 退款登记',
  generate_video_prededuct: '视频生成预扣', generate_video_refund: '视频失败退款',
  generate_video_actual_refund: '实际费用退差额', generate_video_actual_supplement: '实际费用补扣',
  generate_video_supplement: '实际费用补扣', generate_video_recovery: '恢复任务扣款',
  video_batch_prededuct: '批量任务预扣', video_batch_refund: '批量任务退款',
  specification_generate_prededuct: '销售规格预扣', specification_generate_refund: '销售规格退款',
  specification_refund: '销售规格退款', reconciliation_refund: '人工核实退款',
  generate_image_prededuct: '图片生成预扣', generate_image_refund: '图片生成退款',
  generate_tts_prededuct: '语音合成预扣', generate_tts_refund: '语音合成退款',
  admin_user_balance: '管理员调整余额', recharge: '充值', refund: '退款',
};
function kindLabel(item: FundEntry) {
  if (item.account_type === 'token_usage') {
    if (item.kind === 'charge') return '用量增加（扣费 / 预扣）';
    if (item.kind === 'refund') return '用量减少（退款）';
  }
  return FUND_KINDS[item.kind] || item.kind;
}
function resolveSourceBadge(item: FundEntry): { label: string; className: string } {
  const src = item.call_source
    || (['opening', 'initial', 'usage_opening', 'usage_initial', 'quota_mode'].includes(item.kind) ? 'system'
      : item.account_type === 'token' || item.account_type === 'token_usage' || (item.operation && ['api_call', 'token_charge', 'token_refund'].includes(item.operation)) ? 'api'
        : item.actor_id != null || ['recharge', 'adjustment'].includes(item.kind) ? 'admin'
          : 'web');
  if (src === 'api') return { label: 'API', className: 'bg-blue-100 text-blue-800 border-blue-200' };
  if (src === 'web') return { label: '网页', className: 'bg-emerald-100 text-emerald-800 border-emerald-200' };
  if (src === 'admin') return { label: '后台', className: 'bg-amber-100 text-amber-800 border-amber-200' };
  return { label: '系统', className: 'bg-gray-100 text-gray-600 border-gray-200' };
}
function counter(item: FundEntry, value: number) {
  return item.account_type === 'token' && value === -1 ? '不限额' : money(value);
}
const inView = (item: FundEntry, scope: string) => scope === 'wallet'
  ? ['user', 'org'].includes(item.account_type) : item.account_type === (scope === 'usage' ? 'token_usage' : 'token');

export default function FundLedgerPage({ embedded = false }: { embedded?: boolean } = {}) {
  const [draft, setDraft] = useState(initial), [filters, setFilters] = useState(initial);
  const [page, setPage] = useState(1), [refresh, setRefresh] = useState(0);
  const [data, setData] = useState<FundLedgerResult | null>(null);
  const [busy, setBusy] = useState(true), [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setBusy(true); setError('');
    const params = new URLSearchParams({ ...filters, page: String(page), pageSize: '30' });
    api.get<FundLedgerResult>('/admin/fund-ledger?' + params, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setData(result); })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [filters, page, refresh]);

  const field = (key: keyof typeof initial, value: string) => setDraft({ ...draft, [key]: value });
  const switchView = (scope: string) => {
    const next = { ...filters, scope, accountType: '', accountId: '', search: '', kind: '' };
    setPage(1); setDraft(next); setFilters(next);
  };
  const selectTask = (id: number) => {
    const next = { ...filters, contentId: String(id) };
    setPage(1); setDraft(next); setFilters(next);
  };
  const renderTask = (task: FundTask) => <div key={task.id} className="space-y-0.5 py-0.5">
    <button type="button" className="font-semibold text-[#53684c] underline underline-offset-2 focus-visible:outline focus-visible:outline-2"
      aria-label={'筛选任务 ' + task.id} onClick={() => selectTask(task.id)}>任务 #{task.id}</button>
    {task.model && <div className="text-xs break-all opacity-80">{task.model}</div>}
    {task.upstreamIds.map(id => <div key={id} className="text-[11px] break-all select-all text-gray-500">上游：{id}</div>)}
  </div>;
  const taskCell = (item: FundEntry) => {
    const tasks = item.tasks || (item.content_id ? [{ id: item.content_id, model: null, status: null, userId: item.user_id, upstreamIds: [] }] : []);
    if (tasks.length === 1) return renderTask(tasks[0]);
    if (tasks.length > 1) return <details><summary className="cursor-pointer font-medium">{tasks.length} 个任务（批次汇总）</summary>
      <p className="text-xs text-gray-500 my-1">批次扣款，请勿按任务数重复相加。</p>{tasks.map(renderTask)}</details>;
    return <span className="text-xs text-gray-400">{item.operation?.startsWith('video_batch') ? '批次变动' : '—'}</span>;
  };
  const visible = (data?.items || []).filter(item => inView(item, filters.scope));
  const accountOptions = Object.entries(FUND_ACCOUNTS).filter(([key]) => inView({ account_type: key } as FundEntry, filters.scope));
  const view = views.find(v => v.id === filters.scope)!;

  return <div className={embedded ? 'space-y-5' : 'p-6 md:p-8 max-w-7xl mx-auto space-y-5'}>
    {/* Header */}
    <div className="flex flex-wrap gap-3 items-center justify-between">
      <div>
        {embedded ? (
          <h2 className="text-sm font-semibold text-[var(--lx-text)]">资金流水明细</h2>
        ) : (
          <h1 className="text-[22px] font-semibold tracking-tight text-[var(--lx-text)]">资金流水</h1>
        )}
        <p className="text-xs text-[var(--lx-muted)] mt-0.5">平台余额自动记账明细（充值、扣费、退款、调账），用于查账与对账。</p>
      </div>
      <div className="flex items-center gap-2.5">
        <span className="text-xs text-[var(--lx-muted)] tabular-nums">共 {data?.total ?? 0} 条</span>
        <button className="admin-btn-ghost h-8 px-3 text-xs" disabled={busy} onClick={() => setRefresh(v => v + 1)}>刷新</button>
      </div>
    </div>

    {/* View tabs + compact help */}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div role="tablist" aria-label="流水口径" className="inline-flex flex-wrap gap-1 p-1 rounded-xl bg-[var(--lx-pill)] border border-[var(--lx-border)]">
        {views.map(v => <button key={v.id} type="button" role="tab" id={'ledger-tab-' + v.id} aria-controls="ledger-panel"
          tabIndex={filters.scope === v.id ? 0 : -1}
          onKeyDown={event => {
            const index = views.findIndex(item => item.id === v.id);
            const next = event.key === 'ArrowRight' ? (index + 1) % views.length
              : event.key === 'ArrowLeft' ? (index + views.length - 1) % views.length
              : event.key === 'Home' ? 0 : event.key === 'End' ? views.length - 1 : -1;
            if (next < 0) return;
            event.preventDefault(); switchView(views[next].id);
            document.getElementById('ledger-tab-' + views[next].id)?.focus();
          }}
          aria-selected={filters.scope === v.id} onClick={() => switchView(v.id)}
          className={'h-8 rounded-lg px-3 text-xs font-medium transition-colors '
            + (filters.scope === v.id ? 'bg-[var(--lx-surface)] text-[var(--lx-text)] border border-[var(--lx-border)] shadow-sm' : 'text-[var(--lx-muted)] hover:text-[var(--lx-text)]')}>{v.label}</button>)}
      </div>

      <details id="ledger-help" className="text-xs text-[var(--lx-muted)]">
        <summary className="cursor-pointer select-none hover:text-[var(--lx-text)]">口径与对账说明</summary>
        <div className="mt-2 p-3 admin-panel-subtle space-y-1 max-w-xl">
          <p className="font-medium text-[var(--lx-text)]">{view.description}</p>
          <p>点击任务编号可筛选该任务的全部扣款与退款记录。</p>
          {data?.startedAt && <p>余额流水自 {formatBeijingTime(data.startedAt)}（北京时间）起记录。</p>}
          {data?.usageStartedAt && <p>Token 用量流水自 {formatBeijingTime(data.usageStartedAt)}（北京时间）起记录。</p>}
        </div>
      </details>
    </div>

    {/* Compact Filters */}
    <form className="admin-panel p-4 space-y-3" aria-describedby="ledger-help"
      onSubmit={e => { e.preventDefault(); setPage(1); setFilters({ ...draft }); }}>
      <div className="flex flex-wrap gap-3 items-end">
        <label className={labelClass}>用户 ID<input aria-label="用户 ID" type="number" min="1" step="1" placeholder="如 1" className={inputClass + ' w-28'} value={draft.userId} onChange={e => field('userId', e.target.value)} /></label>
        <label className={labelClass}>变动类型<select aria-label="变动类型" className={inputClass + ' min-w-[140px]'} value={draft.kind} onChange={e => field('kind', e.target.value)}>
          <option value="">全部类型</option>{Object.entries(FUND_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select></label>
        <label className={labelClass}>开始日期<input aria-label="开始日期" type="date" className={inputClass + ' w-36'} value={draft.from} onChange={e => field('from', e.target.value)} /></label>
        <label className={labelClass}>结束日期<input aria-label="结束日期" type="date" className={inputClass + ' w-36'} value={draft.to} onChange={e => field('to', e.target.value)} /></label>
        <div className="flex items-center gap-2 ml-auto">
          <button className="admin-btn-primary h-9 px-4 text-xs" type="submit">查询</button>
          <button className="admin-btn-ghost h-9 px-3.5 text-xs" type="button" onClick={() => { const next = { ...initial, scope: filters.scope }; setDraft(next); setFilters(next); setPage(1); }}>清空</button>
        </div>
      </div>

      <details className="text-xs text-[var(--lx-muted)]">
        <summary className="cursor-pointer select-none hover:text-[var(--lx-text)]">高级筛选（任务 ID / 账户类型 / 账户名称）</summary>
        <div className="flex flex-wrap gap-3 items-end pt-3">
          <label className={labelClass}>本地任务 ID<input aria-label="本地任务 ID" type="number" min="1" step="1" className={inputClass + ' w-28'} value={draft.contentId} onChange={e => field('contentId', e.target.value)} /></label>
          <label className={labelClass}>账户类型<select aria-label="账户类型" className={inputClass + ' min-w-[150px]'} value={draft.accountType} onChange={e => field('accountType', e.target.value)}>
            <option value="">当前口径全部账户</option>{accountOptions.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select></label>
          <label className={labelClass}>账户 ID<input aria-label="账户 ID" type="number" min="1" step="1" className={inputClass + ' w-28'} value={draft.accountId} onChange={e => field('accountId', e.target.value)} /></label>
          <label className={labelClass}>账户名称<input aria-label="账户名称" className={inputClass + ' w-40'} value={draft.search} onChange={e => field('search', e.target.value)} maxLength={100} /></label>
        </div>
      </details>
    </form>

    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}

    {/* Table */}
    <div id="ledger-panel" role="tabpanel" aria-labelledby={'ledger-tab-' + filters.scope} className="admin-panel overflow-hidden" aria-busy={busy}>
      <div className="overflow-x-auto">
      <table className="w-full text-xs text-left min-w-[920px]">
        <thead className="admin-table-head">
          <tr>
            <th scope="col" className="px-4 py-2.5">时间 / 流水号</th>
            <th scope="col" className="px-4 py-2.5">关联任务</th>
            <th scope="col" className="px-4 py-2.5">用户 / 账户</th>
            <th scope="col" className="px-4 py-2.5">类型 / 来源</th>
            <th scope="col" className="px-4 py-2.5 text-right">{filters.scope === 'usage' ? '用量变动' : '收支变动'}</th>
            <th scope="col" className="px-4 py-2.5 text-right">{filters.scope === 'usage' ? '变动前 → 后' : '余额：前 → 后'}</th>
          </tr>
        </thead>
        <tbody>{!busy && !error && visible.map(item => <tr key={item.id} className="admin-table-row align-top">
          <td className="px-4 py-2.5 whitespace-nowrap text-[var(--lx-text)] tabular-nums">{formatBeijingTime(item.created_at)}<div className="text-[11px] text-[var(--lx-muted)]">#{item.id}</div></td>
          <td className="px-4 py-2.5 max-w-[240px]">{taskCell(item)}</td>
          <td className="px-4 py-2.5">
            <div className="font-medium text-[var(--lx-text)]">{item.user_id != null ? (item.user_name || '用户') + ' #' + item.user_id : '组织账户'}</div>
            <div className="text-[11px] text-[var(--lx-muted)] mt-0.5">{FUND_ACCOUNTS[item.account_type]} #{item.account_id}</div>
            {item.account_type !== 'user' && item.account_name && <div className="text-[11px] text-[var(--lx-muted)]">{item.account_name}</div>}
          </td>
          <td className="px-4 py-2.5">
            <div className="flex items-center gap-1.5 flex-wrap">
              {(() => {
                const badge = resolveSourceBadge(item);
                return <span className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold border leading-none ${badge.className}`}>{badge.label}</span>;
              })()}
              <span className="font-medium text-[var(--lx-text)]">{kindLabel(item)}</span>
            </div>
            <div className="text-[11px] text-[var(--lx-muted)] mt-0.5" title={item.operation || ''}>{item.operation ? operationLabels[item.operation] || item.operation : '—'}</div>
            {item.actor_id && <div className="text-[11px] text-[var(--lx-muted)]">{item.actor_name || '管理员'} #{item.actor_id}</div>}
          </td>
          <td className={`px-4 py-2.5 text-right font-semibold whitespace-nowrap tabular-nums ${item.delta === null ? 'text-[var(--lx-muted)]' : item.delta > 0 ? 'text-emerald-500' : item.delta < 0 ? 'text-rose-500' : 'text-[var(--lx-muted)]'}`}>
            {item.delta === null ? '额度模式变更' : (item.delta > 0 ? '+' : '') + money(item.delta)}
          </td>
          <td className="px-4 py-2.5 text-right whitespace-nowrap tabular-nums text-[var(--lx-muted)]">{counter(item, item.balance_before)} → {counter(item, item.balance_after)}</td>
        </tr>)}</tbody>
      </table>
      </div>
      {busy ? <p role="status" className="p-8 text-center text-xs text-[var(--lx-muted)]">正在读取流水…</p> : !error && !visible.length ? <p className="p-8 text-center text-xs text-[var(--lx-muted)]">暂无符合条件的流水记录</p> : null}
      <div className="flex flex-wrap gap-3 items-center justify-between px-4 py-2.5 border-t border-[var(--lx-border)] text-xs text-[var(--lx-muted)]">
        <span className="tabular-nums">共 {data?.total ?? 0} 条</span>
        <div className="flex items-center gap-2">
          <button type="button" className="admin-btn-ghost admin-compact-btn px-2.5 py-1 text-xs" disabled={busy || page === 1} onClick={() => setPage(p => p - 1)}>上一页</button>
          <span className="tabular-nums">第 {page} 页</span>
          <button type="button" className="admin-btn-ghost admin-compact-btn px-2.5 py-1 text-xs" disabled={busy || page * 30 >= (data?.total ?? 0)} onClick={() => setPage(p => p + 1)}>下一页</button>
        </div>
      </div>
    </div>
  </div>;
}
