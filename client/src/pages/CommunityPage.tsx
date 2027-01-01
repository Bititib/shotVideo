import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Flame, Globe, Heart, Play, Plus, RefreshCw, Search, Star, X } from 'lucide-react';
import { showcaseApi, type ShowcaseCategory, type ShowcaseWork } from '../api/showcase';
import { useAuthStore } from '../stores/authStore';
import { saveStudioHandoff } from '../utils/studioHandoff';
import type { SkillTargetMode } from '../stores/skillStore';

const CATEGORY_TABS: Array<{ id: 'all' | ShowcaseCategory; label: string }> = [
  { id: 'all', label: '全部成片' },
  { id: 'ecom', label: '电商带货' },
  { id: 'drama', label: 'AI 漫剧' },
  { id: 'other', label: '创意大片' },
];

export default function CommunityPage() {
  const navigate = useNavigate();
  const { isAuthenticated, openLoginModal } = useAuthStore();

  const [works, setWorks] = useState<ShowcaseWork[]>([]);
  const [loading, setLoading] = useState(true);
  const [category, setCategory] = useState<'all' | ShowcaseCategory>('all');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<'hot' | 'latest'>('hot');
  const [previewWork, setPreviewWork] = useState<ShowcaseWork | null>(null);
  const [toast, setToast] = useState('');

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((curr) => (curr === msg ? '' : curr)), 2400);
  };

  const loadWorks = useCallback(async () => {
    setLoading(true);
    try {
      const res = await showcaseApi.list({ limit: 80 });
      setWorks(Array.isArray(res.works) ? res.works : []);
    } catch {
      setWorks([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWorks();
  }, [loadWorks, isAuthenticated]);

  const filteredWorks = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = works.filter((w) => {
      if (category !== 'all' && w.category !== category) return false;
      if (!q) return true;
      return `${w.title} ${w.authorName} ${w.prompt} ${w.modelId || ''}`.toLowerCase().includes(q);
    });
    if (sortBy === 'latest') {
      return [...list].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    }
    return [...list].sort((a, b) => {
      if (a.isFeatured !== b.isFeatured) return a.isFeatured ? -1 : 1;
      if (b.likesCount !== a.likesCount) return b.likesCount - a.likesCount;
      return (b.createdAt || '').localeCompare(a.createdAt || '');
    });
  }, [works, category, search, sortBy]);

  const handleToggleLike = async (work: ShowcaseWork, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!isAuthenticated) {
      openLoginModal('/app/community');
      return;
    }
    try {
      const res = await showcaseApi.toggleLike(work.id);
      setWorks((prev) =>
        prev.map((item) =>
          item.id === work.id ? { ...item, likedByMe: res.liked, likesCount: res.likesCount } : item,
        ),
      );
      setPreviewWork((curr) =>
        curr && curr.id === work.id ? { ...curr, likedByMe: res.liked, likesCount: res.likesCount } : curr,
      );
    } catch {
      showToast('点赞失败，请稍后重试');
    }
  };

  const handleRemix = (work: ShowcaseWork) => {
    void showcaseApi.recordRemix(work.id);
    const targetMode: SkillTargetMode = work.mediaType === 'image' ? 'image' : 'video';
    const baseRoute = targetMode === 'image' ? '/app/image-gen' : '/app/video';
    const targetRoute = work.modelId ? `${baseRoute}?model=${encodeURIComponent(work.modelId)}` : baseRoute;
    saveStudioHandoff({
      prompt: work.prompt || work.title,
      modelId: work.modelId,
      aspectRatio: work.aspectRatio || '16:9',
      mode: targetMode,
      createdAt: Date.now(),
    });
    setPreviewWork(null);
    if (!isAuthenticated) {
      openLoginModal(targetRoute);
      return;
    }
    navigate(targetRoute);
  };

  const handlePublishEntry = () => {
    if (!isAuthenticated) {
      openLoginModal('/app/history');
      return;
    }
    navigate('/app/history');
  };

  return (
    <div className="lx-commercial-page h-full overflow-y-auto px-3.5 sm:px-8 pt-4 sm:pt-7 pb-16">
      <div className="max-w-6xl mx-auto space-y-4 sm:space-y-5">
        {/* Header */}
        <div className="flex items-start sm:items-center justify-between flex-wrap gap-3">
          <div>
            <h1 className="text-xl sm:text-2xl font-semibold tracking-tight flex items-center gap-2">
              <Flame className="w-5 h-5 text-indigo-400" />
              <span>创作者社区</span>
            </h1>
            <p className="text-xs lx-muted mt-1">
              浏览社区创作者发布的真实 AI 视频与图片成片，支持点赞收藏与一键做同款
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadWorks()}
              className="px-3 py-2 rounded-full text-xs lx-pill inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>刷新</span>
            </button>
            <button
              type="button"
              onClick={handlePublishEntry}
              className="lx-send-btn px-4 py-2 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>发布我的成片</span>
            </button>
          </div>
        </div>

        {/* Filters & Sort */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3">
          <div className="flex items-center gap-1.5 flex-nowrap overflow-x-auto [&::-webkit-scrollbar]:hidden pb-0.5">
            {CATEGORY_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setCategory(tab.id)}
                className={`px-3.5 py-1.5 rounded-full text-xs shrink-0 whitespace-nowrap lx-pill cursor-pointer ${
                  category === tab.id ? 'is-active' : ''
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <div className="inline-flex p-0.5 rounded-full lx-card text-xs shrink-0">
              <button
                type="button"
                onClick={() => setSortBy('hot')}
                className={`px-3 py-1 rounded-full cursor-pointer ${sortBy === 'hot' ? 'lx-pill is-active' : 'lx-muted'}`}
              >
                最热
              </button>
              <button
                type="button"
                onClick={() => setSortBy('latest')}
                className={`px-3 py-1 rounded-full cursor-pointer ${sortBy === 'latest' ? 'lx-pill is-active' : 'lx-muted'}`}
              >
                最新
              </button>
            </div>
            <div className="relative flex-1 sm:flex-none sm:w-56">
              <Search className="w-3.5 h-3.5 lx-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索标题、作者、模型…"
                className="w-full pl-8 pr-3 py-1.5 rounded-full lx-card text-xs outline-none"
              />
            </div>
          </div>
        </div>

        {/* Feed Grid */}
        {loading && filteredWorks.length === 0 ? (
          <div className="py-16 text-center text-xs lx-muted">正在加载社区成片…</div>
        ) : filteredWorks.length === 0 ? (
          <div className="lx-card rounded-2xl p-14 text-center space-y-3">
            <div className="w-12 h-12 mx-auto rounded-2xl lx-pill flex items-center justify-center">
              <Globe className="w-5 h-5 text-indigo-400" />
            </div>
            <p className="text-sm font-semibold">社区还没有成片作品</p>
            <p className="text-xs lx-muted max-w-md mx-auto leading-relaxed">
              前往左侧底部「资产」找到你已完成的视频或图片，点击地球图标即可一键发布到创作者社区，让更多人点赞并做同款。
            </p>
            <button
              type="button"
              onClick={handlePublishEntry}
              className="lx-send-btn px-5 py-2 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>去我的资产发布第一条成片</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5 sm:gap-4">
            {filteredWorks.map((work) => (
              <div
                key={work.id}
                role="button"
                tabIndex={0}
                onClick={() => setPreviewWork(work)}
                onKeyDown={(e) => e.key === 'Enter' && setPreviewWork(work)}
                className="lx-card group relative rounded-2xl overflow-hidden aspect-[4/5] cursor-pointer"
              >
                {work.mediaType === 'video' && (!work.coverUrl || work.coverUrl === work.mediaUrl || /\.(mp4|webm|mov|mkv|m4v)(\?|$)/i.test(work.coverUrl)) ? (
                  <video
                    src={work.mediaUrl}
                    muted
                    playsInline
                    preload="metadata"
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                  />
                ) : (
                  <img
                    src={work.coverUrl || work.mediaUrl}
                    alt={work.title}
                    loading="lazy"
                    decoding="async"
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                  />
                )}
                <div className="lx-card-vignette absolute inset-0" />

                <div className="absolute top-3 left-3 flex items-center gap-1.5 max-w-[70%]">
                  <span className="lx-glass-badge px-2.5 py-0.5 rounded-full text-[11px] truncate">
                    {work.mediaType === 'video' ? '▶ 视频' : '🖼 图片'} · {work.authorName}
                  </span>
                  {work.isFeatured && (
                    <span className="px-1.5 py-0.5 rounded-full bg-amber-500/85 text-white text-[10px] inline-flex items-center">
                      <Star className="w-2.5 h-2.5 fill-current" />
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={(e) => void handleToggleLike(work, e)}
                  aria-label={work.likedByMe ? '取消点赞' : '点赞'}
                  className={`lx-glass-badge absolute top-3 right-3 px-2 py-0.5 rounded-full text-[11px] inline-flex items-center gap-1 cursor-pointer ${
                    work.likedByMe ? 'text-rose-400' : ''
                  }`}
                >
                  <Heart className={`w-3 h-3 ${work.likedByMe ? 'fill-current' : ''}`} />
                  <span>{work.likesCount}</span>
                </button>

                <div className="absolute inset-x-2.5 sm:inset-x-3.5 bottom-2.5 sm:bottom-3.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-white text-xs font-medium truncate">{work.title}</div>
                    {work.modelId && (
                      <div className="text-[10px] text-white/65 truncate">{work.modelId}</div>
                    )}
                  </div>
                  <span className="px-2.5 py-1 rounded-full bg-white text-black text-[10px] sm:text-[11px] font-semibold opacity-95 md:opacity-0 md:group-hover:opacity-100 transition-opacity shrink-0">
                    {work.allowRemix ? '做同款' : '观看'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Preview Modal */}
      {previewWork && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-2.5 sm:p-4"
          onClick={() => setPreviewWork(null)}
        >
          <div
            className="w-full max-w-3xl max-h-[90dvh] overflow-y-auto md:overflow-hidden rounded-2xl sm:rounded-3xl lx-composer grid grid-cols-1 md:grid-cols-12 text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="md:col-span-7 bg-black flex items-center justify-center min-h-[200px] sm:min-h-[280px] max-h-[45dvh] md:max-h-[75vh]">
              {previewWork.mediaType === 'video' ? (
                <video src={previewWork.mediaUrl} controls autoPlay className="w-full h-full max-h-[45dvh] md:max-h-[75vh] object-contain" />
              ) : (
                <img src={previewWork.mediaUrl} alt={previewWork.title} className="w-full h-full max-h-[45dvh] md:max-h-[75vh] object-contain" />
              )}
            </div>
            <div className="md:col-span-5 p-4 sm:p-5 flex flex-col gap-3.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-base font-semibold truncate">{previewWork.title}</h2>
                  <p className="text-[11px] lx-muted mt-0.5">
                    作者：{previewWork.authorName}
                    {previewWork.modelId ? ` · 模型：${previewWork.modelId}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewWork(null)}
                  className="w-7 h-7 rounded-full lx-pill flex items-center justify-center shrink-0 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {previewWork.allowRemix && previewWork.prompt ? (
                <div className="flex-1 overflow-y-auto space-y-1.5">
                  <div className="text-[11px] lx-muted">公开同款提示词</div>
                  <div className="p-3 rounded-xl lx-card leading-relaxed whitespace-pre-wrap max-h-48 overflow-y-auto">
                    {previewWork.prompt}
                  </div>
                </div>
              ) : (
                <div className="flex-1 text-xs lx-muted">作者仅公开成片展示，未公开原始提示词。</div>
              )}

              <div className="pt-3 border-t lx-border flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => void handleToggleLike(previewWork)}
                  className={`px-3.5 py-2 rounded-full lx-pill inline-flex items-center gap-1.5 cursor-pointer ${
                    previewWork.likedByMe ? 'text-rose-400 font-semibold' : ''
                  }`}
                >
                  <Heart className={`w-3.5 h-3.5 ${previewWork.likedByMe ? 'fill-current' : ''}`} />
                  <span>{previewWork.likesCount}</span>
                </button>
                {previewWork.allowRemix && (
                  <button
                    type="button"
                    onClick={() => handleRemix(previewWork)}
                    className="lx-send-btn px-4 py-2 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>一键做同款 →</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div role="status" className="fixed bottom-[calc(74px+env(safe-area-inset-bottom))] md:bottom-6 inset-x-4 md:inset-x-auto md:right-6 z-50 px-4 py-2 rounded-full bg-indigo-600 text-white text-xs font-medium shadow-lg text-center">
          {toast}
        </div>
      )}
    </div>
  );
}
