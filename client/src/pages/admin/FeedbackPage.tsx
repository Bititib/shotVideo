import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Clock3, ExternalLink, MessageSquareWarning, Search, Send, UserRound, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { adminApi } from '../../api/admin';
import { formatBeijingTime as formatDate } from '../../../../shared/time';

interface FeedbackItem {
  id: number;
  userId: number;
  userEmail: string | null;
  userName: string | null;
  contentId: number | null;
  contentTitle: string | null;
  contentStatus: string | null;
  modelId: string;
  errorMessage: string;
  description: string;
  status: 'pending' | 'reviewing' | 'resolved' | 'ignored';
  adminNote: string;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

const statusMeta = {
  pending: { label: '待处理', className: 'border-amber-500/30 bg-amber-500/10 text-amber-500', icon: AlertTriangle },
  reviewing: { label: '处理中', className: 'border-sky-500/30 bg-sky-500/10 text-sky-500', icon: Clock3 },
  resolved: { label: '已解决', className: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500', icon: CheckCircle2 },
  ignored: { label: '已忽略', className: 'border-[var(--lx-border)] bg-[var(--lx-pill)] text-[var(--lx-muted)]', icon: X },
};

export default function FeedbackPage() {
  const navigate = useNavigate();
  const [items, setItems] = useState<FeedbackItem[]>([]);
  const [total, setTotal] = useState(0);
  const [pending, setPending] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize] = useState(12);
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<FeedbackItem | null>(null);
  const [editStatus, setEditStatus] = useState<FeedbackItem['status']>('pending');
  const [adminNote, setAdminNote] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await adminApi.getFeedback({ page, pageSize, status: status || undefined, search: search || undefined });
      setItems(data.items || []);
      setTotal(data.total || 0);
      setPending(data.pending || 0);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, status, search]);

  useEffect(() => { load(); }, [load]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const resolvedCount = useMemo(() => items.filter(item => item.status === 'resolved').length, [items]);

  const openFeedback = (item: FeedbackItem) => {
    setSelected(item);
    setEditStatus(item.status);
    setAdminNote(item.adminNote || '');
  };

  const saveFeedback = async () => {
    if (!selected || saving) return;
    setSaving(true);
    try {
      await adminApi.updateFeedback(selected.id, { status: editStatus, adminNote });
      setSelected(null);
      await load();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-[1440px] mx-auto space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-[20px] font-semibold tracking-tight text-[var(--lx-text)] flex items-center gap-2">
            <MessageSquareWarning className="h-5 w-5 text-[var(--earth-primary)]" />
            模型故障反馈
          </h1>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--lx-pill)] border border-[var(--lx-border)] px-2.5 py-0.5 text-[11px] text-[var(--lx-muted)] tabular-nums">
            <span>共 {total}</span>
            <span className="opacity-40">·</span>
            <span className="text-amber-500 font-medium">{pending} 待处理</span>
            <span className="opacity-40">·</span>
            <span className="text-emerald-500 font-medium">{resolvedCount} 本页已解决</span>
          </span>
        </div>
      </header>

      <section className="admin-panel px-3.5 py-2.5 flex flex-col sm:flex-row gap-2.5">
        <label className="relative min-w-0 flex-1 max-w-md">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--lx-muted)] pointer-events-none" />
          <input
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            placeholder="搜索模型、错误或用户…"
            className="admin-input admin-compact-btn w-full pl-8 pr-3 py-1 text-xs"
          />
        </label>
        <select
          value={status}
          onChange={(e) => { setStatus(e.target.value); setPage(1); }}
          className="admin-input admin-compact-btn px-2.5 py-1 text-xs sm:w-36"
        >
          <option value="">全部状态</option>
          <option value="pending">待处理</option>
          <option value="reviewing">处理中</option>
          <option value="resolved">已解决</option>
          <option value="ignored">已忽略</option>
        </select>
      </section>

      {loading ? (
        <div className="admin-panel flex min-h-60 items-center justify-center text-xs text-[var(--lx-muted)]">正在加载反馈…</div>
      ) : items.length === 0 ? (
        <div className="admin-panel flex min-h-60 flex-col items-center justify-center text-[var(--lx-muted)]">
          <CheckCircle2 className="mb-2.5 h-8 w-8 text-emerald-500 opacity-70" />
          <p className="text-xs font-medium">当前没有符合条件的反馈</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5 xl:grid-cols-2">
          {items.map(item => {
            const meta = statusMeta[item.status] || statusMeta.pending;
            const StatusIcon = meta.icon;
            return (
              <article key={item.id} className="admin-panel overflow-hidden transition-colors hover:border-[var(--lx-border-strong)]">
                <div className="flex items-start justify-between gap-3 border-b border-[var(--lx-border)] px-4 py-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <code className="truncate text-xs font-semibold font-mono text-[var(--lx-text)]">{item.modelId}</code>
                      <span className="text-[11px] text-[var(--lx-muted)] tabular-nums">#{item.id}</span>
                    </div>
                    <p className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-[var(--lx-muted)]"><UserRound className="h-3 w-3" />{item.userName || item.userEmail || `用户 #${item.userId}`}</p>
                  </div>
                  <span className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${meta.className}`}><StatusIcon className="h-3 w-3" />{meta.label}</span>
                </div>

                <div className="space-y-2.5 px-4 py-3">
                  <div className="rounded-lg border border-rose-500/20 bg-rose-500/10 p-2.5">
                    <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-rose-500">失败信息</p>
                    <p className="line-clamp-3 whitespace-pre-wrap text-xs leading-relaxed text-rose-400">{item.errorMessage}</p>
                  </div>
                  {item.description && <p className="line-clamp-2 text-xs leading-relaxed text-[var(--lx-muted)]"><span className="font-medium text-[var(--lx-text)]">用户说明：</span>{item.description}</p>}
                  {item.adminNote && <p className="line-clamp-2 admin-panel-subtle px-2.5 py-2 text-xs text-[var(--lx-muted)]"><span className="font-medium text-[var(--lx-text)]">处理备注：</span>{item.adminNote}</p>}
                </div>

                <footer className="flex items-center justify-between gap-3 border-t border-[var(--lx-border)] px-4 py-2.5">
                  <div className="text-[11px] text-[var(--lx-muted)] tabular-nums">
                    <span>{formatDate(item.createdAt)}</span>
                    {item.contentId && <button type="button" onClick={() => navigate(`/admin/contents?search=${encodeURIComponent(String(item.contentId))}`)} className="admin-quiet-action admin-action-btn ml-2 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-[var(--earth-primary)]"><ExternalLink className="h-3 w-3" />任务 #{item.contentId}</button>}
                  </div>
                  <button type="button" onClick={() => openFeedback(item)} className="admin-btn-ghost admin-compact-btn px-3 py-1 text-xs">查看并处理</button>
                </footer>
              </article>
            );
          })}
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-between text-xs text-[var(--lx-muted)]">
          <span className="tabular-nums">第 {page} / {totalPages} 页</span>
          <div className="flex gap-2">
            <button type="button" disabled={page <= 1} onClick={() => setPage(p => p - 1)} className="admin-btn-ghost admin-compact-btn px-2.5 py-1 inline-flex items-center gap-1 disabled:opacity-40"><ChevronLeft className="h-3.5 w-3.5" />上一页</button>
            <button type="button" disabled={page >= totalPages} onClick={() => setPage(p => p + 1)} className="admin-btn-ghost admin-compact-btn px-2.5 py-1 inline-flex items-center gap-1 disabled:opacity-40">下一页<ChevronRight className="h-3.5 w-3.5" /></button>
          </div>
        </div>
      )}

      {selected && createPortal(
        <div className="fixed inset-0 z-[1300] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onMouseDown={(e) => { if (e.target === e.currentTarget) setSelected(null); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="admin-feedback-title" className="admin-panel w-full max-w-xl overflow-hidden shadow-2xl">
            <header className="flex items-start justify-between border-b border-[var(--lx-border)] px-5 py-4">
              <div><h2 id="admin-feedback-title" className="text-sm font-semibold text-[var(--lx-text)]">处理反馈 #{selected.id}</h2><p className="mt-0.5 text-xs text-[var(--lx-muted)] font-mono">{selected.modelId} · {selected.userEmail || selected.userName}</p></div>
              <button type="button" onClick={() => setSelected(null)} aria-label="关闭" className="admin-quiet-action admin-compact-btn rounded-lg p-1.5"><X className="h-4 w-4" /></button>
            </header>
            <div className="space-y-3.5 px-5 py-4">
              <div className="rounded-lg border border-rose-500/20 bg-rose-500/10 p-3"><p className="text-[10px] font-semibold uppercase tracking-wider text-rose-500">错误详情</p><p className="mt-1.5 max-h-36 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-rose-400">{selected.errorMessage}</p></div>
              {selected.description && <div><p className="mb-1 text-xs font-medium text-[var(--lx-muted)]">用户补充</p><p className="admin-panel-subtle p-3 text-xs leading-relaxed text-[var(--lx-text)]">{selected.description}</p></div>}
              <label className="block"><span className="mb-1.5 block text-xs text-[var(--lx-muted)]">处理状态</span><select value={editStatus} onChange={(e) => setEditStatus(e.target.value as FeedbackItem['status'])} className="admin-input w-full px-3 py-2 text-xs"><option value="pending">待处理</option><option value="reviewing">处理中</option><option value="resolved">已解决</option><option value="ignored">已忽略</option></select></label>
              <label className="block"><span className="mb-1.5 block text-xs text-[var(--lx-muted)]">管理员备注</span><textarea value={adminNote} onChange={(e) => setAdminNote(e.target.value.slice(0, 2000))} rows={4} placeholder="记录排查结果、解决方案或后续安排…" className="admin-input w-full resize-none px-3 py-2 text-xs" /></label>
            </div>
            <footer className="flex gap-2.5 border-t border-[var(--lx-border)] px-5 py-3.5"><button type="button" onClick={() => setSelected(null)} className="admin-btn-ghost flex-1 py-2 text-xs">取消</button><button type="button" onClick={saveFeedback} disabled={saving} className="admin-btn-primary flex-1 py-2 text-xs disabled:opacity-60"><span className="flex items-center justify-center gap-1.5"><Send className="h-3.5 w-3.5" />{saving ? '保存中…' : '保存处理结果'}</span></button></footer>
          </section>
        </div>,
        document.body
      )}
    </div>
  );
}
