import { balanceInput, balanceUpdate } from '../../utils/balance';
import React, { useEffect, useState } from 'react';
import { adminApi } from '../../api/admin';
import { Plus, Key, Trash2, Pencil, Copy, Power, PowerOff } from 'lucide-react';
import { beijingLocalInputToUtc, formatBeijingLocalInput, formatBeijingTime } from '../../../../shared/time';

export default function TokensPage() {
  const [data, setData] = useState<{ items: any[]; total: number }>({ items: [], total: 0 });
  const [userList, setUserList] = useState<any[]>([]);
  const [edit, setEdit] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [newTokenKey, setNewTokenKey] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const tokensData = await adminApi.getTokens();
      const usersData = await adminApi.getUsers({ pageSize: 1000 });
      setData(tokensData);
      setUserList(usersData.items || []);
    } catch (e) {
      console.error(e);
    }
    setLoading(false);
  };
  useEffect(() => { load(); }, []);

  const openNew = () => setEdit({
    name: '', allowedModels: [], balance: -1, rateLimit: -1, expiresAt: '', isNew: true,
    modelsText: '', userId: '',
  });

  const openEdit = (t: any) => setEdit({
    ...t, isNew: false,
    expiresAt: formatBeijingLocalInput(t.expiresAt),
    modelsText: (t.allowedModels || []).join('\n'),
    userId: t.userId || '',
  });

  const handleSave = async () => {
    if (!edit) return;
    try {
      const allowedModels = edit.modelsText.split('\n').map((s: string) => s.trim()).filter(Boolean);
      const payload: any = {
        name: edit.name,
        allowedModels,
        ...balanceUpdate(edit, true),
        rateLimit: parseInt(edit.rateLimit) || -1,
        expiresAt: beijingLocalInputToUtc(edit.expiresAt),
        userId: edit.userId ? parseInt(edit.userId) : null,
      };

      if (edit.isNew) {
        const result = await adminApi.createToken(payload);
        setNewTokenKey(result.tokenKey);
      } else {
        if (edit.status !== undefined) payload.status = edit.status;
        await adminApi.updateToken(edit.id, payload);
      }
      setEdit(null); load();
    } catch (e: any) { alert(e.message); }
  };

  const handleDelete = async (id: number) => {
    if (!confirm('确定删除此 Token？')) return;
    try { await adminApi.deleteToken(id); load(); } catch (e: any) { alert(e.message); }
  };

  const toggleStatus = async (t: any) => {
    try { await adminApi.updateToken(t.id, { status: t.status ? 0 : 1 }); load(); }
    catch (e: any) { alert(e.message); }
  };

  if (loading) return <div className="flex items-center justify-center py-24"><div className="w-7 h-7 border-2 border-[var(--lx-border)] border-t-[var(--earth-primary)] rounded-full animate-spin" /></div>;

  return (
    <div className="space-y-4 max-w-[1440px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <h1 className="text-[20px] font-semibold tracking-tight text-[var(--lx-text)]">Token 管理</h1>
          <span className="inline-flex items-center rounded-full bg-[var(--lx-pill)] border border-[var(--lx-border)] px-2.5 py-0.5 text-[11px] text-[var(--lx-muted)] tabular-nums">
            共 {data.total ?? data.items.length} 个
          </span>
        </div>
        <button type="button" onClick={openNew} className="admin-btn-primary admin-compact-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs">
          <Plus className="w-3.5 h-3.5" /> 新建 Token
        </button>
      </div>

      {/* 新创建 Token 提示 */}
      {newTokenKey && (
        <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-4 space-y-2">
          <p className="text-xs font-medium text-emerald-500">Token 创建成功！请立即复制保存，此 Token 仅展示一次：</p>
          <div className="flex items-center gap-2">
            <code className="flex-1 admin-panel-subtle px-3 py-2 text-xs text-emerald-500 font-mono break-all">{newTokenKey}</code>
            <button type="button" onClick={() => { navigator.clipboard.writeText(newTokenKey); }} className="admin-btn-primary admin-compact-btn px-3 py-1.5 text-xs">
              <Copy className="w-3.5 h-3.5" />
            </button>
          </div>
          <button type="button" onClick={() => setNewTokenKey(null)} className="admin-quiet-action admin-action-btn px-2 py-0.5 rounded text-xs">我已保存，关闭提示</button>
        </div>
      )}

      <div className="space-y-3">
        {data.items.map(t => (
          <div key={t.id} className={`admin-panel p-4 transition-colors hover:border-[var(--lx-border-strong)] ${t.status ? '' : 'opacity-65'}`}>
            <div className="flex flex-wrap items-center justify-between gap-3 mb-2.5">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-[var(--lx-pill)] border border-[var(--lx-border)] flex items-center justify-center shrink-0">
                  <Key className="w-4 h-4 text-amber-500" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-semibold text-[var(--lx-text)] truncate">{t.name || '未命名 Token'}</h3>
                    <span className={`w-1.5 h-1.5 rounded-full ${t.status ? 'bg-emerald-500' : 'bg-rose-500'}`} />
                  </div>
                  <code className="text-[11px] text-[var(--lx-muted)] font-mono">{t.tokenKeyMasked}</code>
                </div>
              </div>
              <div className="flex items-center gap-1">
                <button type="button" onClick={() => toggleStatus(t)} className={`admin-action-btn p-1.5 rounded-lg border transition-colors ${t.status ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20' : 'bg-rose-500/10 text-rose-500 border-rose-500/20'}`} title={t.status ? '停用' : '启用'}>
                  {t.status ? <Power className="w-3.5 h-3.5" /> : <PowerOff className="w-3.5 h-3.5" />}
                </button>
                <button type="button" onClick={() => openEdit(t)} className="admin-quiet-action admin-action-btn px-2 py-0.5 rounded-md text-xs font-medium inline-flex items-center gap-1"><Pencil className="w-3 h-3" />编辑</button>
                <button type="button" onClick={() => handleDelete(t.id)} className="admin-quiet-action is-danger admin-action-btn px-2 py-0.5 rounded-md text-xs font-medium inline-flex items-center gap-1"><Trash2 className="w-3 h-3" />删除</button>
              </div>
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-[var(--lx-muted)] tabular-nums">
              <span>用户：<span className="text-[var(--lx-text)]">{t.userName || t.userEmail || '系统'}</span></span>
              <span>余额：<span className={t.balance === -1 ? 'text-emerald-500 font-medium' : t.balance > 0 ? 'text-[var(--lx-text)]' : 'text-rose-500'}>
                {t.balance === -1 ? '无限' : `¥${t.balance.toFixed(2)}`}
              </span></span>
              <span>已用：<span className="text-[var(--lx-text)]">¥{t.usedAmount.toFixed(2)}</span></span>
              <span>频率限制：<span className="text-[var(--lx-text)]">{t.rateLimit === -1 ? '不限' : `${t.rateLimit}/min`}</span></span>
              <span>模型：<span className="text-[var(--lx-text)]">{t.allowedModels.length === 0 ? '全部' : t.allowedModels.join(', ')}</span></span>
              {t.expiresAt && <span>过期（北京）：<span className="text-[var(--lx-text)]">{formatBeijingTime(t.expiresAt)}</span></span>}
            </div>
          </div>
        ))}
        {data.items.length === 0 && <div className="admin-panel text-center text-xs text-[var(--lx-muted)] py-12">暂无 Token，点击上方按钮创建</div>}
      </div>

      {/* Edit Modal */}
      {edit && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50" onClick={() => setEdit(null)}>
          <div className="bg-[#1a1a1a] border border-white/10 rounded-2xl p-6 w-full max-w-lg" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-semibold text-white mb-5">{edit.isNew ? '新建 Token' : `编辑: ${edit.name || 'Token'}`}</h3>
            <div className="space-y-4">
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">Token 名称（备注）</label>
                <input type="text" value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} placeholder="如：前端测试用"
                  className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none" />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">关联用户</label>
                <select value={edit.userId || ''} onChange={e => setEdit({ ...edit, userId: e.target.value })}
                  className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none">
                  <option value="" className="bg-[#1a1a1a]">系统级 Token (不关联任何用户)</option>
                  {userList.map(u => (
                    <option key={u.id} value={u.id} className="bg-[#1a1a1a]">
                      {u.username || u.email} ({u.email})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1.5 font-medium flex items-center justify-between">
                    <span>额度（元，-1=无限）</span>
                    <span className="text-[10px] text-zinc-500 font-normal">快捷充值</span>
                  </label>
                  <input type="number" value={balanceInput(edit.balance)} onChange={e => setEdit({ ...edit, balanceChanged: true, balance: e.target.value })} step="0.01"
                    className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none" />
                  <div className="flex gap-1.5 mt-2">
                    {[50, 100, 500].map(amount => (
                      <button
                        key={amount}
                        type="button"
                        onClick={() => {
                          const current = parseFloat(edit.balance);
                          const base = isNaN(current) || current === -1 ? 0 : current;
                          setEdit({ ...edit, balanceChanged: true, balance: (base + amount).toFixed(2) });
                        }}
                        className="flex-1 py-1 bg-blue-500/10 hover:bg-blue-500/20 text-blue-400 rounded-lg text-[10px] font-medium transition-colors border border-blue-500/15 text-center"
                      >
                        +{amount}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        const amountStr = prompt('请输入充值金额（输入正数增加，负数扣减）：');
                        if (amountStr) {
                          const amount = parseFloat(amountStr);
                          if (!isNaN(amount)) {
                            const current = parseFloat(edit.balance);
                            const base = isNaN(current) || current === -1 ? 0 : current;
                            setEdit({ ...edit, balanceChanged: true, balance: Math.max(-1, base + amount).toFixed(2) });
                          }
                        }
                      }}
                      className="px-2 py-1 bg-zinc-500/10 hover:bg-zinc-500/20 text-zinc-300 rounded-lg text-[10px] font-medium transition-colors border border-zinc-500/15 text-center"
                    >
                      自定义
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1.5">频率限制（次/分，-1=不限）</label>
                  <input type="number" value={edit.rateLimit} onChange={e => setEdit({ ...edit, rateLimit: e.target.value })}
                    className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none" />
                </div>
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">过期时间（北京时间，留空=永久）</label>
                <input type="datetime-local" value={edit.expiresAt || ''} onChange={e => setEdit({ ...edit, expiresAt: e.target.value })}
                  className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none" />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">可用模型（每行一个，留空=全部模型）</label>
                <textarea value={edit.modelsText} onChange={e => setEdit({ ...edit, modelsText: e.target.value })} rows={3}
                  placeholder={"grok-4\ngrok-imagine-video"}
                  className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none font-mono resize-none" />
              </div>
            </div>
            <div className="flex gap-3 mt-6">
              <button onClick={() => setEdit(null)} className="flex-1 py-2.5 bg-white/5 hover:bg-white/10 rounded-xl text-sm transition-colors">取消</button>
              <button onClick={handleSave} className="flex-1 py-2.5 bg-blue-600 hover:bg-blue-500 rounded-xl text-sm font-medium transition-colors">保存</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
