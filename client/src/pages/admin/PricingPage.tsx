import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAdminFilters, useAdminScroll } from '../../hooks/useAdminView';
import { getAdminCached } from '../../api/adminCache';
import { adminApi } from '../../api/admin';
import AdminCollection from '../../components/AdminCollection';
import AdminBatch from '../../components/AdminBatch';
import { useEditDraft } from '../../hooks/useEditDraft';
import { priceSource, priceSummary } from '../../utils/adminPricing';
import { isArchivedResolutionPrice, isResolutionPriceKey, pricingResolutionFields } from '../../utils/pricingResolution';
import { ARUNOS_GPT63_ASTRA_REASONING_EFFORTS, ARUNOS_REASONING_EFFORT_LABELS, type ArunosReasoningEffort } from '../../../../shared/arunos';
import {
  Asterisk,
  AudioLines,
  CircleDollarSign,
  Coins,
  Image as ImageIcon,
  MessageSquareText,
  Pencil,
  Plus,
  Search,
  Trash2,
  Video,
  X,
} from 'lucide-react';

type Category = 'all' | 'text' | 'image' | 'video' | 'tts' | 'default' | 'other';
type BillingType = 'all' | 'per_call' | 'per_token' | 'per_second' | 'per_character';

interface PricingRule {
  id: number | null;
  modelPattern: string;
  displayName: string;
  category: Exclude<Category, 'all'>;
  billingType: Exclude<BillingType, 'all'>;
  inputPrice: number;
  outputPrice: number;
  extraParams: Record<string, any>;
  resolutionOptions?: string[];
  reasoningOptions?: string[];
  modelActive: boolean | null;
  configured: boolean;
  inherited: boolean;
}

const categories: { value: Category; label: string; icon: React.ElementType }[] = [
  { value: 'all', label: '全部', icon: Coins },
  { value: 'video', label: '视频', icon: Video },
  { value: 'image', label: '图片', icon: ImageIcon },
  { value: 'tts', label: '语音', icon: AudioLines },
  { value: 'text', label: '文本', icon: MessageSquareText },
  { value: 'default', label: '默认', icon: Asterisk },
];

const billingLabels: Record<string, string> = {
  per_call: '按次计费',
  per_token: '按 Token 计费',
  per_second: '按秒计费',
  per_character: '按字计费',
};

const unitLabels: Record<string, string> = {
  per_call: '/次',
  per_token: '/百万 Token',
  per_second: '/秒',
  per_character: '/字',
};

const pricingUnit = (type: string, category?: string) => type === 'per_call' && category === 'video' ? '/条' : type === 'per_call' && category === 'image' ? '/张' : unitLabels[type];

const categoryLabels: Record<string, string> = {
  text: '文本', image: '图片', video: '视频', tts: '语音', default: '默认', other: '其他',
};

const categoryIcons: Record<string, React.ElementType> = {
  text: MessageSquareText,
  image: ImageIcon,
  video: Video,
  tts: AudioLines,
  default: Asterisk,
  other: Coins,
};

function formatPrice(value: number) {
  return Number(value || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
}

export default function PricingPage({ modelId, onEditingChange }: { modelId?: string; onEditingChange?: (editing: boolean) => void } = {}) {
  const cacheKey = modelId ? `/admin/pricing?${new URLSearchParams({ modelId })}` : '/admin/pricing';
  const [rules, setRules] = useState<PricingRule[]>(() => getAdminCached<PricingRule[]>(cacheKey) || []);
  const [selected, setSelected] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const [loading, setLoading] = useState(() => !getAdminCached(cacheKey));
  useAdminScroll(!loading && !modelId);
  const [saving, setSaving] = useState(false);
  const { edit, setEdit, close: closeEdit, restore, available } = useEditDraft(`pricing:${modelId || 'all'}`, saving || batchBusy);
  const [error, setError] = useState('');
  const { values, setFilter, reset } = useAdminFilters({ search: modelId || '', category: 'all', billing: 'all' }, !modelId);
  const { search, category, billing: billingType } = values;
  const setSearch = (value: string) => setFilter('search', value);
  const setCategory = (value: Category) => setFilter('category', value);
  const setBillingType = (value: BillingType) => setFilter('billing', value);

  const load = async () => {
    setError('');
    try {
      setRules(await adminApi.getPricing(modelId ? { modelId } : undefined));
    } catch (err: any) {
      setError(err.message || '计费规则加载失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  useEffect(() => { onEditingChange?.(Boolean(edit) || saving || batchBusy); }, [edit, saving, batchBusy, onEditingChange]);

  const filteredRules = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return rules.filter(rule => {
      if (modelId) return rule.modelPattern === modelId;
      const matchesSearch = !keyword
        || rule.modelPattern.toLowerCase().includes(keyword)
        || rule.displayName.toLowerCase().includes(keyword);
      return matchesSearch
        && (category === 'all' || rule.category === category)
        && (billingType === 'all' || rule.billingType === billingType);
    });
  }, [rules, search, category, billingType, modelId]);

  const countByCategory = (value: Category) => value === 'all'
    ? rules.length
    : rules.filter(rule => rule.category === value).length;

  const buildReasoningFields = (extraParams: Record<string, any> = {}, options?: string[]) => {
    const stored = extraParams?.reasoningPrices && typeof extraParams.reasoningPrices === 'object' && !Array.isArray(extraParams.reasoningPrices)
      ? extraParams.reasoningPrices as Record<string, { inputPrice?: number; outputPrice?: number }>
      : {};
    const keys = [...new Set([...(options?.length ? options : ARUNOS_GPT63_ASTRA_REASONING_EFFORTS), ...Object.keys(stored)])];
    const values: Record<string, { inputPrice: string | number; outputPrice: string | number }> = {};
    for (const key of keys) {
      const tier = stored[key];
      values[key] = {
        inputPrice: tier && typeof tier.inputPrice === 'number' ? tier.inputPrice : '',
        outputPrice: tier && typeof tier.outputPrice === 'number' ? tier.outputPrice : '',
      };
    }
    return { keys, values };
  };

  const openEdit = (rule: PricingRule) => {
    const resolutionFields = pricingResolutionFields(rule.modelPattern, rule.extraParams || {}, rule.resolutionOptions);
    const reasoningFields = buildReasoningFields(rule.extraParams || {}, rule.reasoningOptions);
    setEdit({
      ...rule,
      extraText: resolutionFields.otherText,
      resolutionKeys: resolutionFields.keys,
      resolutionPrices: resolutionFields.values,
      reasoningKeys: reasoningFields.keys,
      reasoningPrices: reasoningFields.values,
      isNew: !rule.configured,
      lockedModel: Boolean(modelId) || rule.modelActive === true,
    });
  };

  const openNew = () => {
    const rule = rules.find(item => item.modelPattern === modelId);
    if (rule) return openEdit(rule);
    const reasoningFields = buildReasoningFields({});
    setEdit({
      modelPattern: modelId || '',
      lockedModel: Boolean(modelId),
      category: 'video',
      billingType: 'per_call',
      inputPrice: 0,
      outputPrice: 0,
      extraText: '',
      resolutionKeys: [],
      resolutionPrices: {},
      reasoningKeys: reasoningFields.keys,
      reasoningPrices: reasoningFields.values,
      isNew: true,
    });
  };

  const changeModel = (modelPattern: string) => {
    const rule = rules.find(item => item.modelPattern === modelPattern.trim());
    const fields = pricingResolutionFields(modelPattern.trim(), edit.resolutionPrices || {}, rule?.resolutionOptions);
    const reasoningFields = buildReasoningFields(edit.extraParams || {}, rule?.reasoningOptions);
    setEdit({
      ...edit,
      modelPattern,
      resolutionKeys: fields.keys,
      resolutionPrices: fields.values,
      reasoningKeys: reasoningFields.keys,
      reasoningPrices: reasoningFields.values,
    });
  };

  const handleSave = async () => {
    if (!edit || saving) return;
    setError('');
    const modelPattern = String(edit.modelPattern || '').trim();
    const inputPrice = Number(edit.inputPrice);
    const outputPrice = Number(edit.outputPrice);
    if (!modelPattern) return setError('请填写模型标识');
    if (!Number.isFinite(inputPrice) || inputPrice < 0 || !Number.isFinite(outputPrice) || outputPrice < 0) {
      return setError('价格必须是大于或等于 0 的有效数字');
    }

    // The API replaces extraParams entirely. Retired, hidden rates must survive a normal price edit.
    const extraParams: Record<string, any> = {
      ...Object.fromEntries(Object.entries(edit.extraParams || {}).filter(([key]) =>
        isArchivedResolutionPrice(modelPattern, key) && !edit.resolutionKeys?.includes(key))),
      category: edit.category,
    };
    for (const rawLine of String(edit.extraText || '').split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      const separator = line.indexOf(':');
      if (separator <= 0) return setError(`附加价格格式错误：${line}`);
      const key = line.slice(0, separator).trim();
      const value = Number(line.slice(separator + 1).trim());
      if (!key || !Number.isFinite(value) || value < 0) return setError(`附加价格格式错误：${line}`);
      extraParams[key] = value;
    }
    for (const key of edit.resolutionKeys || []) {
      const rawValue = edit.resolutionPrices?.[key];
      if (String(rawValue ?? '').trim() === '') continue;
      const value = Number(rawValue);
      if (!Number.isFinite(value) || value < 0) return setError(`${key} 单价必须是大于或等于 0 的有效数字`);
      extraParams[key] = value;
    }
    if (edit.billingType === 'per_token') {
      const reasoningPrices: Record<string, { inputPrice: number; outputPrice: number }> = {};
      for (const effort of edit.reasoningKeys || []) {
        const tier = edit.reasoningPrices?.[effort];
        const rawIn = String(tier?.inputPrice ?? '').trim();
        const rawOut = String(tier?.outputPrice ?? '').trim();
        if (!rawIn && !rawOut) continue;
        const tierIn = rawIn === '' ? inputPrice : Number(rawIn);
        const tierOut = rawOut === '' ? outputPrice : Number(rawOut);
        if (!Number.isFinite(tierIn) || tierIn < 0 || !Number.isFinite(tierOut) || tierOut < 0) {
          return setError(`推理等级 ${effort} 的输入/输出单价必须是大于或等于 0 的有效数字`);
        }
        reasoningPrices[effort] = { inputPrice: tierIn, outputPrice: tierOut };
      }
      if (Object.keys(reasoningPrices).length > 0) {
        extraParams.reasoningPrices = reasoningPrices;
      }
    }

    setSaving(true);
    try {
      const payload = { modelPattern, billingType: edit.billingType, inputPrice, outputPrice, extraParams };
      if (edit.isNew) await adminApi.createPricing(payload);
      else await adminApi.updatePricing(edit.id, payload);
      setEdit(null);
      await load();
    } catch (err: any) {
      setError(err.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (rule: PricingRule) => {
    if (rule.id === null) return;
    if (!confirm(`确定删除 ${rule.displayName} 的计费规则吗？删除后相关调用将无法报价。`)) return;
    try {
      await adminApi.deletePricing(rule.id);
      await load();
    } catch (err: any) {
      setError(err.message || '删除失败');
    }
  };

  return (
    <div className={modelId ? 'p-4 space-y-4' : 'space-y-4 max-w-[1440px] mx-auto'}>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-[20px] font-semibold tracking-tight text-[var(--lx-text)] flex items-center gap-2">
            <CircleDollarSign className="w-5 h-5 text-[var(--earth-primary)]" />
            {modelId ? '模型计费设置' : '计费设置'}
          </h1>
          <span className="text-xs text-[var(--lx-muted)]">
            {modelId ? `正在管理 ${modelId}` : `共 ${rules.length} 条规则，随启用模型自动同步`}
          </span>
        </div>
        <button type="button" onClick={openNew} className="admin-btn-primary admin-compact-btn inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 text-xs">
          <Plus className="w-3.5 h-3.5" /> 新增计费规则
        </button>
      </header>

      {!modelId && (
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-2.5" aria-label="计费概览">
          {[
            { label: '启用模型', value: rules.filter(rule => rule.modelActive === true).length, helper: '自动同步' },
            { label: '视频模型', value: countByCategory('video'), helper: '按次或按秒' },
            { label: '图片模型', value: countByCategory('image'), helper: '通常按次' },
            { label: '文本与语音', value: countByCategory('text') + countByCategory('tts'), helper: '按量计费' },
          ].map(item => (
            <div key={item.label} className="admin-panel px-3.5 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] text-[var(--lx-muted)]">{item.label}</p>
                <span className="text-[10px] text-[var(--lx-muted)]">{item.helper}</span>
              </div>
              <strong className="block text-xl font-semibold tabular-nums text-[var(--lx-text)] mt-1">{item.value}</strong>
            </div>
          ))}
        </section>
      )}

      {error && (
        <div role="alert" className="px-3.5 py-2.5 rounded-xl border border-red-500/20 bg-red-500/10 text-xs text-red-400">{error}</div>
      )}

      {available && !edit && (
        <div className="admin-panel-subtle px-3.5 py-2 text-xs text-[var(--lx-muted)] flex items-center justify-between gap-3">
          <span>检测到未保存的价格草稿</span>
          <button type="button" onClick={restore} className="admin-btn-ghost admin-compact-btn px-2.5 py-1 text-xs">恢复草稿</button>
        </div>
      )}
      {!modelId && (
        <AdminBatch
          kind="pricing"
          hideWhenEmpty
          onClear={() => setSelected([])}
          items={rules.filter(rule => selected.includes(rule.modelPattern))}
          onBusy={setBatchBusy}
          onDone={async () => { setSelected([]); await load(); }}
        />
      )}
      {loading ? (
        <div className="flex items-center justify-center py-20"><div className="w-7 h-7 border-2 border-[var(--lx-border)] border-t-[var(--earth-primary)] rounded-full animate-spin" /></div>
      ) : (
        <AdminCollection<PricingRule>
          name={'pricing-' + (modelId || 'all')}
          items={filteredRules}
          id={rule => rule.modelPattern}
          selected={selected}
          onSelect={modelId ? undefined : setSelected}
          rowHeight={60}
          minTableWidth={modelId ? 560 : 880}
          toolbarStart={!modelId ? (
            <>
              <div className="relative flex-1 min-w-[180px] max-w-[260px]">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--lx-muted)] pointer-events-none" aria-hidden="true" />
                <input
                  aria-label="搜索模型"
                  value={search}
                  onChange={event => setSearch(event.target.value)}
                  placeholder="搜索模型名称或 ID..."
                  className="admin-input admin-compact-btn w-full pl-8 pr-2.5 py-1 text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center gap-1" aria-label="业务分类筛选">
                {categories.map(item => {
                  const active = category === item.value;
                  return (
                    <button
                      type="button"
                      key={item.value}
                      onClick={() => setCategory(item.value)}
                      aria-pressed={active}
                      className={`admin-compact-btn px-2.5 py-1 rounded-lg border text-xs font-medium whitespace-nowrap transition-colors ${
                        active
                          ? 'bg-[var(--earth-primary-soft)] text-[var(--earth-primary)] border-[var(--earth-primary)]/40'
                          : 'bg-[var(--lx-pill)] text-[var(--lx-muted)] border-[var(--lx-border)] hover:text-[var(--lx-text)]'
                      }`}
                    >
                      {item.label} <span className="tabular-nums opacity-70">{countByCategory(item.value)}</span>
                    </button>
                  );
                })}
              </div>
              <select
                aria-label="计费方式筛选"
                value={billingType}
                onChange={event => setBillingType(event.target.value as BillingType)}
                className="admin-input admin-compact-btn px-2.5 py-1 text-xs cursor-pointer"
              >
                <option value="all">全部计费方式</option>
                <option value="per_call">按次计费</option>
                <option value="per_second">按秒计费</option>
                <option value="per_character">按字计费</option>
                <option value="per_token">按 Token 计费</option>
              </select>
              {(search.trim() || category !== 'all' || billingType !== 'all') && (
                <button type="button" onClick={reset} className="admin-quiet-action admin-compact-btn px-2 py-1 rounded-lg text-xs">清除</button>
              )}
            </>
          ) : undefined}
          emptyState={
            <div className="py-14 text-center">
              <p className="text-sm text-[var(--lx-muted)]">没有匹配的计费规则</p>
              <button type="button" onClick={reset} className="admin-btn-ghost admin-compact-btn mt-3 px-3 py-1 text-xs">清除筛选条件</button>
            </div>
          }
          columns={[
            {
              title: '模型',
              sort: rule => rule.displayName,
              render: rule => (
                <div className="min-w-0">
                  <div className="font-medium text-xs text-[var(--lx-text)] truncate">{rule.displayName}</div>
                  <div className="text-[11px] font-mono text-[var(--lx-muted)] truncate mt-0.5">{rule.modelPattern}</div>
                </div>
              ),
            },
            {
              title: '价格',
              width: modelId ? '160px' : '210px',
              sort: rule => rule.inputPrice,
              render: rule => <span className="text-xs text-[var(--lx-text)] tabular-nums block truncate" title={priceSummary(rule)}>{priceSummary(rule)}</span>,
            },
            {
              title: '来源',
              width: '116px',
              sort: rule => priceSource(rule),
              render: rule => <span className="text-xs text-[var(--lx-muted)] whitespace-nowrap">{priceSource(rule)}</span>,
            },
            {
              title: '操作',
              width: '144px',
              align: 'right',
              render: rule => (
                <div className="inline-flex items-center justify-end gap-0.5 whitespace-nowrap">
                  <button type="button" aria-label={rule.configured ? '编辑' : rule.inherited ? '设置独立价格' : '配置价格'} disabled={batchBusy} onClick={() => openEdit(rule)} className="admin-quiet-action admin-action-btn px-2 py-0.5 rounded-md text-xs font-medium">
                    {rule.configured ? '编辑' : '配置'}
                  </button>
                  {rule.configured && (
                    <button type="button" disabled={batchBusy} onClick={() => handleDelete(rule)} className="admin-quiet-action is-danger admin-action-btn px-2 py-0.5 rounded-md text-xs font-medium">
                      删除
                    </button>
                  )}
                </div>
              ),
            },
          ]}
        >{visibleRules => <div className={modelId ? "pricing-card-grid grid grid-cols-1 gap-4" : "pricing-card-grid grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4"}>
          {visibleRules.map(rule => {
            const Icon = categoryIcons[rule.category] || Coins;
            const extraPrices = Object.entries(rule.extraParams || {}).filter(([key]) => key !== 'category' && key !== 'reasoningPrices' && !isArchivedResolutionPrice(rule.modelPattern, key));
            const reasoningTierEntries = rule.billingType === 'per_token' && rule.extraParams?.reasoningPrices && typeof rule.extraParams.reasoningPrices === 'object'
              ? Object.entries(rule.extraParams.reasoningPrices as Record<string, { inputPrice: number; outputPrice: number }>)
              : [];
            const hasResolutionPrices = extraPrices.some(([key]) => isResolutionPriceKey(key));
            return (
              <article key={`${rule.modelPattern}-${rule.id ?? 'virtual'}`} className="pricing-rule-card rounded-2xl border p-5 flex flex-col min-h-56">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="pricing-rule-icon w-10 h-10 rounded-xl flex items-center justify-center shrink-0">
                      <Icon className="w-5 h-5" strokeWidth={1.8} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap gap-1.5 mb-1.5">
                        <span className="pricing-badge">{categoryLabels[rule.category] || '其他'}</span>
                        <span className="pricing-badge is-soft">{rule.billingType === 'per_call' && rule.category === 'video' ? '按条计费' : billingLabels[rule.billingType]}</span>
                        {rule.inherited && <span className="pricing-badge is-inherited">继承默认</span>}
                        {!rule.configured && !rule.inherited && <span className="pricing-badge is-warning">待配置</span>}
                      </div>
                      <h2 className="text-sm font-bold text-white leading-5 break-words">{rule.displayName}</h2>
                      <code className="block text-[11px] text-zinc-500 mt-1 break-all">{rule.modelPattern}</code>
                    </div>
                  </div>
                </div>

                <div className="mt-5 pt-4 border-t border-white/5 flex-1">
                  {rule.billingType === 'per_token' ? (
                    <div className="grid grid-cols-2 gap-3">
                      <div><p className="text-[10px] text-zinc-500">输入</p><p className="text-lg font-bold tabular-nums text-white mt-1">¥{formatPrice(rule.inputPrice)}</p></div>
                      <div><p className="text-[10px] text-zinc-500">输出</p><p className="text-lg font-bold tabular-nums text-white mt-1">¥{formatPrice(rule.outputPrice)}</p></div>
                    </div>
                  ) : (
                    <div>
                      <p className="text-[10px] text-zinc-500">{hasResolutionPrices ? '规格外兜底单价' : '当前单价'}</p>
                      <p className="text-2xl font-bold tabular-nums text-white mt-1">¥{formatPrice(rule.inputPrice)}<span className="text-xs font-medium text-zinc-500 ml-1">{pricingUnit(rule.billingType, rule.category)}</span></p>
                    </div>
                  )}
                  {(extraPrices.length > 0 || reasoningTierEntries.length > 0) && (
                    <div className="flex flex-wrap gap-1.5 mt-3">
                      {extraPrices.map(([key, value]) => <span key={key} className="pricing-extra-pill">{key} · ¥{formatPrice(Number(value))}</span>)}
                      {reasoningTierEntries.map(([effort, tier]) => (
                        <span key={`reasoning-${effort}`} className="pricing-extra-pill">
                          推理 {effort} · 入 ¥{formatPrice(Number(tier.inputPrice))} / 出 ¥{formatPrice(Number(tier.outputPrice))}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex gap-2 mt-4">
                  <button onClick={() => openEdit(rule)} className="pricing-card-action flex-1 inline-flex items-center justify-center gap-1.5 h-10 rounded-xl border text-xs font-semibold">
                    <Pencil className="w-3.5 h-3.5" /> {rule.configured ? '编辑' : rule.inherited ? '设置独立价格' : '配置价格'}
                  </button>
                  {!modelId && <Link to={"/admin/models?search=" + encodeURIComponent(rule.modelPattern)} className="text-xs px-2">关联模型</Link>}
                  {rule.configured && rule.id !== null && (
                    <button onClick={() => handleDelete(rule)} aria-label={`删除 ${rule.displayName}`} className="pricing-card-action is-danger w-10 h-10 inline-flex items-center justify-center rounded-xl border">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>}</AdminCollection>
      )}

      {edit && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4" onMouseDown={closeEdit}>
          <div role="dialog" aria-modal="true" aria-labelledby="pricing-dialog-title" className="pricing-modal admin-panel p-5 md:p-6 w-full max-w-xl max-h-[92vh] overflow-y-auto shadow-2xl" onMouseDown={event => event.stopPropagation()}>
            {error && <p role="alert" className="mb-4 text-red-500">{error}</p>}
            <div className="flex items-start justify-between gap-4 mb-5">
              <div>
                <h2 id="pricing-dialog-title" className="text-lg font-bold text-white">{edit.isNew ? '新增计费规则' : '编辑计费规则'}</h2>
                <p className="text-xs text-zinc-500 mt-1">保存后，模型列表展示与实际扣费会同时生效。</p>
              </div>
              <button onClick={closeEdit} aria-label="关闭" className="pricing-modal-close w-10 h-10 rounded-xl inline-flex items-center justify-center">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <label htmlFor="pricing-model" className="block text-xs font-semibold text-zinc-400 mb-1.5">模型标识</label>
                <input id="pricing-model" value={edit.modelPattern} onChange={event => changeModel(event.target.value)} disabled={edit.lockedModel} placeholder="例如：seedance-2.5-c1" className="w-full h-11 rounded-xl border px-4 text-sm font-mono focus:outline-none disabled:opacity-70 disabled:cursor-not-allowed" />
                <p className="text-[10px] text-zinc-500 mt-1.5">必须与模型管理或 API 请求中的 model 完全一致；* 仅作为文本 Token 默认规则。</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="pricing-category" className="block text-xs font-semibold text-zinc-400 mb-1.5">业务分类</label>
                  <select id="pricing-category" value={edit.category} onChange={event => setEdit({ ...edit, category: event.target.value })} className="w-full h-11 rounded-xl border px-3 text-sm focus:outline-none">
                    <option value="video">视频</option><option value="image">图片</option><option value="tts">语音</option><option value="text">文本</option><option value="default">默认</option><option value="other">其他</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="pricing-type" className="block text-xs font-semibold text-zinc-400 mb-1.5">计费方式</label>
                  <select id="pricing-type" value={edit.billingType} onChange={event => setEdit({ ...edit, billingType: event.target.value })} className="w-full h-11 rounded-xl border px-3 text-sm focus:outline-none">
                    <option value="per_call">{edit.category === 'video' ? '按条' : edit.category === 'image' ? '按张' : '按次'}</option><option value="per_second">按秒</option><option value="per_character">按字</option><option value="per_token">按 Token</option>
                  </select>
                </div>
              </div>

              <div className={`grid grid-cols-1 ${edit.billingType === 'per_token' ? 'sm:grid-cols-2' : ''} gap-4`}>
                <div>
                  <label htmlFor="pricing-input" className="block text-xs font-semibold text-zinc-400 mb-1.5">{edit.billingType === 'per_token' ? '输入价格（¥/百万 Token）' : `${(edit.resolutionKeys || []).length > 0 ? '规格外兜底单价' : '单价'}（¥${pricingUnit(edit.billingType, edit.category) || ''}）`}</label>
                  <input id="pricing-input" type="number" min="0" step="0.001" value={edit.inputPrice} onChange={event => setEdit({ ...edit, inputPrice: event.target.value })} className="w-full h-11 rounded-xl border px-4 text-sm tabular-nums focus:outline-none" />
                  {(edit.resolutionKeys || []).length > 0 && <p className="text-[10px] text-zinc-500 mt-1.5">仅在请求未匹配下方分辨率时使用。</p>}
                </div>
                {edit.billingType === 'per_token' && (
                  <div>
                    <label htmlFor="pricing-output" className="block text-xs font-semibold text-zinc-400 mb-1.5">输出价格（¥/百万 Token）</label>
                    <input id="pricing-output" type="number" min="0" step="0.001" value={edit.outputPrice} onChange={event => setEdit({ ...edit, outputPrice: event.target.value })} className="w-full h-11 rounded-xl border px-4 text-sm tabular-nums focus:outline-none" />
                  </div>
                )}
              </div>

              {edit.billingType === 'per_token' && (edit.reasoningKeys || []).length > 0 && (
                <fieldset className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
                  <legend className="px-1 text-xs font-semibold text-zinc-300">推理等级分档价（可选，¥/百万 Token）</legend>
                  <div className="space-y-2.5 mt-1">
                    {edit.reasoningKeys.map((effort: string) => (
                      <div key={effort} className="grid grid-cols-1 sm:grid-cols-[8.5rem_1fr_1fr] items-center gap-2">
                        <span className="text-xs font-medium text-zinc-300">
                          {ARUNOS_REASONING_EFFORT_LABELS[effort as ArunosReasoningEffort] || effort}
                        </span>
                        <div className="relative">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[11px] text-zinc-500">入 ¥</span>
                          <input
                            aria-label={`推理 ${effort} 输入单价`}
                            type="number"
                            min="0"
                            step="0.001"
                            value={edit.reasoningPrices?.[effort]?.inputPrice ?? ''}
                            onChange={event => setEdit({
                              ...edit,
                              reasoningPrices: {
                                ...edit.reasoningPrices,
                                [effort]: { ...(edit.reasoningPrices?.[effort] || {}), inputPrice: event.target.value },
                              },
                            })}
                            className="w-full h-9 rounded-lg border pl-10 pr-2.5 text-xs tabular-nums focus:outline-none"
                            placeholder="沿用基础输入价"
                          />
                        </div>
                        <div className="relative">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[11px] text-zinc-500">出 ¥</span>
                          <input
                            aria-label={`推理 ${effort} 输出单价`}
                            type="number"
                            min="0"
                            step="0.001"
                            value={edit.reasoningPrices?.[effort]?.outputPrice ?? ''}
                            onChange={event => setEdit({
                              ...edit,
                              reasoningPrices: {
                                ...edit.reasoningPrices,
                                [effort]: { ...(edit.reasoningPrices?.[effort] || {}), outputPrice: event.target.value },
                              },
                            })}
                            className="w-full h-9 rounded-lg border pl-10 pr-2.5 text-xs tabular-nums focus:outline-none"
                            placeholder="沿用基础输出价"
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                  <p className="text-[10px] text-zinc-500 mt-2.5">留空表示该推理等级沿用上方基础输入/输出价；用户选择对应 reasoning_effort 或 reasoning.effort 时自动按档计费。</p>
                </fieldset>
              )}

              {(edit.resolutionKeys || []).length > 0 && (
                <fieldset className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
                  <legend className="px-1 text-xs font-semibold text-zinc-300">分辨率单价（¥{pricingUnit(edit.billingType, edit.category)}）</legend>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-1">
                    {edit.resolutionKeys.map((resolutionKey: string) => (
                      <div key={resolutionKey}>
                        <label htmlFor={`pricing-resolution-${resolutionKey}`} className="block text-[11px] font-semibold text-zinc-400 mb-1.5">{resolutionKey}</label>
                        <div className="relative">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-zinc-500">¥</span>
                          <input
                            id={`pricing-resolution-${resolutionKey}`}
                            aria-label={`${resolutionKey} 单价`}
                            type="number"
                            min="0"
                            step="0.001"
                            value={edit.resolutionPrices?.[resolutionKey] ?? ''}
                            onChange={event => setEdit({
                              ...edit,
                              resolutionPrices: { ...edit.resolutionPrices, [resolutionKey]: event.target.value },
                            })}
                            className="w-full h-10 rounded-lg border pl-7 pr-3 text-sm tabular-nums focus:outline-none"
                            placeholder="未设置"
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                  <p className="text-[10px] text-zinc-500 mt-2.5">留空表示该分辨率使用上方兜底单价；保存后前台展示和实际扣费同时生效。</p>
                </fieldset>
              )}

              <div>
                <label htmlFor="pricing-extra" className="block text-xs font-semibold text-zinc-400 mb-1.5">其他规格价格（可选）</label>
                <textarea id="pricing-extra" value={edit.extraText} onChange={event => setEdit({ ...edit, extraText: event.target.value })} rows={3} placeholder={'premium: 0.25\nlong_duration: 0.40'} className="w-full rounded-xl border px-4 py-3 text-sm font-mono resize-y focus:outline-none" />
                <p className="text-[10px] text-zinc-500 mt-1.5">{edit.category === 'video' ? '视频报价使用基础单价与分辨率单价。不同固定时长售价的服务请保留独立入口，其他参数不会自动作为时长阶梯价。' : '填写额外配置，每行填写“规格: 单价”。'}</p>
              </div>
            </div>

            <div className="flex gap-3 mt-6">
              <button onClick={closeEdit} className="pricing-secondary-button flex-1 h-11 rounded-xl border text-sm font-semibold">取消</button>
              <button onClick={handleSave} disabled={saving} className="flex-1 h-11 bg-blue-600 hover:bg-blue-500 rounded-xl text-sm font-semibold disabled:opacity-50">
                {saving ? '保存中…' : '保存并立即生效'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
