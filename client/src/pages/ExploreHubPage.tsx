import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowUp, ChevronDown, Cpu, Heart, Play, Plus, Sparkles, X, Zap } from 'lucide-react';
import SmartReference from '../components/SmartReference';
import { useDraftMatching } from '../hooks/useDraftMatching';
import { keepPromptSelection, useMediaInsertion } from '../hooks/useMediaInsertion';
import { MEDIA_REFERENCE_LABELS } from '../../../shared/mediaReferences';
import { selectionError } from '../utils/smartReferences';
import { draftAssets, resolveDraftReferences } from './analysis/smartDraftMedia';
import { mergeDraftMedia, removeDraftReference, submissionPrompt, useGenerationPrompt, type DraftMedia } from './analysis/generationDraftReferences';
import { videoDraftLimits } from './analysis/videoDraftLimits';
import { useAuthStore } from '../stores/authStore';
import { BUILTIN_SKILLS, useSkillStore, type SkillTargetMode, type UserSkill } from '../stores/skillStore';
import { extractShareUrl } from '../../../shared/videoShareUrl';
import { saveStudioHandoff } from '../utils/studioHandoff';
export { saveStudioHandoff, consumeStudioHandoff, STUDIO_HANDOFF_KEY, type StudioHandoffPayload } from '../utils/studioHandoff';
import { showcaseApi, type ShowcaseWork } from '../api/showcase';
import { fetchVideoModels, getCachedVideoModels, type VideoModel } from '../api/video';
import { fetchImageModels, getCachedImageModels, imageReferenceLimit, type ImageModel } from '../api/imageGen';
import DurationRulerPopover from '../components/DurationRulerPopover';
import { fitReferenceBlob, isSupportedImageFile, MOBILE_IMAGE_ACCEPT, REFERENCE_IMAGE_MAX_BYTES } from '../utils/imageNormalization';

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

function homeMedia(src?: string): DraftMedia {
  return { image: src ? [{ value: src }] : [], video: [], audio: [] };
}

export default function ExploreHubPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, isAuthenticated, openLoginModal } = useAuthStore();
  const { publicSkills, customSkills, activeSkill, mountSkill, fetchSkills, loadedFromServer } = useSkillStore();

  const [videoModels, setVideoModels] = useState<VideoModel[]>(() => getCachedVideoModels());
  const [imageModels, setImageModels] = useState<ImageModel[]>(() => getCachedImageModels());
  const [selectedVideoModelId, setSelectedVideoModelId] = useState<string>(() => activeSkill?.category === 'video' && activeSkill.modelId ? activeSkill.modelId : '');
  const [selectedImageModelId, setSelectedImageModelId] = useState<string>(() => activeSkill?.category === 'image' && activeSkill.modelId ? activeSkill.modelId : '');

  const { draft: promptDraft, prompt, namedReferences, setPrompt, setDraft, editPrompt } = useGenerationPrompt(null, { prompt: '' }, false);
  const [mode, setMode] = useState<SkillTargetMode>(() => activeSkill?.mode || 'video');
  const [aspectRatio, setAspectRatio] = useState<string>(() => activeSkill?.aspectRatio || '16:9');
  const [duration, setDuration] = useState<number>(() => activeSkill?.params?.duration || 5);
  const [imageCount, setImageCount] = useState<number>(1);
  const [media, setMedia] = useState(() => homeMedia(activeSkill?.referenceUrl));
  const matching = useDraftMatching();
  const [reading, setReading] = useState(false);
  const readingRef = useRef(false);
  const previousOwner = useRef(user?.id);
  useEffect(() => {
    if (previousOwner.current && previousOwner.current !== user?.id) {
      setMedia(homeMedia());
      setPrompt('');
    }
    previousOwner.current = user?.id;
  }, [user?.id]);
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
  const promptInputRef = useRef<HTMLTextAreaElement>(null);
  const insertMedia = useMediaInsertion(namedReferences);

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

  const limits = useMemo(() => mode === 'image'
    ? { image: currentImageModel ? imageReferenceLimit(currentImageModel) : 1, video: 0, audio: 0, total: currentImageModel?.routingLimits?.maxReferences }
    : videoDraftLimits(currentVideoModel?.id || '', currentVideoModel), [mode, currentImageModel, currentVideoModel]);
  const assets = useMemo(() => draftAssets(media), [media]);
  const referenceIssue = selectionError(assets, [], limits);
  const canUpload = limits.image > media.image.length && (limits.total == null || assets.length < limits.total);
  const draft = useMemo(() => ({ prompt, namedReferences, media, mode, currentModel, aspectRatio, duration, imageCount, activeSkill, owner: user?.id }),
    [prompt, namedReferences, media, mode, currentModel, aspectRatio, duration, imageCount, activeSkill, user?.id]);
  const latestDraft = useRef<typeof draft | null>(draft);
  React.useLayoutEffect(() => {
    latestDraft.current = draft;
    return () => { latestDraft.current = null; };
  }, [draft]);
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

  const scrollToTop = () => {
    scrollContainerRef.current?.scrollTo?.({ top: 0, behavior: 'smooth' });
    window.scrollTo?.({ top: 0, behavior: 'smooth' });
  };

  const handleSelectSkill = (skill: UserSkill) => {
    mountSkill(skill);
    setMode(skill.mode);
    if (skill.category === 'image' && skill.modelId) setSelectedImageModelId(skill.modelId);
    if (skill.category === 'video' && skill.modelId) setSelectedVideoModelId(skill.modelId);
    setAspectRatio(skill.aspectRatio || '16:9');
    const src = skill.referenceUrl;
    if (src && !media.image.some(item => (item.src || item.value) === src))
      setMedia({ ...media, image: [...media.image, { value: src }] });
    if (!prompt.trim()) setPrompt(skill.promptTemplate);
    setShowSkillMenu(false);
    scrollToTop();
    showToast(`已挂载 ${skill.name}`);
  };

  const handleClearSkill = () => {
    mountSkill(null);
  };

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from<File>(e.target.files ?? []);
    e.target.value = '';
    if (!files.length || readingRef.current || matching.pending) return;
    if (media.image.length + files.length > limits.image || (limits.total != null && assets.length + files.length > limits.total)) {
      showToast('已超过当前模型的参考素材上限，请减少图片或更换模型');
      return;
    }
    readingRef.current = true;
    setReading(true);
    try {
      if (files.some(file => !isSupportedImageFile(file) || file.size > REFERENCE_IMAGE_MAX_BYTES))
        throw new Error('请选择单张 500 MB 以内的图片');
      const images = [];
      for (const file of files) {
        images.push({ value: await fitReferenceBlob(file, currentModel?.id), title: file.name });
      }
      if (latestDraft.current?.media !== media || latestDraft.current.owner !== user?.id) return;
      setMedia({ ...media, image: [...media.image, ...images] });
      matching.attached();
    } catch (error) {
      showToast(error instanceof Error ? error.message : '图片读取失败');
    } finally {
      readingRef.current = false;
      setReading(false);
    }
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
    setMedia(homeMedia(item.imageUrl));
    scrollToTop();
    showToast('已带入同款参考图与提示词');
  };

  const handleSubmit = async () => {
    const trimmed = prompt.trim();
    const finalPrompt = trimmed ? prompt : activeSkill?.promptTemplate || '';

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

    if (!finalPrompt && !assets.length) {
      showToast('请先输入画面描述、上传参考图，或粘贴爆款视频链接');
      promptInputRef.current?.focus();
      return;
    }

    if (readingRef.current || matching.pending) return;
    if (referenceIssue) { showToast(referenceIssue); return; }
    const finishMatch = matching.props.beforeSubmitRef.current;
    if (finishMatch && (!await finishMatch() || latestDraft.current !== draft)) return;

    // Template images can still be static site URLs. Finish all reads before
    // leaving the page so a late download cannot overwrite the user's list.
    let references = assets.length ? media : undefined;
    if (references && media.image.some(item => !item.value.startsWith('data:image/'))) {
      readingRef.current = true;
      setReading(true);
      try {
        const image = await Promise.all(media.image.map(async item => {
          if (item.value.startsWith('data:image/')) return item;
          const response = await fetch(item.value);
          if (!response.ok) throw new Error('参考图读取失败，请重新选择');
          return { ...item, src: item.value, value: await fitReferenceBlob(await response.blob(), currentModel?.id) };
        }));
        if (latestDraft.current !== draft) return;
        references = { ...media, image };
      } catch {
        showToast('参考图读取失败，请重新选择或移除该图片');
        return;
      } finally {
        readingRef.current = false;
        setReading(false);
      }
    }
    const targetMode: SkillTargetMode = mode;
    const baseRoute = targetMode === 'image' ? '/app/image-gen' : '/app/video';
    // Send the model actually shown by the picker, even if the selected
    // skill's model became unavailable or the user changed media type.
    const chosenModelId = currentModel?.id || (targetMode === 'video' ? selectedVideoModelId : selectedImageModelId);
    const targetRoute = chosenModelId
      ? `${baseRoute}?model=${encodeURIComponent(chosenModelId)}`
      : baseRoute;

    saveStudioHandoff({
      prompt: finalPrompt,
      namedReferences: trimmed ? namedReferences : undefined,
      modelId: chosenModelId,
      references, ownerId: user?.id,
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
    <div ref={scrollContainerRef} className="lx-commercial-page h-full overflow-y-auto px-3.5 sm:px-8 pt-2 sm:pt-4 pb-16">
      <div className="max-w-[1280px] mx-auto space-y-5 sm:space-y-7">
        {/* 1. Luminous Semi-Circular Arc Hero + Spacious Flagship Composer */}
        <section className="flex flex-col items-center pt-1.5 sm:pt-7 pb-1 sm:pb-2 space-y-3.5 sm:space-y-5">
          <div className="lx-hero-arc-stage">
            <div className="lx-hero-arc-glow" aria-hidden="true" />
            <svg
              className="lx-hero-arc-svg"
              viewBox="0 0 880 196"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
            >
              <defs>
                <linearGradient id="lxArcRim" x1="40" y1="184" x2="840" y2="184" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#6366f1" stopOpacity="0" />
                  <stop offset="22%" stopColor="#818cf8" stopOpacity="0.45" />
                  <stop offset="50%" stopColor="#a855f7" stopOpacity="0.92" />
                  <stop offset="78%" stopColor="#38bdf8" stopOpacity="0.45" />
                  <stop offset="100%" stopColor="#6366f1" stopOpacity="0" />
                </linearGradient>
                <linearGradient id="lxArcHalo" x1="80" y1="184" x2="800" y2="184" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#6366f1" stopOpacity="0" />
                  <stop offset="30%" stopColor="#6366f1" stopOpacity="0.32" />
                  <stop offset="50%" stopColor="#c084fc" stopOpacity="0.58" />
                  <stop offset="70%" stopColor="#38bdf8" stopOpacity="0.32" />
                  <stop offset="100%" stopColor="#6366f1" stopOpacity="0" />
                </linearGradient>
                <radialGradient id="lxArcDome" cx="50%" cy="18%" r="60%">
                  <stop offset="0%" stopColor="#818cf8" stopOpacity="0.16" />
                  <stop offset="55%" stopColor="#a855f7" stopOpacity="0.05" />
                  <stop offset="100%" stopColor="#6366f1" stopOpacity="0" />
                </radialGradient>
                <filter id="lxArcBlur" x="-15%" y="-40%" width="130%" height="180%">
                  <feGaussianBlur stdDeviation="8" />
                </filter>
              </defs>
              {/* Soft dome luminosity under the semi-circle */}
              <path d="M 48 188 Q 440 -12 832 188 Z" fill="url(#lxArcDome)" />
              {/* Wide blurred halo arc */}
              <path d="M 48 186 Q 440 -10 832 186" stroke="url(#lxArcHalo)" strokeWidth="14" strokeLinecap="round" filter="url(#lxArcBlur)" />
              {/* Crisp primary luminous semi-circular horizon */}
              <path d="M 48 186 Q 440 -10 832 186" stroke="url(#lxArcRim)" strokeWidth="2" strokeLinecap="round" />
              {/* Subtle inner precision arc */}
              <path d="M 118 188 Q 440 28 762 188" stroke="url(#lxArcRim)" strokeWidth="1" strokeOpacity="0.38" strokeLinecap="round" />
              {/* Crest starlight glint */}
              <circle cx="440" cy="88" r="2.2" fill="#e0e7ff" opacity="0.85" />
            </svg>

            <span className="lx-hero-eyebrow mb-2 sm:mb-3">
              <Sparkles className="w-3 h-3" />
              <span>LINGXU AI · 多模态创作引擎</span>
            </span>
            <h1 className="lx-hero-title text-[25px] sm:text-[42px] font-bold tracking-[0.04em] leading-tight">
              灵感成序，即刻出片
            </h1>
            <p className="relative z-10 mt-1.5 sm:mt-2.5 text-xs sm:text-sm lx-muted max-w-xl px-1">
              一句话驱动视频生成、商业出图与多角色漫剧，粘贴爆款链接一键拆解复刻
            </p>
          </div>

          <div className="w-full max-w-[880px] mx-auto">
            <div className="lx-composer lx-composer-hero rounded-[20px] sm:rounded-[24px] p-3 sm:p-5 space-y-2.5 sm:space-y-3.5 relative z-20">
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

              {referenceIssue && <p role="alert" className="text-xs text-amber-500">{referenceIssue}，请移除多余的素材或切换模型</p>}

              <div className="flex items-start gap-2.5 sm:gap-3.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={'image/*,' + MOBILE_IMAGE_ACCEPT}
                  multiple
                  onChange={handleUploadFile}
                  className="hidden"
                />
                <button type="button" disabled={!canUpload || reading || matching.pending}
                  onClick={() => fileInputRef.current?.click()}
                  title={canUpload ? '上传首帧或参考图，单张 ≤500 MB，自动压缩' : limits.image ? '参考素材已达上限' : '当前模型不支持上传参考图'}
                  className="shrink-0 w-10 h-10 sm:w-11 sm:h-11 rounded-xl lx-pill flex items-center justify-center border lx-border cursor-pointer disabled:opacity-40 mt-0.5">
                  <Plus className="w-5 h-5" />
                </button>

                <textarea
                  ref={promptInputRef}
                  rows={3}
                  value={prompt}
                  onChange={(e) => { editPrompt(e.target.value, e.target.selectionEnd); matching.edited(e.nativeEvent); }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.repeat && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      handleSubmit();
                    }
                  }}
                  placeholder="描述画面（支持上传参考图），或粘贴抖音/TikTok/YouTube 链接一键拆解..."
                  className="w-full min-h-[76px] sm:min-h-[82px] max-h-44 resize-none overflow-y-hidden sm:overflow-y-auto bg-transparent border-0 outline-none text-[15px] leading-snug sm:leading-relaxed placeholder:text-[var(--lx-muted)] py-1 sm:py-1.5"
                  style={{ color: 'var(--lx-text)' }}
                />
              </div>

              {!!assets.length && (
                <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-h-24 overflow-auto" aria-label="已引用素材">
                  {(['image', 'video', 'audio'] as const).map(kind => media[kind].map((item, index) => {
                    const label = '@' + MEDIA_REFERENCE_LABELS[kind] + (index + 1);
                    const action = '插入 ' + label;
                    return <span key={label} className="lx-pill flex items-center shrink-0 rounded-lg text-xs">
                      <button type="button" aria-label={action} title={item.title ? action + ' · ' + item.title : action}
                        className="flex items-center gap-1 rounded-lg pl-1.5 pr-1 min-h-10 sm:min-h-8 cursor-pointer hover:bg-indigo-500/10"
                        onMouseDown={keepPromptSelection}
                        onClick={() => insertMedia(promptInputRef.current, kind, index + 1, editPrompt)}>
                        {kind === 'image' && <img className="rounded w-6 h-6 object-cover" src={item.value} alt="" draggable={false} />}
                        <span>{label}</span>
                        {item.title && <span className="truncate max-w-20 text-[var(--lx-muted)]">{item.title}</span>}
                      </button>
                      <button type="button" aria-label={'移除' + label} className="p-1.5 min-h-10 sm:min-h-8 cursor-pointer" onClick={() => {
                        setDraft(old => removeDraftReference(old, kind, index + 1));
                        setMedia({ ...media, [kind]: media[kind].filter((_, i) => i !== index) });
                      }}><X size={13}/></button>
                    </span>;
                  }))}
                </div>
              )}

              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between pt-2.5 sm:pt-3 border-t lx-border gap-2.5">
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
                    <div className="absolute left-0 top-full mt-2 w-[min(18rem,calc(100vw-2.5rem))] rounded-2xl lx-composer p-2 z-40 space-y-1 text-xs">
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
                      className="absolute left-0 sm:left-1/2 sm:-translate-x-1/2 top-full mt-2 p-2 rounded-2xl lx-composer z-40 flex items-center gap-1.5 whitespace-nowrap overflow-x-auto max-w-[min(320px,calc(100vw-2.5rem))]"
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
                    <div className="absolute left-0 top-full mt-2 w-[min(16rem,calc(100vw-2.5rem))] rounded-2xl lx-composer p-2 z-40 space-y-1 text-xs">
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

                <SmartReference {...matching.props} compact prompt={prompt} namedReferences={namedReferences} current={assets}
                  modelId={currentModel?.id} limits={limits} draftKey={mode}
                  disabled={!currentModel || reading || !(limits.image || limits.video || limits.audio)}
                  paused={Boolean(extractShareUrl(prompt))}
                  onApply={async result => {
                    if (readingRef.current) throw new Error('正在读取参考图，请稍候');
                    const inputs = await resolveDraftReferences(result.additions, currentModel?.id || '');
                    if (!result.isCurrent() || latestDraft.current !== draft || readingRef.current)
                      throw new Error('提示词、素材或模型发生变化，请重新匹配');
                    const { prompt: nextPrompt, namedReferences: nextNames, ...next } = mergeDraftMedia(result, media, inputs, promptDraft);
                    const nextDraft = { prompt: nextPrompt, namedReferences: nextNames };
                    if (mode === 'video' && currentVideoModel?.promptMax && submissionPrompt(nextDraft).trim().length > currentVideoModel.promptMax)
                      throw new Error('添加引用后超过模型提示词长度上限，请缩短提示词');
                    setMedia(next);
                    setDraft(nextDraft);
                  }} />

              </div>

              <button
                type="button"
                disabled={reading || matching.pending || Boolean(referenceIssue)}
                onClick={handleSubmit}
                title={mode === 'image' ? '带入参数进入图片工作台生成' : '带入参数进入视频工作台生成'}
                aria-label="开始生成"
                className="lx-send-btn disabled:opacity-50 disabled:cursor-not-allowed h-10 w-full sm:w-auto px-5 rounded-full flex items-center justify-center gap-1.5 shrink-0 cursor-pointer text-xs font-semibold"
              >
                <span>去生成</span>
                <ArrowUp className="w-3.5 h-3.5 stroke-[2.4]" />
              </button>
            </div>
          </div>
          </div>
        </section>

        {/* 2. 4 Clean Minimal Feature Cards */}
        <section className="grid grid-cols-2 md:grid-cols-4 gap-2.5 sm:gap-3">
          {/* Card 1: 视频创作工作台 */}
          <div
            role="button"
            tabIndex={0}
            onClick={() => navigate('/app/video-reconstruction')}
            onKeyDown={(e) => e.key === 'Enter' && navigate('/app/video-reconstruction')}
            className="lx-card group relative rounded-2xl overflow-hidden h-[92px] sm:h-[108px] cursor-pointer"
          >
            <img
              src="/showcase/ecom-perfume.jpg"
              alt="视频创作工作台"
              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
            />
            <div className="lx-card-vignette absolute inset-0" />
            <div className="absolute inset-x-2.5 sm:inset-x-3.5 bottom-2.5 sm:bottom-3 flex items-end justify-between gap-1.5">
              <div className="min-w-0">
                <div className="text-white font-semibold text-[13px] sm:text-[14px] leading-snug tracking-tight truncate">视频创作工作台</div>
                <div className="text-white/75 text-[10px] sm:text-[11px] mt-0.5 truncate">拉片分析、改编精修与复刻</div>
              </div>
              <span className="lx-glass-badge w-6 h-6 rounded-full flex items-center justify-center text-[11px] shrink-0 opacity-90 md:opacity-0 md:group-hover:opacity-100 group-hover:bg-white group-hover:text-black transition-all">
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
            className="lx-card group relative rounded-2xl overflow-hidden h-[92px] sm:h-[108px] cursor-pointer"
          >
            <img
              src="/showcase/ecom-coffee.jpg"
              alt="多模态画布"
              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
            />
            <div className="lx-card-vignette absolute inset-0" />
            <div className="absolute inset-x-2.5 sm:inset-x-3.5 bottom-2.5 sm:bottom-3 flex items-end justify-between gap-1.5">
              <div className="min-w-0">
                <div className="text-white font-semibold text-[13px] sm:text-[14px] leading-snug tracking-tight truncate">多模态画布</div>
                <div className="text-white/75 text-[10px] sm:text-[11px] mt-0.5 truncate">节点自由连线</div>
              </div>
              <span className="lx-glass-badge w-6 h-6 rounded-full flex items-center justify-center text-[11px] shrink-0 opacity-90 md:opacity-0 md:group-hover:opacity-100 group-hover:bg-white group-hover:text-black transition-all">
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
            className="lx-card group relative rounded-2xl overflow-hidden h-[92px] sm:h-[108px] cursor-pointer"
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
            <div className="absolute inset-x-2.5 sm:inset-x-3.5 bottom-2.5 sm:bottom-3 flex items-end justify-between gap-1.5">
              <div className="min-w-0">
                <div className="text-white font-semibold text-[13px] sm:text-[14px] leading-snug tracking-tight truncate">AI 漫剧工坊</div>
                <div className="text-white/75 text-[10px] sm:text-[11px] mt-0.5 truncate">跨镜角色锁脸</div>
              </div>
              <span className="lx-glass-badge w-6 h-6 rounded-full flex items-center justify-center text-[11px] shrink-0 opacity-90 md:opacity-0 md:group-hover:opacity-100 group-hover:bg-white group-hover:text-black transition-all">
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
            className="lx-card group relative rounded-2xl overflow-hidden h-[92px] sm:h-[108px] cursor-pointer"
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
            <div className="absolute inset-x-2.5 sm:inset-x-3.5 bottom-2.5 sm:bottom-3 flex items-end justify-between gap-1.5">
              <div className="min-w-0">
                <div className="text-white font-semibold text-[13px] sm:text-[14px] leading-snug tracking-tight truncate">电商带货中心</div>
                <div className="text-white/75 text-[10px] sm:text-[11px] mt-0.5 truncate">换景批量矩阵</div>
              </div>
              <span className="lx-glass-badge w-6 h-6 rounded-full flex items-center justify-center text-[11px] shrink-0 opacity-90 md:opacity-0 md:group-hover:opacity-100 group-hover:bg-white group-hover:text-black transition-all">
                →
              </span>
            </div>
          </div>
        </section>

        {/* 3. Balanced 4:5 Editorial Gallery Grid */}
        <section ref={gallerySectionRef} className="space-y-3.5 sm:space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-1.5 sm:gap-2 flex-nowrap overflow-x-auto [&::-webkit-scrollbar]:hidden max-w-full pb-0.5">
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
                  className={`px-3.5 py-1.5 rounded-full text-xs shrink-0 whitespace-nowrap lx-pill cursor-pointer ${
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
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
            {galleryItems.map((item) => {
              const work = item.communityWork;
              return (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => handleCardClick(item)}
                  onKeyDown={(e) => e.key === 'Enter' && handleCardClick(item)}
                  className="lx-card group relative rounded-xl overflow-hidden aspect-[4/5] cursor-pointer"
                >
                  {work && work.mediaType === 'video' && (!work.coverUrl || work.coverUrl === work.mediaUrl || /\.(mp4|webm|mov|mkv|m4v)(\?|$)/i.test(work.coverUrl)) ? (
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
                  {(work?.mediaType === 'video' || item.badge.startsWith('▶')) && (
                    <span className="lx-glass-badge absolute top-2.5 left-2.5 w-6 h-6 rounded-full flex items-center justify-center text-[10px]">
                      ▶
                    </span>
                  )}
                  {work && (
                    <button
                      type="button"
                      onClick={(e) => void handleToggleLike(work, e)}
                      aria-label={work.likedByMe ? '取消点赞' : '点赞'}
                      className={`lx-glass-badge absolute top-2.5 right-2.5 px-2 py-0.5 rounded-full text-[10px] inline-flex items-center gap-1 cursor-pointer transition-opacity ${
                        work.likedByMe ? 'text-rose-400 opacity-100' : 'opacity-95 md:opacity-0 md:group-hover:opacity-100'
                      }`}
                    >
                      <Heart className={`w-2.5 h-2.5 ${work.likedByMe ? 'fill-current' : ''}`} />
                      <span>{work.likesCount}</span>
                    </button>
                  )}
                  <div className="absolute inset-x-2.5 sm:inset-x-3 bottom-2.5 flex items-center justify-between gap-2">
                    <span className="text-white/95 text-[12px] font-medium truncate">{item.title}</span>
                    <span className="px-2 py-0.5 rounded-full bg-white text-black text-[10px] font-semibold opacity-95 md:opacity-0 md:group-hover:opacity-100 transition-opacity shrink-0">
                      {work ? (work.allowRemix ? '同款' : '观看') : item.skill ? '配方' : '同款'}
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
          className="fixed bottom-[calc(74px+env(safe-area-inset-bottom))] md:bottom-6 inset-x-4 md:inset-x-auto md:right-6 z-50 px-4 py-2 rounded-full bg-indigo-600 text-white text-xs font-medium shadow-lg text-center"
        >
          {toastMsg}
        </div>
      )}
    </div>
  );
}
