import { balanceInput, balanceUpdate } from '../../utils/balance';
import React, { useEffect, useState, useCallback } from 'react';
import { adminApi } from '../../api/admin';
import { Building2, UserPlus, Users, Wallet, Crown } from 'lucide-react';

export default function OrgsPage() {
  const [orgs, setOrgs] = useState<any[]>([]);
  const [allUsers, setAllUsers] = useState<any[]>([]);
  const [tiers, setTiers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [editOrg, setEditOrg] = useState<any>(null);
  const [newOrg, setNewOrg] = useState({ name: '', slug: '', ownerId: '', tierId: '', balance: '0', maxMembers: '10' });
  const [createError, setCreateError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [orgData, userData, tierData] = await Promise.all([
        adminApi.getOrgs(),
        adminApi.getUsers({ pageSize: 200 }),
        adminApi.getTiers(),
      ]);
      setOrgs(orgData);
      setAllUsers(userData.items || []);
      setTiers(tierData);
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleCreate = async () => {
    if (!newOrg.name || !newOrg.slug || !newOrg.ownerId) {
      setCreateError('名称、标识和拥有者不能为空');
      return;
    }
    setCreateError('');
    try {
      await adminApi.createOrg({
        name: newOrg.name,
        slug: newOrg.slug,
        ownerId: parseInt(newOrg.ownerId),
        tierId: newOrg.tierId ? parseInt(newOrg.tierId) : undefined,
        balance: parseFloat(newOrg.balance) || 0,
        maxMembers: parseInt(newOrg.maxMembers) || 10,
      });
      setShowCreate(false);
      setNewOrg({ name: '', slug: '', ownerId: '', tierId: '', balance: '0', maxMembers: '10' });
      load();
    } catch (e: any) { setCreateError(e.message); }
  };

  const handleUpdate = async () => {
    if (!editOrg) return;
    try {
      await adminApi.updateOrg(editOrg.id, {
        name: editOrg.name,
        tierId: editOrg.tierId,
        ...balanceUpdate(editOrg),
        maxMembers: parseInt(editOrg.maxMembers) || 10,
        isActive: editOrg.isActive,
      });
      setEditOrg(null);
      load();
    } catch (e: any) { alert(e.message); }
  };

  const handleDelete = async (id: number) => {
    if (!confirm('确定删除此组织？将同时解除所有成员关联')) return;
    try { await adminApi.deleteOrg(id); load(); } catch (e: any) { alert(e.message); }
  };

  const slugify = (text: string) => text.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-|-$/g, '');

  return (
    <div className="space-y-4 max-w-[1440px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <h1 className="text-[20px] font-semibold tracking-tight text-[var(--lx-text)]">组织管理</h1>
          <span className="inline-flex items-center rounded-full bg-[var(--lx-pill)] border border-[var(--lx-border)] px-2.5 py-0.5 text-[11px] text-[var(--lx-muted)] tabular-nums">
            共 {orgs.length} 个组织
          </span>
        </div>
        <button type="button" onClick={() => setShowCreate(true)} className="admin-btn-primary admin-compact-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs">
          <Building2 className="w-3.5 h-3.5" /> 创建组织
        </button>
      </div>

      {/* Org Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {loading ? (
          <div className="col-span-2 admin-panel flex justify-center py-12"><div className="w-6 h-6 border-2 border-[var(--lx-border)] border-t-[var(--earth-primary)] rounded-full animate-spin" /></div>
        ) : orgs.length === 0 ? (
          <div className="col-span-2 admin-panel text-center py-12 text-[var(--lx-muted)] text-xs">暂无组织，点击上方按钮创建</div>
        ) : orgs.map(org => (
          <div key={org.id} className="admin-panel p-4 hover:border-[var(--lx-border-strong)] transition-colors">
            <div className="flex items-start justify-between gap-3 mb-3.5">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-[var(--lx-text)] flex items-center gap-2">
                  <span className="truncate">{org.name}</span>
                  <span className={`text-[10px] px-1.5 py-0.5 rounded-md border font-medium shrink-0 ${org.isActive ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20' : 'bg-rose-500/10 text-rose-500 border-rose-500/20'}`}>
                    {org.isActive ? '启用' : '禁用'}
                  </span>
                </h3>
                <p className="text-[11px] text-[var(--lx-muted)] mt-0.5 font-mono truncate">{org.slug}</p>
              </div>
              <div className="flex items-center gap-0.5 shrink-0">
                <button type="button" onClick={() => setEditOrg({ ...org })} className="admin-quiet-action admin-action-btn px-2 py-0.5 rounded-md text-xs font-medium">编辑</button>
                <button type="button" onClick={() => handleDelete(org.id)} className="admin-quiet-action is-danger admin-action-btn px-2 py-0.5 rounded-md text-xs font-medium">删除</button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="admin-panel-subtle p-2.5 text-center">
                <Users className="w-3.5 h-3.5 text-sky-500 mx-auto mb-1" />
                <p className="text-base font-semibold tabular-nums text-[var(--lx-text)]">{org.memberCount}</p>
                <p className="text-[10px] text-[var(--lx-muted)]">成员</p>
              </div>
              <div className="admin-panel-subtle p-2.5 text-center">
                <Wallet className="w-3.5 h-3.5 text-emerald-500 mx-auto mb-1" />
                <p className="text-base font-semibold tabular-nums text-[var(--lx-text)]">¥{(org.balance || 0).toFixed(2)}</p>
                <p className="text-[10px] text-[var(--lx-muted)]">余额</p>
              </div>
              <div className="admin-panel-subtle p-2.5 text-center">
                <Crown className="w-3.5 h-3.5 text-indigo-500 mx-auto mb-1" />
                <p className="text-xs font-medium text-indigo-500 truncate mt-1">{org.tierName || '—'}</p>
                <p className="text-[10px] text-[var(--lx-muted)] mt-0.5">等级</p>
              </div>
              <div className="admin-panel-subtle p-2.5 text-center">
                <UserPlus className="w-3.5 h-3.5 text-amber-500 mx-auto mb-1" />
                <p className="text-xs font-medium text-[var(--lx-text)] truncate mt-1" title={org.ownerEmail}>{org.ownerEmail || '—'}</p>
                <p className="text-[10px] text-[var(--lx-muted)] mt-0.5">Owner</p>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Create Modal */}
      {showCreate && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50" onClick={() => setShowCreate(false)}>
          <div role="dialog" aria-modal="true" className="admin-panel p-6 w-full max-w-md shadow-2xl" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-semibold text-white mb-5">创建新组织</h3>
            <div className="space-y-4">
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">组织名称 *</label>
                <input type="text" value={newOrg.name} onChange={e => {
                  setNewOrg({ ...newOrg, name: e.target.value, slug: slugify(e.target.value) });
                }} placeholder="如: 某某科技有限公司" className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none placeholder:text-zinc-600" />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">标识（slug）*</label>
                <input type="text" value={newOrg.slug} onChange={e => setNewOrg({ ...newOrg, slug: e.target.value })} placeholder="如: acme-corp" className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none placeholder:text-zinc-600 font-mono" />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">拥有者（企业管理员） *</label>
                <select value={newOrg.ownerId} onChange={e => setNewOrg({ ...newOrg, ownerId: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none">
                  <option value="">选择用户...</option>
                  {allUsers.filter(u => !u.orgId).map(u => (
                    <option key={u.id} value={u.id}>{u.email} ({u.username})</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1.5">等级</label>
                  <select value={newOrg.tierId} onChange={e => setNewOrg({ ...newOrg, tierId: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none">
                    <option value="">默认</option>
                    {tiers.map((t: any) => <option key={t.id} value={t.id}>{t.displayName}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1.5">初始余额 (¥)</label>
                  <input type="number" value={newOrg.balance} onChange={e => setNewOrg({ ...newOrg, balance: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none" />
                </div>
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">最大成员数</label>
                <input type="number" value={newOrg.maxMembers} onChange={e => setNewOrg({ ...newOrg, maxMembers: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none" />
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

      {/* Edit Modal */}
      {editOrg && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50" onClick={() => setEditOrg(null)}>
          <div role="dialog" aria-modal="true" className="admin-panel p-6 w-full max-w-md shadow-2xl" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-semibold text-white mb-5">编辑组织: {editOrg.name}</h3>
            <div className="space-y-4">
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">名称</label>
                <input type="text" value={editOrg.name} onChange={e => setEditOrg({ ...editOrg, name: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1.5">等级</label>
                  <select value={editOrg.tierId} onChange={e => setEditOrg({ ...editOrg, tierId: parseInt(e.target.value) })} className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none">
                    {tiers.map((t: any) => <option key={t.id} value={t.id}>{t.displayName}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1.5 font-medium flex items-center justify-between">
                    <span>💰 余额 (¥)</span>
                    <span className="text-[10px] text-zinc-500 font-normal">点击下方按钮快捷充值</span>
                  </label>
                  <input type="number" value={balanceInput(editOrg.balance)} onChange={e => setEditOrg({ ...editOrg, balanceChanged: true, balance: e.target.value })} step="0.01" className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none" />
                  <div className="flex gap-1.5 mt-2">
                    {[100, 500, 1000, 5000, 10000].map(amount => (
                      <button
                        key={amount}
                        type="button"
                        onClick={() => {
                          const current = parseFloat(editOrg.balance) || 0;
                          setEditOrg({ ...editOrg, balanceChanged: true, balance: (current + amount).toFixed(2) });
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
                            const current = parseFloat(editOrg.balance) || 0;
                            setEditOrg({ ...editOrg, balanceChanged: true, balance: Math.max(0, current + amount).toFixed(2) });
                          }
                        }
                      }}
                      className="px-2.5 py-1 bg-zinc-500/10 hover:bg-zinc-500/20 text-zinc-300 rounded-lg text-[10px] font-medium transition-colors border border-zinc-500/15"
                    >
                      自定义
                    </button>
                  </div>
                </div>
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">最大成员数</label>
                <input type="number" value={editOrg.maxMembers} onChange={e => setEditOrg({ ...editOrg, maxMembers: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none" />
              </div>
              <div className="flex items-center gap-3">
                <label className="text-xs text-zinc-400">状态</label>
                <button onClick={() => setEditOrg({ ...editOrg, isActive: editOrg.isActive ? 0 : 1 })} className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${editOrg.isActive ? 'bg-green-500/20 text-green-400' : 'bg-red-500/20 text-red-400'}`}>
                  {editOrg.isActive ? '✅ 启用' : '🚫 禁用'}
                </button>
              </div>
            </div>
            <div className="flex gap-3 mt-6">
              <button onClick={() => setEditOrg(null)} className="flex-1 py-2.5 bg-white/5 hover:bg-white/10 rounded-xl text-sm transition-colors">取消</button>
              <button onClick={handleUpdate} className="flex-1 py-2.5 bg-blue-600 hover:bg-blue-500 rounded-xl text-sm font-medium transition-colors">保存</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
