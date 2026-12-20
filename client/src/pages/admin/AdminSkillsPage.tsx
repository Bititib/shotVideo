import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, EyeOff, Globe, Lock, RefreshCw, Search, Sparkles, Star, Trash2 } from 'lucide-react';
import { getSkillCategoryMeta, SKILL_CATEGORIES, type SkillRecord } from '../../../../shared/skills';
import { skillsApi } from '../../api/skills';
import { showcaseApi, type ShowcaseWork } from '../../api/showcase';

export default function AdminSkillsPage() {
  const [section, setSection] = useState<'skills' | 'showcase'>('skills');
  const [skills, setSkills] = useState<SkillRecord[]>([]);
  const [works, setWorks] = useState<ShowcaseWork[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState('');

  const loadSkills = useCallback(async () => {
    setLoading(true);
    try {
      const [skillData, workData] = await Promise.all([
        skillsApi.adminList({
          category,
          reviewStatus: statusFilter,
          q: search,
        }),
        showcaseApi.adminList().catch(() => ({ works: [] })),
      ]);
      setSkills(skillData.skills || []);
      setWorks(workData.works || []);
    } catch (err: any) {
      setMessage(err.message || '加载广场数据失败');
    } finally {
      setLoading(false);
    }
  }, [category, statusFilter, search]);

  useEffect(() => {
    void loadSkills();
  }, [loadSkills]);

  const handleModerate = async (
    skill: SkillRecord,
    patch: { reviewStatus?: 'approved' | 'hidden' | 'rejected'; isFeatured?: boolean; visibility?: 'public' | 'private' },
  ) => {
    setBusyId(skill.id);
    try {
      const { skill: updated } = await skillsApi.adminModerate(skill.id, patch);
      setSkills((prev) => prev.map((item) => (item.id === skill.id ? updated : item)));
    } catch (err: any) {
      setMessage(err.message || '操作失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (skill: SkillRecord) => {
    setBusyId(skill.id);
    try {
      await skillsApi.remove(skill.id);
      setSkills((prev) => prev.filter((item) => item.id !== skill.id));
    } catch (err: any) {
      setMessage(err.message || '删除失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleModerateWork = async (
    work: ShowcaseWork,
    patch: { reviewStatus?: 'approved' | 'hidden' | 'rejected'; isFeatured?: boolean },
  ) => {
    setBusyId(work.id);
    try {
      const { work: updated } = await showcaseApi.adminModerate(work.id, patch);
      setWorks((prev) => prev.map((item) => (item.id === work.id ? updated : item)));
    } catch (err: any) {
      setMessage(err.message || '操作失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteWork = async (work: ShowcaseWork) => {
    setBusyId(work.id);
    try {
      await showcaseApi.remove(work.id);
      setWorks((prev) => prev.filter((item) => item.id !== work.id));
    } catch (err: any) {
      setMessage(err.message || '删除失败');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="p-6 md:p-8 max-w-6xl mx-auto space-y-5">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight text-[var(--lx-text)] flex items-center gap-2">
            <Sparkles className="w-5 h-5" />
            <span>广场内容管理（Skill & 社区成片）</span>
          </h1>
          <p className="text-xs text-zinc-400 mt-1">
            审核用户发布的公开 Skill 与社区成片、设置精选置顶或一键下架
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex p-1 rounded-xl border border-white/10 gap-1 text-xs">
            <button
              type="button"
              onClick={() => setSection('skills')}
              className={`px-3 py-1.5 rounded-lg ${section === 'skills' ? 'bg-indigo-500 text-white font-semibold' : ''}`}
            >
              Skill 广场 ({skills.length})
            </button>
            <button
              type="button"
              onClick={() => setSection('showcase')}
              className={`px-3 py-1.5 rounded-lg ${section === 'showcase' ? 'bg-indigo-500 text-white font-semibold' : ''}`}
            >
              社区成片 ({works.length})
            </button>
          </div>
          <button
            type="button"
            onClick={() => void loadSkills()}
            className="px-3.5 py-2 rounded-xl border border-white/10 text-xs flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>刷新</span>
          </button>
        </div>
      </div>

      {message && (
        <div className="px-4 py-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-400 text-xs">
          {message}
        </div>
      )}

      {section === 'showcase' ? (
        <div className="admin-panel overflow-x-auto">
          <table className="w-full min-w-[900px] text-left text-xs">
            <thead className="admin-table-head">
              <tr>
                <th className="px-4 py-2.5">成片作品</th>
                <th className="px-4 py-2.5">作者 / 模型</th>
                <th className="px-4 py-2.5">状态</th>
                <th className="px-4 py-2.5">点赞 / 同款</th>
                <th className="px-4 py-2.5 text-right">管理操作</th>
              </tr>
            </thead>
            <tbody>
              {works.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-[var(--lx-muted)]">
                    {loading ? '正在加载…' : '暂无用户发布的社区成片'}
                  </td>
                </tr>
              ) : (
                works.map((w) => {
                  const busy = busyId === w.id;
                  return (
                    <tr key={w.id} className="admin-table-row">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          {w.mediaType === 'video' ? (
                            <video src={w.mediaUrl} muted playsInline preload="metadata" className="w-12 h-10 rounded-lg object-cover bg-black shrink-0" />
                          ) : (
                            <img src={w.coverUrl} alt="" className="w-12 h-10 rounded-lg object-cover shrink-0" />
                          )}
                          <div className="min-w-0">
                            <div className="font-semibold flex items-center gap-1.5">
                              <span>{w.title}</span>
                              {w.isFeatured && <Star className="w-3.5 h-3.5 text-amber-400 fill-current" />}
                            </div>
                            <div className="text-[11px] text-zinc-400">{w.mediaType === 'video' ? '视频成片' : '图片作品'} · {w.aspectRatio}</div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div>{w.authorName}</div>
                        {w.modelId && <div className="text-[11px] text-zinc-400">{w.modelId}</div>}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className={`px-2 py-0.5 rounded-full text-[11px] ${w.reviewStatus === 'approved' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-rose-500/15 text-rose-400'}`}>
                          {w.reviewStatus === 'approved' ? '已展示' : '已下架'}
                        </span>
                      </td>
                      <td className="px-4 py-3 tabular-nums whitespace-nowrap">
                        {w.likesCount} 赞 / {w.remixCount} 同款
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleModerateWork(w, { isFeatured: !w.isFeatured })}
                            className="px-2.5 py-1 rounded-lg border border-white/10 text-[11px]"
                          >
                            {w.isFeatured ? '取消精选' : '设为精选'}
                          </button>
                          {w.reviewStatus === 'approved' ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleModerateWork(w, { reviewStatus: 'hidden' })}
                              className="px-2.5 py-1 rounded-lg border border-white/10 text-[11px] inline-flex items-center gap-1"
                            >
                              <EyeOff className="w-3 h-3" /> 下架
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleModerateWork(w, { reviewStatus: 'approved' })}
                              className="px-2.5 py-1 rounded-lg border border-white/10 text-[11px] inline-flex items-center gap-1"
                            >
                              <CheckCircle2 className="w-3 h-3" /> 恢复
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDeleteWork(w)}
                            className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-500/15"
                            title="删除"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      ) : (
      <>
      <div className="flex items-center gap-3 flex-wrap">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索 Skill 名称、/指令或作者…"
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-white/10 text-xs"
          />
        </div>
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="px-3 py-2 rounded-xl border border-white/10 text-xs"
        >
          <option value="all">全部能力</option>
          {SKILL_CATEGORIES.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 rounded-xl border border-white/10 text-xs"
        >
          <option value="all">全部审核状态</option>
          <option value="approved">已上架</option>
          <option value="hidden">已下架</option>
          <option value="rejected">已驳回</option>
        </select>
      </div>

      <div className="admin-panel overflow-x-auto">
        <table className="w-full min-w-[920px] text-left text-xs">
          <thead className="admin-table-head">
            <tr>
              <th className="px-4 py-2.5">Skill</th>
              <th className="px-4 py-2.5">类型 / 模型</th>
              <th className="px-4 py-2.5">作者</th>
              <th className="px-4 py-2.5">可见 / 状态</th>
              <th className="px-4 py-2.5">使用次数</th>
              <th className="px-4 py-2.5 text-right">管理操作</th>
            </tr>
          </thead>
          <tbody>
            {skills.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-[var(--lx-muted)]">
                  {loading ? '正在加载…' : '暂无符合条件的 Skill'}
                </td>
              </tr>
            ) : (
              skills.map((sk) => {
                const cat = getSkillCategoryMeta(sk.category);
                const busy = busyId === sk.id;
                return (
                  <tr key={sk.id} className="admin-table-row">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <img src={sk.coverUrl} alt="" className="w-10 h-10 rounded-lg object-cover shrink-0" />
                        <div className="min-w-0">
                          <div className="font-semibold flex items-center gap-1.5">
                            <span>{sk.name}</span>
                            {sk.isFeatured && <Star className="w-3.5 h-3.5 text-amber-400 fill-current" />}
                          </div>
                          <div className="text-[11px] text-zinc-400">{sk.command}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div>{cat.label}</div>
                      {sk.modelId && <div className="text-[11px] text-zinc-400 truncate max-w-[160px]">{sk.modelId}</div>}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">{sk.authorName}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/10 text-[11px]">
                          {sk.visibility === 'public' ? <Globe className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
                          {sk.visibility === 'public' ? '公开' : '私有'}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] ${
                            sk.reviewStatus === 'approved'
                              ? 'bg-emerald-500/15 text-emerald-400'
                              : 'bg-rose-500/15 text-rose-400'
                          }`}
                        >
                          {sk.reviewStatus === 'approved' ? '正常' : sk.reviewStatus === 'hidden' ? '已下架' : '已驳回'}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3 tabular-nums whitespace-nowrap">{sk.usageCount}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleModerate(sk, { isFeatured: !sk.isFeatured })}
                          className="px-2.5 py-1 rounded-lg border border-white/10 text-[11px]"
                        >
                          {sk.isFeatured ? '取消精选' : '设为精选'}
                        </button>
                        {sk.reviewStatus === 'approved' ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleModerate(sk, { reviewStatus: 'hidden' })}
                            className="px-2.5 py-1 rounded-lg border border-white/10 text-[11px] inline-flex items-center gap-1"
                          >
                            <EyeOff className="w-3 h-3" /> 下架
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleModerate(sk, { reviewStatus: 'approved' })}
                            className="px-2.5 py-1 rounded-lg border border-white/10 text-[11px] inline-flex items-center gap-1"
                          >
                            <CheckCircle2 className="w-3 h-3" /> 恢复上架
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDelete(sk)}
                          className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-500/15"
                          title="删除"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      </>
      )}
    </div>
  );
}
