import React, { lazy, Suspense, useEffect, useState } from 'react';
import AdminDrawer from '../../components/AdminDrawer';
import AdminCollection from '../../components/AdminCollection';
import AdminBatch from '../../components/AdminBatch';
import KkVideoRoutingControl from '../../components/KkVideoRoutingControl';
import { KK_VIDEO_MODEL } from '../../../../shared/kkVideoRouting';
import { useEditDraft } from '../../hooks/useEditDraft';
import { priceSource, priceSummary } from '../../utils/adminPricing';
import { Link, useSearchParams } from 'react-router-dom';
import { useAdminFilters, useAdminScroll } from '../../hooks/useAdminView';
import { getAdminStale } from '../../api/adminCache';
import { adminApi } from '../../api/admin';
import { Plus, Cpu, Power, PowerOff, Search, Filter, Clock, CheckCircle2, XCircle } from 'lucide-react';

const PricingPage = lazy(() => import('./PricingPage'));

export default function ModelsPage({ channelId, onEditingChange }: { channelId?: string; onEditingChange?: (editing: boolean) => void } = {}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const [prices, setPrices] = useState<any[]>(() => getAdminStale<any[]>('/admin/pricing?scope=models') || []);
  const [stats, setStats] = useState<Record<number, any>>(() => {
    const cached = getAdminStale<{ items: any[] }>('/admin/models/statistics');
    return cached?.items ? Object.fromEntries(cached.items.map(row => [row.id, row])) : {};
  });
  const [statsError, setStatsError] = useState('');
  const [priceError, setPriceError] = useState('');
  const [priceModel, setPriceModel] = useState<string | null>(null);
  const [priceSearchParams] = useSearchParams();
  const priceTarget = priceSearchParams.get('priceModel');
  useEffect(() => { if (!channelId && priceTarget) setPriceModel(priceTarget); }, [channelId, priceTarget]);
  const [priceEditing, setPriceEditing] = useState(false);
  const [kkRoutingOpen, setKkRoutingOpen] = useState(false);
  const [kkRoutingBusy, setKkRoutingBusy] = useState(false);
  const [models, setModels] = useState<any[]>(() => getAdminStale<any[]>('/admin/models?view=config') || []);
  const [channels, setChannels] = useState<any[]>(() => getAdminStale<any[]>('/admin/channels') || []);
  const { values, setFilter, reset } = useAdminFilters({ channel: channelId || 'all', capability: 'all', search: '' }, !channelId);
  const { channel: selectedChannelId, capability: selectedCap, search: searchQuery } = values;
  const setSelectedChannelId = (value: string) => setFilter('channel', value);
  const setSelectedCap = (value: string) => setFilter('capability', value);
  const setSearchQuery = (value: string) => setFilter('search', value);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [pendingId, setPendingId] = useState<number | null>(null);
  const { edit, setEdit, close: closeEdit, restore, available } = useEditDraft(`models:${channelId || 'all'}`, saving || batchBusy);
  useEffect(() => { onEditingChange?.(Boolean(edit) || Boolean(priceModel) || kkRoutingOpen || batchBusy); }, [edit, priceModel, kkRoutingOpen, batchBusy, onEditingChange]);
  const [loading, setLoading] = useState(() => !getAdminStale('/admin/models?view=config'));
  useAdminScroll(!loading && !channelId);

  const loadPrices = async () => {
    setPriceError('');
    try { setPrices(await adminApi.getPricing({ scope: 'models' })); } catch { setPriceError('价格加载失败'); }
  };
  const loadStats = async () => {
    setStatsError('');
    try { const result = await adminApi.getModelStatistics(); setStats(Object.fromEntries(result.items.map(row => [row.id, row]))); }
    catch { setStatsError('统计暂不可用，模型配置仍可操作'); }
  };

  const load = async () => {
    setError('');
    try {
      const [modelsData, channelsData] = await Promise.all([
        adminApi.getModels(),
        adminApi.getChannels()
      ]);
      setModels(modelsData || []);
      setChannels(channelsData || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : '模型加载失败，请重试');
    }
    setLoading(false);
  };

  useEffect(() => {
    void load().then(() => { void loadPrices(); void loadStats(); });
  }, []);

  const openNew = () => {
    setError('');
    setEdit({ provider: 'google', modelId: '', displayName: '', description: '', apiKey: '', capabilities: ['text'], isActive: 1, isNew: true });
  };
  const openEdit = (m: any) => {
    setError('');
    setEdit({
      ...m,
      description: m.description || '',
      apiKey: '',
      capabilities: Array.isArray(m.capabilities) ? m.capabilities : [],
      isNew: false,
    });
  };

  const handleSave = async () => {
    if (!edit || saving) return;
    const modelId = String(edit.modelId || '').trim();
    const displayName = String(edit.displayName || '').trim();
    if (!modelId) { setError('请填写模型 ID'); return; }
    if (!displayName) { setError('请填写显示名称'); return; }
    setError('');
    setSaving(true);
    try {
      const data: any = {
        provider: edit.provider || 'other',
        modelId,
        displayName,
        description: edit.description || '',
        capabilities: Array.isArray(edit.capabilities) ? edit.capabilities : [],
        isActive: edit.isActive ? 1 : 0,
      };
      if (edit.apiKey) data.apiKey = edit.apiKey;
      if (edit.isNew) { await adminApi.createModel(data); } else { await adminApi.updateModel(edit.id, data); }
      setEdit(null);
      await load();
    } catch (e: any) {
      setError(e?.message || '保存失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: number) => { if (pendingId !== null || !confirm('确定删除此模型？')) return; setPendingId(id); try { await adminApi.deleteModel(id); setModels(rows => rows.filter(row => row.id !== id)); } catch (e: any) { setError(e?.message || '删除失败'); } finally { setPendingId(null); } };

  const toggleActive = async (m: any) => {
    if (pendingId !== null) return;
    setPendingId(m.id);
    try { await adminApi.updateModel(m.id, { isActive: m.isActive ? 0 : 1 }); setModels(rows => rows.map(row => row.id === m.id ? { ...row, isActive: m.isActive ? 0 : 1 } : row)); } catch (e: any) { setError(e?.message || '状态更新失败'); } finally { setPendingId(null); }
  };

  const getChannelModels = (c: any): string[] => {
    try {
      const arr = typeof c.supportedModels === 'string' ? JSON.parse(c.supportedModels) : c.supportedModels;
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  };

  // 过滤模型（空值安全）
  const q = (searchQuery || '').trim().toLowerCase();
  const filteredModels = models.map(m => ({ ...m, ...stats[m.id] })).filter(m => {
    const matchesSearch = q
      ? String(m.displayName || '').toLowerCase().includes(q) ||
        String(m.modelId || '').toLowerCase().includes(q) ||
        String(m.provider || '').toLowerCase().includes(q)
      : true;

    let matchesChannel = true;
    if (selectedChannelId !== 'all') {
      const channel = channels.find(c => String(c.id) === selectedChannelId);
      if (channel) {
        const supported = getChannelModels(channel);
        matchesChannel = supported.includes(m.modelId);
      } else {
        matchesChannel = false;
      }
    }

    let matchesCap = true;
    if (selectedCap !== 'all') {
      const caps = Array.isArray(m.capabilities) ? m.capabilities : [];
      matchesCap = caps.includes(selectedCap);
    }

    return matchesSearch && matchesChannel && matchesCap;
  });
  const hasKkRouting = filteredModels.some(m => m.modelId === KK_VIDEO_MODEL);

  const hasActiveFilter = Boolean(searchQuery.trim() || (!channelId && selectedChannelId !== 'all') || selectedCap !== 'all');

  const getCapBadgeStyle = (cap: string) => {
    switch (cap) {
      case 'text':
        return 'bg-sky-500/10 text-sky-500 border border-sky-500/20';
      case 'image':
        return 'bg-emerald-500/10 text-emerald-500 border border-emerald-500/20';
      case 'image_gen':
        return 'bg-pink-500/10 text-pink-500 border border-pink-500/20';
      case 'video':
        return 'bg-indigo-500/10 text-indigo-500 border border-indigo-500/20';
      case 'tts':
        return 'bg-amber-500/10 text-amber-500 border border-amber-500/20';
      default:
        return 'bg-[var(--lx-pill)] text-[var(--lx-muted)] border border-[var(--lx-border)]';
    }
  };

  const getCapLabel = (cap: string) => {
    switch (cap) {
      case 'text': return '文本';
      case 'image': return '识图';
      case 'image_gen': return '画图';
      case 'video': return '视频';
      case 'tts': return '语音';
      default: return cap;
    }
  };

  const editCaps = Array.isArray(edit?.capabilities) ? edit.capabilities : [];
  const activeCount = models.filter(m => m.isActive).length;

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24">
        <div className="w-7 h-7 border-2 border-[var(--lx-border)] border-t-[var(--earth-primary)] rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className={channelId ? 'space-y-3' : 'space-y-4 max-w-[1440px] mx-auto'}>
      {/* Compact Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-[20px] font-semibold tracking-tight text-[var(--lx-text)] flex items-center gap-2">
            <Cpu className="w-5 h-5 text-[var(--earth-primary)]" />
            模型管理
          </h1>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--lx-pill)] border border-[var(--lx-border)] px-2.5 py-0.5 text-[11px] text-[var(--lx-muted)] tabular-nums">
            <span>共 {models.length}</span>
            <span className="opacity-40">·</span>
            <span className="text-emerald-500 font-medium">{activeCount} 启用</span>
            {models.length - activeCount > 0 && (
              <>
                <span className="opacity-40">·</span>
                <span>{models.length - activeCount} 停用</span>
              </>
            )}
          </span>
        </div>
        <button type="button" onClick={openNew} className="admin-btn-primary admin-compact-btn inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 text-xs">
          <Plus className="w-3.5 h-3.5" /> 添加模型
        </button>
      </div>

      {/* Notices */}
      {error && !edit && (
        <div role="alert" className="rounded-xl bg-red-500/10 border border-red-500/20 px-3.5 py-2.5 text-xs text-red-400 flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={() => void load()} className="admin-btn-ghost admin-compact-btn px-2.5 py-1 text-xs shrink-0">重试</button>
        </div>
      )}
      {available && !edit && (
        <div className="admin-panel-subtle px-3.5 py-2 text-xs text-[var(--lx-muted)] flex items-center justify-between gap-3">
          <span>检测到未保存的模型编辑草稿（密钥需重新输入）</span>
          <button type="button" className="admin-btn-ghost admin-compact-btn px-2.5 py-1 text-xs" onClick={restore}>恢复草稿</button>
        </div>
      )}
      {(statsError || priceError) && (
        <div role="status" className="flex flex-wrap items-center gap-2 text-xs text-amber-500">
          {statsError && (
            <span className="inline-flex items-center gap-2 rounded-lg bg-amber-500/10 border border-amber-500/20 px-2.5 py-1">
              {statsError}
              <button type="button" onClick={() => void loadStats()} className="underline">重试</button>
            </span>
          )}
          {priceError && (
            <span className="inline-flex items-center gap-2 rounded-lg bg-amber-500/10 border border-amber-500/20 px-2.5 py-1">
              {priceError}
              <button type="button" onClick={() => void loadPrices()} className="underline">重试</button>
            </span>
          )}
        </div>
      )}

      {/* Contextual Batch Toolbar (only visible when rows are selected) */}
      <AdminBatch
        kind="models"
        hideWhenEmpty
        items={models.filter(m => selected.includes(String(m.id)))}
        onClear={() => setSelected([])}
        onBusy={setBatchBusy}
        onDone={async () => { setSelected([]); await load(); await loadPrices(); }}
      />

      {/* Unified Filter + Table / Card Collection */}
      <AdminCollection<any>
        name={'models-' + (channelId || 'all')}
        items={filteredModels}
        id={m => String(m.id)}
        selected={selected}
        onSelect={setSelected}
        rowHeight={62}
        minTableWidth={hasKkRouting ? 1060 : 980}
        toolbarStart={
          <>
            <div className="relative flex-1 min-w-[180px] max-w-[300px]">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--lx-muted)] pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="搜索模型名称、ID 或提供商..."
                className="admin-input admin-compact-btn w-full pl-8 pr-2.5 py-1 text-xs"
              />
            </div>
            <div className="inline-flex items-center gap-1.5">
              <Filter className="w-3.5 h-3.5 text-[var(--lx-muted)] shrink-0 hidden sm:block" />
              <select
                aria-label="按渠道筛选"
                value={selectedChannelId}
                disabled={Boolean(channelId)}
                onChange={e => setSelectedChannelId(e.target.value)}
                className="admin-input admin-compact-btn px-2.5 py-1 text-xs cursor-pointer max-w-[150px] disabled:opacity-60"
              >
                <option value="all">所有渠道</option>
                {channels.map(c => (
                  <option key={c.id} value={String(c.id)}>{c.name}</option>
                ))}
              </select>
            </div>
            <select
              aria-label="按能力筛选"
              value={selectedCap}
              onChange={e => setSelectedCap(e.target.value)}
              className="admin-input admin-compact-btn px-2.5 py-1 text-xs cursor-pointer max-w-[116px]"
            >
              <option value="all">所有能力</option>
              <option value="text">文本分析</option>
              <option value="image">图片分析</option>
              <option value="image_gen">图像生成</option>
              <option value="video">视频生成</option>
              <option value="tts">语音合成</option>
            </select>
            {hasActiveFilter && (
              <button type="button" onClick={reset} className="admin-quiet-action admin-compact-btn px-2 py-1 rounded-lg text-xs">
                清除
              </button>
            )}
            {!channelId && selectedChannelId !== 'all' && (
              <Link to={'/admin/channels?id=' + encodeURIComponent(selectedChannelId)} className="admin-btn-ghost admin-compact-btn inline-flex items-center px-2.5 py-1 text-xs">
                查看渠道
              </Link>
            )}
          </>
        }
        emptyState={
          <div className="text-center py-14">
            <p className="text-[var(--lx-muted)] text-sm">没有找到符合筛选条件的模型</p>
            {hasActiveFilter && (
              <button type="button" onClick={reset} className="admin-btn-ghost admin-compact-btn mt-3 px-3 py-1 text-xs">清除筛选条件</button>
            )}
          </div>
        }
        columns={[
          {
            title: '模型',
            sort: m => m.displayName || m.modelId || '',
            render: m => (
              <div className="min-w-0">
                <div className="font-medium text-[var(--lx-text)] text-xs truncate leading-snug" title={m.displayName || m.modelId}>{m.displayName || m.modelId}</div>
                <div className="text-[11px] font-mono text-[var(--lx-muted)] truncate mt-0.5 leading-snug" title={m.modelId}>{m.modelId}</div>
              </div>
            ),
          },
          {
            title: '渠道',
            width: '148px',
            render: m => {
              const names = channels.filter(c => getChannelModels(c).includes(m.modelId)).map(c => c.name);
              const text = names.join('、') || '独立配置';
              return <span className="text-xs text-[var(--lx-muted)] block truncate" title={text}>{text}</span>;
            },
          },
          {
            title: '价格 / 来源',
            width: '168px',
            sort: m => prices.find(p => p.modelPattern === m.modelId)?.inputPrice ?? -1,
            render: m => {
              const rule = prices.find(p => p.modelPattern === m.modelId);
              return (
                <div className="min-w-0">
                  <div className="text-xs text-[var(--lx-text)] truncate leading-snug">{priceSummary(rule)}</div>
                  <div className="text-[11px] text-[var(--lx-muted)] truncate mt-0.5 leading-snug">{priceSource(rule)}</div>
                </div>
              );
            },
          },
          {
            title: '状态 / 统计',
            width: '136px',
            sort: m => Number(Boolean(m.isActive)),
            render: m => {
              const hasCalls = typeof m.totalCalls === 'number';
              return (
                <div className="min-w-0">
                  <div className="inline-flex items-center gap-1.5 text-xs leading-snug">
                    <span className={`w-1.5 h-1.5 rounded-full ${m.isActive ? 'bg-emerald-500' : 'bg-red-500'}`} />
                    <span className={m.isActive ? 'text-emerald-500 font-medium' : 'text-red-400 font-medium'}>{m.isActive ? '启用' : '停用'}</span>
                  </div>
                  <div className="text-[11px] text-[var(--lx-muted)] tabular-nums truncate mt-0.5 leading-snug">
                    {!hasCalls ? '统计加载中' : m.totalCalls === 0 ? '暂无调用' : `${m.totalCalls} 次 · ${m.successRate ?? 0}%`}
                  </div>
                </div>
              );
            },
          },
          {
            title: '操作',
            width: hasKkRouting ? '276px' : '196px',
            align: 'right',
            render: m => (
              <div className="inline-flex items-center justify-end gap-0.5 whitespace-nowrap">
                <button
                  type="button"
                  disabled={pendingId !== null || batchBusy}
                  aria-label={`${m.isActive ? '停用' : '启用'} ${m.displayName || m.modelId}`}
                  onClick={() => toggleActive(m)}
                  className="admin-quiet-action admin-action-btn px-2 py-0.5 rounded-md text-xs font-medium"
                >
                  {m.isActive ? '停用' : '启用'}
                </button>
                <button
                  type="button"
                  disabled={batchBusy}
                  onClick={() => openEdit(m)}
                  className="admin-quiet-action admin-action-btn px-2 py-0.5 rounded-md text-xs font-medium"
                >
                  编辑
                </button>
                <button
                  type="button"
                  disabled={batchBusy}
                  aria-label="管理价格"
                  onClick={() => { setPriceEditing(false); setPriceModel(m.modelId); }}
                  className="admin-quiet-action admin-action-btn px-2 py-0.5 rounded-md text-xs font-medium"
                >
                  价格
                </button>
                {m.modelId === KK_VIDEO_MODEL && (
                  <button type="button" disabled={batchBusy} onClick={() => setKkRoutingOpen(true)} className="admin-quiet-action admin-action-btn px-2 py-0.5 rounded-md text-xs font-medium">
                    分流设置
                  </button>
                )}
                <button
                  type="button"
                  disabled={pendingId !== null || batchBusy}
                  onClick={() => handleDelete(m.id)}
                  className="admin-quiet-action is-danger admin-action-btn px-2 py-0.5 rounded-md text-xs font-medium"
                >
                  删除
                </button>
              </div>
            ),
          },
        ]}>{visibleModels => (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {visibleModels.map(m => {
              const rule = prices.find(p => p.modelPattern === m.modelId);
              const hasCalls = typeof m.totalCalls === 'number';
              return (
                <div
                  key={m.id}
                  className={`admin-panel p-4 flex flex-col justify-between transition-colors hover:border-[var(--lx-border-strong)] ${
                    m.isActive ? '' : 'opacity-70'
                  }`}
                >
                  <div>
                    {/* Header */}
                    <div className="flex items-start justify-between gap-3 mb-3">
                      <div className="min-w-0 flex items-center gap-2.5">
                        <div className="w-9 h-9 rounded-xl bg-[var(--lx-pill)] border border-[var(--lx-border)] flex items-center justify-center shrink-0">
                          <Cpu className="w-4 h-4 text-[var(--earth-primary)]" />
                        </div>
                        <div className="min-w-0">
                          <h3 className="text-sm font-semibold text-[var(--lx-text)] truncate" title={m.displayName || m.modelId}>{m.displayName || m.modelId}</h3>
                          <p className="text-[11px] text-[var(--lx-muted)] font-mono truncate mt-0.5" title={`${m.provider} · ${m.modelId}`}>{m.provider} · {m.modelId}</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={pendingId !== null || batchBusy}
                        aria-label={`${m.isActive ? '停用' : '启用'} ${m.displayName || m.modelId}`}
                        onClick={() => toggleActive(m)}
                        className={`admin-action-btn p-1.5 rounded-lg border shrink-0 transition-colors ${
                          m.isActive
                            ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20 hover:bg-emerald-500/20'
                            : 'bg-red-500/10 text-red-400 border-red-500/20 hover:bg-red-500/20'
                        }`}
                      >
                        {m.isActive ? <Power className="w-3.5 h-3.5" /> : <PowerOff className="w-3.5 h-3.5" />}
                      </button>
                    </div>

                    {m.description && (
                      <div className="mb-3 admin-panel-subtle px-2.5 py-2">
                        <p className="text-xs text-[var(--lx-muted)] leading-relaxed line-clamp-2" title={m.description}>
                          {m.description}
                        </p>
                      </div>
                    )}

                    {/* Capabilities Badges */}
                    <div className="flex flex-wrap gap-1.5 mb-3">
                      {Array.isArray(m.capabilities) && m.capabilities.map((cap: string) => (
                        <span key={cap} className={`px-2 py-0.5 rounded-md text-[10px] font-medium ${getCapBadgeStyle(cap)}`}>
                          {getCapLabel(cap)}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="border-t border-[var(--lx-border)] pt-3 mt-1 space-y-3">
                    <div className="flex items-center justify-between text-[11px] gap-2">
                      <span className="text-[var(--lx-text)] font-medium truncate">{priceSummary(rule)}</span>
                      <span className="text-[var(--lx-muted)] shrink-0">{priceSource(rule)}</span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-[11px]">
                      <div className="admin-panel-subtle px-2.5 py-2 flex flex-col">
                        <span className="text-[var(--lx-muted)] flex items-center gap-1"><Clock className="w-3 h-3 text-amber-500" /> 平均耗时</span>
                        <span className="text-[var(--lx-text)] font-medium text-xs tabular-nums mt-0.5">{hasCalls && m.totalCalls > 0 ? `${m.avgDurationMinutes ?? 0} 分钟` : '—'}</span>
                      </div>
                      <div className="admin-panel-subtle px-2.5 py-2 flex flex-col">
                        <span className="text-[var(--lx-muted)] flex items-center gap-1"><CheckCircle2 className="w-3 h-3 text-emerald-500" /> 成功率</span>
                        <span className="text-emerald-500 font-medium text-xs tabular-nums mt-0.5">{hasCalls && m.totalCalls > 0 ? `${m.successRate ?? 0}%` : '—'}</span>
                      </div>
                      <div className="admin-panel-subtle px-2.5 py-2 flex flex-col">
                        <span className="text-[var(--lx-muted)] flex items-center gap-1"><XCircle className="w-3 h-3 text-red-400" /> 失败率</span>
                        <span className={`${hasCalls && m.failureRate > 0 ? 'text-red-400 font-semibold' : 'text-[var(--lx-muted)]'} text-xs tabular-nums mt-0.5`}>{hasCalls && m.totalCalls > 0 ? `${m.failureRate ?? 0}%` : '—'}</span>
                      </div>
                      <div className="admin-panel-subtle px-2.5 py-2 flex flex-col">
                        <span className="text-[var(--lx-muted)]">累计调用</span>
                        <span className="text-[var(--lx-text)] font-medium text-xs tabular-nums mt-0.5">{hasCalls ? `${m.totalCalls.toLocaleString()} 次` : '—'}</span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-[var(--lx-muted)] px-0.5">
                      <span>状态：<span className={m.isActive ? 'text-emerald-500 font-medium' : 'text-red-400 font-medium'}>{m.isActive ? '启用' : '停用'}</span></span>
                      <span className="truncate max-w-[160px] font-mono">{m.apiKey ? '独立 Key' : '全局 Key'}</span>
                    </div>

                    <div className="flex gap-2 w-full">
                      <button type="button" disabled={batchBusy} onClick={() => openEdit(m)} className="admin-btn-ghost admin-compact-btn flex-1 py-1.5 text-xs">编辑</button>
                      <button type="button" disabled={batchBusy} onClick={() => { setPriceEditing(false); setPriceModel(m.modelId); }} className="admin-btn-ghost admin-compact-btn flex-1 py-1.5 text-xs">管理价格</button>
                      {m.modelId === KK_VIDEO_MODEL && (
                        <button type="button" disabled={batchBusy} onClick={() => setKkRoutingOpen(true)} className="admin-btn-ghost admin-compact-btn flex-1 py-1.5 text-xs">分流设置</button>
                      )}
                      <button type="button" disabled={pendingId !== null || batchBusy} onClick={() => handleDelete(m.id)} className="admin-compact-btn py-1.5 px-3 rounded-lg text-xs font-medium bg-red-500/10 text-red-400 border border-red-500/20 hover:bg-red-500/20 transition-colors">删除</button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}</AdminCollection>

      {kkRoutingOpen && (
        <AdminDrawer title="KK · 分流设置" blocked={kkRoutingBusy} onClose={() => setKkRoutingOpen(false)}>
          <KkVideoRoutingControl disabled={batchBusy} onSaved={load} onBusyChange={setKkRoutingBusy} />
        </AdminDrawer>
      )}

      {priceModel && (
        <AdminDrawer title={priceModel + ' · 价格详情'} blocked={priceEditing} onClose={() => { setPriceModel(null); void loadPrices(); }}>
          <Suspense fallback={<p role="status" className="p-6 text-xs text-[var(--lx-muted)]">正在加载价格…</p>}>
            <PricingPage key={priceModel} modelId={priceModel} onEditingChange={setPriceEditing} />
          </Suspense>
        </AdminDrawer>
      )}

      {/* Edit Modal */}
      {edit && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4" onClick={closeEdit}>
          <div role="dialog" aria-modal="true" aria-label={edit.isNew ? '添加新模型' : `编辑：${edit.displayName || edit.modelId}`} className="admin-panel p-6 w-full max-w-lg shadow-2xl" onClick={e => e.stopPropagation()}>
            <h3 className="text-base font-semibold text-[var(--lx-text)] mb-4">
              {edit.isNew ? '添加新模型' : `编辑：${edit.displayName || edit.modelId}`}
            </h3>
            {error && (
              <p role="alert" className="mb-4 rounded-lg bg-red-500/10 border border-red-500/20 px-3 py-2 text-xs text-red-400">
                {error}
              </p>
            )}
            <div className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs text-[var(--lx-muted)] mb-1.5">供应商</label>
                  <select value={edit.provider} onChange={e => setEdit({ ...edit, provider: e.target.value })} className="admin-input w-full px-3 py-2 text-xs">
                    <option value="google">Google</option>
                    <option value="openai">OpenAI</option>
                    <option value="anthropic">Anthropic</option>
                    <option value="grok">Grok (xAI)</option>
                    <option value="diwdiw">DiwDiw 渠道</option>
                    <option value="newtoken">NewToken</option>
                    <option value="sudashui">SudaShui</option>
                    <option value="pidoi">Pidoi</option>
                    <option value="hmstudio">HM Studio</option>
                    <option value="other">其他</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-[var(--lx-muted)] mb-1.5">模型 ID</label>
                  <input type="text" value={edit.modelId} onChange={e => setEdit({ ...edit, modelId: e.target.value })} placeholder="gemini-2.5-pro" disabled={!edit.isNew} className="admin-input w-full px-3 py-2 text-xs font-mono disabled:opacity-50" />
                </div>
              </div>
              <div>
                <label className="block text-xs text-[var(--lx-muted)] mb-1.5">显示名称</label>
                <input type="text" value={edit.displayName} onChange={e => setEdit({ ...edit, displayName: e.target.value })} placeholder="Gemini 2.5 Pro" className="admin-input w-full px-3 py-2 text-xs" />
              </div>
              <div>
                <label className="block text-xs text-[var(--lx-muted)] mb-1.5">模型描述 / 提示说明（留空则使用默认提示）</label>
                <textarea rows={2} value={edit.description} onChange={e => setEdit({ ...edit, description: e.target.value })} placeholder="支持最多30张图片、10个视频、10个音频参考，4-30秒..." className="admin-input w-full px-3 py-2 text-xs resize-none" />
              </div>
              <div>
                <label className="block text-xs text-[var(--lx-muted)] mb-1.5">API Key（留空 = 使用全局 .env Key）</label>
                <input type="password" value={edit.apiKey} onChange={e => setEdit({ ...edit, apiKey: e.target.value })} placeholder={edit.isNew ? '可选' : '留空表示不修改'} className="admin-input w-full px-3 py-2 text-xs font-mono" />
              </div>
              <div>
                <label className="block text-xs text-[var(--lx-muted)] mb-2">能力</label>
                <div className="flex flex-wrap gap-2">
                  {['text', 'image', 'image_gen', 'video', 'tts'].map(cap => {
                    const active = editCaps.includes(cap);
                    return (
                      <button
                        type="button"
                        key={cap}
                        onClick={() => setEdit({ ...edit, capabilities: active ? editCaps.filter((c: string) => c !== cap) : [...editCaps, cap] })}
                        className={`admin-compact-btn px-3 py-1 rounded-lg text-xs border transition-colors ${
                          active
                            ? 'bg-[var(--earth-primary-soft)] text-[var(--earth-primary)] border-[var(--earth-primary)]/40 font-medium'
                            : 'bg-[var(--lx-pill)] text-[var(--lx-muted)] border-[var(--lx-border)] hover:text-[var(--lx-text)]'
                        }`}
                      >
                        {cap === 'text' ? '文本分析' : cap === 'image' ? '图片分析' : cap === 'image_gen' ? '图像生成' : cap === 'tts' ? '语音合成' : '视频生成'}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
            <div className="flex gap-2.5 mt-6">
              <button type="button" onClick={closeEdit} className="admin-btn-ghost flex-1 py-2 text-xs">取消</button>
              <button type="button" disabled={saving} onClick={handleSave} className="admin-btn-primary flex-1 py-2 text-xs">{saving ? '保存中…' : '保存'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
