import { balanceInput, balanceUpdate } from '../../utils/balance';
import React, { useEffect, useState, useCallback, useRef } from 'react';
import { adminApi } from '../../api/admin';
import UserModelSettings from '../../components/UserModelSettings';
import { Search, ChevronLeft, ChevronRight, UserPlus } from 'lucide-react';

export default function UsersPage() {
  const [users, setUsers] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const requestVersion = useRef(0);
  const [error, setError] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => { setDebouncedSearch(search.trim()); setPage(1); }, 300);
    return () => window.clearTimeout(timer);
  }, [search]);
  const [tiers, setTiers] = useState<any[]>([]);
  const [editUser, setEditUser] = useState<any>(null);
  const [modelUser, setModelUser] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [newUser, setNewUser] = useState({ email: '', username: '', password: '', tierId: '' });
  const [createError, setCreateError] = useState('');
  const pageSize = 15;

  const load = useCallback(async () => {
    const version = ++requestVersion.current;
    setLoading(true);
    setError('');
    try {
      const [userData, tierData] = await Promise.all([
        adminApi.getUsers({ page, pageSize, search: debouncedSearch || undefined }),
        adminApi.getTiers(),
      ]);
      if (version !== requestVersion.current) return;
      setUsers(userData.items); setTotal(userData.total); setTiers(tierData);
    } catch (e: any) {
      if (version === requestVersion.current) setError(e.message || '用户列表加载失败');
    } finally { if (version === requestVersion.current) setLoading(false); }
  }, [page, debouncedSearch]);

  useEffect(() => { void load(); return () => { requestVersion.current++; }; }, [load]);

  const handleUpdate = async () => {
    if (!editUser) return;
    try {
      await adminApi.updateUser(editUser.id, {
        tierId: editUser.tierId,
        tierExpiresAt: editUser.tierExpiresAt,
        isActive: editUser.isActive,
        role: editUser.role,
        quotaOverride: editUser.quotaOverride ? parseInt(editUser.quotaOverride) : null,
        ...balanceUpdate(editUser),
        password: editUser.password || undefined,
      });
      setEditUser(null); load();
    } catch (e: any) { alert(e.message); }
  };

  const handleDelete = async (id: number) => {
    if (!confirm('确定删除此用户？')) return;
    try { await adminApi.deleteUser(id); load(); } catch (e: any) { alert(e.message); }
  };

  const handleCreate = async () => {
    if (!newUser.email || !newUser.password) { setCreateError('邮箱和密码不能为空'); return; }
    if (newUser.password.length < 6) { setCreateError('密码至少6位'); return; }
    setCreateError('');
    try {
      await adminApi.createUser(newUser);
      setShowCreate(false);
      setNewUser({ email: '', username: '', password: '', tierId: '' });
      load();
    } catch (e: any) { setCreateError(e.message); }
  };

  const totalPages = Math.ceil(total / pageSize);

  return (
    <div className="space-y-4 max-w-[1440px] mx-auto">
      {error && (
        <div role="alert" className="rounded-xl bg-red-500/10 border border-red-500/20 px-3.5 py-2.5 text-xs text-red-400 flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={() => void load()} className="admin-btn-ghost admin-compact-btn px-2.5 py-1 text-xs">重试</button>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <h1 className="text-[20px] font-semibold tracking-tight text-[var(--lx-text)]">用户管理</h1>
          <span className="inline-flex items-center rounded-full bg-[var(--lx-pill)] border border-[var(--lx-border)] px-2.5 py-0.5 text-[11px] text-[var(--lx-muted)] tabular-nums">
            共 {total} 个用户
          </span>
        </div>
        <button type="button" onClick={() => setShowCreate(true)} className="admin-btn-primary admin-compact-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs">
          <UserPlus className="w-3.5 h-3.5" /> 创建用户
        </button>
      </div>

      {/* Unified Search + Table + Pagination Card */}
      <div className="admin-panel overflow-hidden">
        <div className="px-3.5 py-2.5 border-b border-[var(--lx-border)] flex flex-wrap items-center justify-between gap-2.5">
          <div className="relative flex-1 min-w-[200px] max-w-[340px]">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--lx-muted)] pointer-events-none" />
            <input
              type="text"
              aria-label="搜索用户名或邮箱"
              value={search}
              onChange={e => { setSearch(e.target.value); setPage(1); }}
              placeholder="搜索用户名或邮箱..."
              className="admin-input admin-compact-btn w-full pl-8 pr-3 py-1 text-xs"
            />
          </div>
          <span className="text-[11px] text-[var(--lx-muted)] tabular-nums">
            第 {page} / {Math.max(1, totalPages)} 页
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[880px] text-xs text-left">
            <thead className="admin-table-head">
              <tr>
                <th className="px-3.5 py-2.5 w-16">ID</th>
                <th className="px-3 py-2.5 min-w-[220px]">邮箱 / 用户名</th>
                <th className="px-3 py-2.5 w-28">等级</th>
                <th className="px-3 py-2.5 w-28 text-right">余额</th>
                <th className="px-3 py-2.5 w-28 text-right">今日视频</th>
                <th className="px-3 py-2.5 w-24">状态</th>
                <th className="px-3.5 py-2.5 w-52 text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={7} className="text-center py-12"><div className="w-6 h-6 border-2 border-[var(--lx-border)] border-t-[var(--earth-primary)] rounded-full animate-spin mx-auto" /></td></tr>
              ) : users.length === 0 ? (
                <tr><td colSpan={7} className="text-center py-12 text-xs text-[var(--lx-muted)]">暂无匹配用户</td></tr>
              ) : users.map(u => {
                const tierColors: Record<string, string> = { '免费用户': 'text-[var(--lx-muted)]', '基础会员': 'text-amber-500', '专业会员': 'text-sky-500', '企业会员': 'text-indigo-500' };
                return (
                  <tr key={u.id} className="admin-table-row">
                    <td className="px-3.5 py-2.5 text-[var(--lx-muted)] tabular-nums">#{u.id}</td>
                    <td className="px-3 py-2.5 min-w-0">
                      <div className="font-medium text-[var(--lx-text)] truncate">{u.email}</div>
                      <div className="text-[11px] text-[var(--lx-muted)] truncate mt-0.5">{u.username || '—'}</div>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <span className={`text-xs font-medium ${tierColors[u.tierName] || 'text-[var(--lx-muted)]'}`}>{u.tierName || '—'}</span>
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">
                      <span className={u.balance > 0 ? 'text-emerald-500 font-medium' : 'text-[var(--lx-muted)]'}>¥{(u.balance || 0).toFixed(2)}</span>
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-[var(--lx-muted)]" title="北京时间今日通过网页或 API 创建的视频任务数">{u.videoTasksToday ?? u.usedToday ?? 0}</td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5">
                        <span className={`w-1.5 h-1.5 rounded-full ${u.isActive ? 'bg-emerald-500' : 'bg-red-500'}`} />
                        <span className={u.isActive ? 'text-emerald-500 font-medium' : 'text-red-400 font-medium'}>{u.isActive ? '启用' : '禁用'}</span>
                      </span>
                    </td>
                    <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-0.5">
                        <button type="button" onClick={() => setEditUser({ ...u })} className="admin-quiet-action admin-action-btn px-2 py-0.5 rounded-md text-xs font-medium">编辑</button>
                        <button type="button" onClick={() => setModelUser(u)} className="admin-quiet-action admin-action-btn px-2 py-0.5 rounded-md text-xs font-medium">模型与价格</button>
                        <button type="button" onClick={() => handleDelete(u.id)} className="admin-quiet-action is-danger admin-action-btn px-2 py-0.5 rounded-md text-xs font-medium">删除</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {totalPages > 1 && (
          <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-t border-[var(--lx-border)] text-xs text-[var(--lx-muted)]">
            <span className="tabular-nums">共 {total} 条记录</span>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1} className="admin-btn-ghost admin-compact-btn px-2.5 py-1 text-xs inline-flex items-center gap-1 disabled:opacity-40"><ChevronLeft className="w-3.5 h-3.5" />上一页</button>
              <span className="tabular-nums">{page} / {totalPages}</span>
              <button type="button" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages} className="admin-btn-ghost admin-compact-btn px-2.5 py-1 text-xs inline-flex items-center gap-1 disabled:opacity-40">下一页<ChevronRight className="w-3.5 h-3.5" /></button>
            </div>
          </div>
        )}
      </div>

      {modelUser && <UserModelSettings user={modelUser} onClose={() => setModelUser(null)} />}
      {/* Edit Modal */}
      {editUser && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50" onClick={() => setEditUser(null)}>
          <div role="dialog" aria-modal="true" className="admin-panel p-6 w-full max-w-md shadow-2xl" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-semibold text-white mb-5">编辑用户: {editUser.username || editUser.email}</h3>
            <div className="space-y-4">
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">等级</label>
                <select value={editUser.tierId} onChange={e => setEditUser({ ...editUser, tierId: parseInt(e.target.value) })} className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none">
                  {tiers.map((t: any) => <option key={t.id} value={t.id}>{t.displayName}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">过期时间 (留空=永久)</label>
                <input type="date" value={editUser.tierExpiresAt?.split('T')[0] || ''} onChange={e => setEditUser({ ...editUser, tierExpiresAt: e.target.value || null })} className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none" />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">配额覆盖 (留空=使用等级默认)</label>
                <input type="number" value={editUser.quotaOverride || ''} onChange={e => setEditUser({ ...editUser, quotaOverride: e.target.value })} placeholder="例: 50" className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none placeholder:text-zinc-600" />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5 font-medium flex items-center justify-between">
                  <span>💰 账户余额 (元)</span>
                  <span className="text-[10px] text-zinc-500 font-normal">点击下方按钮快捷充值</span>
                </label>
                <input type="number" value={balanceInput(editUser.balance)} onChange={e => setEditUser({ ...editUser, balanceChanged: true, balance: e.target.value })} step="0.01" min="0" placeholder="0.00" className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none placeholder:text-zinc-600" />
                <div className="flex gap-1.5 mt-2">
                  {[10, 50, 100, 500, 1000].map(amount => (
                    <button
                      key={amount}
                      type="button"
                      onClick={() => {
                        const current = parseFloat(editUser.balance) || 0;
                        setEditUser({ ...editUser, balanceChanged: true, balance: (current + amount).toFixed(2) });
                      }}
                      className="flex-1 py-1 bg-blue-500/10 hover:bg-blue-500/20 text-blue-400 rounded-lg text-[10px] font-medium transition-colors border border-blue-500/15"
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
                          const current = parseFloat(editUser.balance) || 0;
                          setEditUser({ ...editUser, balanceChanged: true, balance: Math.max(0, current + amount).toFixed(2) });
                        }
                      }
                    }}
                    className="px-2.5 py-1 bg-zinc-500/10 hover:bg-zinc-500/20 text-zinc-300 rounded-lg text-[10px] font-medium transition-colors border border-zinc-500/15"
                  >
                    自定义
                  </button>
                </div>
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">重置密码 (留空则不修改)</label>
                <input type="text" value={editUser.password || ''} onChange={e => setEditUser({ ...editUser, password: e.target.value })} placeholder="输入新密码(至少6位)" className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none placeholder:text-zinc-600" />
              </div>
              <div className="flex items-center gap-3">
                <label className="text-xs text-zinc-400">账号状态</label>
                <button onClick={() => setEditUser({ ...editUser, isActive: editUser.isActive ? 0 : 1 })} className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${editUser.isActive ? 'bg-green-500/20 text-green-400' : 'bg-red-500/20 text-red-400'}`}>
                  {editUser.isActive ? '✅ 启用' : '🚫 禁用'}
                </button>
              </div>
            </div>
            <div className="flex gap-3 mt-6">
              <button onClick={() => setEditUser(null)} className="flex-1 py-2.5 bg-white/5 hover:bg-white/10 rounded-xl text-sm transition-colors">取消</button>
              <button onClick={handleUpdate} className="flex-1 py-2.5 bg-blue-600 hover:bg-blue-500 rounded-xl text-sm font-medium transition-colors">保存</button>
            </div>
          </div>
        </div>
      )}

      {/* Create User Modal */}
      {showCreate && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50" onClick={() => setShowCreate(false)}>
          <div role="dialog" aria-modal="true" className="admin-panel p-6 w-full max-w-md shadow-2xl" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-semibold text-white mb-5">创建新用户</h3>
            <div className="space-y-4">
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">邮箱 *</label>
                <input type="email" value={newUser.email} onChange={e => setNewUser({ ...newUser, email: e.target.value })} placeholder="user@example.com" className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none placeholder:text-zinc-600" />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">用户名</label>
                <input type="text" value={newUser.username} onChange={e => setNewUser({ ...newUser, username: e.target.value })} placeholder="留空则自动从邮箱提取" className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none placeholder:text-zinc-600" />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">密码 *</label>
                <input type="text" value={newUser.password} onChange={e => setNewUser({ ...newUser, password: e.target.value })} placeholder="至少6位" className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none placeholder:text-zinc-600" />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">等级</label>
                <select value={newUser.tierId} onChange={e => setNewUser({ ...newUser, tierId: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none">
                  <option value="">默认等级</option>
                  {tiers.map((t: any) => <option key={t.id} value={t.id}>{t.displayName}</option>)}
                </select>
              </div>
              {createError && <div className="bg-red-500/10 border border-red-500/20 rounded-xl px-4 py-2 text-sm text-red-400">{createError}</div>}
            </div>
            <div className="flex gap-3 mt-6">
              <button onClick={() => setShowCreate(false)} className="flex-1 py-2.5 bg-white/5 hover:bg-white/10 rounded-xl text-sm transition-colors">取消</button>
              <button onClick={handleCreate} className="flex-1 py-2.5 bg-blue-600 hover:bg-blue-500 rounded-xl text-sm font-medium transition-colors">创建</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
