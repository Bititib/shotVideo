import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  ListChecks,
  PauseCircle,
  Power,
  RefreshCw,
  Save,
  Search,
  Settings2,
  XCircle,
} from 'lucide-react';
import AdminDrawer from '../../components/AdminDrawer';
import { adminApi } from '../../api/admin';
import { getAdminStale } from '../../api/adminCache';
import type {
  ModelOverviewItem,
  ModelOverviewResponse,
  ModelReadinessStatus,
} from '../../../../shared/modelOverview';

const KIND_LABELS: Record<ModelOverviewItem['primaryKind'], string> = {
  video: '视频',
  image: '图片',
  text: '文本',
  tts: '语音',
  music: '音乐',
  other: '其他',
};

const READINESS_META: Record<ModelReadinessStatus, { label: string; cls: string }> = {
  ready: { label: '可上架', cls: 'bg-emerald-500/15 text-emerald-500 border-emerald-500/25' },
  warning: { label: '待完善', cls: 'bg-amber-500/15 text-amber-500 border-amber-500/25' },
  blocked: { label: '缺条件', cls: 'bg-rose-500/15 text-rose-500 border-rose-500/25' },
  disabled: { label: '已停用', cls: 'bg-[var(--lx-pill)] text-[var(--lx-muted)] border-[var(--lx-border)]' },
};

const BILLING_LABELS: Record<string, string> = {
  per_call: '按次',
  per_second: '按秒',
  per_token: '按百万 Token',
  per_character: '按字',
};

function formatYuan(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `¥${Number(value.toFixed(6))}`;
}

function priceCellText(item: ModelOverviewItem): string {
  if (item.pricing.status === 'missing') return '未定价';
  const unit = item.pricing.billingType === 'per_call'
    ? '/次'
    : item.pricing.billingType === 'per_second'
      ? '/秒'
      : item.pricing.billingType === 'per_character'
        ? '/字'
        : '/百万Tok';
  const base = `${formatYuan(item.pricing.inputPrice)}${unit}`;
  return item.pricing.status === 'inherited' ? `${base} (默认)` : base;
}

export default function ModelOverviewPage() {
  const [data, setData] = useState<ModelOverviewResponse | null>(() => getAdminStale<ModelOverviewResponse>('/admin/model-overview') || null);
  const [loading, setLoading] = useState(() => !getAdminStale('/admin/model-overview'));
  const [error, setError] = useState('');

  const [statusFilter, setStatusFilter] = useState<'all' | ModelReadinessStatus>('all');
  const [missingFilter, setMissingFilter] = useState<'all' | 'channel' | 'price' | 'tier'>('all');
  const [kindFilter, setKindFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [drawerBusy, setDrawerBusy] = useState(false);
  const [drawerMsg, setDrawerMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [billingType, setBillingType] = useState<'per_call' | 'per_second' | 'per_token' | 'per_character'>('per_call');
  const [inputPrice, setInputPrice] = useState('');
  const [outputPrice, setOutputPrice] = useState('0');

  const load = useCallback(async (force = false) => {
    if (!getAdminStale('/admin/model-overview') || force) setLoading(true);
    setError('');
    try {
      const res = await adminApi.getModelOverview({ force });
      setData(res);
    } catch (e: any) {
      setError(e?.message || '加载模型总览失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const items = data?.items || [];
  const selected = useMemo(
    () => (selectedId === null ? null : items.find(i => i.id === selectedId) || null),
    [items, selectedId],
  );

  useEffect(() => {
    if (!selected) return;
    setDrawerMsg(null);
    const defaultBilling = selected.pricing.billingType
      || (selected.primaryKind === 'text' ? 'per_token' : selected.primaryKind === 'tts' ? 'per_character' : 'per_call');
    setBillingType(defaultBilling);
    setInputPrice(selected.pricing.inputPrice !== null ? String(selected.pricing.inputPrice) : '');
    setOutputPrice(selected.pricing.outputPrice !== null ? String(selected.pricing.outputPrice) : '0');
  }, [selected?.id, selected?.pricing.ruleId, selected?.pricing.inputPrice]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter(item => {
      if (statusFilter !== 'all' && item.readiness !== statusFilter) return false;
      if (missingFilter === 'channel' && item.activeChannelCount > 0) return false;
      if (missingFilter === 'price' && item.pricing.status !== 'missing') return false;
      if (missingFilter === 'tier' && item.authorizedTierCount > 0) return false;
      if (kindFilter !== 'all' && item.primaryKind !== kindFilter) return false;
      if (!q) return true;
      const channelText = item.channels.map(c => `${c.name} ${c.type} ${c.upstreamModel || ''}`).join(' ');
      return `${item.displayName} ${item.modelId} ${item.provider} ${channelText}`.toLowerCase().includes(q);
    });
  }, [items, statusFilter, missingFilter, kindFilter, search]);

  useEffect(() => {
    setPage(1);
  }, [statusFilter, missingFilter, kindFilter, search]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const paged = useMemo(
    () => filtered.slice((page - 1) * pageSize, page * pageSize),
    [filtered, page],
  );

  const copyId = async (modelId: string) => {
    try {
      await navigator.clipboard.writeText(modelId);
      setCopiedId(modelId);
      window.setTimeout(() => setCopiedId(cur => (cur === modelId ? null : cur)), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleToggleActive = async (item: ModelOverviewItem) => {
    setDrawerBusy(true);
    setDrawerMsg(null);
    try {
      await adminApi.updateModel(item.id, { isActive: item.isActive ? 0 : 1 });
      await load();
      setDrawerMsg({ type: 'ok', text: item.isActive ? '模型已停用' : '模型已启用' });
    } catch (e: any) {
      setDrawerMsg({ type: 'err', text: e?.message || '切换启停状态失败' });
    } finally {
      setDrawerBusy(false);
    }
  };

  const handleSavePricing = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    const inVal = Number(inputPrice);
    const outVal = Number(outputPrice || '0');
    if (!Number.isFinite(inVal) || inVal < 0) {
      return setDrawerMsg({ type: 'err', text: '请输入有效的单价（≥ 0）' });
    }
    if (!Number.isFinite(outVal) || outVal < 0) {
      return setDrawerMsg({ type: 'err', text: '请输入有效的输出单价（≥ 0）' });
    }

    setDrawerBusy(true);
    setDrawerMsg(null);
    try {
      if (selected.pricing.status === 'configured' && selected.pricing.ruleId) {
        await adminApi.updatePricing(selected.pricing.ruleId, {
          modelPattern: selected.modelId,
          billingType,
          inputPrice: inVal,
          outputPrice: billingType === 'per_token' ? outVal : 0,
          extraParams: selected.pricing.extraParams || {},
        });
      } else {
        await adminApi.createPricing({
          modelPattern: selected.modelId,
          billingType,
          inputPrice: inVal,
          outputPrice: billingType === 'per_token' ? outVal : 0,
          extraParams: {},
        });
      }
      await load();
      setDrawerMsg({ type: 'ok', text: '独立售价已保存' });
    } catch (err: any) {
      setDrawerMsg({ type: 'err', text: err?.message || '保存定价失败' });
    } finally {
      setDrawerBusy(false);
    }
  };

  const handleToggleTier = async (tierId: number, currentlyAllowed: boolean) => {
    if (!selected) return;
    setDrawerBusy(true);
    setDrawerMsg(null);
    try {
      const allTiers = await adminApi.getTiers();
      const targetTier = (allTiers || []).find((t: any) => t.id === tierId);
      if (!targetTier) throw new Error('未找到对应等级配置');
      const existingIds: number[] = Array.isArray(targetTier.models)
        ? targetTier.models.map((m: any) => Number(m.modelId)).filter((n: number) => Number.isInteger(n) && n > 0)
        : [];
      const nextIds = currentlyAllowed
        ? existingIds.filter(id => id !== selected.id)
        : Array.from(new Set([...existingIds, selected.id]));
      await adminApi.updateTier(tierId, { modelIds: nextIds });
      await load();
      setDrawerMsg({ type: 'ok', text: `已${currentlyAllowed ? '取消' : '开启'}「${targetTier.displayName}」授权` });
    } catch (err: any) {
      setDrawerMsg({ type: 'err', text: err?.message || '更新等级授权失败' });
    } finally {
      setDrawerBusy(false);
    }
  };

  const summary = data?.summary;

  return (
    <div className="space-y-4 max-w-[1440px] mx-auto">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <h1 className="text-[20px] font-semibold tracking-tight text-[var(--lx-text)] flex items-center gap-2">
            <ListChecks className="w-5 h-5 text-[var(--earth-primary)] shrink-0" strokeWidth={2} />
            模型总览与上架检查
          </h1>
          <span className="text-xs text-[var(--lx-muted)] hidden md:inline">
            一屏核对渠道、售价、规格、等级与 24h 成功率
          </span>
        </div>
        <button
          type="button"
          onClick={() => void load(true)}
          disabled={loading}
          className="admin-btn-ghost admin-compact-btn inline-flex items-center gap-1.5 px-3 py-1.5 text-xs shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          刷新检查
        </button>
      </header>

      {/* Summary Metric Cards (Click to filter) */}
      <section className="grid grid-cols-2 md:grid-cols-5 gap-2.5" aria-label="上架检查汇总">
        <button
          type="button"
          onClick={() => { setStatusFilter('all'); setMissingFilter('all'); }}
          className={`admin-panel text-left px-3.5 py-2.5 transition-colors ${statusFilter === 'all' && missingFilter === 'all' ? 'ring-1 ring-[var(--earth-primary)] border-[var(--earth-primary)]' : 'hover:border-[var(--lx-border-strong)]'}`}
        >
          <div className="text-[11px] text-[var(--lx-muted)]">全部模型</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--lx-text)]">{summary?.total ?? 0}</div>
        </button>
        <button
          type="button"
          onClick={() => { setStatusFilter('blocked'); setMissingFilter('all'); }}
          className={`admin-panel text-left px-3.5 py-2.5 transition-colors ${statusFilter === 'blocked' ? 'ring-1 ring-rose-500 border-rose-500' : 'hover:border-rose-500/50'}`}
        >
          <div className="text-[11px] text-rose-500 flex items-center gap-1 font-medium"><XCircle className="w-3.5 h-3.5" /> 缺条件</div>
          <div className="mt-1 text-xl font-semibold text-rose-500 tabular-nums">{summary?.blocked ?? 0}</div>
        </button>
        <button
          type="button"
          onClick={() => { setStatusFilter('warning'); setMissingFilter('all'); }}
          className={`admin-panel text-left px-3.5 py-2.5 transition-colors ${statusFilter === 'warning' ? 'ring-1 ring-amber-500 border-amber-500' : 'hover:border-amber-500/50'}`}
        >
          <div className="text-[11px] text-amber-500 flex items-center gap-1 font-medium"><AlertTriangle className="w-3.5 h-3.5" /> 待完善</div>
          <div className="mt-1 text-xl font-semibold text-amber-500 tabular-nums">{summary?.warning ?? 0}</div>
        </button>
        <button
          type="button"
          onClick={() => { setStatusFilter('ready'); setMissingFilter('all'); }}
          className={`admin-panel text-left px-3.5 py-2.5 transition-colors ${statusFilter === 'ready' ? 'ring-1 ring-emerald-500 border-emerald-500' : 'hover:border-emerald-500/50'}`}
        >
          <div className="text-[11px] text-emerald-500 flex items-center gap-1 font-medium"><CheckCircle2 className="w-3.5 h-3.5" /> 可正常上架</div>
          <div className="mt-1 text-xl font-semibold text-emerald-500 tabular-nums">{summary?.ready ?? 0}</div>
        </button>
        <button
          type="button"
          onClick={() => { setStatusFilter('disabled'); setMissingFilter('all'); }}
          className={`admin-panel text-left px-3.5 py-2.5 transition-colors ${statusFilter === 'disabled' ? 'ring-1 ring-[var(--lx-border-strong)] border-[var(--lx-border-strong)]' : 'hover:border-[var(--lx-border-strong)]'}`}
        >
          <div className="text-[11px] text-[var(--lx-muted)] flex items-center gap-1"><PauseCircle className="w-3.5 h-3.5" /> 已停用</div>
          <div className="mt-1 text-xl font-semibold text-[var(--lx-muted)] tabular-nums">{summary?.disabled ?? 0}</div>
        </button>
      </section>

      {error && <p role="alert" className="rounded-xl bg-rose-500/10 border border-rose-500/20 px-3.5 py-2.5 text-xs text-rose-500">{error}</p>}

      {/* Unified Filter + Enterprise Data Table Card */}
      <div className="admin-panel overflow-hidden">
        <div className="px-3.5 py-2.5 border-b border-[var(--lx-border)] flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <label className="relative min-w-[200px] sm:w-[240px]">
              <Search className="w-3.5 h-3.5 text-[var(--lx-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="搜索模型名、ID 或渠道…"
                className="admin-input admin-compact-btn block w-full pl-8 pr-2.5 py-1 text-xs"
              />
            </label>
            <select
              aria-label="按模型类型筛选"
              value={kindFilter}
              onChange={e => setKindFilter(e.target.value)}
              className="admin-input admin-compact-btn px-2.5 py-1 text-xs"
            >
              <option value="all">全部类型</option>
              <option value="video">视频</option>
              <option value="image">图片</option>
              <option value="text">文本</option>
              <option value="tts">语音</option>
              <option value="music">音乐</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => { setMissingFilter(prev => prev === 'channel' ? 'all' : 'channel'); setStatusFilter('all'); }}
              className={`admin-compact-btn px-2.5 py-1 rounded-full text-xs border transition-colors ${
                missingFilter === 'channel'
                  ? 'bg-rose-500/20 text-rose-400 border-rose-500/40 font-medium'
                  : 'bg-[var(--lx-pill)] text-[var(--lx-muted)] border-[var(--lx-border)] hover:text-[var(--lx-text)]'
              }`}
            >
              无渠道 ({summary?.missingChannel ?? 0})
            </button>
            <button
              type="button"
              onClick={() => { setMissingFilter(prev => prev === 'price' ? 'all' : 'price'); setStatusFilter('all'); }}
              className={`admin-compact-btn px-2.5 py-1 rounded-full text-xs border transition-colors ${
                missingFilter === 'price'
                  ? 'bg-rose-500/20 text-rose-400 border-rose-500/40 font-medium'
                  : 'bg-[var(--lx-pill)] text-[var(--lx-muted)] border-[var(--lx-border)] hover:text-[var(--lx-text)]'
              }`}
            >
              未定价 ({summary?.missingPrice ?? 0})
            </button>
            <button
              type="button"
              onClick={() => { setMissingFilter(prev => prev === 'tier' ? 'all' : 'tier'); setStatusFilter('all'); }}
              className={`admin-compact-btn px-2.5 py-1 rounded-full text-xs border transition-colors ${
                missingFilter === 'tier'
                  ? 'bg-rose-500/20 text-rose-400 border-rose-500/40 font-medium'
                  : 'bg-[var(--lx-pill)] text-[var(--lx-muted)] border-[var(--lx-border)] hover:text-[var(--lx-text)]'
              }`}
            >
              未授权 ({summary?.missingTier ?? 0})
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
        <table className="w-full min-w-[1060px] text-[13px] text-left table-fixed">
          <thead className="admin-table-head text-xs font-medium sticky top-0 z-10">
            <tr>
              <th className="px-3.5 py-2.5 w-[28%]">模型 / 规格</th>
              <th className="px-2.5 py-2.5 w-[17%] whitespace-nowrap">上架状态</th>
              <th className="px-2.5 py-2.5 w-[15%]">渠道</th>
              <th className="px-2.5 py-2.5 w-[13%] whitespace-nowrap">售价</th>
              <th className="px-2.5 py-2.5 w-[11%] whitespace-nowrap">等级</th>
              <th className="px-2.5 py-2.5 w-[7%] whitespace-nowrap">24h</th>
              <th className="px-3.5 py-2.5 w-[9%] text-right whitespace-nowrap">操作</th>
            </tr>
          </thead>
          <tbody>
            {!loading &&
              paged.map(item => {
                const badge = READINESS_META[item.readiness];
                const allowedTierNames = item.tiers.filter(t => t.allowed).map(t => t.displayName);
                const specInline = item.spec.exists
                  ? `${item.spec.resolutions.join('/') || '—'}${item.spec.durationLabel ? ` · ${item.spec.durationLabel}` : ''} · 图≤${item.spec.maxImages ?? 0}`
                  : '';
                return (
                  <tr key={item.id} className="admin-table-row align-middle">
                    <td className="px-3.5 py-2.5 min-w-0 overflow-hidden">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--earth-primary-soft)] text-[var(--earth-primary)] font-medium shrink-0">
                          {KIND_LABELS[item.primaryKind]}
                        </span>
                        <strong className="text-xs font-semibold text-[var(--lx-text)] truncate" title={item.displayName}>
                          {item.displayName}
                        </strong>
                      </div>
                      <div className="mt-0.5 flex items-center gap-1 min-w-0">
                        <code className="text-[11px] text-[var(--lx-muted)] font-mono truncate" title={item.modelId}>
                          {item.modelId}
                        </code>
                        <button
                          type="button"
                          onClick={() => void copyId(item.modelId)}
                          className="!min-h-0 h-5 w-5 inline-flex items-center justify-center rounded hover:bg-[var(--lx-pill-hover)] text-[var(--lx-muted)] hover:text-[var(--lx-text)] shrink-0"
                          title="复制模型 ID"
                        >
                          {copiedId === item.modelId ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                        </button>
                      </div>
                      {specInline && (
                        <div className="mt-0.5 text-[10px] text-[var(--lx-muted)] truncate" title={specInline}>
                          {specInline}
                        </div>
                      )}
                    </td>

                    <td className="px-2.5 py-2.5 min-w-0 overflow-hidden">
                      <span className={`inline-block px-2 py-0.5 text-[11px] font-medium rounded-full border whitespace-nowrap ${badge.cls}`}>
                        {badge.label}
                      </span>
                      {item.issues.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {item.issues.slice(0, 2).map((issue, idx) => (
                            <span
                              key={`${issue.code}-${idx}`}
                              className={`text-[10px] px-1.5 py-0.5 rounded border whitespace-nowrap ${
                                issue.severity === 'error'
                                  ? 'bg-rose-500/10 text-rose-500 border-rose-500/20'
                                  : issue.severity === 'warning'
                                    ? 'bg-amber-500/10 text-amber-500 border-amber-500/20'
                                    : 'bg-[var(--lx-pill)] text-[var(--lx-muted)] border-[var(--lx-border)]'
                              }`}
                            >
                              {issue.label}
                            </span>
                          ))}
                          {item.issues.length > 2 && (
                            <span
                              className="text-[10px] px-1 py-0.5 text-[var(--lx-muted)]"
                              title={item.issues.map(i => i.label).join('、')}
                            >
                              +{item.issues.length - 2}
                            </span>
                          )}
                        </div>
                      )}
                    </td>

                    <td className="px-2.5 py-2.5 text-xs min-w-0 overflow-hidden">
                      {item.channels.length === 0 ? (
                        <span className="text-rose-500 font-medium">未绑定</span>
                      ) : (
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-1.5 truncate" title={item.channels.map(c => c.name).join('、')}>
                            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${item.channels[0].active ? 'bg-emerald-500' : 'bg-zinc-500'}`} />
                            <span className={item.channels[0].active ? 'text-[var(--lx-text)] truncate' : 'line-through text-[var(--lx-muted)] truncate'}>
                              {item.channels[0].name}
                            </span>
                          </div>
                          {item.channels.length > 1 && (
                            <div className="text-[10px] text-[var(--lx-muted)]">+{item.channels.length - 1} 个渠道</div>
                          )}
                        </div>
                      )}
                    </td>

                    <td className="px-2.5 py-2.5 text-xs whitespace-nowrap tabular-nums truncate overflow-hidden" title={priceCellText(item)}>
                      <span className={
                        item.pricing.status === 'missing'
                          ? 'text-rose-500 font-semibold'
                          : item.pricing.status === 'inherited'
                            ? 'text-amber-500 font-medium'
                            : 'text-[var(--lx-text)] font-medium'
                      }>
                        {priceCellText(item)}
                      </span>
                    </td>

                    <td className="px-2 py-2.5 text-xs whitespace-nowrap">
                      {item.authorizedTierCount === 0 ? (
                        <span className="text-rose-500 font-medium">未授权</span>
                      ) : (
                        <span
                          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-[var(--lx-pill)] text-[var(--lx-text)] border border-[var(--lx-border)] text-[11px] tabular-nums"
                          title={allowedTierNames.join('、')}
                        >
                          {item.authorizedTierCount}/{item.tiers.length}
                          {item.freeTierAllowed && <span className="text-emerald-500 text-[10px]">·免费</span>}
                        </span>
                      )}
                    </td>

                    <td className="px-2 py-2.5 text-xs whitespace-nowrap tabular-nums">
                      {item.successRate24h.total > 0 && item.successRate24h.rate !== null ? (
                        <span
                          className={`font-semibold ${item.successRate24h.rate >= 95 ? 'text-emerald-500' : item.successRate24h.rate >= 80 ? 'text-amber-500' : 'text-rose-500'}`}
                          title={`成功 ${item.successRate24h.succeeded} / 共 ${item.successRate24h.total}`}
                        >
                          {item.successRate24h.rate}%
                        </span>
                      ) : (
                        <span className="text-[var(--lx-muted)]">—</span>
                      )}
                    </td>

                    <td className="px-3.5 py-2 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setSelectedId(item.id)}
                        className="admin-quiet-action admin-action-btn inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium"
                      >
                        <Settings2 className="w-3 h-3" />
                        配置
                      </button>
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
        </div>
        {loading && <p className="p-10 text-center text-xs text-[var(--lx-muted)]">正在汇总所有模型的上架状态…</p>}
        {!loading && filtered.length === 0 && <p className="p-10 text-center text-xs text-[var(--lx-muted)]">没有符合筛选条件的模型</p>}
        {!loading && filtered.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-t border-[var(--lx-border)] text-xs text-[var(--lx-muted)]">
            <span className="tabular-nums">
              显示 {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, filtered.length)} / 共 {filtered.length} 个模型
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage(p => Math.max(1, p - 1))}
                className="admin-btn-ghost admin-compact-btn px-2.5 py-1 text-xs"
              >
                上一页
              </button>
              <span className="tabular-nums">{page} / {totalPages}</span>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                className="admin-btn-ghost admin-compact-btn px-2.5 py-1 text-xs"
              >
                下一页
              </button>
            </div>
          </div>
        )}
      </div>

      {/* One-Stop Quick-Fix Drawer */}
      {selected && (
        <AdminDrawer
          title={`${selected.displayName} · 一站配置`}
          onClose={() => { if (!drawerBusy) setSelectedId(null); }}
          blocked={drawerBusy}
        >
          <div className="space-y-4 text-sm">
            {/* Header & Status Toggle */}
            <div className="admin-panel-subtle p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={`px-2 py-0.5 text-[11px] font-medium rounded-full border ${READINESS_META[selected.readiness].cls}`}>
                    {READINESS_META[selected.readiness].label}
                  </span>
                  <code className="text-xs font-mono text-[var(--lx-muted)] break-all">{selected.modelId}</code>
                </div>
                {selected.issues.length > 0 && (
                  <p className="text-xs text-[var(--lx-muted)] mt-1.5">
                    待处理：{selected.issues.map(i => i.label).join('、')}
                  </p>
                )}
              </div>
              <button
                type="button"
                disabled={drawerBusy}
                onClick={() => void handleToggleActive(selected)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium text-white disabled:opacity-50 ${
                  selected.isActive ? 'bg-zinc-600 hover:bg-zinc-700' : 'admin-btn-primary'
                }`}
              >
                <Power className="w-3.5 h-3.5" />
                {selected.isActive ? '停用模型' : '启用模型'}
              </button>
            </div>

            {drawerMsg && (
              <p
                role={drawerMsg.type === 'err' ? 'alert' : 'status'}
                className={`rounded-lg border px-3 py-2 text-xs ${
                  drawerMsg.type === 'err'
                    ? 'bg-rose-500/10 border-rose-500/25 text-rose-500'
                    : 'bg-emerald-500/10 border-emerald-500/25 text-emerald-500'
                }`}
              >
                {drawerMsg.text}
              </p>
            )}

            {/* 1. Channels */}
            <section className="admin-panel p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold text-[13px] text-[var(--lx-text)]">1. 绑定渠道</h3>
                <Link to="/admin/channels" className="text-xs text-[var(--earth-primary)] hover:underline inline-flex items-center gap-1">
                  去渠道管理 <ExternalLink className="w-3 h-3" />
                </Link>
              </div>
              {selected.channels.length === 0 ? (
                <p className="text-xs text-rose-500">当前未绑定任何渠道，请先前往「渠道管理」同步或关联该模型。</p>
              ) : (
                <div className="space-y-1.5">
                  {selected.channels.map(ch => (
                    <div key={ch.id} className="flex items-center justify-between gap-2 text-xs rounded-lg border border-[var(--lx-border)] bg-[var(--lx-pill)] px-3 py-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`w-2 h-2 rounded-full shrink-0 ${ch.active ? 'bg-emerald-500' : 'bg-zinc-500'}`} />
                        <span className="font-medium text-[var(--lx-text)] truncate">{ch.name}</span>
                        <span className="text-[var(--lx-muted)]">({ch.type})</span>
                      </div>
                      <code className="text-[11px] text-[var(--lx-muted)] truncate max-w-[180px]">{ch.upstreamModel || selected.modelId}</code>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 2. Quick Pricing */}
            <section className="admin-panel p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold text-[13px] text-[var(--lx-text)]">
                  2. 独立售价
                  <span className="ml-2 text-[11px] font-normal text-[var(--lx-muted)]">
                    当前：{selected.pricing.status === 'configured' ? '独立价' : selected.pricing.status === 'inherited' ? '继承默认' : '未定价'}
                  </span>
                </h3>
                <Link
                  to={`/admin/models?priceModel=${encodeURIComponent(selected.modelId)}`}
                  className="text-xs text-[var(--earth-primary)] hover:underline inline-flex items-center gap-1"
                >
                  高级分辨率定价 <ExternalLink className="w-3 h-3" />
                </Link>
              </div>
              <form onSubmit={handleSavePricing} className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
                <label className="text-xs text-[var(--lx-muted)]">
                  计费方式
                  <select
                    value={billingType}
                    onChange={e => setBillingType(e.target.value as any)}
                    className="admin-input block w-full px-2.5 py-2 text-xs mt-1"
                  >
                    {Object.entries(BILLING_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>{v}</option>
                    ))}
                  </select>
                </label>
                <label className="text-xs text-[var(--lx-muted)]">
                  {billingType === 'per_token' ? '输入单价（¥/百万）' : '单价（¥）'}
                  <input
                    type="number"
                    min="0"
                    step="0.000001"
                    required
                    value={inputPrice}
                    onChange={e => setInputPrice(e.target.value)}
                    className="admin-input block w-full px-2.5 py-2 text-xs mt-1"
                  />
                </label>
                {billingType === 'per_token' ? (
                  <label className="text-xs text-[var(--lx-muted)]">
                    输出单价（¥/百万）
                    <input
                      type="number"
                      min="0"
                      step="0.000001"
                      value={outputPrice}
                      onChange={e => setOutputPrice(e.target.value)}
                      className="admin-input block w-full px-2.5 py-2 text-xs mt-1"
                    />
                  </label>
                ) : (
                  <button
                    type="submit"
                    disabled={drawerBusy}
                    className="admin-btn-primary inline-flex items-center justify-center gap-1 px-3 py-2 text-xs h-[34px]"
                  >
                    <Save className="w-3.5 h-3.5" /> 保存定价
                  </button>
                )}
                {billingType === 'per_token' && (
                  <div className="sm:col-span-3 flex justify-end">
                    <button
                      type="submit"
                      disabled={drawerBusy}
                      className="admin-btn-primary inline-flex items-center gap-1 px-3.5 py-2 text-xs"
                    >
                      <Save className="w-3.5 h-3.5" /> 保存定价
                    </button>
                  </div>
                )}
              </form>
            </section>

            {/* 3. Tier Authorization */}
            <section className="admin-panel p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold text-[13px] text-[var(--lx-text)]">3. 等级授权（勾选即生效）</h3>
                <Link to="/admin/users" className="text-xs text-[var(--earth-primary)] hover:underline inline-flex items-center gap-1">
                  去用户管理 <ExternalLink className="w-3 h-3" />
                </Link>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {selected.tiers.map(tier => (
                  <label
                    key={tier.tierId}
                    className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs cursor-pointer transition-colors ${
                      tier.allowed
                        ? 'border-[var(--earth-primary)] bg-[var(--earth-primary-soft)] text-[var(--lx-text)] font-medium'
                        : 'border-[var(--lx-border)] bg-[var(--lx-pill)] text-[var(--lx-muted)]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={tier.allowed}
                      disabled={drawerBusy}
                      onChange={() => void handleToggleTier(tier.tierId, tier.allowed)}
                    />
                    <span>{tier.displayName}</span>
                    <span className="opacity-60 text-[10px]">({tier.name})</span>
                  </label>
                ))}
              </div>
            </section>

            {/* 4. Spec Summary */}
            <section className="admin-panel p-4 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold text-[13px] text-[var(--lx-text)]">4. 规格参数</h3>
                <Link to="/admin/channels" className="text-xs text-[var(--earth-primary)] hover:underline inline-flex items-center gap-1">
                  去渠道编辑规格 <ExternalLink className="w-3 h-3" />
                </Link>
              </div>
              {selected.spec.exists ? (
                <dl className="grid grid-cols-2 gap-y-1.5 gap-x-3 text-xs">
                  <dt className="text-[var(--lx-muted)]">规格状态</dt>
                  <dd className="text-[var(--lx-text)]">{selected.spec.enabled ? '已启用' : '已停用'}</dd>
                  <dt className="text-[var(--lx-muted)]">分辨率</dt>
                  <dd className="text-[var(--lx-text)]">{selected.spec.resolutions.join(' / ') || '—'}</dd>
                  <dt className="text-[var(--lx-muted)]">比例</dt>
                  <dd className="text-[var(--lx-text)]">{selected.spec.ratios.join(' / ') || '—'}</dd>
                  {selected.spec.durationLabel && (
                    <>
                      <dt className="text-[var(--lx-muted)]">时长</dt>
                      <dd className="text-[var(--lx-text)]">{selected.spec.durationLabel}</dd>
                    </>
                  )}
                  <dt className="text-[var(--lx-muted)]">参考素材上限</dt>
                  <dd className="text-[var(--lx-text)]">图 {selected.spec.maxImages ?? 0} · 视 {selected.spec.maxVideos ?? 0} · 音 {selected.spec.maxAudios ?? 0}</dd>
                  <dt className="text-[var(--lx-muted)]">路由线路数</dt>
                  <dd className="text-[var(--lx-text)]">{selected.spec.routeCount} 条</dd>
                </dl>
              ) : (
                <p className="text-xs text-[var(--lx-muted)]">
                  暂未录入独立规格配置（旧渠道仍按原有适配规则运行；如需统一管理时长与素材上限，可在「渠道管理 → 模型与参数」补充）。
                </p>
              )}
            </section>
          </div>
        </AdminDrawer>
      )}
    </div>
  );
}
