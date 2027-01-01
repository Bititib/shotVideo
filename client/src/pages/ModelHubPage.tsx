import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Check,
  Code2,
  Copy,
  Cpu,
  FileText,
  Image as ImageIcon,
  Mic,
  RefreshCw,
  Search,
  Sparkles,
  Video,
} from 'lucide-react';
import { fetchVideoModels, getCachedVideoModels, type VideoModel } from '../api/video';
import {
  fetchImageModels,
  getCachedImageModels,
  imageReferenceLimit,
  type ImageModel,
} from '../api/imageGen';
import {
  analysisApi,
  getCachedAnalysisModels,
  getCachedTtsModels,
  type AnalysisModel,
  type TtsModel,
} from '../api/analysis';
import { useAuthStore } from '../stores/authStore';
import { developerApi } from '../api/developer';
import ModelSuccessRateBar from '../components/ModelSuccessRateBar';
import {
  SUCCESS_RATE_WINDOWS,
  type ModelSuccessRateSummary,
  type SuccessRateWindow,
} from '../../../shared/modelSuccessRate';

export type HubModelCategory = 'video' | 'image' | 'tts' | 'analysis';

interface UnifiedHubModel {
  key: string;
  id: string;
  name: string;
  description: string;
  category: HubModelCategory;
  available: boolean;
  priceText: string;
  priceDetail?: string;
  specs: string[];
  targetRoute: string;
}

const CATEGORY_META: Record<
  HubModelCategory,
  { label: string; icon: typeof Video; badgeClass: string; ctaLabel: string }
> = {
  video: {
    label: '视频生成',
    icon: Video,
    badgeClass: 'bg-indigo-500/15 text-indigo-400 border-indigo-400/25',
    ctaLabel: '去生成视频',
  },
  image: {
    label: '图片生成',
    icon: ImageIcon,
    badgeClass: 'bg-emerald-500/15 text-emerald-400 border-emerald-400/25',
    ctaLabel: '去生成图片',
  },
  tts: {
    label: '语音合成',
    icon: Mic,
    badgeClass: 'bg-amber-500/15 text-amber-400 border-amber-400/25',
    ctaLabel: '去合成配音',
  },
  analysis: {
    label: '智能分析',
    icon: FileText,
    badgeClass: 'bg-sky-500/15 text-sky-400 border-sky-400/25',
    ctaLabel: '去分析视频',
  },
};

function formatYuan(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value === 0) return '免费';
  if (value >= 0.01) return `¥${Number(value.toFixed(4))}`;
  return `¥${Number(value.toFixed(6))}`;
}

function formatVideoPrice(model: VideoModel): { priceText: string; priceDetail?: string } {
  const unit = model.billingType === 'per_call' ? '/次' : '/秒';
  const entries = Object.entries(model.rates || {}).filter(
    ([, v]) => typeof v === 'number' && Number.isFinite(v) && v >= 0,
  ) as Array<[string, number]>;
  if (entries.length === 0) {
    return { priceText: '按实际规格计费' };
  }
  const values = entries.map(([, v]) => v);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const priceText =
    min === max
      ? `${formatYuan(min)}${min > 0 ? unit : ''}`
      : `${formatYuan(min)}–${formatYuan(max)}${unit}`;
  const priceDetail =
    entries.length > 1
      ? entries.map(([res, v]) => `${res} ${formatYuan(v)}`).join(' · ')
      : undefined;
  return { priceText, priceDetail };
}

function formatImagePrice(model: ImageModel): { priceText: string; priceDetail?: string } {
  const resEntries = Object.entries(model.resolutionPrices || {}).filter(
    ([, v]) => typeof v === 'number' && Number.isFinite(v) && v >= 0,
  );
  if (resEntries.length > 0) {
    const vals = resEntries.map(([, v]) => v);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    return {
      priceText:
        min === max
          ? `${formatYuan(min)}${min > 0 ? '/张' : ''}`
          : `${formatYuan(min)}–${formatYuan(max)}/张`,
      priceDetail: resEntries.map(([r, v]) => `${r} ${formatYuan(v)}`).join(' · '),
    };
  }
  if (typeof model.rate === 'number' && Number.isFinite(model.rate)) {
    return { priceText: `${formatYuan(model.rate)}${model.rate > 0 ? '/张' : ''}` };
  }
  return { priceText: '按规格计费' };
}

function mapVideoModel(m: VideoModel): UnifiedHubModel {
  const { priceText, priceDetail } = formatVideoPrice(m);
  const specs: string[] = [];
  if (m.routingLimits?.resolutions?.length) {
    specs.push(m.routingLimits.resolutions.join('/'));
  } else if (m.rates && Object.keys(m.rates).length > 0) {
    specs.push(Object.keys(m.rates).join('/'));
  }
  if (m.allowedSeconds?.length) {
    const sorted = [...m.allowedSeconds].sort((a, b) => a - b);
    if (sorted.length > 4) {
      specs.push(`${sorted[0]}–${sorted[sorted.length - 1]}s`);
    } else {
      specs.push(`${sorted.join('/')}s`);
    }
  } else if (m.maxSeconds) {
    specs.push(`最长 ${m.maxSeconds}s`);
  }
  if (m.routingLimits?.firstFrame && m.routingLimits?.lastFrame) {
    specs.push('支持首尾帧');
  } else if (m.routingLimits?.firstFrame) {
    specs.push('支持首帧');
  }
  if (m.routingLimits?.maxImages && m.routingLimits.maxImages > 0) {
    specs.push(`参考图 ≤${m.routingLimits.maxImages}`);
  }
  if (m.routingLimits?.maxVideos && m.routingLimits.maxVideos > 0) {
    specs.push(`参考视频 ≤${m.routingLimits.maxVideos}`);
  }
  return {
    key: `video:${m.id}`,
    id: m.id,
    name: m.name || m.id,
    description: m.description || '支持文本或参考素材驱动的高质量视频生成。',
    category: 'video',
    available: Boolean(m.available),
    priceText,
    priceDetail,
    specs: specs.slice(0, 4),
    targetRoute: `/app/video?model=${encodeURIComponent(m.id)}`,
  };
}

function mapImageModel(m: ImageModel): UnifiedHubModel {
  const { priceText, priceDetail } = formatImagePrice(m);
  const specs: string[] = [];
  const maxRef = imageReferenceLimit(m);
  specs.push(maxRef > 0 ? `参考图 ≤${maxRef}` : '文生图');
  if (m.routingLimits?.resolutions?.length) {
    specs.push(m.routingLimits.resolutions.join('/'));
  }
  if (m.routingLimits?.ratios?.length) {
    specs.push(`${m.routingLimits.ratios.length} 种比例`);
  }
  return {
    key: `image:${m.id}`,
    id: m.id,
    name: m.name || m.id,
    description: m.description || '支持商业海报、电商主图与角色一致性出图。',
    category: 'image',
    available: Boolean(m.available),
    priceText,
    priceDetail,
    specs: specs.slice(0, 4),
    targetRoute: `/app/image-gen?model=${encodeURIComponent(m.id)}`,
  };
}

function mapTtsModel(m: TtsModel): UnifiedHubModel {
  const specs: string[] = [];
  const voiceCount = m.voiceDetails?.length || m.voices?.length || 0;
  if (voiceCount > 0) specs.push(`${voiceCount} 款音色`);
  return {
    key: `tts:${m.modelId}`,
    id: m.modelId,
    name: m.displayName || m.modelId,
    description: m.description || '支持多音色配音与口播语音合成。',
    category: 'tts',
    available: true,
    priceText:
      typeof m.rate === 'number' && Number.isFinite(m.rate)
        ? `${formatYuan(m.rate)}${m.rate > 0 ? '/字' : ''}`
        : '按字数计费',
    specs,
    targetRoute: '/app/tts',
  };
}

function mapAnalysisModel(m: AnalysisModel): UnifiedHubModel {
  return {
    key: `analysis:${m.modelId}`,
    id: m.modelId,
    name: m.displayName || m.modelId,
    description: '用于视频拆镜拉片、带货脚本分析、文案逆向与漫剧分镜规划。',
    category: 'analysis',
    available: true,
    priceText: '按分析任务计费',
    specs: ['拉片拆解', '脚本生成'],
    targetRoute: '/app/general',
  };
}

export default function ModelHubPage() {
  const navigate = useNavigate();
  const { isAuthenticated, openLoginModal } = useAuthStore();

  const [videoModels, setVideoModels] = useState<VideoModel[]>(() => getCachedVideoModels());
  const [imageModels, setImageModels] = useState<ImageModel[]>(() => getCachedImageModels());
  const [ttsModels, setTtsModels] = useState<TtsModel[]>(() => getCachedTtsModels());
  const [analysisModels, setAnalysisModels] = useState<AnalysisModel[]>(() => getCachedAnalysisModels());

  const [loading, setLoading] = useState(true);
  const [category, setCategory] = useState<'all' | HubModelCategory>('all');
  const [search, setSearch] = useState('');
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [rateWindow, setRateWindow] = useState<SuccessRateWindow>('24h');
  const [successRates, setSuccessRates] = useState<Record<string, ModelSuccessRateSummary>>({});

  useEffect(() => {
    const controller = new AbortController();
    void developerApi
      .getModelSuccessRates(rateWindow, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted && res?.models) {
          setSuccessRates(res.models);
        }
      })
      .catch(() => {
        // 统计接口非核心阻塞，失败时保持静音降级
      });
    return () => controller.abort();
  }, [rateWindow]);

  const loadModels = useCallback(async (force = false) => {
    setLoading(true);
    try {
      const [vRes, iRes, tRes, aRes] = await Promise.allSettled([
        fetchVideoModels(),
        fetchImageModels(force),
        analysisApi.getTtsModels(force),
        analysisApi.getAvailableModels(),
      ]);

      if (vRes.status === 'fulfilled' && Array.isArray(vRes.value)) {
        setVideoModels(vRes.value);
      }
      if (iRes.status === 'fulfilled' && Array.isArray(iRes.value)) {
        setImageModels(iRes.value);
      }
      if (tRes.status === 'fulfilled' && Array.isArray(tRes.value)) {
        setTtsModels(tRes.value);
      }
      if (aRes.status === 'fulfilled' && Array.isArray(aRes.value)) {
        setAnalysisModels(aRes.value);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadModels(false);
  }, [loadModels, isAuthenticated]);

  const allModels = useMemo<UnifiedHubModel[]>(
    () => [
      ...videoModels.map(mapVideoModel),
      ...imageModels.map(mapImageModel),
      ...ttsModels.map(mapTtsModel),
      ...analysisModels.map(mapAnalysisModel),
    ],
    [videoModels, imageModels, ttsModels, analysisModels],
  );

  const counts = useMemo(
    () => ({
      all: allModels.length,
      video: videoModels.length,
      image: imageModels.length,
      tts: ttsModels.length,
      analysis: analysisModels.length,
    }),
    [allModels.length, videoModels.length, imageModels.length, ttsModels.length, analysisModels.length],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allModels.filter((item) => {
      if (category !== 'all' && item.category !== category) return false;
      if (onlyAvailable && !item.available) return false;
      if (!q) return true;
      return `${item.name} ${item.id} ${item.description} ${item.specs.join(' ')}`
        .toLowerCase()
        .includes(q);
    });
  }, [allModels, category, onlyAvailable, search]);

  const handleCopyId = async (id: string) => {
    try {
      await navigator.clipboard.writeText(id);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="lx-commercial-page h-full overflow-y-auto px-3.5 sm:px-8 pt-4 sm:pt-7 pb-16">
      <div className="max-w-[1200px] mx-auto space-y-5 sm:space-y-6">
        {/* Header */}
        <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1 rounded-full bg-indigo-500/15 text-indigo-400 border border-indigo-400/20">
              <Cpu className="w-3.5 h-3.5" />
              <span>全平台模型目录</span>
            </div>
            <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight">模型广场</h1>
            <p className="text-sm lx-muted">
              集中浏览当前平台已启用的视频、图片、语音与智能分析模型，查看价格与规格并一键直达创作工作台。
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              onClick={() => void loadModels(true)}
              disabled={loading}
              className="lx-pill px-3.5 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>刷新列表</span>
            </button>
            <Link
              to="/app/docs?tab=models"
              className="lx-pill px-3.5 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Code2 className="w-3.5 h-3.5" />
              <span>开发者 API 模型</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </header>

        {!isAuthenticated && (
          <div className="lx-composer rounded-2xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 lx-muted">
              <Sparkles className="w-4 h-4 text-indigo-400 shrink-0" />
              <span>当前正在浏览公开模型目录；登录后可查看账号专属定价及智能分析 / 语音模型。</span>
            </div>
            <button
              type="button"
              onClick={() => openLoginModal('/app/models')}
              className="lx-send-btn px-3.5 py-1.5 rounded-full text-xs font-medium shrink-0 cursor-pointer"
            >
              立即登录
            </button>
          </div>
        )}

        {/* Filter & Search Bar */}
        <section className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 sm:gap-2 flex-nowrap overflow-x-auto [&::-webkit-scrollbar]:hidden pb-0.5" role="tablist" aria-label="模型分类">
            {(
              [
                { id: 'all', label: '全部模型' },
                { id: 'video', label: '视频生成' },
                { id: 'image', label: '图片生成' },
                { id: 'tts', label: '语音合成' },
                { id: 'analysis', label: '智能分析' },
              ] as const
            ).map((tab) => {
              const active = category === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setCategory(tab.id)}
                  className={`lx-pill px-3.5 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                    active ? 'is-active' : ''
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="opacity-70 tabular-nums">{counts[tab.id]}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5 flex-wrap">
            <div className="inline-flex items-center rounded-xl p-0.5 lx-composer" role="group" aria-label="成功率统计时间段">
              {SUCCESS_RATE_WINDOWS.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => setRateWindow(w.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                    rateWindow === w.id
                      ? 'bg-indigo-500/15 text-indigo-500'
                      : 'lx-muted hover:text-current'
                  }`}
                >
                  {w.label}
                </button>
              ))}
            </div>

            <label className="inline-flex items-center gap-1.5 text-xs lx-muted cursor-pointer select-none shrink-0">
              <input
                type="checkbox"
                checked={onlyAvailable}
                onChange={(e) => setOnlyAvailable(e.target.checked)}
                className="rounded border-white/20"
              />
              <span>仅看可用</span>
            </label>

            <div className="lx-composer rounded-xl px-3 py-1.5 flex items-center gap-2 w-full sm:w-auto sm:min-w-[260px]">
              <Search className="w-3.5 h-3.5 lx-muted shrink-0" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="搜索模型"
                placeholder="搜索模型名称、ID 或特性..."
                className="w-full bg-transparent text-xs outline-none placeholder:opacity-55"
              />
            </div>
          </div>
        </section>

        {/* Model Grid */}
        {loading && allModels.length === 0 ? (
          <div className="lx-card rounded-2xl p-12 flex flex-col items-center justify-center gap-3 text-sm lx-muted">
            <RefreshCw className="w-6 h-6 animate-spin" />
            <span>正在加载全平台模型目录...</span>
          </div>
        ) : filtered.length === 0 ? (
          <div className="lx-card rounded-2xl p-12 flex flex-col items-center justify-center gap-3 text-center">
            <Cpu className="w-8 h-8 lx-muted opacity-60" />
            <div className="text-sm font-medium">
              {allModels.length === 0 ? '暂无已开放的模型' : '未找到匹配的模型'}
            </div>
            <p className="text-xs lx-muted max-w-sm">
              {allModels.length === 0
                ? '请联系管理员在后台启用对应模型或检查网络连接后刷新。'
                : '可以尝试更换关键词、取消“仅看可用”或切换其他分类。'}
            </p>
            {(search || category !== 'all' || onlyAvailable) && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setCategory('all');
                  setOnlyAvailable(false);
                }}
                className="lx-pill px-4 py-1.5 rounded-full text-xs cursor-pointer"
              >
                重置筛选条件
              </button>
            )}
          </div>
        ) : (
          <section
            aria-label="模型广场列表"
            className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4"
          >
            {filtered.map((item) => {
              const meta = CATEGORY_META[item.category];
              const Icon = meta.icon;
              return (
                <article
                  key={item.key}
                  className="lx-card rounded-2xl p-4 flex flex-col justify-between gap-4 transition-all"
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium border ${meta.badgeClass}`}
                      >
                        <Icon className="w-3 h-3" />
                        {meta.label}
                      </span>

                      <span
                        className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${
                          item.available ? 'text-emerald-400' : 'lx-muted'
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            item.available ? 'bg-emerald-400' : 'bg-zinc-500'
                          }`}
                        />
                        {item.available ? '可用' : '暂不可用'}
                      </span>
                    </div>

                    <div>
                      <h2 className="text-[15px] font-semibold leading-snug">{item.name}</h2>
                      <div className="mt-1 flex items-center gap-1.5">
                        <code className="text-[11px] lx-muted font-mono truncate max-w-[230px]">
                          {item.id}
                        </code>
                        <button
                          type="button"
                          onClick={() => void handleCopyId(item.id)}
                          aria-label={`复制模型 ID ${item.id}`}
                          className="lx-muted hover:text-current p-0.5 cursor-pointer shrink-0"
                        >
                          {copiedId === item.id ? (
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    <p className="text-xs lx-muted leading-relaxed line-clamp-2 min-h-[32px]">
                      {item.description}
                    </p>

                    {item.specs.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {item.specs.map((spec) => (
                          <span
                            key={spec}
                            className="lx-pill px-2 py-0.5 rounded-md text-[11px]"
                          >
                            {spec}
                          </span>
                        ))}
                      </div>
                    )}

                    <ModelSuccessRateBar summary={successRates[item.id]} window={rateWindow} />
                  </div>

                  <div className="pt-3 border-t lx-border flex items-end justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold tabular-nums">{item.priceText}</div>
                      {item.priceDetail && (
                        <div className="text-[11px] lx-muted truncate" title={item.priceDetail}>
                          {item.priceDetail}
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => navigate(item.targetRoute)}
                      className="lx-pill px-3 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer hover:opacity-90"
                    >
                      <span>{meta.ctaLabel}</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </article>
              );
            })}
          </section>
        )}
      </div>
    </div>
  );
}
