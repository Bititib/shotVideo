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
  ready: { label: '可正常上架', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  warning: { label: '待完善', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  blocked: { label: '缺条件', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
  disabled: { label: '已停用', cls: 'bg-zinc-100 text-zinc-600 border-zinc-200' },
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
  const [data, setData] = useState<ModelOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [statusFilter, setStatusFilter] = useState<'all' | ModelReadinessStatus>('all');
  const [missingFilter, setMissingFilter] = useState<'all' | 'channel' | 'price' | 'tier'>('all');
  const [kindFilter, setKindFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // One-stop drawer state
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [drawerBusy, setDrawerBusy] = useState(false);
  const [drawerMsg, setDrawerMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Inline pricing editor in drawer
  const [billingType, setBillingType] = useState<'per_call' | 'per_second' | 'per_token' | 'per_character'>('per_call');
  const [inputPrice, setInputPrice] = useState('');
  const [outputPrice, setOutputPrice] = useState('0');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await adminApi.getModelOverview();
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
    <div className="p-5 md:p-8 space-y-5 max-w-[1480px]">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <ListChecks className="w-5 h-5 text-[#53684c]" />
            模型总览与上架检查
          </h1>
          <p className="text-sm opacity-70 mt-1.5">
            一屏查看每个模型的渠道绑定、独立售价、规格参数、等级授权和 24h 成功率；点击任意模型「一站配置」即可补齐缺项。
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6d0c4] bg-white px-3.5 py-2 text-sm hover:bg-black/[0.03] disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          刷新检查
        </button>
      </header>

      {/* Summary Cards (Click to filter) */}
      <section className="grid grid-cols-2 md:grid-cols-5 gap-3" aria-label="上架检查汇总">
        <button
          type="button"
          onClick={() => { setStatusFilter('all'); setMissingFilter('all'); }}
          className={`text-left rounded-xl border p-4 bg-white transition-colors ${statusFilter === 'all' && missingFilter === 'all' ? 'border-[#53684c] ring-1 ring-[#53684c]' : 'border-[#dfd9cd] hover:border-[#b9b09f]'}`}
        >
          <div className="text-xs opacity-65">全部模型</div>
          <div className="mt-1 text-2xl font-bold tabular-nums">{summary?.total ?? 0}</div>
        </button>
        <button
          type="button"
          onClick={() => { setStatusFilter('blocked'); setMissingFilter('all'); }}
          className={`text-left rounded-xl border p-4 bg-white transition-colors ${statusFilter === 'blocked' ? 'border-rose-500 ring-1 ring-rose-500' : 'border-[#dfd9cd] hover:border-rose-300'}`}
        >
          <div className="text-xs text-rose-700 flex items-center gap-1"><XCircle className="w-3.5 h-3.5" /> 缺条件（不可用）</div>
          <div className="mt-1 text-2xl font-bold text-rose-700 tabular-nums">{summary?.blocked ?? 0}</div>
        </button>
        <button
          type="button"
          onClick={() => { setStatusFilter('warning'); setMissingFilter('all'); }}
          className={`text-left rounded-xl border p-4 bg-white transition-colors ${statusFilter === 'warning' ? 'border-amber-500 ring-1 ring-amber-500' : 'border-[#dfd9cd] hover:border-amber-300'}`}
        >
          <div className="text-xs text-amber-700 flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5" /> 待完善（有提示）</div>
          <div className="mt-1 text-2xl font-bold text-amber-700 tabular-nums">{summary?.warning ?? 0}</div>
        </button>
        <button
          type="button"
          onClick={() => { setStatusFilter('ready'); setMissingFilter('all'); }}
          className={`text-left rounded-xl border p-4 bg-white transition-colors ${statusFilter === 'ready' ? 'border-emerald-600 ring-1 ring-emerald-600' : 'border-[#dfd9cd] hover:border-emerald-300'}`}
        >
          <div className="text-xs text-emerald-700 flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" /> 可正常上架</div>
          <div className="mt-1 text-2xl font-bold text-emerald-700 tabular-nums">{summary?.ready ?? 0}</div>
        </button>
        <button
          type="button"
          onClick={() => { setStatusFilter('disabled'); setMissingFilter('all'); }}
          className={`text-left rounded-xl border p-4 bg-white transition-colors ${statusFilter === 'disabled' ? 'border-zinc-500 ring-1 ring-zinc-500' : 'border-[#dfd9cd] hover:border-zinc-400'}`}
        >
          <div className="text-xs opacity-65 flex items-center gap-1"><PauseCircle className="w-3.5 h-3.5" /> 已停用</div>
          <div className="mt-1 text-2xl font-bold text-zinc-600 tabular-nums">{summary?.disabled ?? 0}</div>
        </button>
      </section>

      {/* Quick missing-item filter pills & search */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#dfd9cd] bg-white p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs opacity-60 mr-1">快速定位：</span>
          <button
            type="button"
            onClick={() => { setMissingFilter(prev => prev === 'channel' ? 'all' : 'channel'); setStatusFilter('all'); }}
            className={`px-2.5 py-1 rounded-full text-xs border ${missingFilter === 'channel' ? 'bg-rose-600 text-white border-rose-600' : 'bg-[#f8f6f0] border-[#dcd5c8]'}`}
          >
            无启用渠道 ({summary?.missingChannel ?? 0})
          </button>
          <button
            type="button"
            onClick={() => { setMissingFilter(prev => prev === 'price' ? 'all' : 'price'); setStatusFilter('all'); }}
            className={`px-2.5 py-1 rounded-full text-xs border ${missingFilter === 'price' ? 'bg-rose-600 text-white border-rose-600' : 'bg-[#f8f6f0] border-[#dcd5c8]'}`}
          >
            未定价 ({summary?.missingPrice ?? 0})
          </button>
          <button
            type="button"
            onClick={() => { setMissingFilter(prev => prev === 'tier' ? 'all' : 'tier'); setStatusFilter('all'); }}
            className={`px-2.5 py-1 rounded-full text-xs border ${missingFilter === 'tier' ? 'bg-rose-600 text-white border-rose-600' : 'bg-[#f8f6f0] border-[#dcd5c8]'}`}
          >
            未授权等级 ({summary?.missingTier ?? 0})
          </button>
          <select
            aria-label="按模型类型筛选"
            value={kindFilter}
            onChange={e => setKindFilter(e.target.value)}
            className="border border-[#d6d0c4] bg-white rounded-lg px-2.5 py-1 text-xs"
          >
            <option value="all">全部类型</option>
            <option value="video">视频</option>
            <option value="image">图片</option>
            <option value="text">文本</option>
            <option value="tts">语音</option>
            <option value="music">音乐</option>
          </select>
        </div>

        <label className="relative flex-1 min-w-[220px] max-w-[340px]">
          <Search className="w-4 h-4 opacity-45 absolute left-3 top-2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="搜索模型名、ID 或渠道名…"
            className="block w-full border border-[#d6d0c4] bg-white rounded-lg pl-9 pr-3 py-1.5 text-sm"
          />
        </label>
      </section>

      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}

      {/* Overview Table */}
      <div className="overflow-x-auto rounded-xl border border-[#dfd9cd] bg-white">
        <table className="w-full text-sm text-left min-w-[1040px]">
          <thead className="bg-black/[0.03] text-xs opacity-75">
            <tr>
              <th className="p-3">模型 / ID</th>
              <th className="p-3">上架检查</th>
              <th className="p-3">绑定渠道</th>
              <th className="p-3">售价</th>
              <th className="p-3">规格</th>
              <th className="p-3">授权等级</th>
              <th className="p-3">24h 成功率</th>
              <th className="p-3 text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {!loading &&
              filtered.map(item => {
                const badge = READINESS_META[item.readiness];
                return (
                  <tr key={item.id} className="border-t border-[#ece7dc] hover:bg-black/[0.015] align-top">
                    <td className="p-3 max-w-[260px]">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#f1ede4] text-[#53684c] font-medium">
                          {KIND_LABELS[item.primaryKind]}
                        </span>
                        <strong className="text-[13px] break-all">{item.displayName}</strong>
                      </div>
                      <div className="mt-1 flex items-center gap-1">
                        <code className="text-[11px] opacity-65 font-mono break-all">{item.modelId}</code>
                        <button
                          type="button"
                          onClick={() => void copyId(item.modelId)}
                          className="p-0.5 rounded hover:bg-black/5 opacity-55 hover:opacity-100 shrink-0"
                          title="复制模型 ID"
                        >
                          {copiedId === item.modelId ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                        </button>
                      </div>
                    </td>

                    <td className="p-3">
                      <span className={`inline-block px-2 py-0.5 text-xs font-medium rounded-full border ${badge.cls}`}>
                        {badge.label}
                      </span>
                      {item.issues.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1 max-w-[200px]">
                          {item.issues.map((issue, idx) => (
                            <span
                              key={`${issue.code}-${idx}`}
                              className={`text-[10px] px-1.5 py-0.5 rounded border ${
                                issue.severity === 'error'
                                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                                  : issue.severity === 'warning'
                                    ? 'bg-amber-50 text-amber-700 border-amber-200'
                                    : 'bg-zinc-50 text-zinc-600 border-zinc-200'
                              }`}
                            >
                              {issue.label}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>

                    <td className="p-3 text-xs space-y-1 max-w-[210px]">
                      {item.channels.length === 0 ? (
                        <span className="text-rose-600 font-medium">未绑定</span>
                      ) : (
                        item.channels.slice(0, 3).map(ch => (
                          <div key={ch.id} className="flex items-center gap-1.5 truncate" title={`${ch.name} (${ch.type})${ch.upstreamModel ? ` → ${ch.upstreamModel}` : ''}`}>
                            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${ch.active ? 'bg-emerald-500' : 'bg-zinc-400'}`} />
                            <span className={ch.active ? '' : 'line-through opacity-55'}>{ch.name}</span>
                          </div>
                        ))
                      )}
                      {item.channels.length > 3 && (
                        <div className="opacity-55">+{item.channels.length - 3} 个渠道</div>
                      )}
                    </td>

                    <td className="p-3 text-xs whitespace-nowrap">
                      <span className={item.pricing.status === 'missing' ? 'text-rose-600 font-semibold' : item.pricing.status === 'inherited' ? 'text-amber-700' : 'font-medium'}>
                        {priceCellText(item)}
                      </span>
                    </td>

                    <td className="p-3 text-xs max-w-[160px]">
                      {item.spec.exists ? (
                        <div className="space-y-0.5">
                          <div>{item.spec.resolutions.join('/') || '—'}{item.spec.durationLabel ? ` · ${item.spec.durationLabel}` : ''}</div>
                          <div className="opacity-60">
                            图≤{item.spec.maxImages ?? 0}
                            {item.spec.kind === 'video' ? ` 视≤${item.spec.maxVideos ?? 0} 音≤${item.spec.maxAudios ?? 0}` : ''}
                          </div>
                        </div>
                      ) : (
                        <span className="opacity-50">{item.primaryKind === 'video' || item.primaryKind === 'image' ? '未配规格' : '通用'}</span>
                      )}
                    </td>

                    <td className="p-3 text-xs max-w-[150px]">
                      {item.authorizedTierCount === 0 ? (
                        <span className="text-rose-600 font-medium">无等级可用</span>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {item.tiers.filter(t => t.allowed).map(t => (
                            <span key={t.tierId} className="px-1.5 py-0.5 rounded bg-[#f1ede4] text-[#3f5135] text-[10px]">
                              {t.displayName}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>

                    <td className="p-3 text-xs whitespace-nowrap tabular-nums">
                      {item.successRate24h.total > 0 && item.successRate24h.rate !== null ? (
                        <div>
                          <span className={`font-semibold ${item.successRate24h.rate >= 95 ? 'text-emerald-700' : item.successRate24h.rate >= 80 ? 'text-amber-700' : 'text-rose-700'}`}>
                            {item.successRate24h.rate}%
                          </span>
                          <div className="text-[10px] opacity-60">
                            {item.successRate24h.succeeded}/{item.successRate24h.total}
                          </div>
                        </div>
                      ) : (
                        <span className="opacity-45">暂无样本</span>
                      )}
                    </td>

                    <td className="p-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setSelectedId(item.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#c9c0ae] bg-[#f8f6f0] hover:bg-[#ece7dc] px-3 py-1.5 text-xs font-medium text-[#3f5135]"
                      >
                        <Settings2 className="w-3.5 h-3.5" />
                        一站配置
                      </button>
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
        {loading && <p className="p-8 text-center text-sm opacity-65">正在汇总所有模型的上架状态…</p>}
        {!loading && filtered.length === 0 && <p className="p-8 text-center text-sm opacity-65">没有符合筛选条件的模型</p>}
      </div>

      {/* One-Stop Quick-Fix Drawer */}
      {selected && (
        <AdminDrawer
          title={`${selected.displayName} · 一站配置`}
          onClose={() => { if (!drawerBusy) setSelectedId(null); }}
          busy={drawerBusy}
        >
          <div className="space-y-5 text-sm">
            {/* Header & Status Toggle */}
            <div className="rounded-xl border border-[#dfd9cd] bg-[#f8f6f0] p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={`px-2 py-0.5 text-xs font-medium rounded-full border ${READINESS_META[selected.readiness].cls}`}>
                    {READINESS_META[selected.readiness].label}
                  </span>
                  <code className="text-xs font-mono opacity-75 break-all">{selected.modelId}</code>
                </div>
                {selected.issues.length > 0 && (
                  <p className="text-xs opacity-70 mt-1.5">
                    检查项：{selected.issues.map(i => i.label).join('、')}
                  </p>
                )}
              </div>
              <button
                type="button"
                disabled={drawerBusy}
                onClick={() => void handleToggleActive(selected)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium text-white disabled:opacity-50 ${
                  selected.isActive ? 'bg-zinc-600 hover:bg-zinc-700' : 'bg-[#53684c] hover:bg-[#44573e]'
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
                    ? 'bg-rose-50 border-rose-200 text-rose-700'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-700'
                }`}
              >
                {drawerMsg.text}
              </p>
            )}

            {/* 1. Channels */}
            <section className="rounded-xl border border-[#dfd9cd] bg-white p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold text-sm">1. 绑定渠道</h3>
                <Link to="/admin/channels" className="text-xs text-[#53684c] hover:underline inline-flex items-center gap-1">
                  去渠道管理 <ExternalLink className="w-3 h-3" />
                </Link>
              </div>
              {selected.channels.length === 0 ? (
                <p className="text-xs text-rose-600">当前未绑定任何渠道，请先前往「渠道管理」同步或关联该模型。</p>
              ) : (
                <div className="space-y-1.5">
                  {selected.channels.map(ch => (
                    <div key={ch.id} className="flex items-center justify-between gap-2 text-xs rounded-lg border border-[#ece7dc] px-3 py-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`w-2 h-2 rounded-full shrink-0 ${ch.active ? 'bg-emerald-500' : 'bg-zinc-400'}`} />
                        <span className="font-medium truncate">{ch.name}</span>
                        <span className="opacity-55">({ch.type})</span>
                      </div>
                      <code className="text-[11px] opacity-70 truncate max-w-[180px]">{ch.upstreamModel || selected.modelId}</code>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 2. Quick Pricing */}
            <section className="rounded-xl border border-[#dfd9cd] bg-white p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold text-sm">
                  2. 独立售价
                  <span className="ml-2 text-[11px] font-normal opacity-65">
                    当前：{selected.pricing.status === 'configured' ? '已配置独立价' : selected.pricing.status === 'inherited' ? '继承默认规则' : '未定价'}
                  </span>
                </h3>
                <Link
                  to={`/admin/models?priceModel=${encodeURIComponent(selected.modelId)}`}
                  className="text-xs text-[#53684c] hover:underline inline-flex items-center gap-1"
                >
                  高级分辨率定价 <ExternalLink className="w-3 h-3" />
                </Link>
              </div>
              <form onSubmit={handleSavePricing} className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
                <label className="text-xs">
                  计费方式
                  <select
                    value={billingType}
                    onChange={e => setBillingType(e.target.value as any)}
                    className="block w-full border border-[#d6d0c4] bg-white rounded-lg px-2.5 py-2 text-xs mt-1"
                  >
                    {Object.entries(BILLING_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>{v}</option>
                    ))}
                  </select>
                </label>
                <label className="text-xs">
                  {billingType === 'per_token' ? '输入单价（¥/百万）' : '单价（¥）'}
                  <input
                    type="number"
                    min="0"
                    step="0.000001"
                    required
                    value={inputPrice}
                    onChange={e => setInputPrice(e.target.value)}
                    className="block w-full border border-[#d6d0c4] bg-white rounded-lg px-2.5 py-2 text-xs mt-1"
                  />
                </label>
                {billingType === 'per_token' ? (
                  <label className="text-xs">
                    输出单价（¥/百万）
                    <input
                      type="number"
                      min="0"
                      step="0.000001"
                      value={outputPrice}
                      onChange={e => setOutputPrice(e.target.value)}
                      className="block w-full border border-[#d6d0c4] bg-white rounded-lg px-2.5 py-2 text-xs mt-1"
                    />
                  </label>
                ) : (
                  <button
                    type="submit"
                    disabled={drawerBusy}
                    className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#53684c] hover:bg-[#44573e] text-white px-3 py-2 text-xs font-medium h-[34px] disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" /> 保存定价
                  </button>
                )}
                {billingType === 'per_token' && (
                  <div className="sm:col-span-3 flex justify-end">
                    <button
                      type="submit"
                      disabled={drawerBusy}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#53684c] hover:bg-[#44573e] text-white px-3.5 py-2 text-xs font-medium disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" /> 保存定价
                    </button>
                  </div>
                )}
              </form>
            </section>

            {/* 3. Tier Authorization */}
            <section className="rounded-xl border border-[#dfd9cd] bg-white p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold text-sm">3. 等级授权（勾选即生效）</h3>
                <Link to="/admin/tiers" className="text-xs text-[#53684c] hover:underline inline-flex items-center gap-1">
                  去等级配置 <ExternalLink className="w-3 h-3" />
                </Link>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {selected.tiers.map(tier => (
                  <label
                    key={tier.tierId}
                    className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs cursor-pointer transition-colors ${
                      tier.allowed ? 'border-[#53684c] bg-[#edf1e7] text-[#3f5135]' : 'border-[#ece7dc] bg-white'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={tier.allowed}
                      disabled={drawerBusy}
                      onChange={() => void handleToggleTier(tier.tierId, tier.allowed)}
                    />
                    <span className="font-medium">{tier.displayName}</span>
                    <span className="opacity-55 text-[10px]">({tier.name})</span>
                  </label>
                ))}
              </div>
            </section>

            {/* 4. Spec Summary */}
            <section className="rounded-xl border border-[#dfd9cd] bg-white p-4 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold text-sm">4. 规格参数</h3>
                <Link to="/admin/channels" className="text-xs text-[#53684c] hover:underline inline-flex items-center gap-1">
                  去渠道编辑规格 <ExternalLink className="w-3 h-3" />
                </Link>
              </div>
              {selected.spec.exists ? (
                <dl className="grid grid-cols-2 gap-y-1.5 gap-x-3 text-xs">
                  <dt className="opacity-60">规格状态</dt>
                  <dd>{selected.spec.enabled ? '已启用' : '已停用'}</dd>
                  <dt className="opacity-60">分辨率</dt>
                  <dd>{selected.spec.resolutions.join(' / ') || '—'}</dd>
                  <dt className="opacity-60">比例</dt>
                  <dd>{selected.spec.ratios.join(' / ') || '—'}</dd>
                  {selected.spec.durationLabel && (
                    <>
                      <dt className="opacity-60">时长</dt>
                      <dd>{selected.spec.durationLabel}</dd>
                    </>
                  )}
                  <dt className="opacity-60">参考素材上限</dt>
                  <dd>图 {selected.spec.maxImages ?? 0} · 视 {selected.spec.maxVideos ?? 0} · 音 {selected.spec.maxAudios ?? 0}</dd>
                  <dt className="opacity-60">路由线路数</dt>
                  <dd>{selected.spec.routeCount} 条</dd>
                </dl>
              ) : (
                <p className="text-xs opacity-65">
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
