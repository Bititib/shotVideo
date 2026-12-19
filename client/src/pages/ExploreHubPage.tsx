import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowUp, ChevronDown, Cpu, Heart, Play, Plus, Sparkles, X, Zap } from 'lucide-react';
import { useAuthStore } from '../stores/authStore';
import { BUILTIN_SKILLS, useSkillStore, type SkillTargetMode, type UserSkill } from '../stores/skillStore';
import { extractShareUrl } from '../../../shared/videoShareUrl';
import type { SkillCategory } from '../../../shared/skills';
import { showcaseApi, type ShowcaseWork } from '../api/showcase';
import { fetchVideoModels, getCachedVideoModels, type VideoModel } from '../api/video';
import { fetchImageModels, getCachedImageModels, imageReferenceLimit, type ImageModel } from '../api/imageGen';
import DurationRulerPopover from '../components/DurationRulerPopover';

export interface StudioHandoffPayload {
  prompt: string;
  modelId?: string;
  referenceUrl?: string;
  aspectRatio?: string;
  duration?: number;
  imageCount?: number;
  mode: SkillCategory;
  createdAt: number;
}

export const STUDIO_HANDOFF_KEY = 'lx_studio_handoff';
let memoryHandoff: StudioHandoffPayload | null = null;

export function saveStudioHandoff(payload: StudioHandoffPayload) {
  memoryHandoff = payload;
  try {
    // Avoid exceeding sessionStorage ~5MB limit with large base64 data URLs
    const safePayload =
      payload.referenceUrl && payload.referenceUrl.length > 500_000
        ? { ...payload, referenceUrl: undefined }
        : payload;
    window.sessionStorage.setItem(STUDIO_HANDOFF_KEY, JSON.stringify(safePayload));
  } catch {
    // memoryHandoff still preserves the full payload across SPA navigation
  }
}

export function consumeStudioHandoff(expectedMode?: SkillCategory): StudioHandoffPayload | null {
  if (memoryHandoff) {
    const candidate = memoryHandoff;
    if (Date.now() - (candidate.createdAt || 0) > 10 * 60 * 1000) {
      memoryHandoff = null;
    } else if (!expectedMode || candidate.mode === expectedMode) {
      memoryHandoff = null;
      try {
        window.sessionStorage.removeItem(STUDIO_HANDOFF_KEY);
      } catch {}
      return candidate;
    }
  }
  try {
    const raw = window.sessionStorage.getItem(STUDIO_HANDOFF_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StudioHandoffPayload;
    if (Date.now() - (parsed.createdAt || 0) > 10 * 60 * 1000) {
      window.sessionStorage.removeItem(STUDIO_HANDOFF_KEY);
      return null;
    }
    if (expectedMode && parsed.mode !== expectedMode) return null;
    window.sessionStorage.removeItem(STUDIO_HANDOFF_KEY);
    return parsed;
  } catch {
    return null;
  }
}

interface GalleryCardItem {
  id: string;
  title: string;
  badge: string;
  categories: Array<'community' | 'ecom' | 'drama' | 'skill'>;
  imageUrl: string;
  mode: SkillTargetMode;
  aspectRatio: string;
  prompt: string;
  skill?: UserSkill;
  communityWork?: ShowcaseWork;
}

const SHOWCASE_ITEMS: GalleryCardItem[] = [
  {
    id: 'perfume-macro',
    title: '琥珀香水流体微距',
    badge: '▶ 00:05 · 视频复刻',
    categories: ['ecom'],
    imageUrl: '/showcase/ecom-perfume.jpg',
    mode: 'video',
    aspectRatio: '16:9',
    prompt: '保持 @图1 落日琥珀高定玻璃香水瓶外观一致，黑曜石水面涟漪微距慢动作推进，电影级商业光影',
  },
  {
    id: 'rain-letter',
    title: '雨夜来信 · 第一集',
    badge: '▶ 电影短剧',
    categories: ['drama'],
    imageUrl: '/comic-styles/semi-real-v1.webp',
    mode: 'video',
    aspectRatio: '16:9',
    prompt: '雨夜暖光老洋房门口，短发女主角手持信封凝视镜头，雨水反光街道与柔和门灯冷暖对比，电影级浅景深',
  },
  {
    id: 'nordic-skincare',
    title: '北欧晨光精华主图',
    badge: '⚡ 白底换景 Skill',
    categories: ['ecom', 'skill'],
    imageUrl: '/showcase/ecom-skincare.jpg',
    mode: 'image',
    aspectRatio: '3:4',
    prompt: BUILTIN_SKILLS[0].promptTemplate,
    skill: BUILTIN_SKILLS[0],
  },
  {
    id: 'fantasy-3d',
    title: '3D 国漫连续分镜',
    badge: '▶ 3D 锁脸漫剧',
    categories: ['drama'],
    imageUrl: '/comic-styles/3d-fantasy-v1.webp',
    mode: 'video',
    aspectRatio: '16:9',
    prompt: '保持 @图1 3D次世代CG角色五官一致，黄昏雨巷暖光逆光发丝细节，镜头轻柔推近',
  },
  {
    id: 'camp-coffee',
    title: '露营咖啡机带货片',
    badge: '▶ TikTok 爆款',
    categories: ['ecom'],
    imageUrl: '/showcase/ecom-coffee.jpg',
    mode: 'video',
    aspectRatio: '9:16',
    prompt: '晨雾森林胡桃木桌面，便携浓缩咖啡机萃取出丰富油脂慢动作特写，自然晨光氛围感带货镜头',
  },
  {
    id: 'cel-anime',
    title: '日系赛璐珞番剧',
    badge: '漫剧配音',
    categories: ['drama'],
    imageUrl: '/comic-styles/cel-anime-v1.webp',
    mode: 'video',
    aspectRatio: '16:9',
    prompt: '日系赛璐珞动画风格，暮色雨街少女门前驻足回眸，温暖门灯对比，细腻二维动画光影',
  },
  {
    id: 'graphic-comic',
    title: '高对比美漫短剧',
    badge: '⚡ 分镜 Skill',
    categories: ['drama', 'skill'],
    imageUrl: '/comic-styles/graphic-comic-v1.webp',
    mode: 'image',
    aspectRatio: '16:9',
    prompt: BUILTIN_SKILLS[3].promptTemplate,
    skill: BUILTIN_SKILLS[3],
  },
  {
    id: 'watercolor-story',
    title: '水彩绘本有声故事',
    badge: '治愈水彩',
    categories: ['drama'],
    imageUrl: '/comic-styles/watercolor-v1.webp',
    mode: 'image',
    aspectRatio: '4:3',
    prompt: '手绘水彩治愈绘本画风，雨后黄昏街道柔和晕染光影，温暖童话故事质感',
  },
];

const DEFAULT_RATIOS = ['16:9', '9:16', '3:4', '4:3', '1:1'] as const;

function getRatioVisual(ratio: string): { id: string; label: string; hint: string; w: number; h: number } {
  const presets: Record<string, { hint: string; w: number; h: number }> = {
    '16:9': { hint: '横屏', w: 18, h: 11 },
    '9:16': { hint: '竖屏', w: 11, h: 18 },
    '3:4': { hint: '电商', w: 13, h: 16 },
    '4:3': { hint: '标准', w: 16, h: 13 },
    '1:1': { hint: '方图', w: 14, h: 14 },
    '21:9': { hint: '电影', w: 20, h: 9 },
    '2:3': { hint: '海报', w: 12, h: 17 },
    '3:2': { hint: '摄影', w: 17, h: 12 },
  };
  const hit = presets[ratio];
  if (hit) return { id: ratio, label: ratio, ...hit };
  const [rw, rh] = ratio.split(':').map(Number);
  if (rw > 0 && rh > 0) {
    const scale = 16 / Math.max(rw, rh);
    return { id: ratio, label: ratio, hint: '', w: Math.max(8, Math.round(rw * scale)), h: Math.max(8, Math.round(rh * scale)) };
  }
  return { id: ratio, label: ratio, hint: '', w: 14, h: 14 };
}

function getSupportedVideoDurations(model?: VideoModel): number[] {
  if (!model) return [5, 8, 10];
  if (Array.isArray(model.allowedSeconds) && model.allowedSeconds.length > 0) {
    return [...new Set(model.allowedSeconds.filter((n) => Number.isFinite(n) && n > 0))].sort((a, b) => a - b);
  }
  const rule = model.routingLimits?.duration;
  if (rule) {
    if (rule.mode === 'fixed' && rule.min > 0) return [rule.min];
    if (rule.mode === 'options' && Array.isArray(rule.values) && rule.values.length > 0) {
      return [...new Set(rule.values.filter((n) => Number.isFinite(n) && n > 0))].sort((a, b) => a - b);
    }
    if (rule.mode === 'range' && rule.min > 0 && rule.max >= rule.min) {
      const step = rule.step > 0 ? rule.step : 1;
      const all: number[] = [];
      for (let s = rule.min; s <= rule.max; s += step) all.push(s);
      if (all.length <= 8) return all;
      const preferred = [rule.min, 5, 6, 8, 10, 12, 15, 20, 25, rule.max].filter(
        (s) => s >= rule.min && s <= rule.max && (s - rule.min) % step === 0,
      );
      return [...new Set(preferred)].sort((a, b) => a - b);
    }
  }
  const max = model.maxSeconds && model.maxSeconds > 0 ? model.maxSeconds : 15;
  const fallback = [5, 8, 10, 15].filter((s) => s <= max);
  return fallback.length ? fallback : [max];
}

export default function ExploreHubPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { isAuthenticated, openLoginModal } = useAuthStore();
  const { publicSkills, customSkills, activeSkill, mountSkill, fetchSkills, loadedFromServer } = useSkillStore();

  const [videoModels, setVideoModels] = useState<VideoModel[]>(() => getCachedVideoModels());
  const [imageModels, setImageModels] = useState<ImageModel[]>(() => getCachedImageModels());
  const [selectedVideoModelId, setSelectedVideoModelId] = useState<string>(() => activeSkill?.category === 'video' && activeSkill.modelId ? activeSkill.modelId : '');
  const [selectedImageModelId, setSelectedImageModelId] = useState<string>(() => activeSkill?.category === 'image' && activeSkill.modelId ? activeSkill.modelId : '');

  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<SkillTargetMode>(() => activeSkill?.mode || 'video');
  const [aspectRatio, setAspectRatio] = useState<string>(() => activeSkill?.aspectRatio || '16:9');
  const [duration, setDuration] = useState<number>(() => activeSkill?.params?.duration || 5);
  const [imageCount, setImageCount] = useState<number>(1);
  const [referencePreview, setReferencePreview] = useState<string | null>(() => activeSkill?.referenceUrl || null);
  const [category, setCategory] = useState<'all' | 'community' | 'ecom' | 'drama' | 'skill'>(() => {
    const tab = new URLSearchParams(window.location.search).get('tab');
    return tab === 'community' || tab === 'ecom' || tab === 'drama' || tab === 'skill' ? tab : 'all';
  });
  const [showModeMenu, setShowModeMenu] = useState(false);
  const [showModelMenu, setShowModelMenu] = useState(false);
  const [showRatioMenu, setShowRatioMenu] = useState(false);
  const [showDurationMenu, setShowDurationMenu] = useState(false);
  const [showCountMenu, setShowCountMenu] = useState(false);
  const [showSkillMenu, setShowSkillMenu] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [communityWorks, setCommunityWorks] = useState<ShowcaseWork[]>([]);
  const [previewWork, setPreviewWork] = useState<ShowcaseWork | null>(null);
  const gallerySectionRef = useRef<HTMLElement>(null);
  const promptInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetchVideoModels().catch(() => null),
      fetchImageModels().catch(() => null),
    ]).then(([vModels, iModels]) => {
      if (!active) return;
      if (vModels && vModels.length > 0) setVideoModels(vModels);
      if (iModels && iModels.length > 0) setImageModels(iModels);
    });
    return () => {
      active = false;
    };
  }, [isAuthenticated]);

  const availableVideoModels = useMemo(() => {
    const avail = videoModels.filter((m) => m.available);
    return avail.length > 0 ? avail : videoModels;
  }, [videoModels]);

  const availableImageModels = useMemo(() => {
    const avail = imageModels.filter((m) => m.available);
    return avail.length > 0 ? avail : imageModels;
  }, [imageModels]);

  const currentVideoModel = useMemo(
    () => availableVideoModels.find((m) => m.id === selectedVideoModelId) || availableVideoModels[0],
    [availableVideoModels, selectedVideoModelId],
  );

  const currentImageModel = useMemo(
    () => availableImageModels.find((m) => m.id === selectedImageModelId) || availableImageModels[0],
    [availableImageModels, selectedImageModelId],
  );

  const currentModel = mode === 'video' ? currentVideoModel : currentImageModel;

  const supportedRatios = useMemo(() => {
    const modelRatios = currentModel?.routingLimits?.ratios;
    const raw = Array.isArray(modelRatios) && modelRatios.length > 0 ? modelRatios : [...DEFAULT_RATIOS];
    return raw.map(getRatioVisual);
  }, [currentModel]);

  const supportedDurations = useMemo(
    () => getSupportedVideoDurations(currentVideoModel),
    [currentVideoModel],
  );

  const supportedImageCounts = useMemo(() => {
    const fixed = currentImageModel?.routingLimits?.outputsPerTask;
    if (fixed && fixed > 0) return [fixed];
    const max = Math.max(1, Math.min(4, currentImageModel?.routingLimits?.maxOutputs || 4));
    return Array.from({ length: max }, (_, i) => i + 1);
  }, [currentImageModel]);

  const currentModelMaxRefImages = useMemo(() => {
    if (mode === 'image') {
      return currentImageModel ? imageReferenceLimit(currentImageModel) : 1;
    }
    if (!currentVideoModel) return 1;
    if (currentVideoModel.routingLimits) {
      return Math.max(
        currentVideoModel.routingLimits.maxImages || 0,
        currentVideoModel.routingLimits.firstFrame ? 1 : 0,
      );
    }
    return 1;
  }, [mode, currentImageModel, currentVideoModel]);

  const currentModelSupportsRef = currentModelMaxRefImages > 0;
  const isFixedImageCount = Boolean(currentImageModel?.routingLimits?.outputsPerTask);

  // Auto-snap aspectRatio when switching model/mode so it is always valid for the selected model
  useEffect(() => {
    if (supportedRatios.length > 0 && !supportedRatios.some((r) => r.id === aspectRatio)) {
      setAspectRatio(supportedRatios[0].id);
    }
  }, [supportedRatios, aspectRatio]);

  // Auto-snap duration when switching video model so it is always valid for the selected model
  useEffect(() => {
    if (mode === 'video' && supportedDurations.length > 0 && !supportedDurations.includes(duration)) {
      setDuration(supportedDurations[0]);
    }
  }, [mode, supportedDurations, duration]);

  // Auto-snap imageCount when switching image model
  useEffect(() => {
    if (mode === 'image' && supportedImageCounts.length > 0 && !supportedImageCounts.includes(imageCount)) {
      setImageCount(supportedImageCounts[0]);
    }
  }, [mode, supportedImageCounts, imageCount]);

  useEffect(() => {
    if (!loadedFromServer) {
      void fetchSkills();
    }
  }, [loadedFromServer, fetchSkills]);

  useEffect(() => {
    if (!showModeMenu && !showModelMenu && !showRatioMenu && !showDurationMenu && !showCountMenu && !showSkillMenu) return;
    const close = () => {
      setShowModeMenu(false);
      setShowModelMenu(false);
      setShowRatioMenu(false);
      setShowDurationMenu(false);
      setShowCountMenu(false);
      setShowSkillMenu(false);
    };
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [showModeMenu, showModelMenu, showRatioMenu, showDurationMenu, showCountMenu, showSkillMenu]);

  useEffect(() => {
    const tab = new URLSearchParams(location.search).get('tab');
    if (tab === 'community' || tab === 'ecom' || tab === 'drama' || tab === 'skill') {
      setCategory(tab);
      window.setTimeout(() => {
        gallerySectionRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      }, 60);
    }
  }, [location.search]);

  useEffect(() => {
    let active = true;
    showcaseApi
      .list({ limit: 32 })
      .then((res) => {
        if (active && Array.isArray(res.works)) setCommunityWorks(res.works);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isAuthenticated]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const toastTimerRef = useRef<number | null>(null);

  const allSkills = useMemo(() => {
    const seen = new Set<string>();
    const list: UserSkill[] = [];
    for (const item of [...customSkills, ...publicSkills, ...BUILTIN_SKILLS]) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        list.push(item);
      }
    }
    return list;
  }, [customSkills, publicSkills]);

  const galleryItems = useMemo(() => {
    const communityCards: GalleryCardItem[] = communityWorks.map((work) => ({
      id: work.id,
      title: work.title,
      badge: `${work.mediaType === 'video' ? '▶ 成片' : '🖼 作品'} · ${work.authorName}`,
      categories: ['community', ...(work.category === 'ecom' || work.category === 'drama' ? [work.category] : [])],
      imageUrl: work.coverUrl || work.mediaUrl,
      mode: work.mediaType === 'image' ? 'image' : 'video',
      aspectRatio: work.aspectRatio || '16:9',
      prompt: work.prompt,
      communityWork: work,
    }));
    const customCards: GalleryCardItem[] = customSkills.map((sk) => ({
      id: sk.id,
      title: sk.name,
      badge: `⚡ ${sk.command}`,
      categories: ['skill'],
      imageUrl: sk.coverUrl || '/showcase/ecom-perfume.jpg',
      mode: sk.mode,
      aspectRatio: sk.aspectRatio || '16:9',
      prompt: sk.promptTemplate,
      skill: sk,
    }));
    const merged = [...communityCards, ...customCards, ...SHOWCASE_ITEMS];
    if (category === 'all') return merged;
    return merged.filter((item) => item.categories.includes(category));
  }, [communityWorks, customSkills, category]);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 2000);
  };

  const handleSelectSkill = (skill: UserSkill) => {
    mountSkill(skill);
    setMode(skill.mode);
    setAspectRatio(skill.aspectRatio || '16:9');
    if (skill.referenceUrl) setReferencePreview(skill.referenceUrl);
    if (!prompt.trim()) setPrompt(skill.promptTemplate);
    setShowSkillMenu(false);
    scrollContainerRef.current?.scrollTo?.({ top: 0, behavior: 'smooth' });
    showToast(`已挂载 ${skill.name}`);
  };

  const handleClearSkill = () => {
    mountSkill(null);
  };

  const handleUploadFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setReferencePreview(reader.result);
        showToast('已添加首帧/参考素材');
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleToggleLike = async (work: ShowcaseWork, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!isAuthenticated) {
      openLoginModal('/');
      return;
    }
    try {
      const res = await showcaseApi.toggleLike(work.id);
      setCommunityWorks((prev) =>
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

  const handleRemixWork = (work: ShowcaseWork) => {
    void showcaseApi.recordRemix(work.id);
    const targetMode: SkillTargetMode = work.mediaType === 'image' ? 'image' : 'video';
    const baseRoute = targetMode === 'image' ? '/app/image-gen' : '/app/video';
    const targetRoute = work.modelId ? `${baseRoute}?model=${encodeURIComponent(work.modelId)}` : baseRoute;
    saveStudioHandoff({
      prompt: work.prompt || work.title,
      modelId: work.modelId || undefined,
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

  const handleCardClick = (item: GalleryCardItem) => {
    if (item.communityWork) {
      setPreviewWork(item.communityWork);
      return;
    }
    if (item.skill) {
      handleSelectSkill(item.skill);
      setPrompt(item.prompt);
      return;
    }
    setPrompt(item.prompt);
    setMode(item.mode);
    setAspectRatio(item.aspectRatio);
    setReferencePreview(item.imageUrl);
    scrollContainerRef.current?.scrollTo?.({ top: 0, behavior: 'smooth' });
    showToast('已带入同款参考图与提示词');
  };

  const handleSubmit = () => {
    const trimmed = prompt.trim();
    const finalPrompt = trimmed || activeSkill?.promptTemplate || '';

    // Detect pasted video URL or share text -> jump directly to video analysis / reconstruction
    const extractedUrl = extractShareUrl(finalPrompt);
    if (extractedUrl) {
      const target = `/app/ecommerce?importUrl=${encodeURIComponent(extractedUrl)}`;
      if (!isAuthenticated) {
        openLoginModal(target);
        return;
      }
      navigate(target);
      return;
    }

    if (!finalPrompt && !referencePreview) {
      showToast('请先输入画面描述、上传参考图，或粘贴爆款视频链接');
      promptInputRef.current?.focus();
      return;
    }

    const targetMode: SkillTargetMode = mode;
    const baseRoute = targetMode === 'image' ? '/app/image-gen' : '/app/video';
    const chosenModelId =
      (targetMode === 'video' ? selectedVideoModelId : selectedImageModelId) ||
      activeSkill?.modelId ||
      currentModel?.id;
    const targetRoute = chosenModelId
      ? `${baseRoute}?model=${encodeURIComponent(chosenModelId)}`
      : baseRoute;

    saveStudioHandoff({
      prompt: finalPrompt,
      modelId: chosenModelId || undefined,
      referenceUrl: currentModelSupportsRef ? referencePreview || undefined : undefined,
      aspectRatio,
      duration: targetMode === 'video' ? duration : undefined,
      imageCount: targetMode === 'image' ? imageCount : undefined,
      mode: targetMode,
      createdAt: Date.now(),
    });

    if (!isAuthenticated) {
      openLoginModal(targetRoute);
      return;
    }

    navigate(targetRoute);
  };

  return (
    <div ref={scrollContainerRef} className="lx-commercial-page h-full overflow-y-auto px-5 sm:px-8 pt-7 pb-16">
      <div className="max-w-[1200px] mx-auto space-y-8">
        {/* 1. Centered Hero & Omnibox Composer */}
        <section className="max-w-2xl mx-auto space-y-4">
          <h1 className="text-center text-2xl sm:text-[28px] font-semibold tracking-tight">
            灵感成序，即刻出片
          </h1>

          <div className="lx-composer rounded-xl p-3.5 space-y-3 relative z-20">
            {activeSkill && (
              <div className="flex items-center justify-between px-3 py-1 rounded-full bg-indigo-500/15 border border-indigo-400/25 text-indigo-400 text-xs w-fit gap-2">
                <span>⚡ {activeSkill.name}</span>
                <button
                  type="button"
                  onClick={handleClearSkill}
                  aria-label="移除已挂载 Skill"
                  className="opacity-75 hover:opacity-100 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {referencePreview && !currentModelSupportsRef && (
              <div className="px-3 py-1 rounded-full bg-amber-500/15 border border-amber-400/25 text-amber-400 text-[11px] w-fit">
                当前模型不支持参考图，可切换其他模型或清除参考图
              </div>
            )}

            <div className="flex items-center gap-3">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handleUploadFile}
                className="hidden"
              />

              <div className="relative shrink-0">
                <button
                  type="button"
                  disabled={!currentModelSupportsRef}
                  onClick={() => {
                    if (!currentModelSupportsRef) return;
                    fileInputRef.current?.click();
                  }}
                  title={currentModelSupportsRef ? '上传首帧或参考图' : '当前模型不支持上传参考图'}
                  className={`w-11 h-11 rounded-lg lx-pill overflow-hidden flex items-center justify-center border lx-border ${
                    currentModelSupportsRef ? 'cursor-pointer' : 'opacity-40 cursor-not-allowed'
                  }`}
                >
                  {referencePreview ? (
                    <img src={referencePreview} alt="参考素材" className="w-full h-full object-cover" />
                  ) : (
                    <Plus className="w-5 h-5" />
                  )}
                </button>
                {referencePreview && (
                  <button
                    type="button"
                    onClick={() => setReferencePreview(null)}
                    aria-label="清除参考图"
                    className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-black/80 text-white flex items-center justify-center text-[10px] border border-white/20 cursor-pointer"
                  >
                    ✕
                  </button>
                )}
              </div>

              <input
                ref={promptInputRef}
                type="text"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSubmit();
                  }
                }}
                placeholder="描述画面（支持上传参考图），或粘贴抖音/TikTok/YouTube 链接一键拆解..."
                className="w-full bg-transparent border-0 outline-none text-sm placeholder:text-[var(--lx-muted)]"
                style={{ color: 'var(--lx-text)' }}
              />
            </div>

            <div className="flex items-center justify-between pl-0.5 gap-2">
              <div className="flex items-center gap-1.5 text-xs flex-wrap relative">
                <div className="relative" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    onClick={() => {
                      setShowModeMenu((v) => !v);
                      setShowModelMenu(false);
                      setShowRatioMenu(false);
                      setShowDurationMenu(false);
                      setShowSkillMenu(false);
                    }}
                    className="px-3 py-1.5 rounded-full lx-pill flex items-center gap-1 cursor-pointer"
                    title="选择生成模式"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                    <span>{mode === 'video' ? '视频生成' : '图片生成'}</span>
                    <ChevronDown className="w-3 h-3 opacity-70" />
                  </button>

                  {showModeMenu && (
                    <div className="absolute left-0 top-full mt-2 w-40 rounded-2xl lx-composer p-1.5 z-40 space-y-0.5 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          setMode('video');
                          setShowModeMenu(false);
                        }}
                        className={`w-full text-left px-3 py-2 rounded-xl cursor-pointer ${
                          mode === 'video' ? 'lx-pill is-active' : 'hover:bg-white/10'
                        }`}
                      >
                        视频生成
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMode('image');
                          setShowModeMenu(false);
                        }}
                        className={`w-full text-left px-3 py-2 rounded-xl cursor-pointer ${
                          mode === 'image' ? 'lx-pill is-active' : 'hover:bg-white/10'
                        }`}
                      >
                        图片生成
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowModeMenu(false);
                          navigate('/app/video-batch');
                        }}
                        className="w-full text-left px-3 py-2 rounded-xl hover:bg-white/10 cursor-pointer"
                      >
                        批量视频 →
                      </button>
                    </div>
                  )}
                </div>

                {/* Real Model Selector Popover */}
                <div className="relative" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    onClick={() => {
                      setShowModelMenu((v) => !v);
                      setShowModeMenu(false);
                      setShowRatioMenu(false);
                      setShowDurationMenu(false);
                      setShowSkillMenu(false);
                    }}
                    className="px-3 py-1.5 rounded-full lx-pill inline-flex items-center gap-1 cursor-pointer max-w-[180px]"
                    title={currentModel ? `当前模型：${currentModel.name}` : '选择生成模型'}
                  >
                    <Cpu className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span className="truncate">{currentModel?.name || '选择模型'}</span>
                    <ChevronDown className="w-3 h-3 opacity-70 shrink-0" />
                  </button>

                  {showModelMenu && (
                    <div className="absolute left-0 top-full mt-2 w-72 rounded-2xl lx-composer p-2 z-40 space-y-1 text-xs">
                      <div className="px-2.5 py-1 text-[11px] lx-muted flex items-center justify-between">
                        <span>选择{mode === 'video' ? '视频' : '图片'}模型</span>
                        <button
                          type="button"
                          onClick={() => {
                            setShowModelMenu(false);
                            navigate('/app/models');
                          }}
                          className="text-indigo-400 hover:underline cursor-pointer"
                        >
                          模型广场 →
                        </button>
                      </div>
                      <div className="max-h-64 overflow-y-auto space-y-0.5 pr-0.5">
                        {(mode === 'video' ? availableVideoModels : availableImageModels).length === 0 ? (
                          <div className="px-2.5 py-4 text-center lx-muted text-[11px]">
                            暂无可用模型，请前往模型广场查看
                          </div>
                        ) : (
                          (mode === 'video' ? availableVideoModels : availableImageModels).map((m) => {
                            const active = currentModel?.id === m.id;
                            const durs = mode === 'video' ? getSupportedVideoDurations(m as VideoModel) : [];
                            return (
                              <button
                                key={m.id}
                                type="button"
                                onClick={() => {
                                  if (mode === 'video') setSelectedVideoModelId(m.id);
                                  else setSelectedImageModelId(m.id);
                                  setShowModelMenu(false);
                                }}
                                className={`w-full text-left px-2.5 py-2 rounded-xl transition-colors cursor-pointer ${
                                  active ? 'lx-pill is-active' : 'hover:bg-white/10'
                                }`}
                              >
                                <div className="font-medium truncate">{m.name}</div>
                                <div className="text-[10px] opacity-75 truncate mt-0.5">
                                  {mode === 'video' && durs.length > 0
                                    ? `支持时长：${durs.join('s / ')}s`
                                    : m.description || m.id}
                                </div>
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}
                </div>

                <div className="relative" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    onClick={() => {
                      setShowRatioMenu((v) => !v);
                      setShowModeMenu(false);
                      setShowModelMenu(false);
                      setShowDurationMenu(false);
                      setShowSkillMenu(false);
                    }}
                    className="px-3 py-1.5 rounded-full lx-pill inline-flex items-center gap-1 cursor-pointer tabular-nums"
                    title="选择当前模型支持的画幅比例"
                  >
                    <span>{aspectRatio}</span>
                    <ChevronDown className="w-3 h-3 opacity-70" />
                  </button>

                  {showRatioMenu && (
                    <div
                      onWheel={(e) => {
                        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                          e.currentTarget.scrollLeft += e.deltaY;
                        }
                      }}
                      className="absolute left-1/2 -translate-x-1/2 top-full mt-2 p-2 rounded-2xl lx-composer z-40 flex items-center gap-1.5 whitespace-nowrap overflow-x-auto max-w-[min(320px,85vw)]"
                    >
                      {supportedRatios.map((r) => {
                        const active = aspectRatio === r.id;
                        return (
                          <button
                            key={r.id}
                            type="button"
                            onClick={() => {
                              setAspectRatio(r.id);
                              setShowRatioMenu(false);
                            }}
                            className={`px-2.5 py-2 rounded-xl flex flex-col items-center gap-1 min-w-[50px] transition-colors cursor-pointer ${
                              active ? 'lx-pill is-active' : 'hover:bg-white/10 lx-muted hover:text-current'
                            }`}
                          >
                            <span
                              className="inline-block rounded-[3px] border border-current opacity-85"
                              style={{ width: r.w, height: r.h }}
                            />
                            <span className="text-[11px] font-medium leading-none">{r.label}</span>
                            {r.hint && <span className="text-[9px] opacity-70 leading-none">{r.hint}</span>}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {mode === 'video' && supportedDurations.length > 0 && (
                  <div className="relative" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      disabled={supportedDurations.length <= 1}
                      onClick={() => {
                        if (supportedDurations.length <= 1) return;
                        setShowDurationMenu((v) => !v);
                        setShowModeMenu(false);
                        setShowModelMenu(false);
                        setShowRatioMenu(false);
                        setShowCountMenu(false);
                        setShowSkillMenu(false);
                      }}
                      className={`px-3 py-1.5 rounded-full lx-pill inline-flex items-center gap-1 tabular-nums ${
                        supportedDurations.length > 1 ? 'cursor-pointer' : 'opacity-65 cursor-default'
                      }`}
                      title={
                        supportedDurations.length > 1
                          ? '选择当前模型支持的视频时长'
                          : `当前模型固定时长 ${duration}s`
                      }
                    >
                      <span>{supportedDurations.length > 1 ? `${duration}s` : `固定 ${duration}s`}</span>
                      {supportedDurations.length > 1 && <ChevronDown className="w-3 h-3 opacity-70" />}
                    </button>

                    {showDurationMenu && supportedDurations.length > 1 && (
                      <DurationRulerPopover
                        durations={supportedDurations}
                        value={duration}
                        onChange={setDuration}
                      />
                    )}
                  </div>
                )}

                {mode === 'image' && supportedImageCounts.length > 0 && (
                  <div className="relative" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      disabled={supportedImageCounts.length <= 1}
                      onClick={() => {
                        if (supportedImageCounts.length <= 1) return;
                        setShowCountMenu((v) => !v);
                        setShowModeMenu(false);
                        setShowModelMenu(false);
                        setShowRatioMenu(false);
                        setShowDurationMenu(false);
                        setShowSkillMenu(false);
                      }}
                      className={`px-3 py-1.5 rounded-full lx-pill inline-flex items-center gap-1 tabular-nums ${
                        supportedImageCounts.length > 1 ? 'cursor-pointer' : 'opacity-65 cursor-default'
                      }`}
                      title={
                        supportedImageCounts.length > 1
                          ? '选择生成图片张数'
                          : isFixedImageCount
                            ? `当前模型每次固定输出 ${imageCount} 张`
                            : '当前模型仅支持单张生成'
                      }
                    >
                      <span>
                        {supportedImageCounts.length > 1
                          ? `${imageCount}张`
                          : isFixedImageCount
                            ? `固定 ${imageCount}张`
                            : '单张'}
                      </span>
                      {supportedImageCounts.length > 1 && <ChevronDown className="w-3 h-3 opacity-70" />}
                    </button>

                    {showCountMenu && supportedImageCounts.length > 1 && (
                      <div className="absolute left-1/2 -translate-x-1/2 top-full mt-1.5 p-1 rounded-lg lx-composer z-40 flex items-center gap-1 whitespace-nowrap">
                        {supportedImageCounts.map((n) => {
                          const active = imageCount === n;
                          return (
                            <button
                              key={n}
                              type="button"
                              onClick={() => {
                                setImageCount(n);
                                setShowCountMenu(false);
                              }}
                              className={`px-2.5 py-1 rounded-md text-xs font-medium tabular-nums cursor-pointer ${
                                active ? 'lx-pill is-active' : 'hover:bg-white/10 lx-muted hover:text-current'
                              }`}
                            >
                              {n}张
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                <div className="relative" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    onClick={() => {
                      setShowSkillMenu((v) => !v);
                      setShowModeMenu(false);
                      setShowModelMenu(false);
                      setShowRatioMenu(false);
                      setShowDurationMenu(false);
                      setShowCountMenu(false);
                    }}
                    className="px-3 py-1.5 rounded-full lx-pill flex items-center gap-1 cursor-pointer"
                  >
                    <Zap className="w-3.5 h-3.5 text-amber-400" />
                    <span>Skill</span>
                  </button>

                  {showSkillMenu && (
                    <div className="absolute left-0 top-full mt-2 w-64 rounded-2xl lx-composer p-2 z-40 space-y-1 text-xs">
                      <div className="px-2.5 py-1 text-[11px] lx-muted flex items-center justify-between">
                        <span>选择创作配方</span>
                        <button
                          type="button"
                          onClick={() => {
                            setShowSkillMenu(false);
                            navigate('/app/skills');
                          }}
                          className="text-indigo-400 hover:underline cursor-pointer"
                        >
                          管理 / 新建 →
                        </button>
                      </div>
                      {allSkills.slice(0, 6).map((sk) => (
                        <button
                          key={sk.id}
                          type="button"
                          onClick={() => handleSelectSkill(sk)}
                          className="w-full px-2.5 py-2 rounded-xl lx-nav-btn flex items-center gap-2.5 text-left cursor-pointer"
                        >
                          <img src={sk.coverUrl} alt="" className="w-7 h-7 rounded-lg object-cover shrink-0" />
                          <div className="min-w-0 flex-1">
                            <div className="font-medium truncate">{sk.name}</div>
                            <div className="text-[10px] lx-muted truncate">{sk.command}</div>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

              </div>

              <button
                type="button"
                onClick={handleSubmit}
                title={mode === 'image' ? '带入参数进入图片工作台生成' : '带入参数进入视频工作台生成'}
                aria-label="开始生成"
                className="lx-send-btn h-9 px-3.5 rounded-full flex items-center justify-center gap-1.5 shrink-0 cursor-pointer text-xs font-semibold"
              >
                <span>去生成</span>
                <ArrowUp className="w-3.5 h-3.5 stroke-[2.4]" />
              </button>
            </div>
          </div>
        </section>

        {/* 2. 4 Immersive Full-Bleed Signature Feature Cards */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* Card 1: 一键视频复刻 */}
          <div
            role="button"
            tabIndex={0}
            onClick={() => navigate('/app/video-reconstruction')}
            onKeyDown={(e) => e.key === 'Enter' && navigate('/app/video-reconstruction')}
            className="lx-card group relative rounded-2xl overflow-hidden h-44 cursor-pointer"
          >
            <img
              src="/showcase/ecom-perfume.jpg"
              alt="一键视频复刻"
              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
            />
            <div className="lx-card-vignette absolute inset-0" />
            <div className="lx-glass-badge absolute top-3 left-3 px-2 py-1 rounded-xl flex items-center gap-1.5 text-[11px]">
              <img src="/showcase/shot-01.jpg" alt="" className="w-5 h-6 rounded object-cover" />
              <img src="/showcase/shot-02.jpg" alt="" className="w-5 h-6 rounded object-cover" />
              <span>→ 拆镜换品</span>
            </div>
            <div className="absolute inset-x-4 bottom-3.5 flex items-end justify-between">
              <div>
                <div className="text-white font-semibold text-[15px] leading-snug">一键视频复刻</div>
                <div className="text-white/65 text-xs">爆款运镜反推成片</div>
              </div>
              <span className="lx-glass-badge w-7 h-7 rounded-full flex items-center justify-center text-xs group-hover:bg-white group-hover:text-black transition-colors">
                →
              </span>
            </div>
          </div>

          {/* Card 2: 多模态画布 */}
          <div
            role="button"
            tabIndex={0}
            onClick={() => navigate('/app/canvas')}
            onKeyDown={(e) => e.key === 'Enter' && navigate('/app/canvas')}
            className="lx-card group relative rounded-2xl overflow-hidden h-44 cursor-pointer"
          >
            <img
              src="/showcase/ecom-coffee.jpg"
              alt="多模态画布"
              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
            />
            <div className="lx-card-vignette absolute inset-0" />
            <div className="lx-glass-badge absolute top-3 left-3 px-2 py-1 rounded-xl flex items-center gap-1.5 text-[11px]">
              <img src="/showcase/ecom-skincare.jpg" alt="" className="w-5 h-5 rounded object-cover" />
              <span>@图1 ⇢ 视频连线</span>
            </div>
            <div className="absolute inset-x-4 bottom-3.5 flex items-end justify-between">
              <div>
                <div className="text-white font-semibold text-[15px] leading-snug">多模态画布</div>
                <div className="text-white/65 text-xs">自由节点混排创作</div>
              </div>
              <span className="lx-glass-badge w-7 h-7 rounded-full flex items-center justify-center text-xs group-hover:bg-white group-hover:text-black transition-colors">
                →
              </span>
            </div>
          </div>

          {/* Card 3: AI 漫剧工坊 */}
          <div
            role="button"
            tabIndex={0}
            onClick={() => navigate('/app/comic-drama')}
            onKeyDown={(e) => e.key === 'Enter' && navigate('/app/comic-drama')}
            className="lx-card group relative rounded-2xl overflow-hidden h-44 cursor-pointer"
          >
            <div className="w-full h-full grid grid-cols-3 gap-0.5 bg-black/40">
              <img
                src="/comic-styles/semi-real-v1.webp"
                alt=""
                decoding="async"
                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
              />
              <img
                src="/comic-styles/cel-anime-v1.webp"
                alt=""
                decoding="async"
                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
              />
              <img
                src="/comic-styles/3d-fantasy-v1.webp"
                alt=""
                decoding="async"
                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
              />
            </div>
            <div className="lx-card-vignette absolute inset-0" />
            <span className="lx-glass-badge absolute top-3 left-3 px-2.5 py-1 rounded-xl text-[11px]">
              跨镜角色锁脸
            </span>
            <div className="absolute inset-x-4 bottom-3.5 flex items-end justify-between">
              <div>
                <div className="text-white font-semibold text-[15px] leading-snug">AI 漫剧工坊</div>
                <div className="text-white/65 text-xs">多集分镜配音合成</div>
              </div>
              <span className="lx-glass-badge w-7 h-7 rounded-full flex items-center justify-center text-xs group-hover:bg-white group-hover:text-black transition-colors">
                →
              </span>
            </div>
          </div>

          {/* Card 4: 电商带货中心 */}
          <div
            role="button"
            tabIndex={0}
            onClick={() => navigate('/app/ecom-hub')}
            onKeyDown={(e) => e.key === 'Enter' && navigate('/app/ecom-hub')}
            className="lx-card group relative rounded-2xl overflow-hidden h-44 cursor-pointer"
          >
            <div className="w-full h-full grid grid-cols-2 gap-0.5 bg-black/40">
              <img
                src="/showcase/ecom-skincare.jpg"
                alt=""
                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
              />
              <img
                src="/showcase/ecom-perfume.jpg"
                alt=""
                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
              />
            </div>
            <div className="lx-card-vignette absolute inset-0" />
            <span className="lx-glass-badge absolute top-3 left-3 px-2.5 py-1 rounded-xl text-[11px]">
              6 大带货工具
            </span>
            <div className="absolute inset-x-4 bottom-3.5 flex items-end justify-between">
              <div>
                <div className="text-white font-semibold text-[15px] leading-snug">电商带货中心</div>
                <div className="text-white/65 text-xs">拉片 · 换景 · 批量矩阵</div>
              </div>
              <span className="lx-glass-badge w-7 h-7 rounded-full flex items-center justify-center text-xs group-hover:bg-white group-hover:text-black transition-colors">
                →
              </span>
            </div>
          </div>
        </section>

        {/* 3. Balanced 4:5 Editorial Gallery Grid */}
        <section ref={gallerySectionRef} className="space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              {(
                [
                  { id: 'all', label: '精选' },
                  { id: 'community', label: `社区成片${communityWorks.length ? ` (${communityWorks.length})` : ''}` },
                  { id: 'ecom', label: '电商' },
                  { id: 'drama', label: '漫剧' },
                  { id: 'skill', label: 'Skill' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCategory(tab.id)}
                  className={`px-3.5 py-1.5 rounded-full text-xs lx-pill cursor-pointer ${
                    category === tab.id ? 'is-active' : ''
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => navigate('/app/history')}
                className="text-xs text-indigo-400 hover:underline cursor-pointer"
              >
                + 发布我的成片
              </button>
              <button
                type="button"
                onClick={() => navigate('/app/skills')}
                className="text-xs lx-muted hover:opacity-80 cursor-pointer"
              >
                管理我的 Skill →
              </button>
            </div>
          </div>

          {galleryItems.length === 0 ? (
            <div className="lx-card rounded-2xl p-12 text-center space-y-3">
              <p className="text-sm font-medium">社区成片广场还没有作品</p>
              <p className="text-xs lx-muted">
                在左侧底部「资产」中找到你生成的视频或图片，点地球图标即可一键发布到这里供大家点赞和做同款
              </p>
              <button
                type="button"
                onClick={() => navigate('/app/history')}
                className="lx-send-btn px-4 py-2 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <span>去我的资产发布第一条成片 →</span>
              </button>
            </div>
          ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {galleryItems.map((item) => {
              const work = item.communityWork;
              return (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => handleCardClick(item)}
                  onKeyDown={(e) => e.key === 'Enter' && handleCardClick(item)}
                  className="lx-card group relative rounded-2xl overflow-hidden aspect-[4/5] cursor-pointer"
                >
                  {work && work.mediaType === 'video' ? (
                    <video
                      src={work.mediaUrl}
                      muted
                      playsInline
                      preload="metadata"
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                    />
                  ) : (
                    <img
                      src={item.imageUrl}
                      alt={item.title}
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                    />
                  )}
                  <div className="lx-card-vignette absolute inset-0" />
                  <span className="lx-glass-badge absolute top-3 left-3 px-2.5 py-0.5 rounded-full text-[11px] max-w-[75%] truncate">
                    {item.badge}
                  </span>
                  {work && (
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
                  )}
                  <div className="absolute inset-x-3.5 bottom-3.5 flex items-center justify-between gap-2">
                    <span className="text-white text-xs font-medium truncate">{item.title}</span>
                    <span className="px-2.5 py-1 rounded-full bg-white text-black text-[11px] font-semibold opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                      {work ? (work.allowRemix ? '看片 / 同款' : '观看') : item.skill ? '用配方' : '做同款'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
          )}
        </section>
      </div>

      {previewWork && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setPreviewWork(null)}
        >
          <div
            className="w-full max-w-3xl rounded-3xl lx-composer overflow-hidden grid grid-cols-1 md:grid-cols-12 text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="md:col-span-7 bg-black flex items-center justify-center min-h-[280px] max-h-[75vh]">
              {previewWork.mediaType === 'video' ? (
                <video src={previewWork.mediaUrl} controls autoPlay className="w-full h-full max-h-[75vh] object-contain" />
              ) : (
                <img src={previewWork.mediaUrl} alt={previewWork.title} className="w-full h-full max-h-[75vh] object-contain" />
              )}
            </div>
            <div className="md:col-span-5 p-5 flex flex-col gap-3.5">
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
                    onClick={() => handleRemixWork(previewWork)}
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

      {toastMsg && (
        <div
          role="status"
          className="fixed bottom-6 right-6 z-50 px-4 py-2 rounded-full bg-indigo-600 text-white text-xs font-medium shadow-lg"
        >
          {toastMsg}
        </div>
      )}
    </div>
  );
}
