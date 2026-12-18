import React, { useCallback, useEffect, useState } from 'react';
import { Ban, Check, Copy, Download, ExternalLink, Plus, RefreshCw, Save, Search, Store, Ticket } from 'lucide-react';
import { redemptionCodesApi } from '../../api/redemptionCodes';
import { formatBeijingTime } from '../../../../shared/time';
import type {
  CreateRedemptionBatchResponse,
  RedemptionCodeDisplayStatus,
  RedemptionCodeListResponse,
} from '../../../../shared/redemptionCodes';

const PRESET_AMOUNTS = [10, 20, 50, 100, 200, 500];

const STATUS_META: Record<RedemptionCodeDisplayStatus, { label: string; cls: string }> = {
  unused: { label: '未使用', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  used: { label: '已兑换', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  expired: { label: '已过期', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  void: { label: '已作废', cls: 'bg-zinc-100 text-zinc-500 border-zinc-200' },
};

const inputCls =
  'block w-full border border-[#d6d0c4] bg-white rounded-lg px-3 py-2 text-sm mt-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#53684c]';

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

  // Batch generator state
  const [amount, setAmount] = useState('50');
  const [count, setCount] = useState('10');
  const [prefix, setPrefix] = useState('LX');
  const [note, setNote] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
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
      setStoreFeedback({ type: 'ok', text: saved.storeUrl ? '发卡店铺配置已保存，用户个人中心已即时展示购卡入口。' : '已清空发卡店铺链接，前台购卡按钮已隐藏。' });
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
    } catch (e: any) {
      setError(e?.message || '加载兑换码列表失败');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, search, batchIdFilter, page]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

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
      const isoExpires = expiresAt.trim() ? new Date(expiresAt).toISOString() : null;
      const res = await redemptionCodesApi.adminCreateBatch({
        amount: numAmount,
        count: numCount,
        prefix: prefix.trim() || 'LX',
        note: note.trim(),
        expiresAt: isoExpires,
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
    if (!window.confirm(`确定作废兑换码 ${code} 吗？作废后将无法被兑换。`)) return;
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

  const handleVoidBatch = async (batchId: string) => {
    if (!window.confirm(`确定作废批次 ${batchId} 下所有「未使用」的兑换码吗？已兑换的不受影响。`)) return;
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

  const summary = data?.summary;
  const items = data?.items || [];
  const total = data?.total || 0;

  return (
    <div className="p-5 md:p-8 space-y-6 max-w-[1440px]">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <Ticket className="w-5 h-5 text-[#53684c]" />
            兑换码管理（个人余额充值）
          </h1>
          <p className="text-sm opacity-70 mt-1.5">
            批量生成个人余额充值卡密，可导出至发卡网或直接发放给用户；用户核销后实时入账个人余额并自动写入资金流水。
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadList()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 border border-[#d6d0c4] bg-white rounded-lg px-3.5 py-2 text-sm hover:bg-black/[0.03] disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          刷新
        </button>
      </header>

      {/* Summary Metrics */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3" aria-label="兑换码汇总">
        <div className="rounded-xl border border-[#dfd9cd] bg-white p-4">
          <div className="text-xs opacity-65">未使用（待兑换）</div>
          <div className="mt-1.5 text-xl font-bold text-emerald-700 tabular-nums">
            {summary?.unusedCount ?? 0} <span className="text-xs font-normal">张</span>
          </div>
          <div className="text-xs opacity-70 mt-1 tabular-nums">面额合计 {formatMoney(summary?.unusedAmount ?? 0)}</div>
        </div>
        <div className="rounded-xl border border-[#dfd9cd] bg-white p-4">
          <div className="text-xs opacity-65">已兑换入账</div>
          <div className="mt-1.5 text-xl font-bold text-sky-700 tabular-nums">
            {summary?.usedCount ?? 0} <span className="text-xs font-normal">张</span>
          </div>
          <div className="text-xs opacity-70 mt-1 tabular-nums">已充个人余额 {formatMoney(summary?.usedAmount ?? 0)}</div>
        </div>
        <div className="rounded-xl border border-[#dfd9cd] bg-white p-4">
          <div className="text-xs opacity-65">已过期 / 已作废</div>
          <div className="mt-1.5 text-xl font-bold text-zinc-600 tabular-nums">
            {(summary?.expiredCount ?? 0) + (summary?.voidCount ?? 0)}{' '}
            <span className="text-xs font-normal">张</span>
          </div>
          <div className="text-xs opacity-70 mt-1 tabular-nums">
            过期 {summary?.expiredCount ?? 0} · 作废 {summary?.voidCount ?? 0}
          </div>
        </div>
        <div className="rounded-xl border border-[#dfd9cd] bg-white p-4">
          <div className="text-xs opacity-65">历史总发行</div>
          <div className="mt-1.5 text-xl font-bold tabular-nums">
            {summary?.totalCount ?? 0} <span className="text-xs font-normal">张</span>
          </div>
          <div className="text-xs opacity-70 mt-1">仅支持充值个人账户余额</div>
        </div>
      </section>

      {/* Storefront Config (链动小铺等发卡店铺) */}
      <section className="rounded-xl border border-[#dfd9cd] bg-white p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold text-base flex items-center gap-1.5">
              <Store className="w-4 h-4 text-[#53684c]" />
              发卡店铺入口配置（链动小铺等）
            </h2>
            <p className="text-xs opacity-65 mt-0.5">
              填写链动小铺或其他发卡网店铺链接后，用户个人中心的「兑换码充值」卡片将自动显示「前往购买兑换码」按钮；留空则隐藏。
            </p>
          </div>
          {storeUrl.trim() && (
            <a
              href={storeUrl.trim()}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs font-medium text-[#53684c] hover:underline"
            >
              预览店铺链接 <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </div>
        <form onSubmit={handleSaveStoreConfig} className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-end">
          <label className="text-xs font-medium lg:col-span-5">
            发卡店铺网址（http:// 或 https://）
            <input
              type="url"
              maxLength={500}
              value={storeUrl}
              onChange={e => setStoreUrl(e.target.value)}
              placeholder="例如：https://www.ldxp.cn/shop/你的店铺"
              className={inputCls}
            />
          </label>
          <label className="text-xs font-medium lg:col-span-5">
            前台购卡提示语（选填）
            <input
              type="text"
              maxLength={300}
              value={storeNotice}
              onChange={e => setStoreNotice(e.target.value)}
              placeholder="例如：付款后自动发码，复制到上方即可充值；QQ内若打不开请复制到浏览器"
              className={inputCls}
            />
          </label>
          <button
            type="submit"
            disabled={savingStore}
            className="lg:col-span-2 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#53684c] hover:bg-[#44573e] text-white px-4 py-2 text-sm font-medium h-[38px] disabled:opacity-50"
          >
            {savingStore ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            {savingStore ? '保存中…' : '保存配置'}
          </button>
        </form>
        {storeFeedback && (
          <p
            role={storeFeedback.type === 'err' ? 'alert' : 'status'}
            className={`text-xs ${storeFeedback.type === 'err' ? 'text-red-700' : 'text-emerald-700'}`}
          >
            {storeFeedback.text}
          </p>
        )}
      </section>

      {/* Batch Creation Form */}
      <section className="rounded-xl border border-[#dfd9cd] bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold text-base">批量生成兑换码</h2>
            <p className="text-xs opacity-65 mt-0.5">单次最多生成 500 张，自动采用防混淆字符（不含 0/O/1/I）。</p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {PRESET_AMOUNTS.map(preset => (
              <button
                key={preset}
                type="button"
                onClick={() => setAmount(String(preset))}
                className={`px-2.5 py-1 rounded-md text-xs border transition-colors ${
                  Number(amount) === preset
                    ? 'bg-[#53684c] text-white border-[#53684c]'
                    : 'bg-[#f8f6f0] border-[#dcd5c8] hover:border-[#53684c]'
                }`}
              >
                ¥{preset}
              </button>
            ))}
          </div>
        </div>

        <form onSubmit={handleCreateBatch} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
          <label className="text-xs font-medium">
            单张面额（元）
            <input
              type="number"
              min="0.01"
              max="100000"
              step="0.01"
              required
              value={amount}
              onChange={e => setAmount(e.target.value)}
              className={inputCls}
            />
          </label>
          <label className="text-xs font-medium">
            生成数量（张）
            <input
              type="number"
              min="1"
              max="500"
              step="1"
              required
              value={count}
              onChange={e => setCount(e.target.value)}
              className={inputCls}
            />
          </label>
          <label className="text-xs font-medium">
            前缀（2–6位字母数字）
            <input
              type="text"
              maxLength={6}
              value={prefix}
              onChange={e => setPrefix(e.target.value.toUpperCase())}
              placeholder="LX"
              className={inputCls}
            />
          </label>
          <label className="text-xs font-medium">
            过期时间（选填）
            <input
              type="datetime-local"
              value={expiresAt}
              onChange={e => setExpiresAt(e.target.value)}
              className={inputCls}
            />
          </label>
          <label className="text-xs font-medium">
            批次备注（选填）
            <input
              type="text"
              maxLength={120}
              value={note}
              onChange={e => setNote(e.target.value)}
              placeholder="如：发卡网 50元档"
              className={inputCls}
            />
          </label>
          <button
            type="submit"
            disabled={creating}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#53684c] hover:bg-[#44573e] text-white px-4 py-2 text-sm font-medium h-[38px] disabled:opacity-50"
          >
            {creating ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
            {creating ? '生成中…' : '立即生成'}
          </button>
        </form>

        {createError && (
          <p role="alert" className="text-sm text-red-700">{createError}</p>
        )}

        {createdBatch && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-3" role="status">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm text-emerald-900">
                <strong>已生成批次 {createdBatch.batchId}</strong> · 共 {createdBatch.count} 张，单张{' '}
                {formatMoney(createdBatch.amount)}（总面额 {formatMoney(createdBatch.totalAmount)}）
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void copyText('batch-all', createdBatch.codes.join('\n'))}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-50"
                >
                  {copiedKey === 'batch-all' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedKey === 'batch-all' ? '已复制全部' : '一键复制全部'}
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
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-50"
                >
                  <Download className="w-3.5 h-3.5" /> 导出 TXT（发卡网）
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const csv = [
                      '兑换码,面额(元),批次号,过期时间,备注',
                      ...createdBatch.codes.map(
                        c => `${c},${createdBatch.amount},${createdBatch.batchId},${createdBatch.expiresAt || '永不过期'},"${createdBatch.note.replace(/"/g, '""')}"`,
                      ),
                    ].join('\n');
                    downloadTextFile(
                      `redemption-${createdBatch.batchId}.csv`,
                      csv,
                      'text/csv;charset=utf-8',
                      true,
                    );
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-50"
                >
                  <Download className="w-3.5 h-3.5" /> 导出 CSV
                </button>
              </div>
            </div>
            <textarea
              readOnly
              rows={Math.min(8, Math.max(3, createdBatch.codes.length))}
              value={createdBatch.codes.join('\n')}
              className="w-full rounded-lg border border-emerald-200 bg-white p-2.5 font-mono text-xs text-zinc-800"
            />
          </div>
        )}
      </section>

      {/* Filter Toolbar */}
      <form
        className="flex flex-wrap items-end gap-3 rounded-xl border border-[#dfd9cd] bg-white p-4"
        onSubmit={e => {
          e.preventDefault();
          setPage(1);
          setSearch(searchDraft.trim());
        }}
      >
        <label className="text-xs font-medium">
          状态筛选
          <select
            aria-label="状态筛选"
            value={statusFilter}
            onChange={e => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            className={inputCls}
          >
            <option value="">全部状态</option>
            <option value="unused">未使用</option>
            <option value="used">已兑换</option>
            <option value="expired">已过期</option>
            <option value="void">已作废</option>
          </select>
        </label>
        <label className="text-xs font-medium flex-1 min-w-[200px]">
          关键词搜索
          <div className="relative mt-1">
            <Search className="w-4 h-4 opacity-45 absolute left-3 top-2.5 pointer-events-none" />
            <input
              type="text"
              value={searchDraft}
              onChange={e => setSearchDraft(e.target.value)}
              placeholder="搜索兑换码、批次号、备注或兑换用户邮箱…"
              className="block w-full border border-[#d6d0c4] bg-white rounded-lg pl-9 pr-3 py-2 text-sm"
            />
          </div>
        </label>
        <button
          type="submit"
          className="rounded-lg bg-[#53684c] text-white px-4 py-2 text-sm font-medium h-[38px]"
        >
          查询
        </button>
        <button
          type="button"
          disabled={exportingUnused}
          onClick={() => void handleExportUnusedTxt()}
          title="仅导出当前筛选条件下未使用且未过期的兑换码（一行一个，无 BOM，可直接导入链动小铺）"
          className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 px-3.5 py-2 text-sm font-medium h-[38px] disabled:opacity-50"
        >
          {exportingUnused ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
          {batchIdFilter ? `导出批次 ${batchIdFilter} 未用 TXT` : '导出未用卡密 TXT'}
        </button>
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
            className="rounded-lg border border-[#d6d0c4] px-3.5 py-2 text-sm h-[38px]"
          >
            清空筛选
          </button>
        )}
        {batchIdFilter && (
          <button
            type="button"
            disabled={voidingBatch}
            onClick={() => void handleVoidBatch(batchIdFilter)}
            className="inline-flex items-center gap-1 rounded-lg border border-red-300 bg-red-50 text-red-700 px-3.5 py-2 text-sm h-[38px] disabled:opacity-50"
          >
            <Ban className="w-3.5 h-3.5" />
            作废批次 {batchIdFilter} 未用码
          </button>
        )}
      </form>

      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}

      {/* Table */}
      <div className="overflow-x-auto rounded-xl border border-[#dfd9cd] bg-white">
        <table className="w-full text-sm text-left min-w-[900px]">
          <thead className="bg-black/[0.03] text-xs uppercase tracking-wide opacity-75">
            <tr>
              <th className="p-3">兑换码 / 批次</th>
              <th className="p-3">面额</th>
              <th className="p-3">状态</th>
              <th className="p-3">备注 / 过期时间</th>
              <th className="p-3">兑换人 / 核销时间</th>
              <th className="p-3 text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {!loading &&
              items.map(item => {
                const badge = STATUS_META[item.displayStatus];
                return (
                  <tr key={item.id} className="border-t border-[#ece7dc] hover:bg-black/[0.015] align-top">
                    <td className="p-3">
                      <div className="flex items-center gap-1.5">
                        <code className="font-mono font-semibold text-[13px]">{item.code}</code>
                        <button
                          type="button"
                          onClick={() => void copyText(`row-${item.id}`, item.code)}
                          className="p-1 rounded hover:bg-black/5 opacity-60 hover:opacity-100"
                          title="复制兑换码"
                        >
                          {copiedKey === `row-${item.id}` ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-xs opacity-60">
                        <button
                          type="button"
                          className="underline underline-offset-2 hover:text-[#53684c]"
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
                    <td className="p-3 font-semibold tabular-nums whitespace-nowrap">
                      {formatMoney(item.amount)}
                    </td>
                    <td className="p-3 whitespace-nowrap">
                      <span className={`inline-block px-2 py-0.5 text-xs font-medium rounded-full border ${badge.cls}`}>
                        {badge.label}
                      </span>
                    </td>
                    <td className="p-3 text-xs space-y-1">
                      <div>{item.note || <span className="opacity-45">—</span>}</div>
                      <div className="opacity-60">
                        {item.expiresAt ? `截止 ${formatBeijingTime(item.expiresAt)}` : '永久有效'}
                      </div>
                    </td>
                    <td className="p-3 text-xs space-y-1">
                      {item.redeemedBy ? (
                        <>
                          <div className="font-medium">
                            {item.redeemedByUsername || '用户'} #{item.redeemedBy}
                            {item.redeemedByEmail ? ` (${item.redeemedByEmail})` : ''}
                          </div>
                          <div className="opacity-65">
                            {item.redeemedAt ? formatBeijingTime(item.redeemedAt) : ''}
                            {item.fundLedgerEntryId ? ` · 流水 #${item.fundLedgerEntryId}` : ''}
                          </div>
                        </>
                      ) : (
                        <span className="opacity-45">—</span>
                      )}
                    </td>
                    <td className="p-3 text-right whitespace-nowrap">
                      {item.status === 'unused' ? (
                        <button
                          type="button"
                          disabled={voidingId === item.id}
                          onClick={() => void handleVoidSingle(item.id, item.code)}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1 text-xs text-red-700 hover:bg-red-50 disabled:opacity-40"
                        >
                          <Ban className="w-3 h-3" />
                          {voidingId === item.id ? '作废中…' : '作废'}
                        </button>
                      ) : (
                        <span className="text-xs opacity-40">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
        {loading && <p className="p-8 text-center text-sm opacity-65">正在加载兑换码…</p>}
        {!loading && items.length === 0 && <p className="p-8 text-center text-sm opacity-65">暂无符合条件的兑换码</p>}
      </div>

      {/* Pagination */}
      <div className="flex items-center justify-end gap-3 text-sm">
        <span className="opacity-70">共 {total} 条 · 第 {page} 页</span>
        <button
          type="button"
          disabled={loading || page <= 1}
          onClick={() => setPage(p => p - 1)}
          className="border border-[#d6d0c4] bg-white rounded-lg px-3 py-1.5 disabled:opacity-40"
        >
          上一页
        </button>
        <button
          type="button"
          disabled={loading || page * 30 >= total}
          onClick={() => setPage(p => p + 1)}
          className="border border-[#d6d0c4] bg-white rounded-lg px-3 py-1.5 disabled:opacity-40"
        >
          下一页
        </button>
      </div>
    </div>
  );
}
