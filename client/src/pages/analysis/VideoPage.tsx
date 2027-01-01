import { useDraftMatching } from '../../hooks/useDraftMatching';
import { keepPromptSelection, useMediaInsertion } from '../../hooks/useMediaInsertion';
import { draftAssets, resolveDraftReferences } from './smartDraftMedia';
import {
  mergeDraftMedia, missingReferenceError, readEditorPrompt, remapDraftReferences, removeDraftReference,
  useGenerationPrompt, type PromptDraft, type ReferenceInput as VideoReferenceInput,
} from './generationDraftReferences';
import { draftMentions, slotParts, submissionPrompt } from '../../../../shared/editorPrompt';
import { MEDIA_REFERENCE_LABELS, type MediaReferenceKind } from '../../../../shared/mediaReferences';
import { isWan30Model, JULUN_MINIMAX_H3_MODEL, videoDraftLimits } from './videoDraftLimits';
import SmartReference from '../../components/SmartReference';
import { selectionError } from '../../utils/smartReferences';
import { usePhoneDraft } from '../../hooks/usePhoneDraft';
import { getAuthSession } from '../../api/authSession';
import { isSiYueTianManagedVideoModel, siYueTianManagedVideoInputErrors } from '../../../../shared/siYueTianManagedVideo.js';
import { videoTaskPhase } from '../../../../shared/videoTaskPhase';
import { videoReviewLabel, videoReviewMessage } from '../../../../shared/videoReview';
import { publicGenerationError, generationProblemSummary } from '../../../../shared/generationMessages';
import { HUSS_BB_PUBLIC_MODEL, HUSS_HSS_MODEL } from '../../../../shared/hussBbVideo';
import { useVideoQuote } from '../../hooks/useVideoQuote';
import { routingMismatches } from '../../../../shared/modelRouting';
import { startPolling } from '../../utils/polling';
import { videoTaskNeedsReview, shouldPollVideoTask, videoTaskDatabaseId } from '../../utils/videoTaskSync';
import { getZonghengVideoSpec, getZonghengVideoReferenceLimits } from '../../../../shared/zonghengVideo';
import { getHayaVideoSpec, HAYA_XG_SEEDANCE_20_MODEL } from '../../../../shared/hayaVideo';
import {
  getHmStudioAdditionalVideoModel, HM_STUDIO_ADDITIONAL_VIDEO_MODEL_IDS, HM_STUDIO_MINIMAX_H3_MODEL, isHmStudioDefaultV20Model,
  HM_STUDIO_SEEDANCE_V20_933_MODEL, HM_STUDIO_SEEDANCE_V25_101010_MODEL, HM_STUDIO_SEEDANCE_V25_301010_MODEL,
} from '../../../../shared/hmStudioVideo';
import { isZhiyingVideoModel, validateZhiyingVideoInput, zhiyingVideoDisplayName } from '../../../../shared/zhiyingVideo';
import { useGenerationHandoff } from '../../utils/studioHandoff';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { Video, Play, Square, Download, Loader2, Check, AlertCircle, Sparkles, Monitor, Smartphone, RectangleHorizontal, Upload, X, Film, RotateCcw, Maximize2, Minimize2, Scissors, ScanFace, HelpCircle, Trash2, MessageSquareWarning, Send, ChevronDown, Music2, ImageIcon } from 'lucide-react';
import { fetchVideoModels, generateVideo, getCachedVideoModels, type VideoModel, type VideoSSEEvent } from '../../api/video';
import ImageSlicerModal from '../../components/ImageSlicerModal';
import FaceProcessingModal from '../../components/FaceProcessingModal';
import VideoModelStatusIndicator from '../../components/VideoModelStatusIndicator';
import { VideoPoster } from '../../components/MediaPreview';
import { contentApi } from '../../api/content';
import { adminApi } from '../../api/admin';
import { useImageDropPaste } from '../../hooks/useImageDropPaste';
import { useAuthGuard } from '../../hooks/useAuthGuard';
import { saveAsset, getAssets, deleteAsset, type Asset } from '../../utils/idb';
import { useAuthStore } from '../../stores/authStore';
import CachedVideo from '../../components/CachedVideo';
import { downloadVideoWithCache, prefetchVideoToCache } from '../../utils/localVideoCache';
import { feedbackApi } from '../../api/feedback';
import { getBillingUnit } from '../../utils/billing';
import { buildReplicatedVideoPrompt, getVideoReferenceAssets, getVideoReferenceFrames, getVideoReferenceCounts, restoreVideoPromptRefs as restorePrompt } from '../../utils/videoPromptRefs';
import { isLongxiaModel, LONGXIA_RATIOS } from '../../../../shared/longxiaVideo';
import { getSiYueTianC2Model } from '../../../../shared/siYueTianVideoC2';
import { formatBeijingTime } from '../../../../shared/time';
import { isOmniVideoEditModel, isSnumomGrokImagineVideoModel, isWxHaidiYueVideoModel, SNUMOM_SD_MINI_MODEL, snumomSdMiniSecondsForResolution, WX_HAIDIYUE_FACE_SPLIT_MODEL, WX_HAIDIYUE_MULTIMODAL_MODEL } from '../../utils/videoModelCapabilities';
import { getContentFailureInfo } from '../../utils/contentFailure';
import { findUnreadableImageIndexes, isSupportedImageFile, MOBILE_IMAGE_ACCEPT } from '../../utils/imageNormalization';
import { useReferenceFiles } from '../useReferenceFiles';
import { prepareVideoImages, loadHandoffImage } from './referenceImageSubmission';
import { groupTt25ModelCards, tt25Resolution, type VideoModelCard } from '../../utils/tt25ModelCards';
import { VIDEO_PROMPT_MODES, type VideoPromptOptimizeMode } from '../../../../shared/studioSkills';

interface VideoTask {
  id: string;
  canCancel?: boolean;
  prompt: string;
  status: 'generating' | 'review' | 'complete' | 'error';
  progress: number;
  statusMessage: string;
  videoUrl: string | null;
  error: string | null;
  metadata: {
    editorPrompt?: PromptDraft;
    resolution: string;
    seconds: number;
    aspect_ratio: string;
    model: string;
    publicModelName?: string;
    reference_images?: string[];
    reference_video?: string | null;
    reference_videos?: string[];
    audio_url?: string | null;
    audio_urls?: string[];
    audio_names?: string[];
    image_names?: string[];
    video_names?: string[];
    first_frame?: string;
    last_frame?: string;
  };
  createdAt: string;
  dbId?: number;
}

function historyPrompt(item: { metadata?: { editorPrompt?: unknown; prompt?: string }; inputText?: string; title?: string }) {
  return readEditorPrompt(item.metadata?.editorPrompt)?.prompt ?? restorePrompt(item.metadata?.prompt || item.inputText || item.title || '');
}

// New records carry the original text and bindings. Only older records need
// missing markers synthesized from their saved attachment counts.
function restoredVideoDraft(snapshot: unknown, fallback: string, assets: ReturnType<typeof getVideoReferenceAssets>): PromptDraft {
  return readEditorPrompt(snapshot) ?? {
    prompt: buildReplicatedVideoPrompt(fallback, {
      images: assets.images.length, videos: assets.videos.length, audios: assets.audios.length,
    }),
  };
}

function isVideoHistoryRecord(item: any): boolean {
  return item?.status === 'completed'
    || item?.status === 'success'
    || item?.status === 'failed'
    || item?.status === 'error'
    || Boolean(item?.resultUrl);
}

function isFailedVideoHistoryRecord(item: any): boolean {
  return item?.status === 'failed' || item?.status === 'error';
}
const HM_STUDIO_VIDEO_MODEL_IDS = new Set([
  ...HM_STUDIO_ADDITIONAL_VIDEO_MODEL_IDS,
  'seedance_v2.5',
  HM_STUDIO_SEEDANCE_V20_933_MODEL,
  HM_STUDIO_SEEDANCE_V25_101010_MODEL,
  HM_STUDIO_SEEDANCE_V25_301010_MODEL,
]);
const isHmStudioVideoModel = (modelId: string) => HM_STUDIO_VIDEO_MODEL_IDS.has(modelId);
const supportsHmDedicatedFrames = (modelId: string) => isHmStudioVideoModel(modelId)
  && getHmStudioAdditionalVideoModel(modelId)?.supportsDedicatedFrames !== false;
const VIDEO_HISTORY_PAGE_SIZE = 6;
function getVideoPlayUrl(url: string | null) {
  if (!url) return '';
  if (url.startsWith('/uploads/')) {
    return `/api/video/play?url=${encodeURIComponent(url)}`;
  }
  if (url.startsWith('/') || url.startsWith('http://localhost') || url.startsWith('http://127.0.0.1')) {
    return url;
  }
  return `/api/video/play?url=${encodeURIComponent(url)}`;
}

const VIDEO_PREVIEW_TIME = 0.15;

function showVideoPreviewFrame(video: HTMLVideoElement) {
  if (!Number.isFinite(video.duration) || video.duration <= 0) return;
  const previewTime = Math.min(VIDEO_PREVIEW_TIME, Math.max(0, video.duration / 2));
  if (Math.abs(video.currentTime - previewTime) > 0.01) video.currentTime = previewTime;
}

function VideoReferenceStrip({ metadata }: { metadata: unknown }) {
  const assets = getVideoReferenceAssets(metadata);
  const counts = getVideoReferenceCounts(metadata);
  const total = counts.images + counts.videos + counts.audios;
  if (total === 0) return null;

  const slots: Array<{ kind: 'image' | 'video' | 'audio'; index: number; url?: string }> = [];
  const append = (kind: 'image' | 'video' | 'audio', count: number, urls: string[]) => {
    for (let index = 0; index < count && slots.length < 6; index++) {
      slots.push({ kind, index, url: urls[index] });
    }
  };
  append('image', counts.images, assets.images);
  append('video', counts.videos, assets.videos);
  append('audio', counts.audios, assets.audios);

  const label = (kind: 'image' | 'video' | 'audio', index: number) => {
    if (kind === 'image') return `图${index + 1}`;
    if (kind === 'video') return `视${index + 1}`;
    return `音${index + 1}`;
  };

  return (
    <div className="mt-3 flex h-9 gap-1.5 overflow-hidden" aria-label={`参考素材：图片 ${counts.images}，视频 ${counts.videos}，音频 ${counts.audios}`}>
      {slots.map(slot => (
        <div
          key={`${slot.kind}-${slot.index}`}
          className={`relative flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-md border ${slot.kind === 'image' ? 'border-[#d8c0a3] bg-[#f2e4d2]' : slot.kind === 'video' ? 'border-sky-300/60 bg-sky-50 text-sky-600' : 'border-violet-300/60 bg-violet-50 text-violet-600'}`}
          title={`参考${slot.kind === 'image' ? '图片' : slot.kind === 'video' ? '视频' : '音频'} ${slot.index + 1}${slot.url ? `：${slot.url}` : '（详情中可查看）'}`}
        >
          {slot.kind === 'image' && slot.url
            ? <img src={slot.url} className="h-full w-full object-cover" loading="lazy" decoding="async" alt={`参考图片 ${slot.index + 1}`} />
            : slot.kind === 'image'
              ? <ImageIcon className="h-4 w-4 text-[#9a7259]" />
              : slot.kind === 'video'
                ? <Video className="h-4 w-4" />
                : <Music2 className="h-4 w-4" />}
          <span className="absolute bottom-0 right-0 rounded-tl bg-black/70 px-1 py-0.5 text-[7px] font-medium leading-none text-white">
            {label(slot.kind, slot.index)}
          </span>
        </div>
      ))}
      {total > slots.length && (
        <span className="flex h-9 items-center rounded-md border border-[#d8c0a3] bg-[#f2e4d2] px-2 text-[10px] text-[#8a6048]">
          +{total - slots.length}
        </span>
      )}
    </div>
  );
}

export const isComicDramaModel = (modelId: string) => {
  return [
    'sdas-bl-sd2.0-933-pro-720p',
    'sdas-bl-sd2.0-933-pro-noface-720p',
    'ld-sdas-cvk-pro-933-720p',
    'sdas-pd-sd2.0-pro-933-5-720p',
    'sdas-mj-minimax-h3-2k',
    JULUN_MINIMAX_H3_MODEL,
    'nd-seedance-2.0-480p',
    'nd-seedance-2.0-720p',
    'cd-seedance-2.0-720p',
    'ad-seedance-2.5-480p',
    'vd-seedance-2.5-480p',
    'vd-seedance-2.5-720p',
    'td-seedance-2.5-720p'
  ].includes(modelId);
};

const GROUP_ORDER = [
  'Haya AI',
  'HM 系列',
  'Veo (Google) 系列',
  'Seedance 系列',
  'Sora 系列',
  'Grok 系列',
  'Wan 系列',
  'MiniMax 系列',
  '其他模型'
];

function hasIncompleteVideoReferences(meta: Record<string, unknown>, assets: ReturnType<typeof getVideoReferenceAssets>) {
  const expected = getVideoReferenceCounts(meta);
  if (meta.listAssetsCompacted || (['images', 'videos', 'audios'] as const).some(key => expected[key] > assets[key].length))
    return true;
  // Older records can be missing a single source in an otherwise full array.
  // Filtering this hole would silently retarget every subsequent mention.
  return ['reference_images', 'image_urls', 'image_refs', 'referenceImages',
    'reference_videos', 'video_urls', 'video_refs', 'referenceVideos',
    'audio_urls', 'reference_audios', 'audio_refs', 'referenceAudios'].some(key => {
    const list = meta[key];
    return Array.isArray(list) && list.some(value => typeof value !== 'string' || !value.trim());
  });
}

const restoreReferenceInputs = (values: string[], names?: string[]): VideoReferenceInput[] =>
  values.map((value, index) => ({ value, title: names?.[index] }));

function readReferenceData(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`无法读取素材 ${file.name}`));
    reader.readAsDataURL(file);
  });
}

const getModelGroup = (modelId: string) => {
  if (isZhiyingVideoModel(modelId)) return 'Seedance 系列';
  if (modelId === HUSS_HSS_MODEL || modelId === HUSS_BB_PUBLIC_MODEL || modelId === HAYA_XG_SEEDANCE_20_MODEL) return 'Seedance 系列';
  const zongheng = getZonghengVideoSpec(modelId);
  if (zongheng) return ({ seedance: 'Seedance 系列', grok: 'Grok 系列' } as Record<string, string>)[zongheng.family] || '其他模型';
  if (getHayaVideoSpec(modelId)) return 'Haya AI';
  const id = modelId.toLowerCase();
  if (isHmStudioVideoModel(modelId)) return 'HM 系列';
  if (id.includes('veo') || id.includes('omni-flash')) return 'Veo (Google) 系列';
  if (id.includes('minimax')) return 'MiniMax 系列';
  if (id === WX_HAIDIYUE_MULTIMODAL_MODEL) return 'Seedance 系列';
  if (id === SNUMOM_SD_MINI_MODEL) return 'Seedance 系列';
  if (id.includes('seedance') || id.includes('sd2') || id.includes('sdas') || id.includes('lg-')) return 'Seedance 系列';
  if (id.includes('sora')) return 'Sora 系列';
  if (id.includes('grok')) return 'Grok 系列';
  if (id.includes('wan')) return 'Wan 系列';
  return '其他模型';
};
interface WoodenFishLoaderProps {
  progress: number;
  statusMessage?: string;
}

function WoodenFishLoader({ progress, statusMessage }: WoodenFishLoaderProps) {
  const [floats, setFloats] = useState<{ id: number; text: string; x: number; y: number }[]>([]);
  const [strike, setStrike] = useState(false);
  const floatIdRef = useRef(0);

  useEffect(() => {
    const interval = setInterval(() => {
      setStrike(true);
      const id = floatIdRef.current++;
      const text = `进度 ${progress}%`;
      const x = Math.floor(Math.random() * 20) - 10;
      const y = Math.floor(Math.random() * 10) - 5;

      setFloats(prev => [...prev, { id, text, x, y }]);

      setTimeout(() => setStrike(false), 150);
      setTimeout(() => {
        setFloats(prev => prev.filter(f => f.id !== id));
      }, 1500);
    }, 1200);

    return () => clearInterval(interval);
  }, [progress]);

  return (
    <div className="flex flex-col items-center justify-center h-full w-full select-none relative py-2 bg-zinc-950/20 rounded-2xl">
      <style>{`
        @keyframes fishFloat {
          0% {
            transform: translateY(0) scale(0.85);
            opacity: 0;
          }
          15% {
            transform: translateY(-6px) scale(1.05);
            opacity: 1;
          }
          100% {
            transform: translateY(-40px) scale(0.9);
            opacity: 0;
          }
        }
        @keyframes woodenStrike {
          0% { transform: rotate(0deg); }
          45% { transform: rotate(-22deg); }
          75% { transform: rotate(10deg); }
          100% { transform: rotate(0deg); }
        }
        @keyframes fishSquish {
          0% { transform: scale(1); }
          30% { transform: scale(0.91, 0.95); }
          60% { transform: scale(1.04, 1.01); }
          100% { transform: scale(1); }
        }
      `}</style>

      {/* 飘字容器 */}
      <div className="absolute inset-x-0 bottom-[62px] top-0 pointer-events-none overflow-hidden flex items-end justify-center z-30">
        <div className="relative w-full h-full">
          {floats.map(f => (
            <div
              key={f.id}
              style={{
                left: `calc(50% + ${f.x}px - 40px)`,
                transform: `translateY(${f.y}px)`,
                animation: 'fishFloat 1.4s ease-out forwards'
              }}
              className="absolute bottom-6 w-20 text-center text-[11px] font-bold text-indigo-300 font-sans tracking-wide"
            >
              {f.text}
            </div>
          ))}
        </div>
      </div>

      {/* 核心图形区 */}
      <div className="relative w-28 h-20 flex items-center justify-center mb-1">
        {/* 木槌 */}
        <div
          style={{
            animation: strike ? 'woodenStrike 0.18s ease-in-out' : 'none'
          }}
          className="absolute right-4 top-1 w-10 h-10 origin-[80%_20%] z-20 pointer-events-none"
        >
          <svg className="w-full h-full filter drop-shadow-[0_2px_4px_rgba(0,0,0,0.5)]" viewBox="0 0 40 40">
            <path d="M12 28 L28 12" stroke="#d97706" strokeWidth="2.5" strokeLinecap="round" />
            <circle cx="10" cy="30" r="4.5" fill="#78350f" />
          </svg>
        </div>

        {/* 木鱼 */}
        <div
          style={{
            animation: strike ? 'fishSquish 0.15s ease-out' : 'none'
          }}
          className="w-16 h-16 origin-center transition-transform"
        >
          <svg className="w-full h-full filter drop-shadow-[0_4px_8px_rgba(0,0,0,0.6)]" viewBox="0 0 64 64">
            <path
              d="M32 10 C16 10, 8 24, 8 38 C8 48, 16 52, 32 52 C48 52, 56 48, 56 38 C56 24, 48 10, 32 10 Z"
              fill="url(#fishGrad)"
            />
            <path d="M18 42 Q32 30 46 42" stroke="#3b1901" strokeWidth="2.5" fill="none" strokeLinecap="round" />
            <circle cx="20" cy="24" r="3.5" fill="#3b1901" />
            <defs>
              <linearGradient id="fishGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#d97706" />
                <stop offset="60%" stopColor="#78350f" />
                <stop offset="100%" stopColor="#451a03" />
              </linearGradient>
            </defs>
          </svg>
        </div>
      </div>

      {/* 底部信息 */}
      <div className="text-center z-10 px-2 w-full">
        <div className="text-xs font-bold text-white/90 tabular-nums">
          生成进度 {progress}%
        </div>
        <p className="text-[10px] text-zinc-500 truncate mt-0.5 max-w-[180px] mx-auto">{statusMessage || '正在生成...'}</p>
      </div>
    </div>
  );
}

const ALL_ASPECT_RATIOS = [
  { value: '16:9', label: '16:9', icon: RectangleHorizontal },
  { value: '9:16', label: '9:16', icon: Smartphone },
  { value: '1:1', label: '1:1', icon: Monitor },
  { value: '4:3', label: '4:3', icon: RectangleHorizontal },
  { value: '3:4', label: '3:4', icon: Smartphone },
  { value: '3:2', label: '3:2', icon: RectangleHorizontal },
  { value: '2:3', label: '2:3', icon: Smartphone },
  { value: '21:9', label: '21:9', icon: RectangleHorizontal },
  { value: 'adaptive', label: '自适应', icon: Monitor },
];
const ALL_DURATIONS = [
  { value: 1, label: '1 秒' }, { value: 2, label: '2 秒' },
  { value: 3, label: '3 秒' }, { value: 4, label: '4 秒' },
  { value: 5, label: '5 秒' }, { value: 6, label: '6 秒' },
  { value: 7, label: '7 秒' }, { value: 8, label: '8 秒' },
  { value: 9, label: '9 秒' }, { value: 10, label: '10 秒' },
  { value: 11, label: '11 秒' }, { value: 12, label: '12 秒' },
  { value: 13, label: '13 秒' }, { value: 14, label: '14 秒' },
  { value: 15, label: '15 秒' }, { value: 16, label: '16 秒' },
  { value: 17, label: '17 秒' }, { value: 18, label: '18 秒' },
  { value: 19, label: '19 秒' }, { value: 20, label: '20 秒' },
  { value: 21, label: '21 秒' }, { value: 22, label: '22 秒' },
  { value: 23, label: '23 秒' }, { value: 24, label: '24 秒' },
  { value: 25, label: '25 秒' }, { value: 26, label: '26 秒' },
  { value: 27, label: '27 秒' }, { value: 28, label: '28 秒' },
  { value: 29, label: '29 秒' }, { value: 30, label: '30 秒' },
];
/** 竖屏比例需要限制卡片最大宽度，避免太高 */
const isVertical = (ratio?: string) => ['9:16', '3:4', '2:3'].includes(ratio || '');

function CustomSelect({ value, options, onChange }: any) {
  const [isOpen, setIsOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ left: number; bottom: number; minWidth: number }>({ left: 8, bottom: 80, minWidth: 96 });
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const computeMenuPos = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = document.documentElement.clientHeight || window.innerHeight;
    const minWidth = Math.max(96, Math.round(rect.width));
    const estWidth = Math.max(minWidth, 136);
    const left = Math.max(8, Math.min(rect.left, vw - estWidth - 8));
    const bottom = Math.max(8, vh - rect.top + 8);
    setMenuPos({ left, bottom, minWidth });
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (ref.current?.contains(target) || menuRef.current?.contains(target)) return;
      setIsOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setIsOpen(false); };
    const handleViewport = () => computeMenuPos();
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKey);
    window.addEventListener('resize', handleViewport);
    window.addEventListener('scroll', handleViewport, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('resize', handleViewport);
      window.removeEventListener('scroll', handleViewport, true);
    };
  }, [isOpen, computeMenuPos]);

  const selected = options.find((o: any) => o.value === value);
  return (
    <div className="relative" ref={ref}>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={isOpen}
        onClick={() => {
          if (!isOpen) computeMenuPos();
          setIsOpen((prev) => !prev);
        }}
        className={`flex items-center gap-1.5 rounded-lg px-2.5 sm:px-3 py-1.5 sm:py-2 text-[11px] text-[var(--lx-text)] transition-colors border bg-[var(--lx-pill)] hover:bg-[var(--lx-pill-hover)] whitespace-nowrap ${isOpen ? 'border-[var(--earth-primary)] shadow-[0_0_0_3px_color-mix(in_srgb,var(--earth-primary)_16%,transparent)]' : 'border-[var(--lx-border)]'}`}
      >
        {selected?.icon && <selected.icon className="w-3.5 h-3.5 text-[var(--earth-primary)] shrink-0" />}
        <span>{selected?.label || value}</span>
        <ChevronDown className="w-3 h-3 opacity-60 shrink-0" />
      </button>
      {isOpen && createPortal(
        <div
          ref={menuRef}
          style={{ position: 'fixed', left: menuPos.left, bottom: menuPos.bottom, minWidth: menuPos.minWidth, scrollbarWidth: 'none' }}
          className="w-max max-w-[calc(100vw-16px)] bg-[var(--lx-surface)] border border-[var(--lx-border-strong)] rounded-xl shadow-2xl p-1.5 z-[1200] flex flex-col max-h-[240px] overflow-y-auto [&::-webkit-scrollbar]:hidden"
        >
          {options.map((o: any) => (
            <button
              key={o.value}
              type="button"
              disabled={o.disabled}
              onClick={() => { onChange(o.value); setIsOpen(false); }}
              className={`flex items-center gap-2 px-3 py-2 rounded-lg text-left text-[11px] whitespace-nowrap transition-colors disabled:opacity-40 ${value === o.value ? 'bg-[var(--earth-primary-soft)] text-[var(--earth-primary)] font-semibold' : 'text-[var(--lx-text)] hover:bg-[var(--lx-pill-hover)]'}`}
            >
              {o.icon && <o.icon className="w-3.5 h-3.5 shrink-0" />}{o.label}
            </button>
          ))}
        </div>,
        document.body
      )}
    </div>
  );
}

export default function VideoPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [replicationLoading, setReplicationLoading] = useState(Boolean(searchParams.get('replicate')));
  const replicatedModelRef = useRef('');
  const guard = useAuthGuard();
  const phone = usePhoneLayout();
  const quoteUser = useAuthStore(state => state.user);
  const [models, setModels] = useState<VideoModel[]>(getCachedVideoModels);

  const draftKey = (field: string) => phone && !replicationLoading ? 'video:' + (quoteUser?.id ?? 'guest') + ':' + field : null;
  const { handoff, modelId: requestedModel } = useGenerationHandoff('video', searchParams.get('model'), replicationLoading);
  const freshDraft = Boolean(searchParams.get('replicate') || handoff);
  const [selectedModel, setSelectedModel] = usePhoneDraft<string>(draftKey('selectedModel'),
    () => requestedModel || models[0]?.id || '', freshDraft || Boolean(requestedModel));
  const [expandedModelGroups, setExpandedModelGroups] = useState<Set<string>>(new Set(['Seedance 系列']));
  const {
    draft: editorPrompt, prompt, namedReferences, setDraft: setEditorPrompt, setPrompt, editPrompt,
  } = useGenerationPrompt(draftKey('prompt'), {
    prompt: handoff?.prompt || '', namedReferences: handoff?.namedReferences,
  }, freshDraft);
  const [aspectRatio, setAspectRatio] = usePhoneDraft<string>(draftKey('aspectRatio'), handoff?.aspectRatio || '16:9', freshDraft);
  const [duration, setDuration] = usePhoneDraft<number>(draftKey('duration'),
    () => handoff?.duration || (models[0]?.routingLimits?.defaultSeconds ?? 6), freshDraft);
  const durationModel = useRef(handoff?.duration && requestedModel ? requestedModel : models[0]?.id);
  const [resolution, setResolution] = usePhoneDraft<string>(draftKey('resolution'), '720p', freshDraft);
  const modelCards = React.useMemo(() => groupTt25ModelCards(models, selectedModel, resolution), [models, selectedModel, resolution]);
  const groupedModels = React.useMemo(() => {
    const groups: Record<string, VideoModelCard[]> = {};
    modelCards.forEach(model => { (groups[getModelGroup(model.id)] ??= []).push(model); });
    return groups;
  }, [modelCards]);
  const resolutionFamily = modelCards.find(card => card.resolutionModels && Object.values<VideoModel>(card.resolutionModels).some(model => model.id === selectedModel));
  const [imageInputs, setImageInputs] = usePhoneDraft<VideoReferenceInput[]>(draftKey('referenceImages'), () => handoff?.references?.image ?? [], freshDraft);
  const referenceImages = React.useMemo(() => imageInputs.map(item => item.value), [imageInputs]);
  const { image: maxRefs, video: maxRefVideos, audio: maxRefAudios } = videoDraftLimits(selectedModel, models.find(m => m.id === selectedModel));

  const loadedHandoffReference = useRef(false);
  useEffect(() => {
    if (!handoff?.references && handoff?.referenceUrl && !loadedHandoffReference.current) {
      loadedHandoffReference.current = true;
      if (handoff.referenceUrl.startsWith('data:')) {
        setImageInputs([{ value: handoff.referenceUrl }]);
      } else {
        loadingReferences.current++;
        readingImages.current = true;
        setImportingImages(true);
        loadHandoffImage(handoff.referenceUrl, selectedModel)
          .then(dataUrl => setImageInputs(previous => previous.length ? previous : [{ value: dataUrl }]))
          .catch(error => setError(error?.message || '参考图片读取失败'))
          .finally(() => { loadingReferences.current--; readingImages.current = false; setImportingImages(false); });
      }
    }
  }, []);

  useEffect(() => {
    if (!selectedModel) return;
    const selectedGroup = getModelGroup(selectedModel);
    setExpandedModelGroups(previous => {
      if (previous.has(selectedGroup)) return previous;
      const next = new Set(previous);
      next.add(selectedGroup);
      return next;
    });
  }, [selectedModel]);

  const toggleModelGroup = (groupName: string) => {
    setExpandedModelGroups(previous => {
      const next = new Set(previous);
      if (next.has(groupName)) next.delete(groupName);
      else next.add(groupName);
      return next;
    });
  };

  const [videoInputs, setVideoInputs] = usePhoneDraft<VideoReferenceInput[]>(draftKey('referenceVideos'), () => handoff?.references?.video ?? [], freshDraft);
  const referenceVideos = React.useMemo(() => videoInputs.map(item => item.value), [videoInputs]);
  const [audioInputs, setAudioInputs] = usePhoneDraft<VideoReferenceInput[]>(draftKey('referenceAudios'), () => handoff?.references?.audio ?? [], freshDraft);
  const referenceAudios = React.useMemo(() => audioInputs.map(item => item.value), [audioInputs]);
  const referenceAudioNames = React.useMemo(() => audioInputs.map(item => item.title || ''), [audioInputs]);
  const [firstFrame, setFirstFrame] = usePhoneDraft<string | null>(draftKey('firstFrame'), null, freshDraft);
  const [lastFrame, setLastFrame] = usePhoneDraft<string | null>(draftKey('lastFrame'), null, freshDraft);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoFileInputRef = useRef<HTMLInputElement>(null);
  const audioFileInputRef = useRef<HTMLInputElement>(null);

  const exclusiveFrames = (id: string) => id.startsWith('sora-v4-') || isWan30Model(id)
    || isSiYueTianManagedVideoModel(id) || id === HM_STUDIO_MINIMAX_H3_MODEL || isHmStudioDefaultV20Model(id);
  const supportsFrames = (id: string) => id.startsWith('sora-v4-') || id === 'veo-3-1' || supportsHmDedicatedFrames(id) || id === 'wan3.0-video-nsfw';
  const frameCount = Number(Boolean(firstFrame)) + Number(Boolean(lastFrame));
  const ordinaryCount = referenceImages.length + referenceVideos.length + referenceAudios.length;
  const hmMixed = frameCount > 0 && ordinaryCount > 0 && supportsHmDedicatedFrames(selectedModel)
    && !exclusiveFrames(selectedModel) && !models.find(m => m.id === selectedModel)?.routingLimits;
  const mixedFrameError = '该模型的独立首尾帧不能和普通参考素材混用，请移除其中一种';
  const referenceError = (id: string, images = referenceImages.length, videos = referenceVideos.length,
    audios = referenceAudios.length, first = !!firstFrame, last = !!lastFrame) => {
    const model = models.find(item => item.id === id);
    const limits = model?.routingLimits;
    const count = Number(first) + Number(last);
    const name = model?.name || id;
    if (count && exclusiveFrames(id) && (images || videos || audios)) return mixedFrameError;
    if (first && !(limits ? limits.firstFrame : supportsFrames(id)) || last && !(limits ? limits.lastFrame : supportsFrames(id)))
      return name + ' 不支持已选择的独立首尾帧，请先移除';
    const { image: maxImages, video: maxVideos, audio: maxAudios } = videoDraftLimits(id, model);
    if (images + count > maxImages || videos > maxVideos || audios > maxAudios)
      return `${name} 支持 ${maxImages} 张图片、${maxVideos} 段视频和 ${maxAudios} 段音频。请先移除超限素材`;
    if (limits?.maxReferences != null && images + count + videos + audios > limits.maxReferences)
      return `${name} 参考素材合计最多 ${limits.maxReferences} 项，请先移除超限素材`;
    return '';
  };
  const selectModel = (id: string) => {
    const issue = referenceError(id);
    if (issue) { setError(issue); return false; }
    setError(null);
    setSelectedModel(id);
    return true;
  };
  const markers = React.useMemo(() => draftMentions(editorPrompt).map(ref => ({
    ...ref, targets: ref.labels.map(slotParts),
  })), [editorPrompt]);
  const hasExplicitFrameMention = frameCount > 0 && markers.some(marker =>
    marker.targets.some(ref => ref.kind === 'image' && ref.index > referenceImages.length && ref.index <= referenceImages.length + frameCount));
  const frameShiftError = '新参考图片会改变已标注的首尾帧序号，请先移除对应的图片标记';
  const firstFrameInputRef = useRef<HTMLInputElement>(null);
  const lastFrameInputRef = useRef<HTMLInputElement>(null);
  const draftEmpty = useRef(false);
  draftEmpty.current = !prompt && !firstFrame && !lastFrame && !referenceImages.length && !referenceVideos.length && !referenceAudios.length;
  const [tasks, setTasks] = useState<VideoTask[]>([]);
  const [cancellingIds, setCancellingIds] = useState<Set<number>>(new Set());
  const [feedbackTask, setFeedbackTask] = useState<VideoTask | null>(null);
  const [feedbackDescription, setFeedbackDescription] = useState('');
  const [feedbackSubmitting, setFeedbackSubmitting] = useState(false);
  const [feedbackSubmitted, setFeedbackSubmitted] = useState<Set<string>>(new Set());
  const [history, setHistory] = useState<any[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applyFeedback, setApplyFeedback] = useState<{ itemId: string; message: string; nonce: number } | null>(null);
  const [composerHeight, setComposerHeight] = useState(256);
  const abortRef = useRef<Map<string, AbortController>>(new Map());
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const composerShellRef = useRef<HTMLDivElement>(null);
  const isGenerating = tasks.some(t => t.status === 'generating');
  const [playingVideo, setPlayingVideo] = useState<{ url: string; prompt: string } | null>(null);

  // 资产库状态
  const [showAssetPicker, setShowAssetPicker] = useState(false);
  const [localAssets, setLocalAssets] = useState<Asset[]>([]);
  const myAssets = React.useMemo(() => localAssets.filter(asset => asset.ownerId == null || asset.ownerId === quoteUser?.id), [localAssets, quoteUser?.id]);
  const [assetsLoaded, setAssetsLoaded] = useState(false);
  const insertMedia = useMediaInsertion(namedReferences);

  const [modelFilter,setModelFilter] = useState('');
  const [phoneTools,setPhoneTools] = useState(false);
  const ModelPanel = phone ? 'dialog' : 'div';
  const [isMaximized, setIsMaximized] = useState(false);
  const [promptOptimizeMode, setPromptOptimizeMode] = useState<VideoPromptOptimizeMode>('seedance25');
  const [optimizingPrompt, setOptimizingPrompt] = useState(false);
  const [optimizeNotice, setOptimizeNotice] = useState<string | null>(null);

  const handleOptimizeVideoPrompt = async () => {
    if (!guard()) return;
    if (!prompt.trim()) {
      setError('请先输入一段画面想法或基础提示词，再点击 AI 导演优化');
      return;
    }
    setOptimizingPrompt(true);
    setError(null);
    setOptimizeNotice(null);
    try {
      const token = getAuthSession().token;
      const resp = await fetch('/api/analysis/optimize-video-prompt', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          prompt: prompt.trim(),
          duration,
          aspectRatio,
          referenceImageCount: referenceImages.length,
          mode: promptOptimizeMode,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || '提示词优化失败');
      if (typeof data.optimizedPrompt === 'string' && data.optimizedPrompt.trim()) {
        editPrompt(data.optimizedPrompt);
        setIsMaximized(true);
        const modeLabel = VIDEO_PROMPT_MODES.find(m => m.id === promptOptimizeMode)?.label || '导演规范';
        const replacedNote = data.replacedSensitiveWords > 0 ? `，已自动柔化 ${data.replacedSensitiveWords} 处敏感词` : '';
        const warningNote = data.warning ? `（${data.warning}）` : '';
        setOptimizeNotice(`已按「${modeLabel}」优化${replacedNote}${warningNote}`);
        window.setTimeout(() => setOptimizeNotice(null), 5000);
      }
    } catch (e: any) {
      setError(e?.message || '提示词优化失败，请稍后重试');
    } finally {
      setOptimizingPrompt(false);
    }
  };

  useEffect(() => {
    if (!applyFeedback) return;
    const timeoutId = window.setTimeout(() => setApplyFeedback(null), 2600);
    return () => window.clearTimeout(timeoutId);
  }, [applyFeedback]);

  useEffect(() => {
    const shell = composerShellRef.current;
    if (!shell) return;

    const updateComposerHeight = () => {
      const nextHeight = Math.ceil(shell.getBoundingClientRect().height);
      if (nextHeight > 0) setComposerHeight(nextHeight);
    };
    updateComposerHeight();

    const resizeObserver = new ResizeObserver(updateComposerHeight);
    resizeObserver.observe(shell);
    return () => resizeObserver.disconnect();
  }, []);

  const renderHighlightedText = (text: string) => {
    if (!text) return null;
    const colors = { image: 'text-indigo-400 bg-indigo-500/15', video: 'text-purple-400 bg-purple-500/20', audio: 'text-emerald-400 bg-emerald-500/20' };
    const counts = { image: referenceImages.length + frameCount, video: referenceVideos.length, audio: referenceAudios.length };
    const parts: React.ReactNode[] = [];
    let pos = 0;
    for (const marker of markers) {
      const valid = marker.targets.every(ref => ref.index >= 1 && ref.index <= counts[ref.kind]);
      const color = valid && marker.targets.length ? colors[marker.targets[0].kind] : 'text-zinc-500 bg-zinc-500/10 line-through decoration-zinc-600';
      parts.push(text.slice(pos, marker.start),
        <span key={marker.start} className={`inline rounded transition-colors font-sans ${color}`}>{marker.text}</span>);
      pos = marker.start + marker.text.length;
    }
    parts.push(text.slice(pos));
    return parts;
  };

  const insertAtPrompt = (kind: MediaReferenceKind, ordinal: number) => {
    insertMedia(textareaRef.current, kind, ordinal, editPrompt);
    setShowAssetPicker(false);
  };
  const insertButton = (kind: MediaReferenceKind, ordinal: number) => ({
    'aria-label': '插入 @' + MEDIA_REFERENCE_LABELS[kind] + ordinal,
    title: '在光标处插入 @' + MEDIA_REFERENCE_LABELS[kind] + ordinal,
    onMouseDown: keepPromptSelection,
    onClick: () => insertAtPrompt(kind, ordinal),
  });

  // 切分分镜拼图相关状态
  const [slicingImageUrl, setSlicingImageUrl] = useState<string | null>(null);
  const [slicingImageIndex, setSlicingImageIndex] = useState<number | null>(null);
  const [faceProcessingImageUrl, setFaceProcessingImageUrl] = useState<string | null>(null);
  const [faceProcessingImageIndex, setFaceProcessingImageIndex] = useState<number | null>(null);
  const [locallyProcessedImages, setLocallyProcessedImages] = usePhoneDraft<Set<string>>(draftKey('locallyProcessedImages'), () => new Set(), freshDraft);

  // 人脸合规参数状态 (针对四月天/Seedance系列模型)
  const [complianceEnabled, setComplianceEnabled] = usePhoneDraft<boolean>(draftKey('complianceEnabled'), false, freshDraft);
  const [complianceMode, setComplianceMode] = usePhoneDraft<string>(draftKey('complianceMode'), 'colored-pencil', freshDraft);

  const handleConfirmSlice = (sliced: string[]) => {
    if (slicingImageIndex !== null) {
      if (!sliced.length || referenceImages[slicingImageIndex] !== slicingImageUrl) {
        setError('待切分的参考图已变化，请重新选择'); return;
      }
      const issue = referenceError(selectedModel, referenceImages.length - 1 + sliced.length);
      if (issue) { setError(issue); return; }
      const sourceWasProcessed = Boolean(slicingImageUrl && locallyProcessedImages.has(slicingImageUrl));
      const next = [...imageInputs];
      next.splice(slicingImageIndex, 1, ...sliced.map(value => ({ value, title: imageInputs[slicingImageIndex].title })));
      // The first slice inherits the source slot. All following images and frames move together.
      const slots = Array.from({ length: referenceImages.length + frameCount }, (_, i) =>
        i + 1 + (i > slicingImageIndex ? sliced.length - 1 : 0));
      setImageInputs(next);
      setEditorPrompt(previous => remapDraftReferences(previous, 'image', slots));
      setError(null);
      if (sourceWasProcessed) {
        setLocallyProcessedImages(prev => {
          const next = new Set(prev);
          if (slicingImageUrl) next.delete(slicingImageUrl);
          sliced.forEach(image => next.add(image));
          return next;
        });
      }
    }
    setSlicingImageUrl(null);
    setSlicingImageIndex(null);
  };

  const handleConfirmFaceProcessing = (processedUrl: string) => {
    if (faceProcessingImageIndex !== null) {
      const sourceUrl = referenceImages[faceProcessingImageIndex];
      setImageInputs(prev => prev.map((image, index) => index === faceProcessingImageIndex ? { ...image, value: processedUrl } : image));
      setLocallyProcessedImages(prev => {
        const next = new Set(prev);
        if (sourceUrl) next.delete(sourceUrl);
        next.add(processedUrl);
        return next;
      });
    }
    setFaceProcessingImageUrl(null);
    setFaceProcessingImageIndex(null);
  };

  const removeReferenceImage = (index: number) => {
    const image = referenceImages[index];
    setImageInputs(previous => previous.filter((_, itemIndex) => itemIndex !== index));
    setEditorPrompt(previous => removeDraftReference(previous, 'image', index + 1));
    setError(null);
    if (image) {
      setLocallyProcessedImages(previous => {
        const next = new Set(previous);
        next.delete(image);
        return next;
      });
    }
    if (slicingImageIndex === index) {
      setSlicingImageUrl(null);
      setSlicingImageIndex(null);
    }
    if (faceProcessingImageIndex === index) {
      setFaceProcessingImageUrl(null);
      setFaceProcessingImageIndex(null);
    }
  };

  const removeReferenceVideo = (index: number) => {
    setVideoInputs(previous => previous.filter((_, itemIndex) => itemIndex !== index));
    setEditorPrompt(previous => removeDraftReference(previous, 'video', index + 1));
    setError(null);
  };

  const removeReferenceAudio = (index: number) => {
    setAudioInputs(previous => previous.filter((_, itemIndex) => itemIndex !== index));
    setEditorPrompt(previous => removeDraftReference(previous, 'audio', index + 1));
    setError(null);
  };

  useEffect(() => {
    let cancelled = false;
    setModels(getCachedVideoModels());
    const refreshModelPricing = () => {
      fetchVideoModels().then((nextModels) => {
        if (cancelled) return;
        setModels(nextModels);
        if (nextModels.length > 0) {
          setSelectedModel(current => searchParams.get('replicate') || (Boolean(replicatedModelRef.current) && replicatedModelRef.current === current)
            || (requestedModel && current === requestedModel) || nextModels.some(model => model.id === current) ? current : nextModels[0].id);
        }
      }).catch(() => { });
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') refreshModelPricing();
    };
    refreshModelPricing();
    const refreshTimer = window.setInterval(handleVisibilityChange, 60_000);
    window.addEventListener('focus', refreshModelPricing);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      cancelled = true;
      window.clearInterval(refreshTimer);
      window.removeEventListener('focus', refreshModelPricing);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [quoteUser?.id]);

  useEffect(() => {

    setHistory([]);
    setHistoryTotal(0);
    setHistoryPage(1);
    setTasks([]);
    if (!quoteUser?.id) return;
    let active = true;
    // 加载历史与生产中生成记录
    contentApi.getMyContents({ type: 'video', page: 1, pageSize: VIDEO_HISTORY_PAGE_SIZE })
      .then((res: any) => {
        if (!active) return;
        const items = res?.items || res?.data || [];
        const parsed = items.map((item: any) => {
          let meta = {};
          try {
            meta = item.metadata ? (typeof item.metadata === 'string' ? JSON.parse(item.metadata) : item.metadata) : {};
          } catch { }
          return { ...item, metadata: meta };
        });

        // 所有终态记录都保留；失败记录仅在用户主动删除后消失。
        setHistory(parsed.filter(isVideoHistoryRecord));
        setHistoryTotal(Number(res?.total) || 0);

        // 正在生产中的记录恢复到 tasks 队列中继续展示生成进度
        const processingTasks: VideoTask[] = parsed
          .filter((item: any) => item.status === 'processing' || item.status === 'queued' || item.status === 'review')
          .map((item: any) => ({
            id: `db_${item.id}`,
            canCancel: item.canCancel === true,
            prompt: historyPrompt(item),
            status: videoTaskNeedsReview(item) ? 'review' : 'generating',
            progress: Number(item.metadata?.progress) || 0,
            statusMessage: videoTaskNeedsReview(item) ? videoReviewMessage(item.metadata) : item.status === 'queued'
              ? `HM Studio 排队中：前方 ${Math.max(0, Number(item.metadata?.queuePosition || 1) - 1)} 项`
              : (Number(item.metadata?.progress) > 0
                ? `视频生成中 ${Number(item.metadata.progress)}%`
                : '正在后台恢复生成...'),
            videoUrl: item.resultUrl || null,
            error: null,
            metadata: item.metadata as any,
            createdAt: item.createdAt,
          }));
        setTasks(previous => {
          const existingIds = new Set(previous.map(videoTaskDatabaseId).filter(Boolean));
          return [...previous, ...processingTasks.filter(task => !existingIds.has(videoTaskDatabaseId(task)))];
        });
      })
      .catch((loadError) => {
        if (!active) return;
        console.error('Failed to load video history:', loadError);
        setError('历史视频加载失败，请刷新页面重试');
      });

    return () => { active = false; };
  }, [quoteUser?.id]);

  // 素材库可能很大，仅在用户首次打开 @ 素材选择器时读取。
  useEffect(() => {
    setAssetsLoaded(false);
    setLocalAssets([]);
  }, [quoteUser?.id]);
  useEffect(() => {
    if (!showAssetPicker || assetsLoaded) return;
    let closed = false;
    getAssets()
      .then(rows => { if (!closed) setLocalAssets(rows); })
      .catch(() => { })
      .finally(() => { if (!closed) setAssetsLoaded(true); });
    return () => { closed = true; };
  }, [showAssetPicker, assetsLoaded, quoteUser?.id]);

  const loadMoreHistory = async () => {
    const nextPage = historyPage + 1;
    setHistoryLoading(true);
    try {
      const res: any = await contentApi.getMyContents({ type: 'video', page: nextPage, pageSize: VIDEO_HISTORY_PAGE_SIZE });
      const items = res?.items || res?.data || [];
      const parsed = items.map((item: any) => {
        let metadata = {};
        try { metadata = item.metadata ? (typeof item.metadata === 'string' ? JSON.parse(item.metadata) : item.metadata) : {}; } catch { }
        return { ...item, metadata };
      }).filter(isVideoHistoryRecord);
      setHistory(prev => [...prev, ...parsed.filter((item: any) => !prev.some(old => old.id === item.id))]);
      setHistoryPage(nextPage);
      setHistoryTotal(Number(res?.total) || 0);
    } catch (loadError) {
      console.error('Failed to load more video history:', loadError);
      setError('加载更多历史视频失败，请稍后重试');
    } finally {
      setHistoryLoading(false);
    }
  };

  // ========== 一键复刻：从管理后台跳转过来时自动填充参数 ==========
  useEffect(() => {
    const replicateId = searchParams.get('replicate');
    if (!replicateId) return;

    let cancelled = false;
    setReplicationLoading(true);
    const restore = async () => {
    try {
      const source = searchParams.get('from');
      const id = Number(replicateId);
      const item = source === 'works' ? await contentApi.getById(id)
        : source === 'api-history' ? await contentApi.getMyApiHistoryById(id)
        : await adminApi.getContent(id);
      if (cancelled) return;
      if (String(item.id) !== replicateId) throw new Error('复刻数据与所选任务不一致，请返回原记录重新复刻');
      const meta = typeof item.metadata === 'string' ? JSON.parse(item.metadata || '{}') : (item.metadata || {});
      const restoredAssets = getVideoReferenceAssets(meta);
      if (hasIncompleteVideoReferences(meta, restoredAssets)) {
        throw new Error('任务详情中的参考素材不完整，无法完整复刻，请重新读取或补传缺失素材');
      }
      const restoredModel = meta.model || item.modelId;
      if (!restoredModel) throw new Error('原任务缺少模型信息，无法完整复刻');
      replicatedModelRef.current = restoredModel;
      setSelectedModel(restoredModel);
      const restoredImages = restoredAssets.images;
      const restoredVideos = restoredAssets.videos;
      const restoredAudios = restoredAssets.audios;
      const frames = getVideoReferenceFrames(meta);
      setFirstFrame(frames.first);
      setLastFrame(frames.last);

      const rawPrompt = meta.prompt || item.inputText || item.title || '';
      setEditorPrompt(restoredVideoDraft(meta.editorPrompt, rawPrompt, restoredAssets));

      // 恢复分辨率
      if (meta.resolution) {
        setResolution(meta.resolution);
      }

      // 恢复时长
      if (meta.seconds) {
        setDuration(Number(meta.seconds));
      }

      // 恢复宽高比
      if (meta.aspect_ratio) {
        setAspectRatio(meta.aspect_ratio);
      }

      // 恢复参考图片
      setImageInputs(restoreReferenceInputs(restoredImages, meta.image_names));

      // 恢复参考视频
      setVideoInputs(restoreReferenceInputs(restoredVideos, meta.video_names));

      // 恢复参考音频
      setAudioInputs(restoreReferenceInputs(restoredAudios, meta.audio_names));

      // 清除 URL 参数，避免刷新页面重复触发
      setSearchParams({}, { replace: true });
      setError(null);
      setReplicationLoading(false);

      console.log('[replicate] 已恢复任务参数:', { model: meta.model, resolution: meta.resolution, seconds: meta.seconds, refImages: meta.reference_images?.length || 0, refVideos: meta.reference_videos?.length || 0, refAudios: meta.audio_urls?.length || 0 });
    } catch (e) {
      if (cancelled) return;
      console.error('[replicate] 解析复刻数据失败:', e);
      setError(e instanceof Error ? e.message : '复刻素材恢复失败，请返回原记录重试');
    }
    };
    void restore();
    return () => { cancelled = true; };
  }, [searchParams]);

  // 轮询在后台生成中的数据库任务
  const pendingDatabaseTaskIds = tasks.filter(shouldPollVideoTask).map(t => `${t.id}:${videoTaskDatabaseId(t)}`).join(',');
  useEffect(() => {
    const dbTasks = tasks.filter(shouldPollVideoTask);
    if (dbTasks.length === 0) return;

    let active = true;
    const stopPolling = startPolling(async signal => {
      const results = await Promise.allSettled(dbTasks.map(task => {
        const dbId = videoTaskDatabaseId(task)!;
        return contentApi.getById(dbId, signal)
          .then((res: any) => {
            if (!active) return;
            const item = res;
            if (item.status === 'completed' || item.status === 'success') {
              abortRef.current.delete(task.id);
              // 先将任务标记为完成状态并显示视频，避免直接移除导致视觉"消失"
              setTasks(prev => prev.map(t => t.id === task.id ? {
                ...t,
                status: 'complete',
                progress: 100,
                videoUrl: item.resultUrl || null,
                statusMessage: '',
              } : t));
              useAuthStore.getState().fetchProfile().catch(() => { });
              // 延迟后刷新历史记录
              setTimeout(() => {
                contentApi.getMyContents({ type: 'video', page: 1, pageSize: VIDEO_HISTORY_PAGE_SIZE })
                  .then((r: any) => {
                    const items = r?.items || r?.data || [];
                    const parsed = items.map((item: any) => {
                      let meta = {};
                      try {
                        meta = item.metadata ? (typeof item.metadata === 'string' ? JSON.parse(item.metadata) : item.metadata) : {};
                      } catch { }
                      return { ...item, metadata: meta };
                    });
                    setHistory(parsed.filter(isVideoHistoryRecord));
                    setHistoryTotal(Number(r?.total) || 0);
                    setHistoryPage(1);
                    // 历史已加载，从当前任务中移除
                    setTasks(prev => prev.filter(t => t.id !== task.id));
                  }).catch(() => { });
              }, 2000);
            } else if (videoTaskNeedsReview(item)) {
              abortRef.current.delete(task.id);
              setTasks(prev => prev.map(t => t.id === task.id ? { ...t, status: 'review', videoUrl: item.resultUrl || t.videoUrl, metadata: item.metadata || {}, statusMessage: videoReviewMessage(item.metadata) } : t));
            } else if (item.status === 'failed') {
              abortRef.current.delete(task.id);
              setTasks(prev => prev.map(t => t.id === task.id ? {
                ...t,
                status: 'error',
                statusMessage: '',
                error: item.metadata?.error || '生成失败'
              } : t));
              useAuthStore.getState().fetchProfile().catch(() => { });
            } else {
              // queued / processing 状态：从 metadata 读取排队位置或实时进度
              let meta: any = {};
              try { meta = typeof item.metadata === 'string' ? JSON.parse(item.metadata) : (item.metadata || {}); } catch { }
              const p = meta.progress || 0;
              setTasks(prev => prev.map(t => t.id === task.id && (t.status === 'generating' || t.status === 'review') ? {
                ...t,
                status: 'generating',
                canCancel: item.canCancel === true,
                metadata: {...t.metadata,...meta},
                progress: p,
                statusMessage: item.status === 'review' ? (meta.progressText || '结果待核实，请勿重复提交') : item.status === 'queued'
                  ? `HM Studio 排队中：前方 ${Math.max(0, Number(meta.queuePosition || 1) - 1)} 项，当前运行 ${meta.queueRunning || 0}/${meta.queueLimit || 10}`
                  : (meta.progressText || (p > 0 ? `视频生成中 ${p}%` : '正在后台生成中...'))
              } : t));
            }
          })
          ;
      }));
      if (results.some(result => result.status === 'rejected')) throw new Error('任务状态刷新失败');
    }, 5000);

    return () => {
      active = false;
      stopPolling();
    };
  }, [pendingDatabaseTaskIds]);

  // 自动调整输入框高度，并同步高亮层高度
  useEffect(() => {
    const textarea = textareaRef.current;
    const backdrop = backdropRef.current;
    if (textarea) {
      if (isMaximized) {
        textarea.style.height = '360px';
      } else {
        textarea.style.height = 'auto';
        textarea.style.height = `${Math.min(textarea.scrollHeight, 180)}px`;
      }
      // 同步高亮背景层高度，避免层叠错位
      if (backdrop) {
        backdrop.style.height = textarea.style.height;
      }
    }
  }, [prompt, isMaximized]);

  // 保持滚动条高度与输入框完全同步
  useEffect(() => {
    if (textareaRef.current && backdropRef.current) {
      backdropRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  }, [prompt]);

  // 当选中模型变化时，动态调整可选时长与分辨率
  const currentModel = models.find(m => m.id === selectedModel);
  const unavailableRequestedModel = Boolean(requestedModel && requestedModel === selectedModel && !currentModel?.available);
  const hasFrameInputs = currentModel?.routingLimits ? currentModel.routingLimits.firstFrame || currentModel.routingLimits.lastFrame : supportsFrames(selectedModel);
  const [refTab,setRefTab] = useState('all');
  const mobileTab = (refTab==='frames' && !hasFrameInputs) || (refTab==='image' && !maxRefs)
    || (refTab==='text' && (referenceImages.length || referenceVideos.length || referenceAudios.length || firstFrame || lastFrame)) ? 'all' : refTab;

  const videoQuote = useVideoQuote(selectedModel, resolution, duration, Boolean(quoteUser && currentModel), referenceVideos);
  const sdMiniRequiredSeconds = snumomSdMiniSecondsForResolution(resolution);
  const resolutionSeconds = currentModel?.validationRules?.durationsByResolution?.[resolution];
  const DURATIONS = currentModel?.routingLimits ? (resolutionSeconds ?? currentModel.allowedSeconds ?? []).map(value => ({ value, label: value + ' 秒' })) : selectedModel === SNUMOM_SD_MINI_MODEL
    ? ALL_DURATIONS.filter(d => d.value === sdMiniRequiredSeconds)
    : currentModel?.allowedSeconds
    ? ALL_DURATIONS.filter(d => currentModel.allowedSeconds!.includes(d.value))
    : ALL_DURATIONS;

  const isOmniModel = selectedModel.startsWith('omni-flash') || selectedModel.startsWith('veo-omni-flash');
  const RESOLUTIONS = resolutionFamily?.resolutionModels
    ? Object.entries<VideoModel>(resolutionFamily.resolutionModels).map(([value, model]) => ({ value, label: value + (model.available ? '' : '（暂不可用）'), disabled: !model.available }))
    : currentModel?.rates
    ? Object.keys(currentModel.rates)
      .sort((a, b) => (a.endsWith('k') ? parseFloat(a) * 1000 : parseInt(a)) - (b.endsWith('k') ? parseFloat(b) * 1000 : parseInt(b)))
      .map(r => ({ value: r, label: r }))
    : isOmniModel
      ? [{ value: '720p', label: '720p' }, { value: '1080p', label: '1080p' }]
      : [{ value: '480p', label: '480p' }, { value: '720p', label: '720p' }];

  const ASPECT_RATIOS = currentModel?.strictReferences && currentModel.routingLimits
    ? currentModel.routingLimits.ratios.map(value => ALL_ASPECT_RATIOS.find(r => r.value === value)
      ?? { value, label: value === 'auto' ? '自动' : value, icon: Monitor })
    : currentModel?.routingLimits ? [...ALL_ASPECT_RATIOS, { value: 'auto', label: '自动', icon: Monitor }].filter(r => currentModel.routingLimits!.ratios.includes(r.value)) : getHmStudioAdditionalVideoModel(selectedModel)?.ratios
    ? ALL_ASPECT_RATIOS.filter(ratio => getHmStudioAdditionalVideoModel(selectedModel)!.ratios!.includes(ratio.value))
    : isLongxiaModel(selectedModel)
    ? ALL_ASPECT_RATIOS.filter(ratio => LONGXIA_RATIOS.includes(ratio.value))
    : isWxHaidiYueVideoModel(selectedModel)
    ? ALL_ASPECT_RATIOS.filter(ratio => ratio.value !== '3:2' && ratio.value !== '2:3')
    : isWan30Model(selectedModel)
    ? [
      { value: 'adaptive', label: '自适应', icon: Square },
      { value: '21:9', label: '21:9', icon: RectangleHorizontal },
      { value: '1:1', label: '1:1', icon: Square },
      { value: '16:9', label: '16:9', icon: RectangleHorizontal },
      { value: '9:16', label: '9:16', icon: Smartphone },
      { value: '4:3', label: '4:3', icon: RectangleHorizontal },
      { value: '3:4', label: '3:4', icon: Smartphone },
    ]
    : isOmniModel
    ? [
      { value: '16:9', label: '16:9', icon: RectangleHorizontal },
      { value: '9:16', label: '9:16', icon: Smartphone },
    ]
    : ALL_ASPECT_RATIOS;

  useEffect(() => {
    // Replication restores the model and assets together after the initial render.
    if (searchParams.get('replicate') || replicatedModelRef.current === selectedModel) return;
    const newModel = currentModel && durationModel.current !== currentModel.id;
    if (currentModel) durationModel.current = currentModel.id;
    if (newModel && currentModel.routingLimits?.defaultSeconds !== undefined) {
      setDuration(currentModel.routingLimits.defaultSeconds);
      if (currentModel.validationRules?.durationsByResolution && !resolutionSeconds?.includes(currentModel.routingLimits.defaultSeconds))
        setResolution(currentModel.routingLimits.resolutions[0]);
    } else if (selectedModel === SNUMOM_SD_MINI_MODEL && duration !== sdMiniRequiredSeconds) {
      setDuration(sdMiniRequiredSeconds);
    } else if (currentModel?.allowedSeconds && !currentModel.allowedSeconds.includes(duration)) {
      setDuration(currentModel.allowedSeconds[0]);
    }
    // 自动修正分辨率：如果当前分辨率不在该模型支持的选项中，回退到第一个可用选项
    const validResolutions = RESOLUTIONS.map(r => r.value);
    const nativeTt25Resolution = tt25Resolution(selectedModel);
    if (resolutionFamily && nativeTt25Resolution && nativeTt25Resolution !== resolution) {
      setResolution(nativeTt25Resolution);
    } else if (!validResolutions.includes(resolution)) {
      setResolution(currentModel?.strictReferences && currentModel.routingLimits?.resolutions[0] || validResolutions[validResolutions.length - 1] || '720p');
    }
    if (isOmniModel) {
      if (aspectRatio !== '16:9' && aspectRatio !== '9:16') {
        setAspectRatio('16:9');
      }
    }

    if (currentModel?.routingLimits) {
      if (!currentModel.routingLimits.ratios.includes(aspectRatio)) setAspectRatio(currentModel.routingLimits.ratios[0] || '16:9');
      return;
    }
    if (isLongxiaModel(selectedModel) && !LONGXIA_RATIOS.includes(aspectRatio)) setAspectRatio('16:9');
    if (isWan30Model(selectedModel)) {
      const wanRatios = ['1:1', '16:9', '9:16', '4:3', '3:4'];
      if (!wanRatios.includes(aspectRatio)) setAspectRatio('16:9');
    }

    if (isWxHaidiYueVideoModel(selectedModel)) {
      const haidiYueRatios = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
      if (!haidiYueRatios.includes(aspectRatio)) setAspectRatio('16:9');
    }

  }, [selectedModel, resolution, currentModel?.id]);

  const matchingRef = useRef(false);
  const matching = useDraftMatching();
  const addedReferences = useRef(false);
  const loadingReferences = useRef(0);
  const readingImages = useRef(false);
  const readImages = useReferenceFiles();
  const [importingImages, setImportingImages] = useState(false);
  const imageContext = { imageInputs, firstFrame, lastFrame, selectedModel, hasExplicitFrameMention, owner: quoteUser?.id };
  const latestImages = useRef(imageContext);
  latestImages.current = imageContext;
  const compressImages = async (files: File[]) => {
    if (readingImages.current || checkingSubmission.current) throw new Error('正在处理上一次操作，请稍候');
    readingImages.current = true;
    setImportingImages(true);
    try {
      return await readImages(files, selectedModel, ({ dataUrl }, file) => {
        const latest = latestImages.current;
        if (latest.owner !== imageContext.owner || latest.selectedModel !== selectedModel || latest.imageInputs !== imageInputs
          || latest.firstFrame !== firstFrame || latest.lastFrame !== lastFrame || latest.hasExplicitFrameMention !== hasExplicitFrameMention) {
          throw new Error('参考图片、首尾帧或模型已变化，请重新添加');
        }
        return { url: dataUrl, name: file.name };
      });
    } finally {
      readingImages.current = false;
      setImportingImages(false);
    }
  };
  const readFiles = (read: (files: FileList | null) => Promise<void>) => async (files: FileList | null) => {
    if (matchingRef.current) { setError('正在匹配素材，请稍后再添加'); return; }
    loadingReferences.current++;
    try { await read(files); }
    finally {
      loadingReferences.current--;
      // A mixed drop reads the three media types concurrently. Wait until all
      // arrays have settled before assigning numbers. Frames are independent.
      if (!loadingReferences.current && addedReferences.current) {
        addedReferences.current = false;
        matching.attached();
      }
    }
  };

  const uploadFrame = (which: 'first' | 'last') => readFiles(async files => {
    const file = files?.[0];
    if (!file) return;
    const first = which === 'first';
    const issue = referenceError(selectedModel, referenceImages.length, referenceVideos.length, referenceAudios.length,
      first || !!firstFrame, !first || !!lastFrame);
    if (issue) { setError(issue); return; }
    try {
      const [{ url: value }] = await compressImages([file]);
      if (first && !firstFrame && lastFrame) {
        const oldSlots = [...referenceImages.map((_, i) => i + 1), referenceImages.length + 2];
        setEditorPrompt(previous => remapDraftReferences(previous, 'image', oldSlots));
      }
      if (first) setFirstFrame(value); else setLastFrame(value);
      setError(null);
    } catch (error: any) { setError(error?.message || '首尾帧图片读取失败'); }
  });
  const removeFrame = (first: boolean) => {
    const index = referenceImages.length + 1 + Number(!first && Boolean(firstFrame));
    setEditorPrompt(previous => removeDraftReference(previous, 'image', index));
    if (first) setFirstFrame(null); else setLastFrame(null);
    setError(null);
  };

  const handleFileSelect = readFiles(async (files) => {
    if (hasExplicitFrameMention) { setError(frameShiftError); return; }
    if (frameCount && exclusiveFrames(selectedModel)) { setError(mixedFrameError); return; }
    if (!files) return;
    const remaining = maxRefs - frameCount - referenceImages.length;
    if (remaining <= 0) { setError(`当前模型最多支持 ${maxRefs} 张参考图`); return; }
    if (files.length > remaining) { setError(`当前还可添加 ${remaining} 张参考图，请重新选择`); return; }
    const valid = Array.from(files).filter(isSupportedImageFile);
    const issue = referenceError(selectedModel, referenceImages.length + valid.length);
    if (issue) { setError(issue); return; }
    if (valid.length === 0) return;
    try {
      const compressed = await compressImages(valid);
      setImageInputs(prev => [...prev, ...compressed.map(c => ({ value: c.url, title: c.name }))]);
      addedReferences.current = true;
      setError(null);

      // 保存到本地持久化资产库
      compressed.forEach(c => {
        const newAsset: Asset = {
          id: `img_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
          name: c.name, ownerId: quoteUser?.id,
          dataUrl: c.url,
          type: 'image',
          createdAt: Date.now()
        };
        saveAsset(newAsset).then(() => setLocalAssets(prev => [newAsset, ...prev])).catch(() => { });
      });
    } catch (error: any) {
      setError(error?.message || '图片读取失败');
    }
  });

  const handleVideoSelect = readFiles(async (files) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    if (!file.type.startsWith('video/')) {
      setError('请选择视频文件');
      return;
    }
    const maxVideoMB = getHayaVideoSpec(selectedModel) ? 20 : 100;
    if (file.size > maxVideoMB * 1024 * 1024) {
      setError('参考视频不能超过 ' + maxVideoMB + 'MB');
      return;
    }
    const issue = referenceError(selectedModel, referenceImages.length, referenceVideos.length + files.length);
    if (issue) { setError(issue); return; }
    const remaining = maxRefVideos - referenceVideos.length;
    if (files.length > remaining) { setError(`当前还可添加 ${remaining} 段参考视频，请重新选择`); return; }
    const filesToRead = Array.from(files).filter(f => f.type.startsWith('video/')).slice(0, remaining > 0 ? remaining : 0);
    if (filesToRead.length === 0 && remaining <= 0) {
      setError(`最多只能上传 ${maxRefVideos} 个参考视频`);
      return;
    }
    for (const f of filesToRead) {
      if (f.size > maxVideoMB * 1024 * 1024) { setError('参考视频不能超过 ' + maxVideoMB + 'MB'); continue; }
      if (selectedModel === 'seedance-2.5-pro') {
        const objectUrl = URL.createObjectURL(f);
        try {
          const videoDuration = await new Promise<number>((resolve, reject) => {
            const media = document.createElement('video');
            media.preload = 'metadata';
            media.onloadedmetadata = () => resolve(media.duration);
            media.onerror = () => reject(new Error('无法读取参考视频时长'));
            media.src = objectUrl;
          });
          if (!Number.isFinite(videoDuration) || videoDuration > duration + 0.05) {
            setError(`seedance-2.5-pro 的参考视频不能超过输出时长 ${duration} 秒`);
            continue;
          }
        } catch (error: any) {
          setError(error?.message || '无法读取参考视频时长');
          continue;
        } finally {
          URL.revokeObjectURL(objectUrl);
        }
      }
      try {
        const dataUrl = await readReferenceData(f);
        setVideoInputs(prev => prev.length < maxRefVideos ? [...prev, { value: dataUrl, title: f.name }] : prev);
        addedReferences.current = true;
        const newAsset: Asset = { id: `vid_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`, name: f.name, ownerId: quoteUser?.id, dataUrl, type: 'video', createdAt: Date.now() };
        saveAsset(newAsset).then(() => setLocalAssets(prev => [newAsset, ...prev])).catch(() => {});
      } catch (error) { setError((error as Error).message); }
    }
  });

  const handleAudioSelect = readFiles(async (files) => {
    if (!files || files.length === 0) return;
    const issue = referenceError(selectedModel, referenceImages.length, referenceVideos.length, referenceAudios.length + files.length);
    if (issue) { setError(issue); return; }
    const remaining = maxRefAudios - referenceAudios.length;
    if (files.length > remaining) { setError(`当前还可添加 ${remaining} 段参考音频，请重新选择`); return; }
    const selectedFiles = Array.from(files);
    if (isLongxiaModel(selectedModel) && selectedFiles.some(file => !['audio/mpeg', 'audio/mp3'].includes(file.type) || file.size > 15 * 1024 * 1024)) {
      setError('LongXia 参考音频仅支持 MP3，单段不超过 15 MiB');
      return;
    }
    const invalidWanAudio = selectedModel === 'wan3.0th'
      && selectedFiles.some(file => file.type !== 'audio/wav' && file.type !== 'audio/x-wav' && !file.name.toLowerCase().endsWith('.wav'));
    if (invalidWanAudio) {
      setError('WAN3.0 的参考音频仅支持 WAV 文件');
      return;
    }
    const audioFiles = selectedFiles.filter(f => f.type.startsWith('audio/') || f.name.toLowerCase().endsWith('.wav')).slice(0, remaining > 0 ? remaining : 0);
    if (audioFiles.length === 0 && remaining <= 0) {
      setError(`最多只能上传 ${maxRefAudios} 个参考音频`);
      return;
    }
    for (const file of audioFiles) {
      if (file.size > 20 * 1024 * 1024) {
        setError('参考音频不能超过 20MB');
        continue;
      }
      try {
        const dataUrl = await readReferenceData(file);
        setAudioInputs(prev => prev.length < maxRefAudios ? [...prev, { value: dataUrl, title: file.name }] : prev);
        addedReferences.current = true;
      } catch (error) { setError((error as Error).message); }
    }
  });

  const handleMediaDrop = useCallback((files: FileList | null) => {
    if (!files) return;
    const imageFiles = new DataTransfer();
    const videoFiles = new DataTransfer();
    const audioFiles = new DataTransfer();
    Array.from(files).forEach(f => {
      if (f.type.startsWith('image/')) imageFiles.items.add(f);
      else if (f.type.startsWith('video/')) videoFiles.items.add(f);
      else if (f.type.startsWith('audio/') || f.name.toLowerCase().endsWith('.wav')) audioFiles.items.add(f);
    });
    if (imageFiles.files.length > 0) handleFileSelect(imageFiles.files);
    if (videoFiles.files.length > 0) handleVideoSelect(videoFiles.files);
    if (audioFiles.files.length > 0) handleAudioSelect(audioFiles.files);
  }, [handleFileSelect, handleVideoSelect, handleAudioSelect]);

  // 全局拖拽 + Ctrl+V 粘贴上传媒体
  const { isDragging } = useImageDropPaste(handleMediaDrop);

  const handleApplyHistory = async (item: {
    id?: number | string;
    modelId?: string;
    prompt?: string;
    inputText?: string;
    title?: string;
    metadata?: string | {
      editorPrompt?: PromptDraft;
      prompt?: string;
      model?: string;
      resolution?: string;
      seconds?: number;
      aspect_ratio?: string;
      reference_images?: string[];
      reference_video?: string | null;
      reference_videos?: string[];
      audio_url?: string | null;
      audio_urls?: string[];
      image_names?: string[];
      video_names?: string[];
      audio_names?: string[];
      first_frame?: string | null;
      first_frame_url?: string | null;
      last_frame?: string | null;
      last_frame_url?: string | null;
      end_frame_url?: string | null;
      ratio?: string;
      listAssetsCompacted?: boolean;
    };
  }) => {
    let sourceItem = item;
    let sourceMetadata = typeof item.metadata === 'string'
      ? (() => { try { return JSON.parse(item.metadata || '{}'); } catch { return undefined; } })()
      : item.metadata;

    if (sourceMetadata?.listAssetsCompacted && typeof item.id === 'number') {
      try {
        const detail: any = await contentApi.getById(item.id);
        sourceMetadata = detail?.metadata
          ? (typeof detail.metadata === 'string' ? JSON.parse(detail.metadata) : detail.metadata)
          : undefined;
        sourceItem = { ...item, ...detail, metadata: sourceMetadata };
      } catch (detailError) {
        console.error('Failed to load full history item:', detailError);
        setError('历史素材加载失败，请稍后重试');
        return;
      }
    }

    const restoredAssets = getVideoReferenceAssets(sourceMetadata);
    if (sourceMetadata) {
      const meta = sourceMetadata;
      if (hasIncompleteVideoReferences(meta, restoredAssets)) {
        setError('历史记录中的参考素材不完整，请重新读取详情或补齐原素材');
        return;
      }
      if (meta.model || sourceItem.modelId) {
        durationModel.current = meta.model || sourceItem.modelId;
        setSelectedModel(durationModel.current!);
      }
      if (meta.resolution) setResolution(meta.resolution);
      if (meta.seconds) setDuration(meta.seconds);
      if (meta.aspect_ratio || meta.ratio) setAspectRatio(meta.aspect_ratio || meta.ratio || '16:9');

      const restoredImages = restoredAssets.images;
      const restoredVideos = restoredAssets.videos;
      const restoredAudios = restoredAssets.audios;
      setImageInputs(restoreReferenceInputs(restoredImages, meta.image_names));
      setVideoInputs(restoreReferenceInputs(restoredVideos, meta.video_names));
      setAudioInputs(restoreReferenceInputs(restoredAudios, meta.audio_names));
      const frames = getVideoReferenceFrames(meta);
      setFirstFrame(frames.first);
      setLastFrame(frames.last);

      const targetPrompt = meta.prompt || sourceItem.inputText || sourceItem.title || sourceItem.prompt || '';
      setEditorPrompt(restoredVideoDraft(meta.editorPrompt, targetPrompt, restoredAssets));
    } else {
      if (sourceItem.modelId) setSelectedModel(sourceItem.modelId);
      setPrompt(restorePrompt(sourceItem.inputText || sourceItem.title || sourceItem.prompt || ''));
      setImageInputs([]);
      setVideoInputs([]);
      setAudioInputs([]);
      setFirstFrame(null);
      setLastFrame(null);
    }

    setError(null);
    setShowAssetPicker(false);
    const assetCount = restoredAssets.images.length + restoredAssets.videos.length + restoredAssets.audios.length;
    setApplyFeedback({
      itemId: String(item.id ?? ''),
      message: assetCount > 0
        ? `已套用历史配置，并恢复 ${assetCount} 个参考素材`
        : '已套用历史配置，模型与提示词已恢复',
      nonce: Date.now(),
    });

    window.requestAnimationFrame(() => {
      composerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
      window.setTimeout(() => textareaRef.current?.focus({ preventScroll: true }), 180);
    });
  };

  const checkingSubmission = useRef(false);
  const [matchingAssets, setMatchingAssets] = useState(false);
  const currentAssets = React.useMemo(() => draftAssets({ image: imageInputs, video: videoInputs, audio: audioInputs }),
    [imageInputs, videoInputs, audioInputs]);
  // Dedicated first/last frames keep their own fields. They consume model capacity
  // but must never become ordinary image references as a side effect of matching.
  const total = currentModel?.routingLimits?.maxReferences;
  const limits = React.useMemo(() => ({
    image: Math.max(0, maxRefs - frameCount), video: maxRefVideos, audio: maxRefAudios,
    total: total == null ? undefined : Math.max(0, total - frameCount),
  }), [maxRefs, maxRefVideos, maxRefAudios, frameCount, total]);
  const draft = React.useMemo(() => ({
    editorPrompt, currentAssets, selectedModel, limits, firstFrame, lastFrame, userId: quoteUser?.id,
    aspectRatio, duration, resolution, complianceEnabled, complianceMode,
  }), [editorPrompt, currentAssets, selectedModel, limits, firstFrame, lastFrame, quoteUser?.id,
    aspectRatio, duration, resolution, complianceEnabled, complianceMode]);
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  const smartReference = <SmartReference {...matching.props} modelId={selectedModel} prompt={prompt} namedReferences={namedReferences} current={currentAssets} limits={limits} compact={phone} paused={showAssetPicker}
    disabled={replicationLoading || optimizingPrompt || !currentModel?.available || matchingAssets || importingImages}
    onApply={async result => {
      const { additions, isCurrent } = result;
      if (matchingRef.current || checkingSubmission.current || loadingReferences.current) throw new Error('正在处理上一次操作，请稍候');
      if (frameCount && exclusiveFrames(selectedModel) && additions.length) throw new Error(mixedFrameError);
      if (hasExplicitFrameMention && additions.some(asset => asset.kind === 'image')) throw new Error(frameShiftError);
      const error = selectionError(currentAssets, additions, limits);
      if (error) throw new Error(error);
      matchingRef.current = true;
      if (additions.length) setMatchingAssets(true);
      try {
        const inputs = await resolveDraftReferences(additions, selectedModel);
        if (!isCurrent() || latestDraft.current !== draft) throw new Error('提示词、素材或模型已变化，请重新匹配');
        const merged = mergeDraftMedia(result, { image: imageInputs, video: videoInputs, audio: audioInputs }, inputs, editorPrompt);
        if (currentModel?.promptMax && submissionPrompt(merged).length > currentModel.promptMax)
          throw new Error(`添加引用后超过模型的 ${currentModel.promptMax} 字符上限，请缩短提示词`);
        if (inputs.length) {
          setImageInputs(merged.image);
          setVideoInputs(merged.video);
          setAudioInputs(merged.audio);
          setRefTab('all');
        }
        setEditorPrompt({ prompt: merged.prompt, namedReferences: merged.namedReferences });
        setError(null);
        setShowAssetPicker(false);
      } finally {
        matchingRef.current = false;
        if (additions.length) setMatchingAssets(false);
      }
    }} />;
  const handleGenerate = useCallback(async () => {
    if (matching.pending) return;
    const finishMatch = matching.props.beforeSubmitRef.current;
    if (finishMatch && (!await finishMatch() || latestDraft.current !== draft)) return;
    if (replicationLoading || matchingRef.current) return;
    if (unavailableRequestedModel) return;
    if (!prompt.trim()) return;
    if (!guard()) return;
    if (loadingReferences.current) { setError('正在读取参考素材，请稍候'); return; }
    const issue = referenceError(selectedModel)
      || missingReferenceError(editorPrompt, referenceImages.length + frameCount, referenceVideos.length, referenceAudios.length);
    if (issue) { setError(issue); return; }
    if (lastFrame && !firstFrame && (selectedModel.startsWith('sora-v4-') || isWan30Model(selectedModel))) {
      setError('使用尾帧时必须同时提供首帧'); return;
    }
    if (!videoQuote.quote || videoQuote.loading) { setError(videoQuote.error || '正在预估费用，请稍候'); return; }
    if (isSiYueTianManagedVideoModel(selectedModel)) {
      const errors = siYueTianManagedVideoInputErrors(selectedModel, { images: referenceImages.length, videos: referenceVideos.length, audios: referenceAudios.length,
        outputs: 1, seconds: duration, resolution, ratio: aspectRatio, firstFrame: Boolean(firstFrame), lastFrame: Boolean(lastFrame) });
      if (errors.length) { setError(errors.join('；')); return; }
    }
    if (currentModel?.routingLimits) {
      const input = { images: referenceImages.length, videos: referenceVideos.length, audios: referenceAudios.length, outputs: 1,
        seconds: duration, resolution, ratio: aspectRatio, firstFrame: Boolean(firstFrame), lastFrame: Boolean(lastFrame) };
      const reasons = currentModel.strictReferences && currentModel.promptMax
        ? validateZhiyingVideoInput(selectedModel, submissionPrompt(editorPrompt).trim(), input,
          { ...currentModel.validationRules, limits: currentModel.routingLimits, promptMax: currentModel.promptMax })
        : routingMismatches(currentModel.routingLimits, input, 'video');
      if (reasons.length) { setError(reasons.join('；')); return; }
      if (currentModel.available === false) { setError('该规格暂时没有可用线路'); return; }
    }
    if (checkingSubmission.current) return;
    checkingSubmission.current = true;
    let unreadableImageIndexes: number[];
    let prepared: Awaited<ReturnType<typeof prepareVideoImages>>;
    try {
      prepared = await prepareVideoImages(selectedModel, referenceImages, firstFrame, lastFrame, [...referenceVideos, ...referenceAudios]);
      unreadableImageIndexes = await findUnreadableImageIndexes(prepared.images);
    } catch (error: any) { setError(error?.message || '参考图处理失败'); return; }
    finally { checkingSubmission.current = false; }
    if (latestDraft.current !== draft || loadingReferences.current) {
      setError('提示词、素材或模型已变化，请核对后重新提交'); return;
    }
    if (unreadableImageIndexes.length > 0) {
      setError(`参考图 ${unreadableImageIndexes.map(index => index + 1).join('、')} 已失效或格式损坏，请删除后重新上传`);
      return;
    }
    const hasLocallyProcessedImages = referenceImages.some(image => locallyProcessedImages.has(image));
    const allImagesLocallyProcessed = referenceImages.length > 0 && referenceImages.every(image => locallyProcessedImages.has(image));
    if (isWxHaidiYueVideoModel(selectedModel) && hasLocallyProcessedImages && !allImagesLocallyProcessed) {
      setError('WX-Seedance V2.5 使用本地人脸拆分时，需要将全部参考图处理后再提交，避免上游重复处理');
      return;
    }
    if (isOmniVideoEditModel(selectedModel) && referenceVideos.length === 0) {
      setError('视频编辑模型必须上传参考视频');
      return;
    }
    if (!currentModel?.routingLimits && !getZonghengVideoReferenceLimits(selectedModel) && !getHayaVideoSpec(selectedModel) && !isLongxiaModel(selectedModel) && !isOmniVideoEditModel(selectedModel) && !isWan30Model(selectedModel) && selectedModel !== SNUMOM_SD_MINI_MODEL && selectedModel !== WX_HAIDIYUE_MULTIMODAL_MODEL && selectedModel !== 'seedance-2.5-deal' && selectedModel !== 'seedance-2.5-pro' && (referenceAudios.length > 0 || referenceVideos.length > 0) && referenceImages.length === 0) {
      setError('参考视频或音频模式下必须上传至少一张参考图');
      return;
    }
    setError(null);

    const taskId = `task_${Date.now()}`;
    const newTask: VideoTask = {
      id: taskId,
      prompt,
      status: 'generating',
      progress: 0,
      statusMessage: '正在连接...',
      videoUrl: null,
      error: null,
      metadata: {
        editorPrompt,
        resolution,
        seconds: duration,
        aspect_ratio: aspectRatio,
        model: selectedModel,
        ...(currentModel?.strictReferences && { publicModelName: currentModel.name }),
        reference_images: referenceImages,
        reference_videos: referenceVideos,
        audio_urls: referenceAudios,
        image_names: imageInputs.map(item => item.title || ''),
        video_names: videoInputs.map(item => item.title || ''),
        audio_names: referenceAudioNames,
        first_frame: firstFrame || undefined,
        last_frame: lastFrame || undefined,
      },
      createdAt: new Date().toISOString(),
    };
    setTasks(prev => [newTask, ...prev]);

    const updateTask = (patch: Partial<VideoTask>) => {
      setTasks(prev => prev.map(t => t.id === taskId && t.status === 'generating' ? { ...t, ...patch } : t));
    };

    const ctrl = generateVideo(
      {
        prompt: submissionPrompt(editorPrompt).trim(),
        editorPrompt,
        expectedCost: videoQuote.quote.cost,
        model: selectedModel,
        aspect_ratio: aspectRatio,
        video_length: duration,
        resolution,
        reference_images: prepared.images.length > 0 ? prepared.images : undefined,
        reference_videos: referenceVideos.length > 0 ? referenceVideos : undefined,
        audio_urls: referenceAudios.length > 0 ? referenceAudios : undefined,
        first_frame: prepared.first || undefined,
        last_frame: prepared.last || undefined,
        face_processing: isHmStudioVideoModel(selectedModel) ? false : undefined,
        local_face_processed: isHmStudioVideoModel(selectedModel) ? false : allImagesLocallyProcessed,
        compliance_enabled: ['sd2-c7', 'seedance-2.0-720p', 'seedance-2.0-fast-720p'].includes(selectedModel) ? complianceEnabled : undefined,
        compliance_mode: (['sd2-c7', 'seedance-2.0-720p', 'seedance-2.0-fast-720p'].includes(selectedModel) && complianceEnabled) ? complianceMode : undefined,
      },
      (event: VideoSSEEvent) => {
        // 如果已经被主动取消，忽略后续所有事件以防竞态将 ID 改为 db_ 后台轮询
        if (!abortRef.current.has(taskId)) return;

        if (typeof event.canCancel === 'boolean') updateTask({ canCancel: event.canCancel });

        switch (event.type) {
          case 'content_id':
            updateTask({ dbId: event.contentId });
            break;
          case 'status': updateTask({ statusMessage: event.message || '' }); break;
          case 'queue':
            updateTask({
              statusMessage: event.message || `HM Studio 排队中：前方 ${Math.max(0, (event.position || 1) - 1)} 项，当前运行 ${event.running || 0}/${event.concurrencyLimit || 10}`,
            });
            break;
          case 'progress': updateTask({ progress: event.progress || 0, statusMessage: event.message || (event.progressKnown === false ? '正在处理任务' : `视频生成中 ${event.progress}%`) }); break;
          case 'complete':
            updateTask({ status: 'complete', progress: 100, videoUrl: event.videoUrl || null, statusMessage: '' });
            if (event.videoUrl) {
              void prefetchVideoToCache(event.videoUrl, getVideoPlayUrl(event.videoUrl), useAuthStore.getState().user?.id);
            }
            abortRef.current.delete(taskId);
            useAuthStore.getState().fetchProfile().catch(() => { });
            break;
          case 'error':
            if((event as VideoSSEEvent & {undone?:boolean}).undone && draftEmpty.current){
              setSelectedModel(selectedModel);setEditorPrompt(editorPrompt);setResolution(resolution);
              setAspectRatio(aspectRatio);setDuration(duration);
              setImageInputs(imageInputs);setVideoInputs(videoInputs);
              setAudioInputs(audioInputs);
              setFirstFrame(firstFrame);setLastFrame(lastFrame);setLocallyProcessedImages(locallyProcessedImages);
              setComplianceEnabled(complianceEnabled);setComplianceMode(complianceMode);
            }
            videoQuote.refresh();
            updateTask({ status: 'error', error: event.message || '生成失败', statusMessage: '' });
            abortRef.current.delete(taskId);
            useAuthStore.getState().fetchProfile().catch(() => { });
            break;
          case 'close':
            // SSE 连接中断，且任务没有完成/失败，有数据库 ID 的情况下，直接升级为 db_ 开头的后台轮询任务
            setTasks(prev => prev.map(t => {
              if (t.id === taskId && t.status === 'generating' && t.dbId) {
                return {
                  ...t,
                  id: `db_${t.dbId}`,
                  statusMessage: '已提交后台生成中，请勿重复操作，可稍后刷新查看'
                };
              }
              return t;
            }));
            abortRef.current.delete(taskId);
            break;
        }
      },
    );
    abortRef.current.set(taskId, ctrl);
    setPrompt('');
    setImageInputs([]);
    setLocallyProcessedImages(new Set());
    setVideoInputs([]);
    setAudioInputs([]);
    setFirstFrame(null);
    setLastFrame(null);
  }, [draft, matching.pending, replicationLoading, unavailableRequestedModel, prompt, editorPrompt, selectedModel, aspectRatio, duration, resolution, referenceImages, referenceVideos, referenceAudios, imageInputs, videoInputs, audioInputs, firstFrame, lastFrame, locallyProcessedImages, complianceEnabled, complianceMode, currentModel, videoQuote.quote, videoQuote.loading, videoQuote.error, videoQuote.refresh]);

  const handleRemove = (taskId: string) => {
    if (taskId.startsWith('db_')) {
      const dbId = parseInt(taskId.replace('db_', ''), 10);
      if (!isNaN(dbId)) {
        contentApi.delete(dbId).catch(err => {
          console.error('Failed to delete content from db:', err);
        });
      }
    } else {
      const task = tasks.find(t => t.id === taskId);
      if (task?.dbId) {
        contentApi.delete(task.dbId).catch(err => {
          console.error('Failed to delete content from db:', err);
        });
      }
    }
    setTasks(prev => prev.filter(t => t.id !== taskId));
  };

  const handleCancel = async (taskId: string) => {
    const task = tasks.find(t => t.id === taskId);
    const dbId = task && videoTaskDatabaseId(task);
    if (!task?.canCancel || !dbId || cancellingIds.has(dbId)) return;
    setCancellingIds(prev => new Set(prev).add(dbId));
    try {
      await contentApi.cancelVideo(dbId);
      abortRef.current.get(taskId)?.abort();
      abortRef.current.delete(taskId);
      setTasks(prev => prev.filter(t => videoTaskDatabaseId(t) !== dbId));
      useAuthStore.getState().fetchProfile().catch(() => { });
    } catch (err: any) {
      setError(err.message || '取消失败，请刷新任务状态');
      setTasks(prev => prev.map(t => videoTaskDatabaseId(t) === dbId ? { ...t, canCancel: false } : t));
    } finally {
      setCancellingIds(prev => { const next = new Set(prev); next.delete(dbId); return next; });
    }
  };

  const handleSubmitFeedback = async () => {
    if (!feedbackTask?.error || feedbackSubmitting) return;
    setFeedbackSubmitting(true);
    try {
      const contentId = feedbackTask.dbId
        || (feedbackTask.id.startsWith('db_') ? parseInt(feedbackTask.id.slice(3), 10) : null);
      await feedbackApi.create({
        contentId: contentId && !isNaN(contentId) ? contentId : null,
        modelId: feedbackTask.metadata.model,
        errorMessage: feedbackTask.error,
        description: feedbackDescription,
      });
      setFeedbackSubmitted(prev => new Set(prev).add(feedbackTask.id));
      setFeedbackTask(null);
      setFeedbackDescription('');
    } catch (err: any) {
      setError(err.message || '反馈提交失败，请稍后重试');
    } finally {
      setFeedbackSubmitting(false);
    }
  };

  return (
    <div className="ph-video flex flex-col lg:flex-row min-h-full lg:h-full">
      {/* 左栏 */}
      <ModelPanel id={phone?'phone-video-models':undefined} aria-label={phone?'选择视频模型':undefined} className="w-full lg:w-[320px] shrink-0 h-fit lg:h-full lg:overflow-y-auto border-r border-white/5 bg-black [&::-webkit-scrollbar]:hidden" style={{ scrollbarWidth: 'none' }}>
        <div className="p-6 flex flex-col min-h-full">
          {phone && <div className="ph-model-search"><input type="search" aria-label="搜索视频模型" placeholder="搜索模型名称或 ID" value={modelFilter} onChange={e=>setModelFilter(e.target.value)} />
            <button onClick={e=>e.currentTarget.closest('dialog')?.close()} aria-label="关闭模型选择"><X size={20}/></button></div>}
          <h2 className="text-xl font-semibold text-white mb-6 flex items-center gap-3">
            <Video className="w-6 h-6 text-indigo-400" /> 视频生成
          </h2>
          <div className="mb-6">
            <label className="block text-xs font-semibold text-zinc-400 mb-3 uppercase tracking-wider">生成模型</label>
            <div className="space-y-4">
              {models.length === 0 && (
                <div className="space-y-2 rounded-xl border border-white/[0.06] bg-white/[0.015] p-3" role="status" aria-live="polite">
                  <div className="h-4 w-28 animate-pulse rounded bg-white/[0.07]" />
                  <div className="h-16 animate-pulse rounded-lg bg-white/[0.04]" />
                  <p className="text-[10px] text-zinc-600">正在加载可用模型…</p>
                </div>
              )}
              {GROUP_ORDER.map(groupName => {
                const groupModels = phone && modelFilter.trim() ? groupedModels[groupName]?.filter(m=>
                  [m.name,m.id,groupName].some(value=>value.toLowerCase().includes(modelFilter.trim().toLowerCase()))) : groupedModels[groupName];
                if (!groupModels || groupModels.length === 0) return null;
                const isExpanded = (phone && Boolean(modelFilter.trim())) || expandedModelGroups.has(groupName);
                const panelId = `video-model-series-${GROUP_ORDER.indexOf(groupName)}`;
                const selectedInGroup = groupModels.find(model => model.id === selectedModel || Object.values<VideoModel>(model.resolutionModels || {}).some(variant => variant.id === selectedModel));
                return (
                  <div key={groupName} className="overflow-hidden rounded-xl border border-white/[0.06] bg-white/[0.015]">
                    <button
                      type="button"
                      onClick={() => toggleModelGroup(groupName)}
                      aria-expanded={isExpanded}
                      aria-controls={panelId}
                      className={`flex w-full items-center gap-2 px-3 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-400 ${
                        isExpanded ? 'bg-white/[0.045]' : 'hover:bg-white/[0.03]'
                      }`}
                    >
                      <span className="h-4 w-1 shrink-0 rounded-full bg-gradient-to-b from-indigo-400 to-purple-500" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-300">{groupName}</span>
                          <span className="rounded-full bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-medium text-zinc-500">
                            {groupModels.length}
                          </span>
                        </span>
                        {!isExpanded && selectedInGroup && (
                          <span className="mt-0.5 block truncate text-[10px] text-indigo-400/80">当前：{selectedInGroup.name}</span>
                        )}
                      </span>
                      <ChevronDown
                        aria-hidden="true"
                        className={`h-4 w-4 shrink-0 text-zinc-500 transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}`}
                      />
                    </button>
                    <div id={panelId} hidden={!isExpanded} className="space-y-2 border-t border-white/[0.05] p-2">
                      {groupModels.map((m) => {
                        const isComic = isComicDramaModel(m.id);
                        const isSelected = selectedModel === m.id || Object.values<VideoModel>(m.resolutionModels || {}).some(variant => variant.id === selectedModel);
                        return (
                          <button key={m.displayKey || m.id} type="button" aria-pressed={isSelected} onClick={() => {
                            const variant = m.resolutionModels?.[resolution]?.available ? m.resolutionModels[resolution]
                              : Object.values<VideoModel>(m.resolutionModels || {}).find(model => model.available);
                            const next = variant || m;
                            if (!selectModel(next.id)) return;
                            if(phone) (document.getElementById('phone-video-models') as HTMLDialogElement)?.close();
                            if (variant) setResolution(tt25Resolution(variant.id)!);
                          }}
                            className={`earth-model-card w-full text-left px-4 py-3 rounded-xl border transition-all relative overflow-hidden ${isSelected
                              ? isComic
                                ? 'border-purple-400 bg-gradient-to-r from-purple-500/20 via-indigo-500/15 to-purple-500/10 shadow-[0_0_16px_rgba(168,85,247,0.3)] ring-1 ring-purple-400/50'
                                : 'border-indigo-500/50 bg-indigo-500/10 shadow-[0_0_12px_rgba(99,102,241,0.15)]'
                              : isComic
                                ? 'border-purple-500/50 bg-gradient-to-r from-purple-500/[0.08] via-indigo-500/[0.04] to-transparent hover:border-purple-400 shadow-[0_0_12px_rgba(168,85,247,0.18)] ring-1 ring-purple-500/20'
                                : 'border-white/5 bg-white/[0.02] hover:border-white/10'
                              }`}>
                            {isComic && (
                              <div className="absolute left-0 top-0 bottom-0 w-1 bg-gradient-to-b from-purple-400 via-indigo-400 to-purple-500" />
                            )}
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-sm font-medium text-white">{m.name}</p>
                              <div className="flex items-center gap-2 flex-wrap justify-end">
                                {m.rates && (
                                  <span className="text-[10px] bg-indigo-500/10 text-indigo-400 px-1.5 py-0.5 rounded border border-indigo-500/20 font-medium">
                                    ¥{(m.rates[(m.resolutionModels ? tt25Resolution(m.id)! : resolution) as keyof typeof m.rates] ?? Object.values(m.rates)[0])?.toFixed(2)}{getBillingUnit(m.billingType, 'video')}
                                  </span>
                                )}
                                <VideoModelStatusIndicator status={m.modelStatus} />
                                {isSelected && <div className="w-5 h-5 rounded-full bg-indigo-500 flex items-center justify-center shrink-0"><Check className="w-3 h-3 text-white" /></div>}
                              </div>
                            </div>
                            <p className="text-xs text-zinc-500 mt-1">{m.description}</p>
                            {m.rates && (
                              <div className="mt-2 flex items-center gap-2 text-[10px] text-zinc-600 border-t border-white/5 pt-1.5 flex-wrap">
                                {Object.entries(m.rates).map(([resKey, resRate], rIdx, arr) => (
                                  <React.Fragment key={resKey}>
                                    <span>
                                      {resKey}{m.resolutionModels?.[resKey]?.available === false ? '（暂不可用）' : ''}: <span className="text-zinc-400">¥{(Number(resRate) || 0).toFixed(2)}{getBillingUnit(m.billingType, 'video')}</span>
                                    </span>
                                    {rIdx < arr.length - 1 && <span className="text-zinc-800">•</span>}
                                  </React.Fragment>
                                ))}
                              </div>
                            )}
                            {m.requireRef && <p className="text-[10px] text-amber-400/80 mt-1.5 flex items-center gap-1">⚠️ 必须提供参考图</p>}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
              {phone && modelFilter.trim() && !models.some(m=>[m.name,m.id,getModelGroup(m.id)].some(v=>v.toLowerCase().includes(modelFilter.trim().toLowerCase()))) && <p>没有匹配的模型</p>}
              {!phone && models.length > 0 && (
                <div className="p-4 rounded-xl border border-dashed border-white/5 opacity-40 mt-4">
                  <p className="text-sm text-zinc-600 mb-1">更多模型</p><p className="text-xs text-zinc-700">即将支持...</p>
                </div>
              )}
            </div>
          </div>
          {/* 工作室入口 */}
          <button onClick={() => navigate('/app/video/studio')}
            className="w-full mt-auto flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-gradient-to-r from-indigo-600/20 to-purple-600/20 border border-indigo-500/20 hover:border-indigo-500/40 text-indigo-300 text-sm transition-all hover:from-indigo-600/30 hover:to-purple-600/30">
            <Film className="w-4 h-4" /> 分镜工作室
          </button>
        </div>
      </ModelPanel>

      {/* 右栏 */}
      <div className="ph-video-body flex-1 flex flex-col min-w-0 relative h-full">
        <div className="ph-video-results flex-1 overflow-y-auto p-6 [&::-webkit-scrollbar]:hidden"
          style={{ scrollbarWidth: 'none', paddingBottom: `${Math.max(256, composerHeight + 24)}px` }}>
          {tasks.length === 0 && history.length === 0 && historyTotal === 0 ? (
            <div className="ph-video-empty h-full flex items-center justify-center">
              <div className="text-center">
                <div className="w-20 h-20 mx-auto mb-4 rounded-2xl bg-gradient-to-br from-indigo-500/10 to-purple-500/10 border border-white/5 flex items-center justify-center">
                  <Sparkles className="w-8 h-8 text-indigo-400/60" />
                </div>
                <p className="text-sm text-zinc-500 mb-1">输入描述，生成AI视频</p>
                <p className="text-[11px] text-zinc-700">支持多种模型 · 多种比例 · 多种分辨率</p>
              </div>
            </div>
          ) : (
            <div className="w-full space-y-6">
              {/* 当前会话任务 */}
              {tasks.length > 0 && (
                <div>
                  <div className="mb-4 flex items-center justify-between">
                    <p className="text-xs text-[#8a6048] font-semibold tracking-wider uppercase">当前任务</p>
                    <span className="rounded-full border border-[#d8c0a3] bg-[#f5eadb] px-2.5 py-1 text-[10px] font-semibold text-[#8a6048]">{tasks.length}</span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-5 auto-rows-fr">
                    {tasks.map((task) => (
                      <article key={task.id} className={`group relative h-full min-h-[330px] rounded-2xl overflow-hidden border flex flex-col transition-all duration-200 shadow-[0_10px_30px_rgba(89,55,35,0.07)] ${task.status === 'generating' ? 'border-[#c98a61] bg-[#fbf3e7]' : task.status === 'error' ? 'border-red-300 bg-red-50/60' : 'border-[#d8c0a3] bg-[#fbf5eb] hover:-translate-y-0.5 hover:border-[#b66a45] hover:shadow-[0_16px_36px_rgba(89,55,35,0.12)]'}`}>
                        {/* 视频区域 */}
                        <div className="relative w-full aspect-video bg-[#211a16] flex items-center justify-center overflow-hidden border-b border-[#d8c0a3]">
                          {videoTaskPhase(task.status,{...task.metadata,progressText:task.statusMessage}) === 'awaiting_delivery' ? (
                            <div className="flex flex-col items-center gap-2 p-4" role="status">
                              <Check className="w-8 h-8 text-amber-300" />
                              <p className="text-sm text-amber-300">已生成，等待交付</p>
                              <p className="text-xs text-amber-200/80 text-center">视频已生成，正在等待结果交付</p>
                            </div>
                          ) : task.status === 'generating' ? (
                            <WoodenFishLoader progress={task.progress} statusMessage={task.statusMessage ? generationProblemSummary(task.statusMessage) : task.statusMessage} />
                          ) : task.status === 'complete' && task.videoUrl ? (
                            <>
                              <VideoPoster src={task.videoUrl || ''} className={`w-full h-full ${isVertical(task.metadata.aspect_ratio) ? 'object-contain bg-[#211a16]' : 'object-cover'}`} />
                              <div className="absolute inset-0 bg-black/20 flex items-center justify-center group-hover:bg-black/5 transition-colors cursor-pointer" onClick={() => setPlayingVideo({ url: task.videoUrl!, prompt: task.prompt })}>
                                <span className="w-11 h-11 rounded-full border border-white/70 bg-black/20 backdrop-blur-sm flex items-center justify-center group-hover:scale-105 transition-transform"><Play className="w-5 h-5 text-white fill-white/10 translate-x-0.5" /></span>
                              </div>
                            </>
                          ) : task.status === 'review' ? (
                            <div className="flex flex-col items-center gap-2 p-4" role="status">
                              <AlertCircle className="w-8 h-8 text-amber-400/70" />
                              <p className="text-sm text-amber-300">{videoReviewLabel(task.metadata)}</p>
                              <p className="text-xs text-amber-200/80 text-center">{generationProblemSummary(task.statusMessage)}</p>
                              {task.videoUrl && <button type="button" className="text-xs underline text-amber-200 focus-visible:outline focus-visible:outline-2" onClick={() => setPlayingVideo({ url: task.videoUrl!, prompt: task.prompt })}>查看已生成视频</button>}
                            </div>
                          ) : task.status === 'error' ? (
                            <div className="flex flex-col items-center gap-2 p-4">
                              <AlertCircle className="w-8 h-8 text-red-400/60" />
                              <p className="text-xs text-red-400/80 text-center line-clamp-2">{generationProblemSummary(task.error)}</p>
                            </div>
                          ) : null}
                        </div>
                        {/* 信息区 */}
                        <div className="p-4 flex-1 min-h-[140px] flex flex-col justify-between gap-3 bg-[#fbf5eb]">
                          <div>
                            <p className="min-h-10 text-[13px] text-[#4a3529] line-clamp-2 leading-relaxed">{task.prompt}</p>

                            <VideoReferenceStrip metadata={task.metadata} />
                          </div>

                          <div className="flex items-center justify-between pt-3 border-t border-[#e4d2bd]">
                            <span className="text-[10px] font-medium text-[#9a7259]">{task.metadata.resolution} · {task.metadata.seconds}秒 · {task.metadata.aspect_ratio}</span>
                            {task.status === 'generating' ? (
                              task.canCancel && videoTaskDatabaseId(task) ? <button disabled={cancellingIds.has(videoTaskDatabaseId(task)!)} onClick={() => handleCancel(task.id)} className="text-[10px] text-red-400/70 hover:text-red-400 transition-colors flex items-center gap-1 disabled:opacity-50">
                                <Square className="w-2.5 h-2.5" /> {cancellingIds.has(videoTaskDatabaseId(task)!) ? '取消中...' : '取消'}
                              </button> : null
                            ) : task.status === 'complete' && task.videoUrl ? (
                              <div className="flex items-center gap-2">
                                <button type="button" onClick={() => handleApplyHistory(task)}
                                  aria-label="套用当前任务配置"
                                  className={`text-[10px] transition-colors flex items-center gap-0.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${applyFeedback?.itemId === String(task.id) ? 'text-emerald-600' : 'text-zinc-500 hover:text-indigo-400'}`} title="套用历史配置（包含提示词与参考图片）">
                                  {applyFeedback?.itemId === String(task.id) ? <><Check className="w-3 h-3" />已套用</> : <><RotateCcw className="w-3 h-3" />套用</>}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void downloadVideoWithCache(task.videoUrl!, getVideoPlayUrl(task.videoUrl), `video_${task.id}.mp4`, quoteUser?.id)}
                                  title="下载视频（已缓存则秒下）"
                                  className="text-[10px] text-zinc-500 hover:text-indigo-400 transition-colors cursor-pointer"
                                >
                                  <Download className="w-3 h-3" />
                                </button>
                                <button onClick={() => { const d = JSON.stringify([{ id: task.id, prompt: task.prompt, videoUrl: task.videoUrl, duration: task.metadata.seconds, model: task.metadata.model, aspectRatio: task.metadata.aspect_ratio, resolution: task.metadata.resolution }]); sessionStorage.setItem('studio_init', d); navigate('/app/video/studio'); }}
                                  className="text-[10px] text-zinc-500 hover:text-indigo-400 transition-colors"><Film className="w-3 h-3" /></button>
                              </div>
                            ) : task.status === 'error' ? (
                              <div className="flex items-center gap-2">
                                <button type="button" onClick={() => handleApplyHistory(task)}
                                  aria-label="套用失败任务配置"
                                  className={`text-[10px] transition-colors flex items-center gap-0.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${applyFeedback?.itemId === String(task.id) ? 'text-emerald-600' : 'text-zinc-500 hover:text-indigo-400'}`} title="套用历史配置（包含提示词与参考图片）">
                                  {applyFeedback?.itemId === String(task.id) ? <><Check className="w-3 h-3" />已套用</> : <><RotateCcw className="w-3 h-3" />套用</>}
                                </button>
                                <button
                                  onClick={() => { setFeedbackTask(task); setFeedbackDescription(''); }}
                                  disabled={feedbackSubmitted.has(task.id)}
                                  className="text-[10px] text-[#a45736] hover:text-[#7c3f29] disabled:text-emerald-600 disabled:cursor-default transition-colors flex items-center gap-1"
                                  title="向管理员反馈模型故障"
                                >
                                  {feedbackSubmitted.has(task.id) ? <Check className="w-3 h-3" /> : <MessageSquareWarning className="w-3 h-3" />}
                                  {feedbackSubmitted.has(task.id) ? '已反馈' : '反馈'}
                                </button>
                                <button onClick={() => handleRemove(task.id)} className="text-[10px] text-zinc-500 hover:text-red-400 transition-colors" title="移除">
                                  <X className="w-3 h-3" />
                                </button>
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </article>
                    ))}
                  </div>
                </div>
              )}

              {/* 历史记录 */}
              {(history.length > 0 || historyPage * VIDEO_HISTORY_PAGE_SIZE < historyTotal) && (
                <div>
                  <div className="mb-4 flex items-center justify-between">
                    <p className="text-xs text-[#8a6048] font-semibold tracking-wider uppercase">历史生成</p>
                    <span className="rounded-full border border-[#d8c0a3] bg-[#f5eadb] px-2.5 py-1 text-[10px] font-semibold text-[#8a6048]">{history.length}</span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-5 auto-rows-fr">
                    {history.map((h) => {
                      const isFailed = isFailedVideoHistoryRecord(h);
                      const failure = isFailed ? getContentFailureInfo(h.metadata, h.resultText) : null;
                      return (
                      <article
                        key={h.id}
                        onClick={() => { if (!isFailed && h.resultUrl) setPlayingVideo({ url: h.resultUrl, prompt: historyPrompt(h) }); }}
                        className={`group relative h-full min-h-[330px] rounded-2xl overflow-hidden border bg-[#fbf5eb] transition-all duration-200 flex flex-col shadow-[0_10px_30px_rgba(89,55,35,0.07)] ${isFailed
                          ? 'border-red-300/80'
                          : 'border-[#d8c0a3] cursor-pointer hover:-translate-y-0.5 hover:border-[#b66a45] hover:shadow-[0_16px_36px_rgba(89,55,35,0.12)]'}`}
                      >
                        <div className="relative w-full aspect-video bg-[#211a16] flex items-center justify-center overflow-hidden border-b border-[#d8c0a3]">
                          {isFailed ? (
                            <div className="flex max-w-[85%] flex-col items-center gap-2 text-center">
                              <AlertCircle className="h-9 w-9 text-red-300/80" />
                              <span className="text-sm font-semibold text-red-200">{failure?.message?.startsWith('已撤销')?'已撤销':'生成失败'}</span>
                              <p className="line-clamp-2 text-[11px] leading-relaxed text-red-200/70">{generationProblemSummary(failure?.message || '未记录失败原因')}</p>
                            </div>
                          ) : (
                            <>
                              <VideoPoster src={h.resultUrl || ''} className={`w-full h-full ${isVertical(h.metadata?.aspect_ratio) ? 'object-contain bg-[#211a16]' : 'object-cover'}`} />
                              <div className="absolute inset-0 bg-black/20 flex items-center justify-center group-hover:bg-black/5 transition-colors">
                                <span className="w-11 h-11 rounded-full border border-white/70 bg-black/20 backdrop-blur-sm flex items-center justify-center group-hover:scale-105 transition-transform"><Play className="w-5 h-5 text-white fill-white/10 translate-x-0.5" /></span>
                              </div>
                            </>
                          )}
                        </div>
                        <div className="p-4 flex-1 min-h-[140px] flex flex-col justify-between gap-3 bg-[#fbf5eb]">
                          <div>
                            <p className="min-h-10 text-[13px] text-[#4a3529] line-clamp-2 leading-relaxed">{historyPrompt(h) || '无描述'}</p>

                            <VideoReferenceStrip metadata={h.metadata} />
                          </div>

                          <div className="flex items-center justify-between pt-3 border-t border-[#e4d2bd] text-[10px] text-[#9a7259]">
                            <span className="font-medium">{h.metadata?.resolution || '720p'} · {h.metadata?.seconds || 6}秒 · {h.metadata?.aspect_ratio || '16:9'}</span>
                            <div className="flex items-center gap-2">
                              <span title="北京时间">{formatBeijingTime(h.createdAt, { year: 'numeric', month: '2-digit', day: '2-digit' })}</span>
                              <button type="button" onClick={(e) => { e.stopPropagation(); void handleApplyHistory(h); }}
                                aria-label="套用这条历史生成配置"
                                className={`transition-colors flex items-center gap-0.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${applyFeedback?.itemId === String(h.id) ? 'text-emerald-600' : 'text-zinc-500 hover:text-indigo-400'}`} title="套用历史配置（包含提示词与参考图片）">
                                {applyFeedback?.itemId === String(h.id) ? <><Check className="w-3 h-3" />已套用</> : <><RotateCcw className="w-3 h-3" />套用</>}
                              </button>
                              <button onClick={async (e) => {
                                e.stopPropagation();
                                if (window.confirm('确定要删除这条视频生成记录吗？')) {
                                  try {
                                    await contentApi.delete(h.id);
                                    setHistory(prev => prev.filter(item => item.id !== h.id));
                                  } catch (err) {
                                    console.error('Failed to delete history record:', err);
                                    alert('删除失败');
                                  }
                                }
                              }}
                                className="text-zinc-500 hover:text-red-400 transition-colors flex items-center gap-0.5" title="删除记录">
                                <Trash2 className="w-3 h-3" />删除
                              </button>
                              {!isFailed && h.resultUrl && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void downloadVideoWithCache(h.resultUrl!, getVideoPlayUrl(h.resultUrl), `video_${h.id}.mp4`, quoteUser?.id);
                                  }}
                                  title="下载视频（已缓存则秒下）"
                                  className="text-zinc-500 hover:text-indigo-400 transition-colors cursor-pointer"
                                >
                                  <Download className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      </article>
                    );})}
                  </div>
                  {historyPage * VIDEO_HISTORY_PAGE_SIZE < historyTotal && (
                    <div className="mt-5 flex justify-center">
                      <button type="button" disabled={historyLoading} onClick={loadMoreHistory} className="rounded-xl border border-[#d8c0a3] bg-[#fbf5eb] px-5 py-2 text-xs font-medium text-[#8a6048] transition-colors hover:border-[#b66a45] disabled:cursor-wait disabled:opacity-50">
                        {historyLoading ? '加载中…' : '加载更多'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 视频播放弹窗 */}
        {playingVideo && (
          <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-8" onClick={() => setPlayingVideo(null)}>
            <div className="relative w-full max-w-4xl" onClick={(e) => e.stopPropagation()}>
              <CachedVideo
                cacheUrl={playingVideo.url}
                src={getVideoPlayUrl(playingVideo.url)}
                showCacheBadge
                controls
                autoPlay
                preload="auto"
                onLoadedMetadata={(e) => {
                  if (e.currentTarget.paused && e.currentTarget.currentTime === 0) showVideoPreviewFrame(e.currentTarget);
                }}
                className="w-full max-h-[75vh] rounded-2xl shadow-2xl bg-black"
              />
              <div className="flex items-center justify-between mt-4">
                <p className="text-sm text-zinc-300 line-clamp-1 flex-1 mr-4">{playingVideo.prompt}</p>
                <div className="flex items-center gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={() => void downloadVideoWithCache(playingVideo.url, getVideoPlayUrl(playingVideo.url), 'video_download.mp4', quoteUser?.id)}
                    className="flex items-center gap-2 px-4 py-2 bg-white/5 hover:bg-white/10 rounded-xl text-xs text-zinc-300 transition-colors cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" /> 下载
                  </button>
                  <button onClick={() => setPlayingVideo(null)} className="flex items-center gap-2 px-4 py-2 bg-white/5 hover:bg-white/10 rounded-xl text-xs text-zinc-300 transition-colors">
                    <X className="w-3.5 h-3.5" /> 关闭
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 输入区（悬浮于底部，背景透明，支持穿透点击） */}
        <div className="ph-video-input absolute bottom-0 left-0 right-0 z-10 bg-transparent pointer-events-none">
          {(applyFeedback || error) && (
            <div className="absolute bottom-full left-6 right-6 mb-3 z-20 space-y-2 pointer-events-none">
              {applyFeedback && (
                <div key={applyFeedback.nonce} role="status" aria-live="polite" aria-atomic="true"
                  className="mx-auto flex w-fit max-w-full items-center gap-2 rounded-xl border border-emerald-400/30 bg-emerald-950/90 px-4 py-2.5 text-sm text-emerald-100 shadow-2xl backdrop-blur-md pointer-events-auto motion-reduce:transition-none">
                  <Check className="h-4 w-4 shrink-0 text-emerald-300" />
                  <span>{applyFeedback.message}</span>
                </div>
              )}
              {error && (
                <div role="alert" className="px-4 py-2.5 bg-red-500/10 border border-red-500/20 rounded-xl text-sm text-red-400 flex items-center gap-2 backdrop-blur-md shadow-2xl pointer-events-auto">
                  <AlertCircle className="w-4 h-4 shrink-0" /><span className="flex-1">{generationProblemSummary(error)}</span>
                  <button type="button" aria-label="关闭错误提示" onClick={() => setError(null)} className="rounded-sm text-red-500/60 hover:text-red-400 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400">✕</button>
                </div>
              )}
            </div>
          )}

          <div ref={composerShellRef} className="px-6 py-4 pointer-events-auto">
            {unavailableRequestedModel && models.length > 0 && <p role="status" className="text-sm text-amber-500">指定的视频模型当前不可用，请重新选择。</p>}
            <div className="max-w-3xl mx-auto">
              <div ref={composerRef} className={`ph-video-card relative bg-[#0c0c0c] border rounded-2xl transition-all motion-reduce:transition-none shadow-2xl shadow-black/30 flex flex-col ${applyFeedback ? 'border-emerald-400/60 ring-2 ring-emerald-400/20' : 'border-white/[0.08] focus-within:border-indigo-500/30'}`}>

                {/* 参数工具栏 — 卡片顶部 */}
                {phone && <button className="ph-model" type="button" aria-haspopup="dialog" onClick={()=>{
                  setModelFilter('');
                  (document.getElementById('phone-video-models') as HTMLDialogElement)?.showModal();
                }}><Video size={18}/>模型<span>{currentModel?.name || '选择生成模型'}</span><ChevronDown size={18}/></button>}
                {phone && <div className="ph-tabs" aria-label="参考素材选择">
                  <button type="button" aria-pressed={mobileTab==='all'} onClick={()=>setRefTab('all')}>全部参考</button>
                  {maxRefs>0 && <button type="button" aria-pressed={mobileTab==='image'} onClick={()=>setRefTab('image')}>图片参考</button>}
                  {hasFrameInputs && <button type="button" aria-pressed={mobileTab==='frames'} onClick={()=>setRefTab('frames')}>首尾帧</button>}
                  {!referenceImages.length && !referenceVideos.length && !referenceAudios.length && !firstFrame && !lastFrame &&
                    <button type="button" aria-pressed={mobileTab==='text'} onClick={()=>setRefTab('text')}>文生视频</button>}
                </div>}
                <div data-ref-tab={phone ? mobileTab : undefined} className="ph-video-controls flex items-center gap-2 px-4 py-2 border-b border-white/[0.04] flex-wrap rounded-t-2xl">
                  {phone && <strong className="ph-param-label">生成参数</strong>}
                  <CustomSelect value={aspectRatio} onChange={setAspectRatio} options={ASPECT_RATIOS} />
                  <CustomSelect value={resolutionSeconds && !resolutionSeconds.includes(duration) ? '请选择时长' : duration}
                    onChange={(v: number) => setDuration(v)} options={DURATIONS} />
                  <CustomSelect value={resolution} onChange={(value: string) => {
                    const variant = resolutionFamily?.resolutionModels?.[value];
                    if (variant && !variant.available) return;
                    if (variant && !selectModel(variant.id)) return;
                    setResolution(value);
                  }} options={RESOLUTIONS} />
                  <button aria-label={`上传参考图片，最多 ${maxRefs} 张`} title="单张不超过 500 MB，自动压缩" disabled={importingImages} onClick={() => fileInputRef.current?.click()} className="flex items-center gap-1.5 bg-white/[0.04] hover:bg-white/[0.08] rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-300 transition-colors border border-white/5 hover:border-white/10">
                    <Upload className="w-3 h-3 text-indigo-400" /> {importingImages ? '图片处理中…' : `参考图 (${referenceImages.length}/${maxRefs})`}
                  </button>
                  <div className="group relative flex items-center">
                    <HelpCircle className="w-3.5 h-3.5 text-zinc-500 hover:text-zinc-300 transition-colors cursor-help" />
                    <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-64 max-md:w-44 p-3 bg-[var(--lx-surface)] border border-[var(--lx-border-strong)] rounded-xl shadow-2xl text-[10px] text-[var(--lx-muted)] leading-normal pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity z-50">
                      <p className="font-semibold text-[var(--earth-primary)] mb-1 flex items-center gap-1">⚠️ 避免使用多格拼图</p>
                      视频模型推荐使用连贯的单镜头画面。使用九宫格等拼图会导致生成失败或变形。如果上传了拼图，可使用参考图上的 <Scissors className="w-3 h-3 inline text-indigo-400" /> 按钮智能切分。
                    </div>
                  </div>
                  <input ref={fileInputRef} type="file" accept={MOBILE_IMAGE_ACCEPT} multiple className="hidden" onChange={(e) => { handleFileSelect(e.target.files); e.target.value = ''; }} />

                  {maxRefVideos > 0 && (
                    <>
                      <button aria-label={`上传参考视频，最多 ${maxRefVideos} 个`} onClick={() => videoFileInputRef.current?.click()} className="flex items-center gap-1.5 bg-white/[0.04] hover:bg-white/[0.08] rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-300 transition-colors border border-white/5 hover:border-white/10">
                        <Upload className="w-3 h-3 text-indigo-400" /> 参考视频 ({referenceVideos.length}/{maxRefVideos})
                      </button>
                      <input ref={videoFileInputRef} type="file" accept="video/mp4,video/*" multiple className="hidden" onChange={(e) => { handleVideoSelect(e.target.files); e.target.value = ''; }} />
                    </>
                  )}
                  {maxRefAudios > 0 && (
                    <>
                      <button aria-label={`上传参考音频，最多 ${maxRefAudios} 段`} title={isLongxiaModel(selectedModel) ? '仅支持 MP3，单段不超过 15 MiB' : selectedModel === 'wan3.0th' ? '仅支持 WAV，上传后自动转换为本站公网 URL' : '支持 MP3/WAV，上传后自动转换为本站公网 URL'} onClick={() => audioFileInputRef.current?.click()} className="flex items-center gap-1.5 bg-white/[0.04] hover:bg-white/[0.08] rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-300 transition-colors border border-white/5 hover:border-white/10">
                        <Upload className="w-3 h-3 text-indigo-400" /> 参考音频 ({referenceAudios.length}/{maxRefAudios})
                      </button>
                      <input ref={audioFileInputRef} type="file" accept={isLongxiaModel(selectedModel) ? '.mp3,audio/mpeg,audio/mp3' : selectedModel === 'wan3.0th' ? '.wav,audio/wav,audio/x-wav' : 'audio/*'} multiple className="hidden" onChange={(e) => { handleAudioSelect(e.target.files); e.target.value = ''; }} />
                    </>
                  )}
                  {isWan30Model(selectedModel) && (
                    <span className="basis-full text-[10px] text-[#9a684b] pt-0.5">
                      {selectedModel === 'wan3.0th'
                        ? 'WAN3.0 支持 10 图 · 5 视频 · 5 段 WAV 音频，上传后自动转换为本站公网 URL'
                        : 'snumom WAN3.0 支持 10 图 · 5 视频 · 5 段 MP3/WAV 音频，支持首帧与首尾帧模式'}
                    </span>
                  )}
                  {hasFrameInputs && (
                    <>
                      <button data-frame disabled={importingImages} title="单张不超过 500 MB，自动压缩" onClick={() => firstFrameInputRef.current?.click()} className="flex items-center gap-1.5 bg-white/[0.04] hover:bg-white/[0.08] rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-300 transition-colors border border-white/5 hover:border-white/10">
                        <Upload className="w-3 h-3 text-emerald-400" /> 首帧 {firstFrame ? '(已上传)' : ''}
                      </button>
                      <input ref={firstFrameInputRef} type="file" accept={MOBILE_IMAGE_ACCEPT} className="hidden" onChange={e => { void uploadFrame('first')(e.target.files); e.target.value = ''; }} />
                      <button data-frame disabled={importingImages} title="单张不超过 500 MB，自动压缩" onClick={() => lastFrameInputRef.current?.click()} className="flex items-center gap-1.5 bg-white/[0.04] hover:bg-white/[0.08] rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-300 transition-colors border border-white/5 hover:border-white/10">
                        <Upload className="w-3 h-3 text-amber-400" /> 尾帧 {lastFrame ? '(已上传)' : ''}
                      </button>
                      <input ref={lastFrameInputRef} type="file" accept={MOBILE_IMAGE_ACCEPT} className="hidden" onChange={e => { void uploadFrame('last')(e.target.files); e.target.value = ''; }} />
                    </>
                  )}
                  {['sd2-c7', 'seedance-2.0-720p', 'seedance-2.0-fast-720p'].includes(selectedModel) && (
                    <div className="flex items-center gap-2 bg-white/[0.04] hover:bg-white/[0.06] rounded-lg px-2.5 py-1 text-[11px] text-zinc-300 border border-white/5 transition-all">
                      <div
                        onClick={() => setComplianceEnabled(!complianceEnabled)}
                        className="flex items-center gap-1.5 cursor-pointer select-none"
                      >
                        <div className={`relative w-7 h-4 rounded-full transition-colors ${complianceEnabled ? 'bg-indigo-600' : 'bg-zinc-700'}`}>
                          <div className={`absolute top-0.5 left-0.5 w-3 h-3 rounded-full bg-white transition-transform ${complianceEnabled ? 'translate-x-3' : 'translate-x-0'}`} />
                        </div>
                        <span className={complianceEnabled ? 'text-indigo-300 font-medium' : 'text-zinc-400'}>
                          {complianceEnabled ? '已开启过人脸' : '是否过人脸'}
                        </span>
                      </div>

                      {complianceEnabled && (
                        <div className="flex items-center gap-1 pl-1.5 border-l border-white/10">
                          <span className="text-[10px] text-zinc-400">方式:</span>
                          <select
                            value={complianceMode}
                            onChange={(e) => setComplianceMode(e.target.value)}
                            className="bg-zinc-900 text-zinc-200 border border-white/10 rounded px-1.5 py-0.5 text-[10px] focus:outline-none focus:border-indigo-500/50"
                          >
                            <option value="colored-pencil">彩铅风格 (colored-pencil)</option>
                            <option value="watercolor">水彩风格 (watercolor)</option>
                            <option value="fishnet">渔网风格 (fishnet)</option>
                            <option value="grid">眼部遮罩 (grid)</option>
                          </select>
                        </div>
                      )}
                    </div>
                  )}
                  {isHmStudioVideoModel(selectedModel) && (
                    <div
                      className="flex items-center gap-1.5 bg-white/[0.04] rounded-lg px-2.5 py-1 text-[11px] text-indigo-300 border border-white/5"
                      title="本站处理已禁用；HM Studio 上游人脸处理固定开启"
                    >
                      <span className="w-2 h-2 rounded-full bg-indigo-400" />
                      上游真人素材处理：开启
                    </div>
                  )}
                </div>

                {phone && <button className="ph-more" aria-expanded={phoneTools} onClick={()=>setPhoneTools(v=>!v)}><Sparkles size={16}/>更多设置 · AI 导演优化<ChevronDown size={16}/></button>}
                {/* 标题栏 */}
                <div data-collapsed={phone && !phoneTools || undefined} className="ph-video-tools flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-b border-white/[0.04] text-[11px] text-zinc-500 bg-white/[0.01]">
                  <span className="flex items-center gap-1.5 font-medium">
                    <Sparkles className="w-3 h-3 text-indigo-400" />
                    提示词脚本编辑器
                    {optimizeNotice && (
                      <span className="ml-1 text-[10px] text-emerald-600 font-normal">· {optimizeNotice}</span>
                    )}
                  </span>
                  <div className="flex items-center gap-2 flex-wrap">
                    {!phone && smartReference}
                    <select
                      aria-label="选择 AI 导演优化模式"
                      value={promptOptimizeMode}
                      onChange={e => setPromptOptimizeMode(e.target.value as VideoPromptOptimizeMode)}
                      disabled={optimizingPrompt}
                      className="rounded-md border border-[var(--lx-border-strong)] bg-[var(--lx-pill)] px-2 py-0.5 text-[11px] text-[var(--lx-text)] focus:outline-none focus:border-[var(--earth-primary)] cursor-pointer"
                    >
                      {VIDEO_PROMPT_MODES.map(m => (
                        <option key={m.id} value={m.id}>{m.label}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={optimizingPrompt || !prompt.trim()}
                      onClick={handleOptimizeVideoPrompt}
                      title="按 Seedance 2.5 / WAN 3.0 导演规范重写为多镜头、强运镜动态提示词，并自动过滤敏感词"
                      className="flex items-center gap-1 rounded-md border border-[var(--earth-primary)]/35 bg-[var(--earth-primary-soft)] hover:brightness-110 disabled:opacity-50 px-2.5 py-0.5 text-[11px] font-medium text-[var(--earth-primary)] transition-colors cursor-pointer select-none"
                    >
                      {optimizingPrompt ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                      <span>{optimizingPrompt ? '导演优化中…' : 'AI 导演优化'}</span>
                    </button>
                    <span className="font-mono">
                      {prompt.length} 字符
                    </span>
                    <button
                      onClick={() => setIsMaximized(prev => !prev)}
                      type="button"
                      className="flex items-center gap-1 text-indigo-400 hover:text-indigo-300 transition-colors cursor-pointer select-none">
                      {isMaximized ? (
                        <>
                          <Minimize2 className="w-3 h-3" />
                          <span>收起</span>
                        </>
                      ) : (
                        <>
                          <Maximize2 className="w-3 h-3" />
                          <span>展开长提示词</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* 资产选择弹窗 */}
                {showAssetPicker && (
                  <div className={`${phone
                    ? 'fixed left-3 top-[calc(108px+env(safe-area-inset-top))] !w-[calc(100vw-24px)] max-h-[calc(100dvh-188px)] overflow-y-auto overscroll-contain'
                    : 'absolute bottom-full left-4 mb-3 w-80 max-w-[calc(100%_-_2rem)]'
                  } bg-[var(--lx-surface)] text-[var(--lx-text)] border border-[var(--lx-border-strong)] rounded-2xl shadow-2xl p-3 z-50`}>
                    <div className="flex items-center justify-between px-1 pb-3 border-b border-[var(--lx-border)] mb-3">
                      <span className="text-xs font-semibold text-[var(--lx-text)]">选择素材引用 <span className="text-[var(--earth-primary)]">(@)</span></span>
                      <button aria-label="关闭素材选择" onClick={() => setShowAssetPicker(false)} className="!min-w-7 !min-h-7 w-7 h-7 rounded-lg flex items-center justify-center text-[var(--lx-muted)] hover:text-[var(--lx-text)] hover:bg-[var(--lx-pill-hover)]"><X className="w-3.5 h-3.5" /></button>
                    </div>

                    {/* 第一部分：已上传素材列表 (直接在文本中@引用) */}
                    {(referenceImages.length > 0 || referenceVideos.length > 0 || referenceAudios.length > 0) && (
                      <div className="mb-3 pb-3 border-b border-[#eadbc8]">
                        <span className="text-[10px] text-[#8a6d59] mb-2 block px-1 font-semibold tracking-wide">已上传素材（点击插入提示词）</span>
                        <div className="flex flex-col gap-1 max-h-40 overflow-y-auto [&::-webkit-scrollbar]:hidden" style={{ scrollbarWidth: 'none' }}>
                          {referenceImages.map((img, idx) => (
                            <button type="button"
                              key={`uploaded_img_${idx}`}
                              onMouseDown={keepPromptSelection} onClick={() => insertAtPrompt('image', idx + 1)}
                              className="flex items-center gap-3 px-2 py-1.5 rounded-lg cursor-pointer hover:bg-[#f1dfcd] group transition-all text-xs text-[#5d4638] hover:text-[#8e472e]"
                              title={`点击在光标处插入 @图片${idx + 1}`}
                            >
                              <img src={img} className="w-8 h-8 rounded-lg object-cover border border-[#d8b995]" />
                              <span className="font-medium group-hover:text-[#8e472e]">@图片{idx + 1}</span>
                            </button>
                          ))}

                          {referenceVideos.map((vid, idx) => (
                            <button type="button"
                              key={`uploaded_vid_${idx}`}
                              onMouseDown={keepPromptSelection} onClick={() => insertAtPrompt('video', idx + 1)}
                              className="flex items-center gap-3 px-2 py-1.5 rounded-lg cursor-pointer hover:bg-[#f1dfcd] group transition-all text-xs text-[#6d5140] hover:text-[#8e472e]"
                              title={`点击在光标处插入 @视频${idx + 1}`}
                            >
                              <div className="w-8 h-8 rounded-lg overflow-hidden border border-[#d8b995] bg-[#f2e3d2] shrink-0 flex items-center justify-center">
                                <Film className="w-4 h-4 text-[#a45736]" />
                              </div>
                              <span className="font-medium group-hover:text-purple-400">@视频{idx + 1}</span>
                            </button>
                          ))}

                          {referenceAudios.map((aud, idx) => (
                            <button type="button"
                              key={`uploaded_aud_${idx}`}
                              onMouseDown={keepPromptSelection} onClick={() => insertAtPrompt('audio', idx + 1)}
                              className="flex items-center gap-3 px-2 py-1.5 rounded-lg cursor-pointer hover:bg-[#edf0df] group transition-all text-xs text-[#65704b] hover:text-[#4f6136]"
                              title={`点击在光标处插入 @音频${idx + 1}`}
                            >
                              <div className="w-8 h-8 rounded-lg overflow-hidden border border-[#bcc59e] bg-[#edf0df] shrink-0 flex items-center justify-center">
                                <span className="text-sm">🔊</span>
                              </div>
                              <span className="font-medium group-hover:text-emerald-400">@音频{idx + 1} {referenceAudioNames[idx] ? `(${referenceAudioNames[idx]})` : ''}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <button onClick={() => { fileInputRef.current?.click(); setShowAssetPicker(false); }}
                      className="w-full flex items-center gap-2 px-3 py-2.5 rounded-xl bg-[#f3e4d3] hover:bg-[#ead5bf] border border-[#dec3a3] transition-colors text-xs font-medium text-[#704a36] mb-3 cursor-pointer">
                      <Upload className="w-3.5 h-3.5 text-[#a45736]" /> 从本地上传新文件
                    </button>

                    <div className="max-h-60 overflow-y-auto [&::-webkit-scrollbar]:hidden" style={{ scrollbarWidth: 'none' }}>
                      <span className="text-[10px] text-[#8a6d59] mb-2 block px-1 font-semibold tracking-wide">本地资产库（点击添加并引用）</span>
                      {myAssets.length === 0 ? (
                        <div className="rounded-xl border border-dashed border-[#dfc8aa] bg-[#faf2e8] text-center py-6 text-xs text-[#9a806b]">暂无已保存的资产</div>
                      ) : (
                        <div className="grid grid-cols-4 gap-2">
                          {myAssets.map(asset => {
                            const isSelected = asset.type === 'video' ? referenceVideos.includes(asset.dataUrl) : referenceImages.includes(asset.dataUrl);

                            return (
                              <div key={asset.id} onMouseDown={keepPromptSelection} className={`relative group aspect-square rounded-lg overflow-hidden border cursor-pointer bg-[#eee0cf] transition-all ${isSelected ? 'border-[#a45736] shadow-[0_0_0_2px_rgba(164,87,54,0.20)]' : 'border-[#dbc1a0] hover:border-[#b86a44]'}`}
                                onClick={() => {
                                  if (asset.type === 'video') {
                                    const existingVideo = referenceVideos.indexOf(asset.dataUrl);
                                    if (existingVideo !== -1) {
                                      insertAtPrompt('video', existingVideo + 1);
                                      return;
                                    }
                                    const issue = referenceError(selectedModel, referenceImages.length, referenceVideos.length + 1);
                                    if (issue) { setError(issue); setShowAssetPicker(false); return; }
                                    const vidIdx = referenceVideos.length;
                                    setVideoInputs(prev => [...prev, { value: asset.dataUrl, title: asset.name }]);
                                    insertAtPrompt('video', vidIdx + 1);
                                  } else {
                                    let idx = referenceImages.indexOf(asset.dataUrl);
                                    if (idx === -1) {
                                      const issue = hasExplicitFrameMention ? frameShiftError : referenceError(selectedModel, referenceImages.length + 1);
                                      if (issue) { setError(issue); setShowAssetPicker(false); return; }
                                      idx = referenceImages.length;
                                      setImageInputs(prev => [...prev, { value: asset.dataUrl, title: asset.name }]);
                                    }

                                    insertAtPrompt('image', idx + 1);
                                  }
                                }}>
                                {asset.type === 'image' ? (
                                  <img src={asset.dataUrl} alt={asset.name || "参考图"} title={asset.name} className="w-full h-full object-cover" />
                                ) : (
                                  <video src={asset.dataUrl} title={asset.name} className="w-full h-full object-cover" />
                                )}
                                {/* 选中态遮罩与对号 */}
                                {isSelected && (
                                  <div className="absolute inset-0 bg-[#a45736]/20 flex items-center justify-center">
                                    <div className="bg-[#a45736] rounded-full p-1 shadow-lg">
                                      <Check className="w-4 h-4 text-white" />
                                    </div>
                                  </div>
                                )}
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    deleteAsset(asset.id).then(() => {
                                      setLocalAssets(prev => prev.filter(a => a.id !== asset.id));
                                    });
                                  }}
                                  className="absolute top-1 right-1 bg-black/70 rounded-full p-1 opacity-0 group-hover:opacity-100 transition-opacity hover:bg-red-500/90 z-10">
                                  <X className="w-3 h-3 text-white" />
                                </button>
                                {asset.type === 'video' && <div className="absolute bottom-1 right-1"><Film className="w-4 h-4 text-white/90 drop-shadow-md" /></div>}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {(ordinaryCount > 0 || frameCount > 0) && (
                  <div className="ph-video-assets flex items-center gap-2.5 px-4 pt-3 pb-2 flex-wrap">
                    {referenceVideos.map((v, idx) => (
                      <div key={`pv_${idx}`} className="relative w-14 h-14 rounded-xl overflow-hidden border border-[#d1b796] bg-[#eadbc9] group shrink-0 shadow-sm hover:border-[#b77b58] transition-colors">
                        <button type="button" {...insertButton('video', idx + 1)} className="block w-full h-full cursor-pointer p-0 focus-visible:outline-offset-[-2px]">
                          <video src={v} title={videoInputs[idx].title} className="w-full h-full object-cover pointer-events-none" />
                          <span className="absolute top-0 left-0 bg-[#8f4a31]/90 text-white text-[10px] px-1 py-1 rounded-br-lg leading-none">视频{idx + 1}</span>
                        </button>
                        <button type="button" aria-label={`删除参考视频 ${idx + 1}`} title={`删除参考视频 ${idx + 1}`} onClick={() => removeReferenceVideo(idx)}
                          className="absolute top-1 right-1 z-10 flex !h-5 !w-5 !min-h-5 !min-w-5 items-center justify-center rounded-md border border-white/30 bg-[#3f2d26]/80 p-0 shadow-sm backdrop-blur-sm transition-colors hover:bg-[#a33d34] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c98576]"><X className="w-2.5 h-2.5 text-white" /></button>
                      </div>
                    ))}
                    {referenceAudios.map((a, idx) => (
                      <div key={`pa_${idx}`} className="relative h-14 rounded-xl border border-[#d1b796] bg-[#f2e7d9] group shrink-0 shadow-sm hover:border-[#b77b58] transition-colors">
                        <button type="button" {...insertButton('audio', idx + 1)} className="flex flex-col justify-center items-start gap-1 cursor-pointer h-full pl-3 pr-8 text-[11px] text-[#745b49]">
                          <span className="flex items-center gap-1 font-medium"><Music2 size={13}/>音频{idx + 1}</span>
                          {referenceAudioNames[idx] && <span className="max-w-[110px] truncate" title={referenceAudioNames[idx]}>{referenceAudioNames[idx]}</span>}
                        </button>
                        <button type="button" aria-label={`删除参考音频 ${idx + 1}`} title={`删除参考音频 ${idx + 1}`} onClick={() => removeReferenceAudio(idx)}
                          className="absolute top-1 right-1 z-10 flex !h-5 !w-5 !min-h-5 !min-w-5 items-center justify-center rounded-md border border-white/30 bg-[#3f2d26]/80 p-0 shadow-sm transition-colors hover:bg-[#a33d34] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c98576]"><X className="w-2.5 h-2.5 text-white" /></button>
                      </div>
                    ))}
                    {referenceImages.map((img, idx) => (
                      <div key={idx} className="relative w-14 h-14 rounded-xl overflow-hidden border border-[#d1b796] bg-[#eadbc9] group shrink-0 shadow-sm hover:border-[#b77b58] transition-colors">
                        <button type="button" {...insertButton('image', idx + 1)} className="block w-full h-full cursor-pointer p-0 focus-visible:outline-offset-[-2px]">
                          <img src={img} title={imageInputs[idx].title} alt="" className="w-full h-full object-cover pointer-events-none" />
                          {!isHmStudioVideoModel(selectedModel) && locallyProcessedImages.has(img) && <span className="absolute bottom-0 right-0 rounded-tl bg-emerald-600/95 px-1 py-0.5 text-[8px] font-medium leading-none text-white">已拆脸</span>}
                          <span className="absolute top-0 left-0 bg-[#8f4a31]/90 text-white text-[10px] px-1 py-1 rounded-br-lg leading-none">图{idx + 1}</span>
                        </button>
                        <button
                          type="button"
                          aria-label={`删除参考图片 ${idx + 1}`}
                          title={`删除参考图片 ${idx + 1}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            removeReferenceImage(idx);
                          }}
                          className="absolute top-1 right-1 z-20 flex !h-5 !w-5 !min-h-5 !min-w-5 items-center justify-center rounded-md border border-white/30 bg-[#3f2d26]/80 p-0 shadow-sm backdrop-blur-sm transition-colors hover:bg-[#a33d34] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c98576]"
                        >
                          <X className="w-2.5 h-2.5 text-white" />
                        </button>
                        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/65 via-black/10 to-transparent opacity-0 max-md:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity flex items-end justify-center gap-1 pb-1 [&>button]:pointer-events-auto">
                          {!isHmStudioVideoModel(selectedModel) && (
                            <button
                              type="button"
                              disabled={locallyProcessedImages.has(img)}
                              onClick={(e) => {
                                e.stopPropagation();
                                setFaceProcessingImageUrl(img);
                                setFaceProcessingImageIndex(idx);
                              }}
                              className="flex !h-5 !w-5 !min-h-5 !min-w-5 items-center justify-center rounded-md border border-white/25 bg-[#536644]/90 p-0 shadow-sm transition-colors hover:bg-[#657a52] disabled:cursor-not-allowed disabled:opacity-40"
                              title={locallyProcessedImages.has(img) ? '该图片已完成人脸拆分' : '本地人脸拆分'}
                            >
                              <ScanFace className="w-2.5 h-2.5 text-white" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSlicingImageUrl(img);
                              setSlicingImageIndex(idx);
                            }}
                            className="flex !h-5 !w-5 !min-h-5 !min-w-5 items-center justify-center rounded-md border border-white/25 bg-[#8f4a31]/90 p-0 shadow-sm transition-colors hover:bg-[#a85c3d]"
                            title="智能切分拼图"
                          >
                            <Scissors className="w-2.5 h-2.5 text-white" />
                          </button>
                        </div>
                      </div>
                    ))}
                    {[firstFrame, lastFrame].map((src, index) => {
                      if (!src) return null;
                      const ordinal = referenceImages.length + 1 + Number(index === 1 && !!firstFrame);
                      const role = index ? '尾帧' : '首帧';
                      return <div key={'frame-' + index} className="relative h-14 w-14 rounded-xl border overflow-hidden">
                        <button type="button" {...insertButton('image', ordinal)} className="block w-full h-full cursor-pointer p-0">
                          <img src={src} className="w-full h-full object-cover" alt="" />
                          <span className="absolute left-0 bottom-0 text-[10px] bg-black/60 text-white px-1">{role} · 图{ordinal}</span>
                        </button>
                        <button type="button" title={'移除' + role} aria-label={'移除' + role} onClick={() => removeFrame(!index)}
                          className="absolute top-1 right-1 flex !h-5 !w-5 !min-h-5 !min-w-5 items-center justify-center rounded bg-black/60 text-white">
                          <X size={14}/>
                        </button>
                      </div>;
                    })}
                    {hmMixed && <small className="text-xs opacity-80">混合参考时，首尾帧排在普通图片之后。需要固定首尾帧时，请单独使用首尾帧。</small>}
                  </div>
                )}

                {phone && <div className="flex justify-end px-3 pt-2">{smartReference}</div>}
                <div className="ph-video-prompt relative flex-1 flex min-h-[80px]" data-expanded={phone && isMaximized || undefined}>
                  {phone && <button type="button" className="ph-expand absolute top-1 right-1 z-10 grid place-items-center h-9 w-9" aria-label={isMaximized?'收起输入框':'展开输入框'} onClick={()=>setIsMaximized(v=>!v)}>{isMaximized?<Minimize2 size={17}/>:<Maximize2 size={17}/>}</button>}
                  {/* 背景高亮层 */}
                  <div
                    ref={backdropRef} aria-hidden="true"
                    className="absolute inset-0 pointer-events-none select-none px-4 py-3 pr-16 text-base md:text-sm text-zinc-300 font-sans leading-relaxed whitespace-pre-wrap break-words overflow-y-auto [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:bg-transparent [&::-webkit-scrollbar-track]:bg-transparent"
                  >
                    {renderHighlightedText(prompt)}
                  </div>

                  {/* 前景输入框 */}
                  <textarea
                    ref={textareaRef}
                    value={prompt}
                    onChange={(e) => {
                      const { data, inputType } = e.nativeEvent as InputEvent;
                      editPrompt(e.target.value, e.target.selectionEnd);
                      const trigger = (data === '@' || data === '＠') && inputType !== 'insertFromPaste' && inputType !== 'insertFromDrop';
                      setShowAssetPicker(trigger);
                      if (!trigger) matching.edited(e.nativeEvent);
                    }}
                    onScroll={(e) => {
                      if (backdropRef.current) {
                        backdropRef.current.scrollTop = e.currentTarget.scrollTop;
                      }
                    }}
                    onKeyDown={(e) => { if (!phone && !e.nativeEvent.isComposing && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (!e.repeat) handleGenerate(); } }}
                    placeholder="描述你想生成的视频内容... (输入 @ 可直接上传参考图)"
                    className={`prompt-highlight-textarea w-full bg-transparent px-4 py-3 pr-16 text-base md:text-sm text-transparent focus:outline-none [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:bg-[#c9aa8d] [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-track]:bg-transparent font-sans leading-relaxed overflow-y-auto whitespace-pre-wrap break-words selection:text-transparent selection:bg-[#c77a50]/25 ${isMaximized ? 'resize-y' : 'resize-none'}`}
                  />

                  {/* 圆形发送按钮 */}
                  {!phone && <button onClick={handleGenerate} disabled={importingImages || matching.pending || matchingAssets || replicationLoading || unavailableRequestedModel || !prompt.trim() || Boolean(quoteUser && (!videoQuote.quote || videoQuote.loading))}
                    className="absolute right-3 bottom-3 w-11 h-11 rounded-full flex items-center justify-center transition-all bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white shadow-lg shadow-indigo-500/20 disabled:opacity-30 disabled:cursor-not-allowed z-10" aria-label="开始生成视频">
                    <Play className="w-4 h-4 ml-0.5" />
                  </button>}
                </div>
                {phone && <button className="ph-generate" type="button" aria-label="开始生成视频" disabled={importingImages || matching.pending || matchingAssets || replicationLoading || unavailableRequestedModel || !prompt.trim() || Boolean(quoteUser && (!videoQuote.quote || videoQuote.loading))} onClick={handleGenerate}>
                  <Sparkles size={19}/>生成视频{quoteUser && videoQuote.quote && !videoQuote.loading && ' · ¥'+videoQuote.quote.cost.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:6})}
                </button>}
                <div aria-live="polite" className="ph-video-quote flex flex-wrap items-center justify-between gap-2 px-3 pb-2.5 pt-1 text-xs text-[var(--lx-muted)]">
                  <span>{!quoteUser ? '登录后可查看本次费用' : videoQuote.loading ? '正在预估费用…' : videoQuote.quote ? <>本次预计消费 <strong>¥{videoQuote.quote.cost.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}</strong> · {videoQuote.quote.billingType === 'per_second' ? '¥' + videoQuote.quote.rate.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 }) + '/秒 × ' + videoQuote.quote.seconds + ' 秒' : '按条计费，1 条视频'}</> : videoQuote.error || '请选择模型与参数'}</span>
                  {videoQuote.error && <button type="button" className="min-h-11 underline" onClick={videoQuote.refresh}>重新预估</button>}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 全局拖拽遮罩 */}
      {isDragging && (
        <div className="fixed inset-0 z-[100] bg-indigo-500/10 backdrop-blur-sm border-4 border-indigo-500/50 border-dashed m-4 rounded-3xl flex items-center justify-center pointer-events-none transition-all">
          <div className="bg-black/60 px-8 py-6 rounded-2xl flex flex-col items-center shadow-2xl">
            <Upload className="w-12 h-12 text-indigo-400 mb-3 animate-bounce" />
            <p className="text-xl font-semibold text-white">松开鼠标即可上传</p>
            <p className="text-sm text-zinc-400 mt-2">支持拖拽图片或视频 (将自动加入资产库)</p>
          </div>
        </div>
      )}

      {feedbackTask && createPortal(
        <div className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/65 p-3 sm:p-4 backdrop-blur-sm" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) setFeedbackTask(null); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="feedback-dialog-title" className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-2xl border border-[var(--earth-line-strong)] bg-[var(--earth-surface-raised)] text-[var(--earth-ink)] shadow-[var(--shadow-raised)]">
            <div className="flex items-start justify-between border-b border-[var(--earth-line)] px-4 sm:px-6 py-4 sm:py-5">
              <div className="flex items-start gap-3">
                <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--earth-primary-soft)] text-[var(--earth-primary)]">
                  <MessageSquareWarning className="h-4.5 w-4.5" />
                </span>
                <div>
                  <h3 id="feedback-dialog-title" className="text-base font-semibold text-[var(--earth-ink)]">反馈模型故障</h3>
                  <p className="mt-1 text-xs text-[var(--earth-muted)]">错误信息和任务编号会自动发送给管理员。</p>
                </div>
              </div>
              <button onClick={() => setFeedbackTask(null)} aria-label="关闭反馈弹窗" className="rounded-lg p-1.5 text-[var(--earth-muted)] transition-colors hover:bg-[var(--lx-pill-hover)] hover:text-[var(--earth-ink)]">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 px-4 sm:px-6 py-4 sm:py-5">
              <div className="rounded-xl border border-[var(--earth-line)] bg-[var(--earth-surface-soft)] p-3.5 sm:p-4">
                <div className="flex items-center justify-between gap-3 text-xs">
                  <span className="font-medium text-[var(--earth-muted)]">失败模型</span>
                  <code className="max-w-[70%] truncate rounded-md bg-[var(--lx-pill-hover)] px-2 py-1 text-[11px] text-[var(--earth-primary)]">
                    {typeof feedbackTask.metadata.publicModelName === 'string' && feedbackTask.metadata.publicModelName.trim()
                      || zhiyingVideoDisplayName(feedbackTask.metadata.model) || feedbackTask.metadata.model}
                  </code>
                </div>
                <p className="mt-3 max-h-24 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-[var(--earth-danger)]">{generationProblemSummary(feedbackTask.error)}</p>
              </div>

              <label className="block">
                <span className="mb-2 block text-xs font-semibold text-[var(--earth-ink)]">补充说明 <span className="font-normal text-[var(--earth-muted)]">（选填）</span></span>
                <textarea
                  value={feedbackDescription}
                  onChange={(e) => setFeedbackDescription(e.target.value.slice(0, 1000))}
                  rows={4}
                  placeholder="例如：重复尝试次数、使用了哪些参考素材，或期望管理员如何协助……"
                  className="w-full resize-none rounded-xl border border-[var(--earth-line-strong)] bg-[var(--earth-surface-soft)] px-3.5 py-3 text-sm text-[var(--earth-ink)] outline-none transition focus:border-[var(--earth-primary)] placeholder:text-[var(--earth-muted)]"
                />
                <span className="mt-1 block text-right text-[10px] text-[var(--earth-muted)]">{feedbackDescription.length}/1000</span>
              </label>
            </div>

            <div className="flex gap-3 border-t border-[var(--earth-line)] bg-[var(--earth-surface-soft)] px-4 sm:px-6 py-4">
              <button onClick={() => setFeedbackTask(null)} className="flex-1 rounded-xl border border-[var(--earth-line-strong)] bg-[var(--earth-surface-raised)] py-2.5 text-xs font-medium text-[var(--earth-ink)] transition hover:bg-[var(--lx-pill-hover)]">取消</button>
              <button onClick={handleSubmitFeedback} disabled={feedbackSubmitting} className="flex-1 rounded-xl lx-send-btn py-2.5 text-xs font-semibold text-white transition disabled:cursor-wait disabled:opacity-60">
                <span className="flex items-center justify-center gap-1.5"><Send className="h-3.5 w-3.5" />{feedbackSubmitting ? '提交中…' : '提交给管理员'}</span>
              </button>
            </div>
          </section>
        </div>,
        document.body
      )}

      {/* 切图模态框 */}
      {slicingImageUrl && (
        <ImageSlicerModal
          imageUrl={slicingImageUrl}
          onClose={() => { setSlicingImageUrl(null); setSlicingImageIndex(null); }}
          onConfirm={handleConfirmSlice}
        />
      )}
      {faceProcessingImageUrl && (
        <FaceProcessingModal
          imageUrl={faceProcessingImageUrl}
          onClose={() => { setFaceProcessingImageUrl(null); setFaceProcessingImageIndex(null); }}
          onConfirm={handleConfirmFaceProcessing}
        />
      )}
    </div>
  );
}
