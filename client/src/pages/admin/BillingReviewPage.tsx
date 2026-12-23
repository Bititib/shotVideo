import React, { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { formatBeijingTime } from '../../../../shared/time';

type Entry = {
  id: string;
  amount: number;
  actual: number | null;
  state: string;
  created_at: string;
  note?: string;
  admin_id?: number;
  refunded?: number;
  context: { userId?: number; tokenId?: number; model?: string; operation?: string; contentId?: number };
};

const labels: Record<string, string> = { reserved: '处理中', review: '待核对', settled: '已结算', refunded: '已退款' };
const stateTone: Record<string, string> = {
  review: 'bg-amber-500/15 text-amber-500 border-amber-500/25',
  settled: 'bg-emerald-500/15 text-emerald-500 border-emerald-500/25',
  refunded: 'bg-[var(--lx-pill)] text-[var(--lx-muted)] border-[var(--lx-border)]',
  reserved: 'bg-sky-500/15 text-sky-500 border-sky-500/25',
};

export default function BillingReviewPage({ embedded = false }: { embedded?: boolean } = {}) {
  const [items, setItems] = useState<Entry[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [state, setState] = useState('pending');
  const [selected, setSelected] = useState<Entry | null>(null);
  const [actual, setActual] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [autoRefundMissingId, setAutoRefundMissingId] = useState(true);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [batchNotice, setBatchNotice] = useState('');

  const handleBatchRefundMissingId = async () => {
    if (busy) return;
    if (!window.confirm('确定一键全额退回所有「未取得上游任务 ID 且无生成结果」的历史待核对账单吗？（已有上游任务 ID 的账单会自动跳过）')) {
      return;
    }
    setBusy(true);
    setError('');
    setBatchNotice('');
    try {
      const res = await api.post<{
        refundedCount: number;
        totalRefundedAmount: number;
        skippedWithIdCount: number;
        errors: string[];
      }>('/admin/billing-reservations/refund-missing-id', {});
      setBatchNotice(
        `已自动退回 ${res.refundedCount} 笔无任务 ID 的待核对单（共退 ¥${res.totalRefundedAmount.toFixed(2)}）`
          + (res.skippedWithIdCount ? `，跳过 ${res.skippedWithIdCount} 笔已有上游任务 ID/结果的订单` : '')
          + (res.errors.length ? `；${res.errors.length} 笔需人工查看` : ''),
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const loadPolicy = async () => {
    try {
      const rows = await api.get<Array<{ key: string; value: string }>>('/admin/settings');
      const found = rows.find(r => r.key === 'auto_refund_unconfirmed_submission');
      if (found) setAutoRefundMissingId(found.value !== 'false');
    } catch {
      // Non-critical policy fetch
    }
  };

  const toggleAutoRefundPolicy = async (next: boolean) => {
    setSavingPolicy(true);
    setError('');
    try {
      await api.put('/admin/settings', {
        items: [{ key: 'auto_refund_unconfirmed_submission', value: next ? 'true' : 'false' }],
      });
      setAutoRefundMissingId(next);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSavingPolicy(false);
    }
  };

  const load = async () => {
    setBusy(true); setError('');
    try {
      const data = await api.get<{ items: Entry[]; total: number }>(`/admin/billing-reservations?page=${page}&state=${state}`);
      setItems(data.items); setTotal(data.total);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => { void load(); }, [page, state]);
  useEffect(() => { void loadPolicy(); }, []);

  const resolve = async () => {
    if (!selected) return;
    setBusy(true); setError('');
    try {
      await api.post(`/admin/billing-reservations/${selected.id}/resolve`, { actual: Number(actual), note });
      setSelected(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={embedded ? 'space-y-5' : 'p-6 md:p-8 max-w-7xl mx-auto space-y-5'}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          {embedded ? (
            <h2 className="text-sm font-semibold text-[var(--lx-text)]">异常账单核对</h2>
          ) : (
            <h1 className="text-[22px] font-semibold tracking-tight text-[var(--lx-text)]">异常账单核对</h1>
          )}
          <p className="text-xs text-[var(--lx-muted)] mt-0.5">
            生成任务因超时或上游异常无法确认结果时，预扣款会挂在这里等待人工核实；填写实收金额后差额自动退回（填 0 即全额退款）。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select aria-label="账单范围" value={state} onChange={e => { setState(e.target.value); setPage(1); }} className="admin-input h-8 !min-h-[32px] px-2.5 text-xs">
            <option value="pending">仅看待处理</option>
            <option value="all">全部记录</option>
          </select>
          <button className="admin-btn-ghost h-8 px-3 text-xs" disabled={busy} onClick={() => void load()}>刷新</button>
          <span className="text-xs text-[var(--lx-muted)] tabular-nums">共 {total} 条</span>
        </div>
      </div>

      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {batchNotice && (
        <div role="status" className="admin-panel border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-500">
          {batchNotice}
        </div>
      )}

      <div className="admin-panel px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-xs font-semibold text-[var(--lx-text)]">
            未取得上游任务 ID 时自动判失败并退款（免待核实）
          </div>
          <p className="text-[11px] text-[var(--lx-muted)] mt-0.5">
            开启后（默认开启），未提交到上游或上游报错/超时且未返回任何任务 ID（且无回执找回协议）的请求将直接标记失败并自动退回用户预扣款，不再产生「未取得上游任务 ID」的待核对账单。已取得任务 ID 的请求仍会保留并在后台继续查询。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleBatchRefundMissingId()}
            className="admin-btn-primary admin-compact-btn px-3 py-1.5 text-xs disabled:opacity-40"
          >
            一键退回历史无任务 ID 待核对单
          </button>
          <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-medium text-[var(--lx-text)]">
            <input
              type="checkbox"
              checked={autoRefundMissingId}
              disabled={savingPolicy}
              onChange={e => void toggleAutoRefundPolicy(e.target.checked)}
              className="h-4 w-4 rounded accent-[var(--earth-primary)]"
            />
            <span>{autoRefundMissingId ? '已开启自动失败退款' : '已关闭（进入人工待核对）'}</span>
          </label>
        </div>
      </div>

      <div className="admin-panel overflow-x-auto">
        <table className="w-full min-w-[840px] text-xs text-left">
          <thead className="admin-table-head text-[11px]">
            <tr>
              <th className="px-4 py-2.5 font-medium">任务 / 用户</th>
              <th className="px-4 py-2.5 font-medium">时间（北京）</th>
              <th className="px-4 py-2.5 font-medium">预扣 / 实收</th>
              <th className="px-4 py-2.5 font-medium">状态</th>
              <th className="px-4 py-2.5 font-medium text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {items.map(item => (
              <tr key={item.id} className="admin-table-row">
                <td className="px-4 py-3" title={`流水单号：${item.id}`}>
                  <div className="font-medium text-[var(--lx-text)]">{item.context.model || item.context.operation || '生成请求'} · 用户 #{item.context.userId ?? '—'}</div>
                  {item.note && <div className="text-[11px] text-[var(--lx-muted)] mt-1">核对记录：{item.note}（管理员 #{item.admin_id}）</div>}
                </td>
                <td className="px-4 py-3 whitespace-nowrap text-[var(--lx-muted)]">{formatBeijingTime(item.created_at)}</td>
                <td className="px-4 py-3 whitespace-nowrap tabular-nums text-[var(--lx-text)]">
                  ¥{Number(item.amount).toFixed(2)} / {item.actual === null ? <span className="text-amber-500">待核对</span> : `¥${Number(item.actual).toFixed(2)}`}
                </td>
                <td className="px-4 py-3 whitespace-nowrap">
                  <span className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-medium border ${stateTone[item.state] || 'bg-[var(--lx-pill)] text-[var(--lx-muted)] border-[var(--lx-border)]'}`}>
                    {labels[item.state] || item.state}
                  </span>
                </td>
                <td className="px-4 py-2.5 text-right whitespace-nowrap">
                  <button
                    type="button"
                    disabled={item.state !== 'review' || busy}
                    className="admin-quiet-action admin-action-btn px-2.5 py-0.5 rounded-md text-xs font-medium disabled:opacity-40"
                    onClick={() => { setSelected(item); setActual(''); setNote(''); }}
                  >
                    核对处理
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!items.length && (
          <div className="p-10 text-center space-y-1">
            <p className="text-xs font-medium text-[var(--lx-text)]">{busy ? '正在加载…' : '当前没有待核对的异常账单'}</p>
            {!busy && <p className="text-xs text-[var(--lx-muted)]">所有生成任务的预扣款均已正常结算或自动退款。</p>}
          </div>
        )}
        {total > 30 && (
          <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-t border-[var(--lx-border)] text-xs text-[var(--lx-muted)]">
            <span className="tabular-nums">共 {total} 条</span>
            <div className="flex items-center gap-2">
              <button type="button" className="admin-btn-ghost admin-compact-btn px-2.5 py-1 text-xs disabled:opacity-40" disabled={page === 1 || busy} onClick={() => setPage(page - 1)}>上一页</button>
              <span className="tabular-nums">第 {page} 页</span>
              <button type="button" className="admin-btn-ghost admin-compact-btn px-2.5 py-1 text-xs disabled:opacity-40" disabled={page * 30 >= total || busy} onClick={() => setPage(page + 1)}>下一页</button>
            </div>
          </div>
        )}
      </div>

      {selected && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-5">
          <section role="dialog" aria-modal="true" aria-label="核对账单" className="bg-[#f6f3ea] text-[#26352b] rounded-2xl p-6 w-full max-w-lg space-y-4 shadow-2xl">
            <h2 className="font-bold text-lg">核对账单</h2>
            <p className="text-sm">原预扣 <strong>¥{Number(selected.amount).toFixed(2)}</strong>。提交后不可重复结算。</p>
            <label className="block text-sm">
              确认实收金额
              <input autoFocus type="number" min="0" max={selected.amount} step="0.000001" value={actual} onChange={e => setActual(e.target.value)} className="block w-full border rounded-lg p-2 mt-1" />
            </label>
            <label className="block text-sm">
              上游核对依据
              <textarea value={note} onChange={e => setNote(e.target.value)} placeholder="填写上游任务结果和确认费用（至少 6 个字）" className="block w-full border rounded-lg p-2 mt-1" maxLength={2000} />
            </label>
            <p className="text-sm">将退回原账户：<strong>¥{Math.max(0, selected.amount - Number(actual || 0)).toFixed(2)}</strong></p>
            {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {batchNotice && (
        <div role="status" className="admin-panel border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-500">
          {batchNotice}
        </div>
      )}

      <div className="admin-panel px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-xs font-semibold text-[var(--lx-text)]">
            未取得上游任务 ID 时自动判失败并退款（免待核实）
          </div>
          <p className="text-[11px] text-[var(--lx-muted)] mt-0.5">
            开启后（默认开启），未提交到上游或上游报错/超时且未返回任何任务 ID（且无回执找回协议）的请求将直接标记失败并自动退回用户预扣款，不再产生「未取得上游任务 ID」的待核对账单。已取得任务 ID 的请求仍会保留并在后台继续查询。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleBatchRefundMissingId()}
            className="admin-btn-primary admin-compact-btn px-3 py-1.5 text-xs disabled:opacity-40"
          >
            一键退回历史无任务 ID 待核对单
          </button>
          <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-medium text-[var(--lx-text)]">
            <input
              type="checkbox"
              checked={autoRefundMissingId}
              disabled={savingPolicy}
              onChange={e => void toggleAutoRefundPolicy(e.target.checked)}
              className="h-4 w-4 rounded accent-[var(--earth-primary)]"
            />
            <span>{autoRefundMissingId ? '已开启自动失败退款' : '已关闭（进入人工待核对）'}</span>
          </label>
        </div>
      </div>
            <div className="flex gap-3 justify-end">
              <button className="border rounded-lg px-4 py-2 text-sm" disabled={busy} onClick={() => setSelected(null)}>取消</button>
              <button
                className="bg-[#53684c] text-white px-4 py-2 rounded-lg text-sm disabled:opacity-40"
                disabled={busy || !actual.trim() || !Number.isFinite(Number(actual)) || Number(actual) < 0 || Number(actual) > selected.amount || note.trim().length < 6}
                onClick={() => void resolve()}
              >
                {busy ? '处理中…' : '确认结算并退回差额'}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
