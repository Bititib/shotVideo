import React, { useEffect, useState } from 'react';
import { adminApi } from '../../api/admin';
import { getAdminStale } from '../../api/adminCache';
import {
  Sparkles, Plus, Trash2, Activity, RefreshCw, Power, PowerOff,
  CheckCircle2, AlertTriangle, Clock3, XCircle, Info, Pencil,
} from 'lucide-react';

type GeminiPoolKey = {
  id: number;
  channelId: number;
  maskedKey: string;
  status: number;
  label: string;
  inCooldown: boolean;
  cooldownSecondsLeft: number;
  lastCheckedAt: string | null;
  lastStatus: 'ok' | 'rate_limited' | 'invalid' | 'error' | null;
  lastMessage: string;
  lastLatencyMs: number | null;
  modelCount: number | null;
  createdAt: string;
};

type GeminiPoolData = {
  channel: {
    id: number;
    name: string;
    baseUrl: string;
    status: number;
    supportedModels: string[];
  } | null;
  keys: GeminiPoolKey[];
  stats: {
    total: number;
    active: number;
    coolingDown: number;
    invalid: number;
  };
};

export default function GeminiKeysPage() {
  const [pool, setPool] = useState<GeminiPoolData | null>(() => getAdminStale<GeminiPoolData>('/admin/gemini-keys') || null);
  const [loading, setLoading] = useState(() => !getAdminStale('/admin/gemini-keys'));
  const [rawText, setRawText] = useState('');
  const [baseUrl, setBaseUrl] = useState(() => getAdminStale<GeminiPoolData>('/admin/gemini-keys')?.channel?.baseUrl || 'https://generativelanguage.googleapis.com');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [editingLabelId, setEditingLabelId] = useState<number | null>(null);
  const [editingLabelValue, setEditingLabelValue] = useState('');

  const load = async (force = false) => {
    if (!getAdminStale('/admin/gemini-keys') || force) setLoading(true);
    try {
      const res = await adminApi.getGeminiKeys({ force });
      setPool(res);
      if (res?.channel?.baseUrl) setBaseUrl(res.channel.baseUrl);
    } catch (e: any) {
      setNotice({ type: 'err', text: e?.message || '加载 Gemini Key 池失败' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rawText.trim()) return;
    setBusy('add');
    setNotice(null);
    try {
      const res = await adminApi.addGeminiKeys({ rawText, baseUrl });
      setPool(res.pool);
      setRawText('');
      const parts = [`新增 ${res.added} 个 Key`];
      if (res.skipped) parts.push(`跳过重复 ${res.skipped} 个`);
      if (res.invalid?.length) parts.push(`格式无效 ${res.invalid.length} 个`);
      setNotice({ type: res.added > 0 ? 'ok' : 'err', text: parts.join('，') });
    } catch (err: any) {
      setNotice({ type: 'err', text: err?.message || '添加失败' });
    } finally {
      setBusy(null);
    }
  };

  const handleToggle = async (k: GeminiPoolKey) => {
    setBusy(`toggle-${k.id}`);
    try {
      const next = await adminApi.updateGeminiKey(k.id, { status: k.status === 1 ? 0 : 1 });
      setPool(next);
    } catch (err: any) {
      setNotice({ type: 'err', text: err?.message || '更新状态失败' });
    } finally {
      setBusy(null);
    }
  };

  const handleSaveLabel = async (id: number) => {
    setBusy(`label-${id}`);
    try {
      const next = await adminApi.updateGeminiKey(id, { label: editingLabelValue });
      setPool(next);
      setEditingLabelId(null);
    } catch (err: any) {
      setNotice({ type: 'err', text: err?.message || '保存备注失败' });
    } finally {
      setBusy(null);
    }
  };

  const handleDelete = async (k: GeminiPoolKey) => {
    if (!confirm(`确定删除 Key ${k.maskedKey}？`)) return;
    setBusy(`del-${k.id}`);
    try {
      const next = await adminApi.deleteGeminiKey(k.id);
      setPool(next);
      setNotice({ type: 'ok', text: `已删除 ${k.maskedKey}` });
    } catch (err: any) {
      setNotice({ type: 'err', text: err?.message || '删除失败' });
    } finally {
      setBusy(null);
    }
  };

  const handleTestOne = async (k: GeminiPoolKey) => {
    setBusy(`test-${k.id}`);
    setNotice(null);
    try {
      const res = await adminApi.testGeminiKey(k.id);
      setPool(res.pool);
      setNotice({ type: res.result.ok ? 'ok' : 'err', text: `${k.maskedKey}: ${res.result.message}` });
    } catch (err: any) {
      setNotice({ type: 'err', text: err?.message || '检测失败' });
    } finally {
      setBusy(null);
    }
  };

  const handleTestAll = async () => {
    setBusy('test-all');
    setNotice(null);
    try {
      const next = await adminApi.testAllGeminiKeys();
      setPool(next);
      setNotice({ type: 'ok', text: `已完成全部启用 Key 检测：可用 ${next.stats.active} / 共 ${next.stats.total} 个` });
    } catch (err: any) {
      setNotice({ type: 'err', text: err?.message || '批量检测失败' });
    } finally {
      setBusy(null);
    }
  };

  const handleSyncModels = async () => {
    setBusy('sync-models');
    setNotice(null);
    try {
      const res = await adminApi.syncGeminiPoolModels();
      setPool(res.pool);
      setNotice({ type: 'ok', text: `已同步 ${res.synced.count} 个 Gemini 模型（新增 ${res.synced.added} 个）` });
    } catch (err: any) {
      setNotice({ type: 'err', text: err?.message || '同步模型失败' });
    } finally {
      setBusy(null);
    }
  };

  const statusBadge = (k: GeminiPoolKey) => {
    if (k.status !== 1) return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-[var(--lx-pill)] text-[var(--lx-muted)] border border-[var(--lx-border)]"><PowerOff className="w-3 h-3" /> 已停用</span>;
    if (k.inCooldown) return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-amber-500/15 text-amber-500 border border-amber-500/25"><Clock3 className="w-3 h-3" /> 429 冷却 ({k.cooldownSecondsLeft}s)</span>;
    if (k.lastStatus === 'invalid') return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-rose-500/15 text-rose-500 border border-rose-500/25"><XCircle className="w-3 h-3" /> Key 无效</span>;
    if (k.lastStatus === 'ok') return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/15 text-emerald-500 border border-emerald-500/25"><CheckCircle2 className="w-3 h-3" /> 正常</span>;
    return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-sky-500/15 text-sky-500 border border-sky-500/25">待检测</span>;
  };

  return (
    <div className="p-5 md:p-7 max-w-[1360px] mx-auto space-y-5">
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight text-[var(--lx-text)] flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-[var(--earth-primary)]" /> Gemini Key 池
          </h1>
          <p className="text-[13px] text-[var(--lx-muted)] mt-1">
            统一管理多个免费 Gemini API Key，自动轮询分发；单个 Key 遇到 429 限流时自动冷却 60 秒并切换下一个可用 Key。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            onClick={handleTestAll}
            disabled={Boolean(busy) || !pool?.keys.length}
            className="admin-btn-ghost px-3.5 py-2 text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Activity className="w-3.5 h-3.5 text-emerald-500" />
            {busy === 'test-all' ? '检测中…' : '一键检测全部'}
          </button>
          <button
            onClick={handleSyncModels}
            disabled={Boolean(busy) || !pool?.stats.active}
            className="admin-btn-primary px-3.5 py-2 text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy === 'sync-models' ? 'animate-spin' : ''}`} />
            {busy === 'sync-models' ? '同步中…' : '同步 Gemini 模型'}
          </button>
        </div>
      </header>

      {/* Quota Rule Explanation */}
      <div className="admin-panel border-amber-500/30 bg-amber-500/[0.06] p-4 text-xs leading-6 text-[var(--lx-text)] flex gap-3">
        <Info className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
        <div className="space-y-0.5">
          <div className="font-semibold text-amber-500">关于 Google 账号下多个免费 API Key 的额度规则说明</div>
          <p className="text-[var(--lx-muted)]">
            Google Gemini API 的免费额度（RPM / TPM / RPD）<strong>按 Google Cloud 项目（Project）计算</strong>：
            同一个项目内创建多个 Key 共享同一份额度；只有来自<strong>不同 Google Cloud 项目</strong>或<strong>不同 Google 账号</strong>的 Key，额度才相互独立、可叠加轮换。建议在备注栏标明「账号/项目名」。
          </p>
        </div>
      </div>

      {notice && (
        <div className={`admin-panel px-4 py-3 text-xs flex items-center gap-2 ${
          notice.type === 'ok'
            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500'
            : 'border-rose-500/30 bg-rose-500/10 text-rose-500'
        }`}>
          {notice.type === 'ok' ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
          <span>{notice.text}</span>
        </div>
      )}

      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="admin-panel p-4">
          <div className="text-xs text-[var(--lx-muted)]">总 Key 数</div>
          <div className="text-2xl font-semibold tabular-nums text-[var(--lx-text)] mt-1">{pool?.stats.total ?? 0}</div>
        </div>
        <div className="admin-panel p-4">
          <div className="text-xs text-[var(--lx-muted)]">可用中</div>
          <div className="text-2xl font-semibold tabular-nums text-emerald-500 mt-1">{pool?.stats.active ?? 0}</div>
        </div>
        <div className="admin-panel p-4">
          <div className="text-xs text-[var(--lx-muted)]">429 冷却中</div>
          <div className="text-2xl font-semibold tabular-nums text-amber-500 mt-1">{pool?.stats.coolingDown ?? 0}</div>
        </div>
        <div className="admin-panel p-4">
          <div className="text-xs text-[var(--lx-muted)]">绑定模型数</div>
          <div className="text-2xl font-semibold tabular-nums text-[var(--earth-primary)] mt-1">{pool?.channel?.supportedModels?.length ?? 0}</div>
        </div>
      </div>

      {/* Add Form */}
      <form onSubmit={handleAdd} className="admin-panel p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[var(--lx-text)]">批量录入 Gemini API Key</h2>
            <p className="text-xs text-[var(--lx-muted)] mt-0.5">每行一个 Key，支持 <code className="font-mono text-[var(--lx-text)]">Key #账号或项目备注</code> 格式（支持 <code className="font-mono">AIza...</code> 与 <code className="font-mono">AQ....</code>）。</p>
          </div>
          <div className="sm:w-80">
            <input
              type="text"
              value={baseUrl}
              onChange={e => setBaseUrl(e.target.value)}
              placeholder="https://generativelanguage.googleapis.com"
              aria-label="Gemini 接口地址"
              className="admin-input w-full px-3 py-1.5 text-xs font-mono"
            />
          </div>
        </div>

        <textarea
          rows={4}
          value={rawText}
          onChange={e => setRawText(e.target.value)}
          placeholder={'AQ.Ab8RN6... #账号A-项目1\nAIzaSyD... #账号B-项目1'}
          className="admin-input w-full px-3.5 py-2.5 text-xs font-mono"
        />

        <div className="flex items-center justify-between gap-3">
          <span className="text-[11px] text-[var(--lx-muted)]">
            {pool?.channel ? `关联渠道：#${pool.channel.id} ${pool.channel.name}` : '首次添加将自动创建「Gemini 免费层 Key 池」渠道'}
          </span>
          <button
            type="submit"
            disabled={Boolean(busy) || !rawText.trim()}
            className="admin-btn-primary px-4 py-2 text-xs flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            {busy === 'add' ? '保存中…' : '添加到 Key 池'}
          </button>
        </div>
      </form>

      {/* Key Table */}
      <div className="admin-panel overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-xs">
            <thead className="admin-table-head text-[11px]">
              <tr>
                <th className="px-4 py-2.5 font-medium">掩码 Key</th>
                <th className="px-4 py-2.5 font-medium">项目 / 账号备注</th>
                <th className="px-4 py-2.5 font-medium">状态</th>
                <th className="px-4 py-2.5 font-medium">最近检测结果</th>
                <th className="px-4 py-2.5 font-medium text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={5} className="px-4 py-10 text-center text-[var(--lx-muted)]">加载中…</td></tr>
              ) : !pool?.keys.length ? (
                <tr><td colSpan={5} className="px-4 py-10 text-center text-[var(--lx-muted)]">尚未添加任何 Gemini Key，请在上方录入。</td></tr>
              ) : pool.keys.map(k => (
                <tr key={k.id} className="admin-table-row">
                  <td className="px-4 py-3 font-mono whitespace-nowrap text-[var(--lx-text)]">{k.maskedKey}</td>
                  <td className="px-4 py-3">
                    {editingLabelId === k.id ? (
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={editingLabelValue}
                          onChange={e => setEditingLabelValue(e.target.value)}
                          placeholder="如：账号A-项目2"
                          className="admin-input px-2 py-1 text-xs w-36"
                        />
                        <button type="button" onClick={() => void handleSaveLabel(k.id)} className="admin-btn-primary px-2.5 py-1 text-[11px]">保存</button>
                        <button type="button" onClick={() => setEditingLabelId(null)} className="admin-btn-ghost px-2.5 py-1 text-[11px]">取消</button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => { setEditingLabelId(k.id); setEditingLabelValue(k.label || ''); }}
                        className="inline-flex items-center gap-1.5 text-[var(--lx-text)] hover:text-[var(--earth-primary)]"
                      >
                        <span>{k.label || <span className="text-[var(--lx-muted)]">点击添加备注</span>}</span>
                        <Pencil className="w-3 h-3 text-[var(--lx-muted)]" />
                      </button>
                    )}
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">{statusBadge(k)}</td>
                  <td className="px-4 py-3 text-[var(--lx-muted)] max-w-xs truncate" title={k.lastMessage}>
                    {k.lastMessage || '—'}
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap space-x-1.5">
                    <button
                      type="button"
                      onClick={() => void handleTestOne(k)}
                      disabled={Boolean(busy)}
                      className="admin-btn-ghost px-2.5 py-1 text-[11px]"
                    >
                      {busy === `test-${k.id}` ? '检测中' : '测活'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggle(k)}
                      disabled={Boolean(busy)}
                      title={k.status === 1 ? '停用' : '启用'}
                      className="admin-btn-ghost p-1.5 align-middle"
                    >
                      {k.status === 1 ? <Power className="w-3.5 h-3.5 text-emerald-400" /> : <PowerOff className="w-3.5 h-3.5 text-zinc-500" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(k)}
                      disabled={Boolean(busy)}
                      title="删除"
                      className="p-1.5 rounded-lg bg-white/5 hover:bg-red-500/20 text-zinc-400 hover:text-red-300 align-middle disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
