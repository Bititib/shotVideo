import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Ban,
  Check,
  Copy,
  Download,
  ExternalLink,
  Plus,
  RefreshCw,
  Save,
  Search,
  Store,
  Ticket,
  X,
} from 'lucide-react';
import { redemptionCodesApi } from '../../api/redemptionCodes';
import { formatBeijingTime } from '../../../../shared/time';
import type {
  CreateRedemptionBatchResponse,
  RedemptionCodeDisplayStatus,
  RedemptionCodeListResponse,
} from '../../../../shared/redemptionCodes';

const PRESET_AMOUNTS = [10, 20, 50, 100, 200, 500];

const STATUS_META: Record<RedemptionCodeDisplayStatus, { label: string; style: React.CSSProperties }> = {
  unused: {
    label: '未使用',
    style: {
      color: '#059669',
      background: 'rgba(16, 185, 129, 0.12)',
      borderColor: 'rgba(16, 185, 129, 0.28)',
    },
  },
  used: {
    label: '已兑换',
    style: {
      color: '#2563eb',
      background: 'rgba(37, 99, 235, 0.1)',
      borderColor: 'rgba(37, 99, 235, 0.26)',
    },
  },
  expired: {
    label: '已过期',
    style: {
      color: '#d97706',
      background: 'rgba(217, 119, 6, 0.12)',
      borderColor: 'rgba(217, 119, 6, 0.28)',
    },
  },
  void: {
    label: '已作废',
    style: {
      color: 'var(--earth-muted)',
      background: 'var(--earth-surface-soft)',
      borderColor: 'var(--earth-line-strong)',
    },
  },
};

const cardStyle: React.CSSProperties = {
  background: 'var(--earth-surface-raised)',
  border: '1px solid var(--earth-line)',
  color: 'var(--earth-ink)',
};

const controlCls =
  'h-[38px] rounded-lg px-3 text-sm outline-none transition-colors';

const controlStyle: React.CSSProperties = {
  background: 'var(--earth-surface-raised)',
  border: '1px solid var(--earth-line-strong)',
  color: 'var(--earth-ink)',
};

const primaryBtnStyle: React.CSSProperties = {
  background: 'var(--earth-primary)',
  color: '#ffffff',
  border: '1px solid transparent',
};

function formatMoney(v: number): string {
  return `¥${Number(v || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8', withBom = false) {
  const blob = new Blob([withBom ? '\uFEFF' + content : content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export default function RedemptionCodesPage() {
  const [data, setData] = useState<RedemptionCodeListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Filters
  const [statusFilter, setStatusFilter] = useState('');
  const [searchDraft, setSearchDraft] = useState('');
  const [search, setSearch] = useState('');
  const [batchIdFilter, setBatchIdFilter] = useState('');
  const [page, setPage] = useState(1);

  // Selection for batch copy / void
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  // Modals
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showStoreModal, setShowStoreModal] = useState(false);

  // Batch generator state (single-use, no expiration)
  const [amount, setAmount] = useState('50');
  const [count, setCount] = useState('10');
  const [prefix, setPrefix] = useState('LX');
  const [note, setNote] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [createdBatch, setCreatedBatch] = useState<CreateRedemptionBatchResponse | null>(null);

  // Copy & void UI feedback
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [voidingId, setVoidingId] = useState<number | null>(null);
  const [voidingBatch, setVoidingBatch] = useState(false);
  const [exportingUnused, setExportingUnused] = useState(false);

  // Storefront link configuration (e.g., 链动小铺)
  const [storeUrl, setStoreUrl] = useState('');
  const [storeNotice, setStoreNotice] = useState('');
  const [savingStore, setSavingStore] = useState(false);
  const [storeFeedback, setStoreFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    redemptionCodesApi
      .adminGetStoreConfig()
      .then(cfg => {
        setStoreUrl(cfg.storeUrl || '');
        setStoreNotice(cfg.storeNotice || '');
      })
      .catch(() => {});
  }, []);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await redemptionCodesApi.adminList({
        status: statusFilter || undefined,
        search: search || undefined,
        batchId: batchIdFilter || undefined,
        page,
        pageSize: 30,
      });
      setData(res);
      setSelectedIds([]);
    } catch (e: any) {
      setError(e?.message || '加载兑换码列表失败');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, search, batchIdFilter, page]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (!showCreateModal && !showStoreModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowCreateModal(false);
        setShowStoreModal(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showCreateModal, showStoreModal]);

  const summary = data?.summary;
  const items = data?.items || [];
  const total = data?.total || 0;
  const totalPages = Math.max(1, Math.ceil(total / 30));

  const unusedItemsOnPage = useMemo(() => items.filter(i => i.status === 'unused'), [items]);
  const selectedItems = useMemo(() => items.filter(i => selectedIds.includes(i.id)), [items, selectedIds]);
  const selectedUnusedIds = useMemo(
    () => selectedItems.filter(i => i.status === 'unused').map(i => i.id),
    [selectedItems],
  );
  const allChecked = items.length > 0 && selectedIds.length === items.length;

  const toggleSelectAll = () => {
    setSelectedIds(allChecked ? [] : items.map(i => i.id));
  };

  const toggleSelectOne = (id: number) => {
    setSelectedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const handleSaveStoreConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingStore(true);
    setStoreFeedback(null);
    try {
      const saved = await redemptionCodesApi.adminSaveStoreConfig({
        storeUrl: storeUrl.trim(),
        storeNotice: storeNotice.trim(),
      });
      setStoreUrl(saved.storeUrl);
      setStoreNotice(saved.storeNotice);
      setStoreFeedback({
        type: 'ok',
        text: saved.storeUrl ? '已保存，用户个人中心已展示购卡入口。' : '已清空链接，前台购卡按钮已隐藏。',
      });
    } catch (err: any) {
      setStoreFeedback({ type: 'err', text: err?.message || '保存失败' });
    } finally {
      setSavingStore(false);
    }
  };

  const handleExportUnusedTxt = async () => {
    setExportingUnused(true);
    setError('');
    try {
      const res = await redemptionCodesApi.adminExportUnusedTxt({
        batchId: batchIdFilter || undefined,
        search: search || undefined,
      });
      downloadTextFile(res.filename, res.text, 'text/plain;charset=utf-8', false);
    } catch (err: any) {
      setError(err?.message || '导出未使用卡密失败');
    } finally {
      setExportingUnused(false);
    }
  };

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(cur => (cur === key ? null : cur)), 1800);
    } catch {
      setError('复制到剪贴板失败，请手动选中复制');
    }
  };

  const handleCreateBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError('');
    const numAmount = Number(amount);
    const numCount = Number(count);
    if (!Number.isFinite(numAmount) || numAmount < 0.01) {
      return setCreateError('请输入有效的单张面额（至少 ¥0.01）');
    }
    if (!Number.isInteger(numCount) || numCount < 1 || numCount > 500) {
      return setCreateError('生成数量需为 1–500 的整数');
    }
    setCreating(true);
    try {
      const res = await redemptionCodesApi.adminCreateBatch({
        amount: numAmount,
        count: numCount,
        prefix: prefix.trim() || 'LX',
        note: note.trim(),
        expiresAt: null,
      });
      setCreatedBatch(res);
      setNote('');
      setPage(1);
      await loadList();
    } catch (err: any) {
      setCreateError(err?.message || '批量生成失败');
    } finally {
      setCreating(false);
    }
  };

  const handleVoidSingle = async (id: number, code: string) => {
    if (!window.confirm(`确定作废兑换码 ${code} 吗？作废后无法兑换。`)) return;
    setVoidingId(id);
    setError('');
    try {
      await redemptionCodesApi.adminVoid({ ids: [id] });
      await loadList();
    } catch (err: any) {
      setError(err?.message || '作废失败');
    } finally {
      setVoidingId(null);
    }
  };

  const handleVoidSelected = async () => {
    if (!selectedUnusedIds.length) return;
    if (!window.confirm(`确定作废选中的 ${selectedUnusedIds.length} 张「未使用」兑换码吗？`)) return;
    setVoidingBatch(true);
    setError('');
    try {
      await redemptionCodesApi.adminVoid({ ids: selectedUnusedIds });
      await loadList();
    } catch (err: any) {
      setError(err?.message || '批量作废失败');
    } finally {
      setVoidingBatch(false);
    }
  };

  const handleVoidBatch = async (batchId: string) => {
    if (!window.confirm(`确定作废批次 ${batchId} 下所有「未使用」兑换码吗？已兑换的不受影响。`)) return;
    setVoidingBatch(true);
    setError('');
    try {
      await redemptionCodesApi.adminVoid({ batchId });
      await loadList();
    } catch (err: any) {
      setError(err?.message || '整批作废失败');
    } finally {
      setVoidingBatch(false);
    }
  };

  const applyStatusCard = (next: string) => {
    setStatusFilter(cur => (cur === next ? '' : next));
    setPage(1);
  };

  const kpis = [
    {
      key: 'unused',
      label: '未使用',
      count: summary?.unusedCount ?? 0,
      sub: `合计 ${formatMoney(summary?.unusedAmount ?? 0)}`,
      accent: '#059669',
    },
    {
      key: 'used',
      label: '已兑换',
      count: summary?.usedCount ?? 0,
      sub: `已充 ${formatMoney(summary?.usedAmount ?? 0)}`,
      accent: '#2563eb',
    },
    {
      key: 'void',
      label: '已作废',
      count: (summary?.voidCount ?? 0) + (summary?.expiredCount ?? 0),
      sub: (summary?.expiredCount ?? 0) > 0 ? `作废 ${summary?.voidCount ?? 0} · 历史过期 ${summary?.expiredCount ?? 0}` : '不可再次使用',
      accent: 'var(--earth-muted)',
    },
    {
      key: '',
      label: '总发行',
      count: summary?.totalCount ?? 0,
      sub: '每码限用一次 · 永久有效',
      accent: 'var(--earth-ink)',
    },
  ];

  return (
    <div className="p-5 md:p-7 space-y-4 max-w-[1440px]">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <Ticket className="w-5 h-5" style={{ color: 'var(--earth-primary)' }} />
          <h1 className="text-xl font-bold tracking-tight" style={{ color: 'var(--earth-ink)' }}>
            兑换码管理
          </h1>
          <span
            className="text-[11px] font-medium px-2.5 py-0.5 rounded-full border"
            style={{
              color: 'var(--earth-primary)',
              background: 'var(--earth-primary-soft)',
              borderColor: 'color-mix(in srgb, var(--earth-primary) 26%, transparent)',
            }}
          >
            个人余额 · 每码限用一次 · 永久有效
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setStoreFeedback(null);
              setShowStoreModal(true);
            }}
            className={`${controlCls} inline-flex items-center gap-1.5 font-medium cursor-pointer hover:opacity-90`}
            style={controlStyle}
          >
            <Store className="w-4 h-4" />
            <span>店铺配置</span>
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{ background: storeUrl.trim() ? '#10b981' : 'var(--earth-subtle)' }}
              title={storeUrl.trim() ? '已配置购卡店铺链接' : '尚未配置购卡店铺链接'}
            />
          </button>
          <button
            type="button"
            onClick={() => void loadList()}
            disabled={loading}
            className={`${controlCls} inline-flex items-center gap-1.5 font-medium cursor-pointer disabled:opacity-50 hover:opacity-90`}
            style={controlStyle}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </button>
          <button
            type="button"
            onClick={() => {
              setCreateError('');
              setCreatedBatch(null);
              setShowCreateModal(true);
            }}
            className={`${controlCls} inline-flex items-center gap-1.5 px-4 font-semibold cursor-pointer hover:brightness-105`}
            style={primaryBtnStyle}
          >
            <Plus className="w-4 h-4" />
            批量生成
          </button>
        </div>
      </header>

      {/* Compact Clickable KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3" aria-label="兑换码汇总">
        {kpis.map(kpi => {
          const active = statusFilter === kpi.key && (kpi.key !== '' || !statusFilter);
          return (
            <button
              key={kpi.key || 'all'}
              type="button"
              onClick={() => applyStatusCard(kpi.key)}
              className="text-left rounded-xl p-4 transition-all cursor-pointer"
              style={{
                ...cardStyle,
                borderColor: active ? 'var(--earth-primary)' : 'var(--earth-line)',
                boxShadow: active ? '0 0 0 1px var(--earth-primary)' : 'none',
              }}
            >
              <div className="flex items-center justify-between text-xs" style={{ color: 'var(--earth-muted)' }}>
                <span>{kpi.label}</span>
                {active && kpi.key !== '' && (
                  <span style={{ color: 'var(--earth-primary)' }} className="font-medium">
                    筛选中
                  </span>
                )}
              </div>
              <div className="mt-1.5 flex items-baseline gap-1.5">
                <span className="text-2xl font-bold tabular-nums leading-none" style={{ color: kpi.accent }}>
                  {kpi.count}
                </span>
                <span className="text-xs" style={{ color: 'var(--earth-muted)' }}>
                  张
                </span>
              </div>
              <div className="mt-1.5 text-xs tabular-nums" style={{ color: 'var(--earth-muted)' }}>
                {kpi.sub}
              </div>
            </button>
          );
        })}
      </section>

      {/* Single-Row Filter & Export Toolbar */}
      <section className="rounded-xl p-3 flex flex-wrap items-center gap-2.5" style={cardStyle}>
        <form
          className="flex flex-1 flex-wrap items-center gap-2.5 min-w-[260px]"
          onSubmit={e => {
            e.preventDefault();
            setPage(1);
            setSearch(searchDraft.trim());
          }}
        >
          <select
            aria-label="状态筛选"
            value={statusFilter}
            onChange={e => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            className={`${controlCls} w-[118px] cursor-pointer`}
            style={controlStyle}
          >
            <option value="">全部状态</option>
            <option value="unused">未使用</option>
            <option value="used">已兑换</option>
            <option value="void">已作废</option>
            {(summary?.expiredCount ?? 0) > 0 && <option value="expired">已过期</option>}
          </select>

          <div className="relative flex-1 min-w-[200px]">
            <Search
              className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--earth-subtle)' }}
            />
            <input
              type="text"
              value={searchDraft}
              onChange={e => setSearchDraft(e.target.value)}
              placeholder="搜索兑换码、批次号、备注或邮箱…"
              className={`${controlCls} w-full pl-9`}
              style={controlStyle}
            />
          </div>

          <button
            type="submit"
            className={`${controlCls} px-4 font-medium cursor-pointer hover:brightness-105`}
            style={primaryBtnStyle}
          >
            查询
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-2">
          {batchIdFilter && (
            <button
              type="button"
              onClick={() => {
                setBatchIdFilter('');
                setPage(1);
              }}
              className="h-[38px] inline-flex items-center gap-1 rounded-lg px-2.5 text-xs font-medium cursor-pointer border"
              style={{
                background: 'var(--earth-primary-soft)',
                color: 'var(--earth-primary)',
                borderColor: 'color-mix(in srgb, var(--earth-primary) 28%, transparent)',
              }}
            >
              批次 {batchIdFilter}
              <X className="w-3.5 h-3.5" />
            </button>
          )}

          {batchIdFilter && (
            <button
              type="button"
              disabled={voidingBatch}
              onClick={() => void handleVoidBatch(batchIdFilter)}
              className="h-[38px] inline-flex items-center gap-1 rounded-lg px-3 text-xs font-medium border border-red-300/60 bg-red-500/10 text-red-600 hover:bg-red-500/15 disabled:opacity-50 cursor-pointer"
            >
              <Ban className="w-3.5 h-3.5" />
              作废本批未用
            </button>
          )}

          {(statusFilter || search || batchIdFilter) && (
            <button
              type="button"
              onClick={() => {
                setStatusFilter('');
                setSearchDraft('');
                setSearch('');
                setBatchIdFilter('');
                setPage(1);
              }}
              className={`${controlCls} px-3 text-xs font-medium cursor-pointer`}
              style={controlStyle}
            >
              重置
            </button>
          )}

          <button
            type="button"
            disabled={exportingUnused}
            onClick={() => void handleExportUnusedTxt()}
            title="导出当前筛选下所有未使用兑换码（一行一个，可直接导入发卡网）"
            className="h-[38px] inline-flex items-center gap-1.5 rounded-lg px-3.5 text-sm font-medium border cursor-pointer disabled:opacity-50"
            style={{
              color: '#059669',
              background: 'rgba(16, 185, 129, 0.1)',
              borderColor: 'rgba(16, 185, 129, 0.28)',
            }}
          >
            {exportingUnused ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
            导出未用 TXT
          </button>
        </div>
      </section>

      {/* Batch selection bar */}
      {selectedIds.length > 0 && (
        <div
          className="rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
          style={{
            background: 'var(--earth-primary-soft)',
            border: '1px solid color-mix(in srgb, var(--earth-primary) 26%, transparent)',
            color: 'var(--earth-ink)',
          }}
        >
          <span>
            已勾选 <strong>{selectedIds.length}</strong> 张
            {selectedUnusedIds.length < selectedIds.length && `（含 ${selectedUnusedIds.length} 张未使用）`}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void copyText('sel-all', selectedItems.map(i => i.code).join('\n'))}
              className="h-7 inline-flex items-center gap-1 rounded-md px-2.5 font-medium border cursor-pointer"
              style={controlStyle}
            >
              {copiedKey === 'sel-all' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
              {copiedKey === 'sel-all' ? '已复制' : '复制卡密'}
            </button>
            <button
              type="button"
              disabled={!selectedUnusedIds.length || voidingBatch}
              onClick={() => void handleVoidSelected()}
              className="h-7 inline-flex items-center gap-1 rounded-md px-2.5 font-medium border border-red-300/60 bg-red-500/10 text-red-600 disabled:opacity-40 cursor-pointer"
            >
              <Ban className="w-3 h-3" />
              批量作废
            </button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="text-sm rounded-lg px-3 py-2 border border-red-300/50 bg-red-500/10 text-red-600">
          {error}
        </p>
      )}

      {/* Table */}
      <div className="overflow-x-auto rounded-xl" style={cardStyle}>
        <table className="w-full text-sm text-left min-w-[880px]">
          <thead
            className="text-xs font-semibold"
            style={{
              background: 'var(--earth-surface-soft)',
              color: 'var(--earth-muted)',
              borderBottom: '1px solid var(--earth-line)',
            }}
          >
            <tr>
              <th className="py-3 pl-4 pr-2 w-10">
                <input
                  type="checkbox"
                  aria-label="全选本页兑换码"
                  checked={allChecked}
                  onChange={toggleSelectAll}
                  className="cursor-pointer accent-indigo-600"
                />
              </th>
              <th className="py-3 px-3">兑换码 / 批次</th>
              <th className="py-3 px-3">面额</th>
              <th className="py-3 px-3">状态</th>
              <th className="py-3 px-3">备注</th>
              <th className="py-3 px-3">兑换人 / 核销时间</th>
              <th className="py-3 pl-3 pr-4 text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {!loading &&
              items.map(item => {
                const badge = STATUS_META[item.displayStatus];
                const checked = selectedIds.includes(item.id);
                return (
                  <tr
                    key={item.id}
                    className="transition-colors hover:bg-black/[0.025]"
                    style={{ borderTop: '1px solid var(--earth-line)' }}
                  >
                    <td className="py-2.5 pl-4 pr-2 align-middle">
                      <input
                        type="checkbox"
                        aria-label={`选择 ${item.code}`}
                        checked={checked}
                        onChange={() => toggleSelectOne(item.id)}
                        className="cursor-pointer accent-indigo-600"
                      />
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-1.5">
                        <code className="font-mono font-semibold text-[13px]" style={{ color: 'var(--earth-ink)' }}>
                          {item.code}
                        </code>
                        <button
                          type="button"
                          onClick={() => void copyText(`row-${item.id}`, item.code)}
                          className="p-1 rounded hover:bg-black/5 cursor-pointer"
                          style={{ color: 'var(--earth-muted)' }}
                          title="复制兑换码"
                        >
                          {copiedKey === `row-${item.id}` ? (
                            <Check className="w-3.5 h-3.5 text-emerald-500" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--earth-muted)' }}>
                        <button
                          type="button"
                          className="hover:underline cursor-pointer"
                          style={{ color: 'var(--earth-primary)' }}
                          onClick={() => {
                            setBatchIdFilter(item.batchId);
                            setPage(1);
                          }}
                          title="点击仅看此批次"
                        >
                          {item.batchId}
                        </button>
                        <span>· {formatBeijingTime(item.createdAt)}</span>
                      </div>
                    </td>
                    <td className="py-2.5 px-3 font-semibold tabular-nums whitespace-nowrap">
                      {formatMoney(item.amount)}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span
                        className="inline-block px-2 py-0.5 text-xs font-medium rounded-full border"
                        style={badge.style}
                      >
                        {badge.label}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-xs" style={{ color: 'var(--earth-muted)' }}>
                      <div>{item.note || '—'}</div>
                      {item.expiresAt && (
                        <div className="text-[11px] opacity-75 mt-0.5">
                          历史截止 {formatBeijingTime(item.expiresAt)}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-xs">
                      {item.redeemedBy ? (
                        <div>
                          <div className="font-medium" style={{ color: 'var(--earth-ink)' }}>
                            {item.redeemedByUsername || '用户'} #{item.redeemedBy}
                            {item.redeemedByEmail ? ` (${item.redeemedByEmail})` : ''}
                          </div>
                          <div className="mt-0.5" style={{ color: 'var(--earth-muted)' }}>
                            {item.redeemedAt ? formatBeijingTime(item.redeemedAt) : ''}
                            {item.fundLedgerEntryId ? ` · 流水 #${item.fundLedgerEntryId}` : ''}
                          </div>
                        </div>
                      ) : (
                        <span style={{ color: 'var(--earth-subtle)' }}>—</span>
                      )}
                    </td>
                    <td className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">
                      {item.status === 'unused' ? (
                        <button
                          type="button"
                          disabled={voidingId === item.id}
                          onClick={() => void handleVoidSingle(item.id, item.code)}
                          className="inline-flex items-center gap-1 rounded-md border border-red-300/60 bg-red-500/5 px-2.5 py-1 text-xs font-medium text-red-600 hover:bg-red-500/15 disabled:opacity-40 cursor-pointer"
                        >
                          <Ban className="w-3 h-3" />
                          {voidingId === item.id ? '作废中…' : '作废'}
                        </button>
                      ) : (
                        <span className="text-xs" style={{ color: 'var(--earth-subtle)' }}>
                          —
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>

        {loading && (
          <p className="py-12 text-center text-sm" style={{ color: 'var(--earth-muted)' }}>
            正在加载兑换码…
          </p>
        )}
        {!loading && items.length === 0 && (
          <div className="py-14 text-center space-y-3">
            <p className="text-sm" style={{ color: 'var(--earth-muted)' }}>
              暂无符合条件的兑换码
            </p>
            {!statusFilter && !search && !batchIdFilter && (
              <button
                type="button"
                onClick={() => {
                  setCreateError('');
                  setCreatedBatch(null);
                  setShowCreateModal(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold cursor-pointer"
                style={primaryBtnStyle}
              >
                <Plus className="w-3.5 h-3.5" />
                生成第一批兑换码
              </button>
            )}
          </div>
        )}
      </div>

      {/* Pagination */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs" style={{ color: 'var(--earth-muted)' }}>
        <span>
          本页 {items.length} 条（未使用 {unusedItemsOnPage.length} 条）· 共 {total} 条
        </span>
        <div className="flex items-center gap-2">
          <span>
            第 {page} / {totalPages} 页
          </span>
          <button
            type="button"
            disabled={loading || page <= 1}
            onClick={() => setPage(p => p - 1)}
            className="h-8 rounded-lg px-3 font-medium disabled:opacity-40 cursor-pointer"
            style={controlStyle}
          >
            上一页
          </button>
          <button
            type="button"
            disabled={loading || page * 30 >= total}
            onClick={() => setPage(p => p + 1)}
            className="h-8 rounded-lg px-3 font-medium disabled:opacity-40 cursor-pointer"
            style={controlStyle}
          >
            下一页
          </button>
        </div>
      </div>

      {/* Modal 1: Batch Create Redemption Codes (No Expiry) */}
      {showCreateModal && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
          onMouseDown={e => {
            if (e.target === e.currentTarget) setShowCreateModal(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="批量生成兑换码"
            className="w-full max-w-[560px] rounded-2xl p-6 space-y-5 shadow-2xl"
            style={cardStyle}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold" style={{ color: 'var(--earth-ink)' }}>
                  批量生成兑换码
                </h2>
                <p className="text-xs mt-1" style={{ color: 'var(--earth-muted)' }}>
                  单次最多 500 张，防混淆字符集（不含 0/O/1/I），<strong>每码限用一次 · 永久有效</strong>。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1.5 rounded-lg hover:bg-black/5 cursor-pointer"
                style={{ color: 'var(--earth-muted)' }}
                aria-label="关闭弹窗"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateBatch} className="space-y-4">
              <div>
                <div className="text-xs font-medium mb-2" style={{ color: 'var(--earth-muted)' }}>
                  快捷面额
                </div>
                <div className="flex flex-wrap gap-2">
                  {PRESET_AMOUNTS.map(preset => {
                    const active = Number(amount) === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setAmount(String(preset))}
                        className="h-8 px-3 rounded-lg text-xs font-semibold border cursor-pointer transition-colors"
                        style={
                          active
                            ? primaryBtnStyle
                            : {
                                background: 'var(--earth-surface-soft)',
                                borderColor: 'var(--earth-line)',
                                color: 'var(--earth-ink)',
                              }
                        }
                      >
                        ¥{preset}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="text-xs font-medium space-y-1.5" style={{ color: 'var(--earth-ink)' }}>
                  <span>单张面额（元）</span>
                  <input
                    type="number"
                    min="0.01"
                    max="100000"
                    step="0.01"
                    required
                    value={amount}
                    onChange={e => setAmount(e.target.value)}
                    className={`${controlCls} w-full`}
                    style={controlStyle}
                  />
                </label>
                <label className="text-xs font-medium space-y-1.5" style={{ color: 'var(--earth-ink)' }}>
                  <span>生成数量（张）</span>
                  <input
                    type="number"
                    min="1"
                    max="500"
                    step="1"
                    required
                    value={count}
                    onChange={e => setCount(e.target.value)}
                    className={`${controlCls} w-full`}
                    style={controlStyle}
                  />
                </label>
                <label className="text-xs font-medium space-y-1.5" style={{ color: 'var(--earth-ink)' }}>
                  <span>前缀（2–6位）</span>
                  <input
                    type="text"
                    maxLength={6}
                    value={prefix}
                    onChange={e => setPrefix(e.target.value.toUpperCase())}
                    placeholder="LX"
                    className={`${controlCls} w-full font-mono`}
                    style={controlStyle}
                  />
                </label>
              </div>

              <label className="block text-xs font-medium space-y-1.5" style={{ color: 'var(--earth-ink)' }}>
                <span>批次备注（选填）</span>
                <input
                  type="text"
                  maxLength={120}
                  value={note}
                  onChange={e => setNote(e.target.value)}
                  placeholder="如：发卡网 50元档"
                  className={`${controlCls} w-full`}
                  style={controlStyle}
                />
              </label>

              {createError && (
                <p role="alert" className="text-xs text-red-600">
                  {createError}
                </p>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className={`${controlCls} px-4 font-medium cursor-pointer`}
                  style={controlStyle}
                >
                  关闭
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className={`${controlCls} inline-flex items-center gap-1.5 px-5 font-semibold cursor-pointer disabled:opacity-50`}
                  style={primaryBtnStyle}
                >
                  {creating ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                  {creating ? '生成中…' : '立即生成'}
                </button>
              </div>
            </form>

            {createdBatch && (
              <div
                className="rounded-xl p-4 space-y-3 border"
                style={{
                  background: 'rgba(16, 185, 129, 0.08)',
                  borderColor: 'rgba(16, 185, 129, 0.28)',
                }}
                role="status"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div style={{ color: 'var(--earth-ink)' }}>
                    <strong>已生成 {createdBatch.batchId}</strong> · {createdBatch.count} 张 ×{' '}
                    {formatMoney(createdBatch.amount)}（总 {formatMoney(createdBatch.totalAmount)}）
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => void copyText('batch-all', createdBatch.codes.join('\n'))}
                      className="h-7 inline-flex items-center gap-1 rounded-md px-2.5 font-medium border cursor-pointer"
                      style={controlStyle}
                    >
                      {copiedKey === 'batch-all' ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                      {copiedKey === 'batch-all' ? '已复制' : '复制全部'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        downloadTextFile(
                          `redemption-${createdBatch.batchId}-${createdBatch.amount}yuan.txt`,
                          createdBatch.codes.join('\n'),
                          'text/plain;charset=utf-8',
                          false,
                        )
                      }
                      className="h-7 inline-flex items-center gap-1 rounded-md px-2.5 font-medium border cursor-pointer"
                      style={controlStyle}
                    >
                      <Download className="w-3 h-3" /> TXT
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const csv = [
                          '兑换码,面额(元),批次号,规则,备注',
                          ...createdBatch.codes.map(
                            c =>
                              `${c},${createdBatch.amount},${createdBatch.batchId},每码限用一次/永久有效,"${createdBatch.note.replace(/"/g, '""')}"`,
                          ),
                        ].join('\n');
                        downloadTextFile(
                          `redemption-${createdBatch.batchId}.csv`,
                          csv,
                          'text/csv;charset=utf-8',
                          true,
                        );
                      }}
                      className="h-7 inline-flex items-center gap-1 rounded-md px-2.5 font-medium border cursor-pointer"
                      style={controlStyle}
                    >
                      <Download className="w-3 h-3" /> CSV
                    </button>
                  </div>
                </div>
                <textarea
                  readOnly
                  rows={Math.min(7, Math.max(3, createdBatch.codes.length))}
                  value={createdBatch.codes.join('\n')}
                  className="w-full rounded-lg p-2.5 font-mono text-xs outline-none"
                  style={controlStyle}
                />
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modal 2: Storefront Entry Config */}
      {showStoreModal && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
          onMouseDown={e => {
            if (e.target === e.currentTarget) setShowStoreModal(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="发卡店铺入口配置"
            className="w-full max-w-[520px] rounded-2xl p-6 space-y-4 shadow-2xl"
            style={cardStyle}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold flex items-center gap-1.5" style={{ color: 'var(--earth-ink)' }}>
                  <Store className="w-4 h-4" style={{ color: 'var(--earth-primary)' }} />
                  发卡店铺入口配置
                </h2>
                <p className="text-xs mt-1" style={{ color: 'var(--earth-muted)' }}>
                  填写链动小铺等链接后，用户个人中心将显示「前往购买兑换码」按钮；留空则隐藏。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowStoreModal(false)}
                className="p-1.5 rounded-lg hover:bg-black/5 cursor-pointer"
                style={{ color: 'var(--earth-muted)' }}
                aria-label="关闭弹窗"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveStoreConfig} className="space-y-3.5">
              <label className="block text-xs font-medium space-y-1.5" style={{ color: 'var(--earth-ink)' }}>
                <span>发卡店铺网址（http:// 或 https://）</span>
                <input
                  type="url"
                  maxLength={500}
                  value={storeUrl}
                  onChange={e => setStoreUrl(e.target.value)}
                  placeholder="https://www.ldxp.cn/shop/你的店铺"
                  className={`${controlCls} w-full`}
                  style={controlStyle}
                />
              </label>

              <label className="block text-xs font-medium space-y-1.5" style={{ color: 'var(--earth-ink)' }}>
                <span>前台购卡提示语（选填）</span>
                <input
                  type="text"
                  maxLength={300}
                  value={storeNotice}
                  onChange={e => setStoreNotice(e.target.value)}
                  placeholder="付款后自动发码，复制到上方即可充值"
                  className={`${controlCls} w-full`}
                  style={controlStyle}
                />
              </label>

              {storeFeedback && (
                <p
                  role={storeFeedback.type === 'err' ? 'alert' : 'status'}
                  className={`text-xs ${storeFeedback.type === 'err' ? 'text-red-600' : 'text-emerald-600'}`}
                >
                  {storeFeedback.text}
                </p>
              )}

              <div className="flex items-center justify-between gap-2 pt-1">
                {storeUrl.trim() ? (
                  <a
                    href={storeUrl.trim()}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium hover:underline"
                    style={{ color: 'var(--earth-primary)' }}
                  >
                    预览链接 <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowStoreModal(false)}
                    className={`${controlCls} px-4 font-medium cursor-pointer`}
                    style={controlStyle}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={savingStore}
                    className={`${controlCls} inline-flex items-center gap-1.5 px-5 font-semibold cursor-pointer disabled:opacity-50`}
                    style={primaryBtnStyle}
                  >
                    {savingStore ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    {savingStore ? '保存中…' : '保存配置'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
