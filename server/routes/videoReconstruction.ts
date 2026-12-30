import { rewriteBatchSize } from '../../shared/screenplay.mjs';
import { rewriteInBatches } from '../reconstruction-demo/script-batches.mjs';
import { publicGenerationReason } from '../../shared/generationErrorPrivacy.js';
import { sourceVideo } from './videoUploads.js';
import { MAX_SOURCE_VIDEO_BYTES } from '../../shared/videoUpload.js';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';
import express, { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { autoEnqueue, installDelivery, uploadOnce } from '../reconstruction-demo/delivery-api.mjs';
import { sendPart } from '../reconstruction-demo/clip.mjs';
import fs from 'node:fs/promises';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { assetFrame, matchingSources } from '../reconstruction-demo/asset-frame.mjs';
import { MAX_REFERENCE_PIXELS, uploadAssetReference } from '../reconstruction-demo/asset-reference.mjs';
import jwt from 'jsonwebtoken';
import { authMiddleware, type AuthRequest } from '../middleware/auth.js';
import { getEnabledPublicModels } from '../services/modelCatalogService.js';
import { getModelSpecification, inspectModelRoutes, selectModelRoutes } from '../services/modelRoutingService.js';
import type { ModelRoute } from '../../shared/modelRouting.js';
import { prepareMediaSubmission } from '../../shared/mediaReferences.js';
import { HAYA_MO_MODEL } from '../../shared/hayaMoVideo.js';
import { ChannelService } from '../services/channelService.js';
import { v6kManualBinding } from '../services/v6kApprovedBindings.js';
import { HM_STUDIO_PRIMARY_VIDEO_MODEL, SI_YUE_TIAN_PRIMARY_VIDEO_MODEL } from '../services/videoFailoverService.js';
import { findHmStudioOverflowPlan } from '../services/hmStudioOverflowChannelService.js';
import { findSiYueTianOverflowPlan, isSiYueTianChannel } from '../services/siYueTianChannelService.js';
import { isSnumomWanVideoModel } from '../../shared/snumomWanNsfw.js';
import { SNUMOM_MUSE_MODEL } from '../../shared/snumomMuse.js';
import { isSnumomWanChannel } from '../services/snumomWanAdapter.js';
import { validateHmStudioAdditionalVideoInput } from '../../shared/hmStudioVideo.js';
import sharp from 'sharp';
import { filterUserModels, assertUserModelAccess } from '../services/userModelAccessService.js';
import { PricingService } from '../services/pricingService.js';
import { mediaUser } from './media.js';
import { normalizeVideoParameters, videoCapabilities } from '../services/videoCapabilities.js';
import { segmentReferenceFiles } from '../reconstruction-demo/segment-media.mjs';
import { buildSegmentVideoPayload, modelSeconds } from '../../shared/segmentGeneration.mjs';
import { assertExpectedVideoCost, quoteVideoRequest } from '../services/videoQuoteService.js';
import { requestPrecisionAnalysis } from '../services/precisionAnalysis.js';
import { runWithTextModelBilling } from '../services/reconstructionBilling.js';
import { extractImportUrl, importVideoFromUrl } from '../services/videoUrlImportService.js';
import {
  analyzeVideoWithWebsiteTextModel,
  findActiveTextChannelsForModel,
  rewriteScriptWithWebsiteTextModel, requestStoryJSON,
} from '../services/reconstructionTextAnalysisService.js';
import {
  auditReconstructionStoryboard,
  fixLowScoreShotsWithSkill,
} from '../services/studioSkillService.js';
import { sqlite } from '../db/index.js';
import { env } from '../config/env.js';
// @ts-ignore
import { createStore } from '../reconstruction-demo/store.mjs';
// @ts-ignore
import { styles, generationModels, cameraMovements, aspectRatios, audioModes } from '../reconstruction-demo/fixtures.mjs';
// @ts-ignore
import { fixtureRoot, createWorker, prepareReference, taskFile, videoFrameFile } from '../reconstruction-demo/worker.mjs';
// @ts-ignore
import { ffmpeg, probe, detectAspectRatio } from '../reconstruction-demo/media.mjs';
// @ts-ignore
import { analysisSettings } from '../reconstruction-demo/analysis-settings.mjs';
// @ts-ignore
import { websiteAnalysisCatalog } from '../reconstruction-demo/website-analysis-catalog.mjs';

const dataDir = path.resolve(process.cwd(), 'data/reconstruction-demo');
mkdirSync(dataDir, { recursive: true });
const appDbPath = path.resolve(process.cwd(), 'data/app.db');

// Only publish the dimensions used by the segment planner. Never include
// channel identities, internal models, prices paid to providers or credentials.
function publicRouteLimits(route: ModelRoute) {
  const { duration, minImages, maxImages, maxReferences, ratios, resolutions } = route.limits;
  const promptMax = route.muye?.promptMaxLength ?? route.apipath?.maxPromptChars
    ?? (route.upstreamModel === HAYA_MO_MODEL ? 45_000 : undefined);
  return { duration, minImages, maxImages, maxReferences, ratios, resolutions, promptMax };
}

function legacyVideoAvailable(model: string, options: {resolution:string;seconds:number;imageCount:number},
  activeChannels = ChannelService.getActiveChannels()) {
  const channels = ChannelService.findChannelsForModel(model, activeChannels);
  const overflow = { ...options, requestedModel: model, videoCount: 0, audioCount: 0 };
  if (model === SI_YUE_TIAN_PRIMARY_VIDEO_MODEL)
    return channels.some(isSiYueTianChannel) || !!findSiYueTianOverflowPlan(overflow);
  if (model === SNUMOM_MUSE_MODEL || isSnumomWanVideoModel(model))
    return channels.some(isSnumomWanChannel);
  return channels.length > 0 || (model === HM_STUDIO_PRIMARY_VIDEO_MODEL && !!findHmStudioOverflowPlan(overflow, [], activeChannels));
}

function buildDynamicCatalog(userId?: number | null) {
  const realTextSource = filterUserModels(userId ?? undefined, getEnabledPublicModels('text'))
    .filter(m => findActiveTextChannelsForModel(m.modelId).length > 0);
  const realImageSource = filterUserModels(userId ?? undefined, getEnabledPublicModels('image'));
  const realVideoSource = filterUserModels(userId ?? undefined, getEnabledPublicModels('video', userId));
  const allIds = [
    ...realTextSource.map(m => m.modelId),
    ...realImageSource.map(m => m.modelId),
    ...realVideoSource.map(m => m.modelId),
  ];
  const pricingMap = new Map(
    PricingService.getPublicPricingForModels(allIds, userId ?? null).map(p => [p.model, p]),
  );

  const realTexts = realTextSource.map(m => {
    const p = pricingMap.get(m.modelId);
    const rate = p?.unit_price ?? PricingService.calculateCost(m.modelId, 0, 0);
    return {
      id: m.modelId,
      name: (m.displayName || '').trim() || m.modelId,
      tag: '真实渠道',
      description: m.description || '使用本站已启用的文本多模态模型真实拆解视频',
      counts: [1],
      defaultCount: 1,
      rate,
      billingType: p?.billing_type,
      real: true,
    };
  });
  const mockText = {
    id: 'mock-local',
    name: '本地模拟拆解（演示用）',
    tag: '免费模拟',
    description: '不调用真实模型，仅返回固定示例剧本《雨夜来信》',
    counts: [1],
    defaultCount: 1,
    rate: 0,
    real: false,
  };

  const realImages = realImageSource.map(m => {
    const p = pricingMap.get(m.modelId);
    const rate = p?.unit_price ?? PricingService.calculateCost(m.modelId, 0, 0);
    return {
      id: m.modelId,
      name: (m.displayName || '').trim() || m.modelId,
      tag: '真实渠道',
      description: m.description || '主站已启用图像生成渠道（按账本计费）',
      counts: [1, 2, 4],
      defaultCount: 1,
      rate,
      resolutionPrices: p?.resolution_prices || {},
      real: true,
    };
  });

  const videoSpecs = new Map(realVideoSource.map(m => [m.modelId, getModelSpecification(m.modelId)]));
  const activeChannels = videoSpecs.size ? ChannelService.getActiveChannels() : [];
  const realVideos = realVideoSource.map(m => {
    const p = pricingMap.get(m.modelId);
    const rate = p?.unit_price ?? PricingService.calculateCost(m.modelId, 0, 0);
    const resKeys = Object.keys(p?.resolution_prices || {});
    const spec = videoSpecs.get(m.modelId);
    const d = spec?.limits?.duration;
    const allowedSeconds = d
      ? d.mode === 'fixed'
        ? [d.min]
        : d.mode === 'options'
          ? d.values
          : Array.from(
              { length: Math.floor((d.max - d.min) / Math.max(1, d.step || 1)) + 1 },
              (_, index) => d.min + index * Math.max(1, d.step || 1),
            )
      : [5, 10];
    return {
      id: m.modelId,
      name: (m.displayName || '').trim() || m.modelId,
      tag: '真实渠道',
      description: m.description || '主站已启用视频生成渠道（按账本计费）',
      counts: [1, 2],
      defaultCount: 1,
      resolutions: resKeys.length ? resKeys : ['720p', '1080p'],
      allowedSeconds,
      rate,
      resolutionPrices: p?.resolution_prices || {},
      real: true,
    };
  });

  const realImageIds = new Set(realImages.map(m => m.id));
  const realVideoIds = new Set(realVideos.map(m => m.id));
  const mockImages = generationModels.image
    .filter((m: any) => !realImageIds.has(m.id))
    .map((m: any) => ({
      ...m,
      tag: m.tag ? `${m.tag}·模拟` : '本地模拟',
      rate: 0,
      real: false,
    }));
  const mockVideos = generationModels.video
    .filter((m: any) => !realVideoIds.has(m.id))
    .map((m: any) => ({
      ...m,
      tag: m.tag ? `${m.tag}·模拟` : '本地模拟',
      rate: 0,
      real: false,
    }));

  return {
    text: [...realTexts, mockText],
    image: [...realImages, ...mockImages],
    video: [...realVideos, ...mockVideos],
    segments: [...realVideos.map(model => {
      const spec = videoSpecs.get(model.id);
      const caps = videoCapabilities(model.id, spec || null);
      const limits = caps.routingLimits;
      const omniReference = caps.parameterSchema.properties.function_mode?.enum?.includes('omni_reference');
      const routes = spec ? inspectModelRoutes(spec, undefined, activeChannels)
        .filter(item => !item.reasons.length).map(item => publicRouteLimits(item.route))
        : limits && !legacyVideoAvailable(model.id, {
          resolution: limits.resolutions[0], seconds: limits.duration.min, imageCount: 0,
        }, activeChannels) ? [] : undefined;
      const segmentLimits = limits && { ...limits, routes, promptMax: caps.promptMax };
      return { ...model, counts: [1], omniReference,
        // The classic shot picker has a 5/10 s fallback. Do not advertise it for director drafts.
        allowedSeconds: modelSeconds({ segmentLimits }),
        resolutions: limits?.resolutions.length ? limits.resolutions : model.resolutions,
        segmentLimits };
    }), ...generationModels.segments],
    cameraMovements,
    aspectRatios,
    audioModes,
    simulated: realImages.length === 0 && realVideos.length === 0,
    notice: realImages.length || realVideos.length
      ? '支持切换主站真实计费渠道（自动写入资金流水与使用记录）或本地免费模拟预览'
      : '当前未启用主站真实生图/视频渠道，使用本地模拟素材（0 元）',
  };
}

function detectImageMime(buf: Buffer, fallback = 'image/png'): string {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  return fallback;
}

async function fileToDataUrl(filePath: string, fallbackMime = 'image/png'): Promise<string> {
  const buf = await fs.readFile(filePath);
  const mime = detectImageMime(buf, fallbackMime);
  return `data:${mime};base64,${buf.toString('base64')}`;
}

async function segmentPayload(project: string, input: any) {
  const files = await segmentReferenceFiles(store, { project }, input);
  const references: string[] = [];
  for (const file of files) {
    try {
      // Verify the real file, without publishing or transcoding the submitted image.
      await sharp(file, { failOn: 'error', limitInputPixels: MAX_REFERENCE_PIXELS }).resize(1, 1).raw().toBuffer();
    } catch {
      throw store.error('第 ' + (references.length + 1) + ' 张分段参考图无法解码，请检查资产', 422);
    }
    references.push(await fileToDataUrl(file));
  }
  return buildSegmentVideoPayload(input, references);
}

// A quote must not publish user media, allocate a job or advance a round-robin
// cursor. In particular /api/video/validate prepares public images for HM.
async function preflightSegment(project: string, input: any, userId: number, expectedCost?: number) {
  const unit = quoteVideoRequest({ model: input.modelId, video_length: input.duration, resolution: input.resolution }, userId);
  assertExpectedVideoCost({ expectedCost }, unit.cost);
  const payload = await segmentPayload(project, input);
  const spec = getModelSpecification(unit.model);
  normalizeVideoParameters(payload, videoCapabilities(unit.model, spec || null).parameterSchema);
  const binding = v6kManualBinding(sqlite, unit.model);
  if (spec) {
    const { specificationRequest, normalizeConfiguredFunAiBody } = await import('../services/specificationGenerationService.js');
    const { validateSpecificationVideoParameters } = await import('../services/specificationAdapters.js');
    const body = { ...payload, model: spec.modelId, expectedCost };
    if (spec.routes.some(route => route.funai)) normalizeConfiguredFunAiBody(body, 'video');
    if (spec.routes.some(route => route.snumom)) {
      const { normalizeConfiguredSnumomBody } = await import('../services/snumomConfiguredExecution.js');
      normalizeConfiguredSnumomBody(body);
    }
    const { normalizeZhiyingRequest } = await import('../services/zhiyingVideoExecution.js');
    normalizeZhiyingRequest(body, spec.limits.defaultSeconds);
    const request = specificationRequest(body, 'video', '', !!binding);
    const candidates = selectModelRoutes(spec, request.input);
    if (!candidates.length) throw store.error('当前没有同时支持本段时长、画幅、分辨率和参考图数量的线路', 422);
    if (binding && candidates.some(c => c.route.channelId !== binding.channelId || c.route.upstreamModel !== binding.upstreamModel))
      throw store.error('当前线路与视频规格的映射不一致', 503);
    // Selection can traverse any of the matching lines during failover.
    for (const { route } of candidates) {
      const max = publicRouteLimits(route).promptMax;
      if (max && Array.from(request.prompt).length > max) throw store.error('当前匹配线路的导演稿上限为 ' + max + ' 字符', 422);
    }
    if (candidates.some(c => c.route.upstreamModel === SNUMOM_MUSE_MODEL) && unit.billingType !== 'per_call')
      throw store.error('当前视频线路需要按次配置售价', 422);
    validateSpecificationVideoParameters(request, candidates);
  } else {
    if (binding) throw store.error('该视频型号缺少对应的线路规格', 503);
    const model = unit.model;
    const refs = payload.reference_images;
    prepareMediaSubmission(payload.prompt, { images: refs, videos: [], audios: [] }, 0, true);
    const options = { requestedModel: model, resolution: unit.resolution, seconds: unit.seconds,
      imageCount: refs.length, videoCount: 0, audioCount: 0 };
    if (!legacyVideoAvailable(model, options)) throw store.error('当前视频模型没有适用的生成线路', 503);
    const problem = validateHmStudioAdditionalVideoInput(model, { ...options, ratio: input.aspectRatio,
      functionMode: payload.function_mode, hasFirstFrame: false, hasLastFrame: false });
    if (problem) throw store.error(problem, 422);
  }
  return { cost: unit.cost, payload };
}

type LinkedAsset = { name: string; kind?: string; appearance?: string };

function assetInstructions(assets?: LinkedAsset[]) {
  if (!assets?.length) return '';
  const categories: Record<string, string> = { person: '人物', scene: '场景', product: '商品', prop: '道具' };
  return '\n【本镜资产设定】若旧稿、原片与以下设定冲突，外观、场景和材质以这些设定和对应参考图为准。遵循镜头中的可见范围。\n' +
    assets.map(a => [categories[a.kind || 'person'], a.name, a.appearance].filter(Boolean).join(' · ')).join('\n');
}

export function buildReconstructionImagePayload(params: {
  kind: 'role' | 'frame';
  modelId: string;
  prompt: string;
  aspectRatio?: string;
  style?: string;
  styleName?: string;
  roleName?: string;
  attachedRoleNames?: string[];
  assetKind?: string;
  previousPortrait?: boolean;
  linkedAssets?: LinkedAsset[];
  hasOriginalFrame?: boolean;
  referenceImages: string[];
}) {
  const {
    kind,
    modelId,
    prompt,
    aspectRatio,
    style,
    styleName,
    roleName,
    attachedRoleNames = [],
    hasOriginalFrame = false,
    referenceImages,
  } = params;
  const roleNameHint = roleName ? `目标主体为「${roleName}」。` : '';
  const stylePrefix = style && style !== 'original' && styleName ? `【${styleName}画风】` : '';
  let styledPrompt: string;
  if (kind === 'role' && params.previousPortrait) {
    if (!referenceImages.length) throw new Error('缺少已锁定的上一阶段人物图');
    styledPrompt = stylePrefix + '参考图为同一人物上一阶段的已锁定肖像。保持脸型、五官比例与辨识特征，' +
      '只按本阶段设定改变状态、服装和发型。生成单人定妆照，禁止两人同框或前后对比拼图。' + roleNameHint + prompt;
  } else if (kind === 'role' && params.assetKind && params.assetKind !== 'person') {
    const brief = {
      scene: '制作完整场景空镜，保留空间布局、建筑、材质、光照和景深，不添加人物、商品、字幕或人物倒影。',
      vehicle: '制作载具参考图，完整展示同一辆车的车身、车窗、车轮和内饰配色，车内外无人，无自造车牌或文字。',
      product: '制作单件商品标准图，准确保持包装、标识、配色、比例与材质，禁止虚构文字或添加人物。',
    }[params.assetKind] || '制作单件道具参考图，完整展示结构、材质、比例和使用痕迹，背景干净，不添加人物。';
    styledPrompt = stylePrefix + brief + (referenceImages.length ? '参考所附图片，以最新描述为准。' : '') + roleNameHint + prompt;
  } else if (kind === 'role' && !hasOriginalFrame) {
    styledPrompt = stylePrefix + (referenceImages.length ? '以上传的参考图锁定五官、体型与辨识特征。' : '') +
      '生成干净的单人定妆立绘，单主体居中，禁止分屏或双人拼图。' + roleNameHint + prompt;
  } else if (kind === 'role') {
    styledPrompt = stylePrefix
      ? `请参考所附原片参考图中的人物/主体五官、体型与辨识特征，将其重绘为${stylePrefix}的干净单人定妆立绘（单主体居中、完整画面、禁止分屏拼图或双人对比）。${roleNameHint}${prompt}`
      : referenceImages.length
        ? `请严格参考所附原片参考图中的真实角色外貌、画风、3D/渲染质感、配色与服装细节，生成干净的单人定妆立绘（单主体居中、保持与原片高度一致、禁止分屏拼图或双人对比）。${roleNameHint}${prompt}`
        : `生成干净的单人定妆立绘（单主体居中、禁止分屏拼图）：${roleNameHint}${prompt}`;
  } else {
    let refGuidance = '';
    if (attachedRoleNames.length > 0 && hasOriginalFrame) {
      refGuidance = `前 ${attachedRoleNames.length} 张参考图为本镜头出场主体的锁定形象（${attachedRoleNames.join('、')}），最后 1 张参考图为原片镜头构图参考。请严格保持与锁定主体参考图的人物/主体外观、五官、体型、服装、配色和材质高度一致，并参考原片构图与机位生成本镜头首帧：`;
    } else if (attachedRoleNames.length > 0) {
      refGuidance = `所附 ${attachedRoleNames.length} 张参考图为本镜头出场主体的锁定形象（${attachedRoleNames.join('、')}）。请严格保持与锁定主体参考图的人物/主体外观、五官、体型、服装、配色和材质高度一致，生成本镜头首帧：`;
    } else if (hasOriginalFrame) {
      refGuidance = '请参考所附原片镜头构图与画风质感，生成本镜头首帧：';
    }
    styledPrompt = `${stylePrefix}${refGuidance}${prompt}`;
  }
  return {
    model: modelId,
    prompt: styledPrompt + assetInstructions(params.linkedAssets),
    aspect_ratio: aspectRatio || '9:16',
    n: 1,
    reference_images: referenceImages,
  };
}

export function buildReconstructionVideoPayload(params: {
  modelId: string;
  prompt: string;
  aspectRatio?: string;
  resolution?: string;
  duration?: number;
  frameDataUrl: string;
  sourceAssetName?: string;
  cameraName?: string;
  styleName?: string;
  style?: string;
  characterAnchors?: string[];
  linkedAssets?: LinkedAsset[];
  characterNames?: string[];
  sceneName?: string;
  caption?: string;
  audio?: string;
}) {
  const basePrompt = params.prompt.trim();
  const isStructured = basePrompt.includes('镜头1 ｜') || basePrompt.includes('【连贯多镜叙事') || basePrompt.includes('【分段时间轴');
  let finalPrompt = basePrompt;
  if (!isStructured) {
    const durLabel = Number(params.duration) > 0 ? Number(params.duration).toFixed(1) : '5.0';
    const shortNames = params.characterNames?.length
      ? params.characterNames
      : (params.characterAnchors || []).map(a => a.split(/[（(]/)[0].trim()).filter(Boolean);
    const camPrefix = params.cameraName && params.cameraName !== '自动运镜' && !basePrompt.includes(params.cameraName)
      ? `${params.cameraName}，`
      : '';
    const stylePrefix = params.style && params.style !== 'original' && params.styleName
      ? `【${params.styleName}画风】`
      : '';
    const dialoguePart = params.caption?.trim() && !basePrompt.includes(params.caption.trim())
      ? `，人物开口说道：“${params.caption.trim()}”（对白口型同步）`
      : '';
    const lines: string[] = [];
    if (shortNames.length) lines.push(`主体：${shortNames.join('、')}`);
    if (params.sceneName?.trim()) lines.push(`场景：${params.sceneName.trim()}`);
    lines.push('音乐：根据画面氛围生成匹配的背景音乐与对应音效');
    lines.push('参考：@图片1 作为首帧');
    lines.push(`镜头1 ｜ 0.0-${durLabel}s ｜ ${stylePrefix}${camPrefix}${basePrompt}${dialoguePart}`);
    finalPrompt = lines.join('\n');
  }
  if (params.sourceAssetName) {
    const reference = '参考：@图片1 为「' + params.sourceAssetName + '」的外观参考，依据下文的场景、构图与动作生成镜头。';
    finalPrompt = finalPrompt.includes('参考：@图片1 作为首帧')
      ? finalPrompt.replace('参考：@图片1 作为首帧', () => reference) : reference + '\n' + finalPrompt;
  }
  return {
    model: params.modelId,
    prompt: finalPrompt + assetInstructions(params.linkedAssets),
    aspect_ratio: params.aspectRatio || '9:16',
    resolution: params.resolution || '720p',
    video_length: params.duration,
    reference_images: [params.frameDataUrl],
  };
}

async function copyUrlToFile(resultUrl: string, destFile: string, token: string) {
  if (resultUrl.startsWith('data:')) {
    const m = resultUrl.match(/^data:[^;]+;base64,(.+)$/);
    if (!m) throw new Error('无效的 data URL 结果');
    await fs.writeFile(destFile, Buffer.from(m[1], 'base64'));
    return;
  }
  const origin = 'http://127.0.0.1:' + env.PORT;
  const url = new URL(resultUrl, origin);
  const res = await fetch(url, {
    signal: AbortSignal.timeout(60_000),
    ...(url.origin === origin ? { headers: { Authorization: 'Bearer ' + token } } : {}),
  });
  if (!res.ok) throw new Error(`下载生成结果失败 (HTTP ${res.status})`);
  if (!res.body) throw new Error('成品下载响应为空');
  await pipeline(Readable.fromWeb(res.body as any), createWriteStream(destFile));
}

async function pollExistingContent(contentId: number, token: string): Promise<string> {
  for (let attempt = 0; attempt < 360; attempt++) {
    const res = await fetch(`http://127.0.0.1:${env.PORT}/api/contents/${contentId}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    if (!res) {
      await new Promise(resolve => setTimeout(resolve, 4_000));
      continue;
    }
    const content: any = await res.json().catch(() => ({}));
    if (res.ok && content.status === 'completed' && content.resultUrl) return content.resultUrl;
    if (res.ok && content.status === 'failed') {
      throw Object.assign(new Error(content.metadata?.error || content.error || '原生成记录已失败'), { taskStatus: 'failed' });
    }
    if (res.ok && (content.status === 'review' || content.metadata?.requiresReview)) {
      throw Object.assign(new Error('原生成任务回执待核实，已冻结预扣并禁止自动重发'), { taskStatus: 'needs_review' });
    }
    await new Promise(resolve => setTimeout(resolve, 4_000));
  }
  throw Object.assign(new Error('生成任务查询超时，已转入待核实，不会重复提交'), { taskStatus: 'needs_review' });
}

async function consumeInternalSse(
  endpoint: string,
  token: string,
  body: Record<string, any>,
  resultField: 'imageUrl' | 'videoUrl',
  onContentCreated: (contentId: number) => void,
): Promise<string> {
  let contentId = 0;
  const response = await fetch(`http://127.0.0.1:${env.PORT}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(7_200_000),
  });
  if (!response.ok) {
    const payload: any = await response.json().catch(() => ({}));
    const id = Number(payload.contentId);
    if (Number.isSafeInteger(id) && id > 0) {
      onContentCreated(id);
      return pollExistingContent(id, token);
    }
    const rejected = [400,401,402,403,413,422,429].includes(response.status) && typeof payload.error === 'string';
    throw Object.assign(new Error(payload.error || '提交生成失败 (HTTP ' + response.status + ')'), {
      taskStatus: rejected ? 'failed' : 'needs_review',
    });
  }
  const reader = response.body?.getReader();
  if (!reader) {
    throw Object.assign(new Error('生成服务未返回任务流，请核实原记录'), { taskStatus: 'needs_review' });
  }
  const decoder = new TextDecoder();
  let buffer = '';
  let lastResult = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      if (!line.startsWith('data: ') || line === 'data: [DONE]') continue;
      let event: any = {};
      try { event = JSON.parse(line.slice(6)); } catch { continue; }
      if (Number.isSafeInteger(Number(event.contentId)) && Number(event.contentId) > 0 && !contentId) {
        contentId = Number(event.contentId);
        onContentCreated(contentId);
      }
      if (event.type === 'error') {
        if (contentId) return await pollExistingContent(contentId, token);
        throw Object.assign(new Error(event.message || '生成服务未提供错误详情'), {
          taskStatus: event.requiresReview ? 'needs_review' : 'failed',
        });
      }
      if (event[resultField]) lastResult = event[resultField];
      if (resultField === 'imageUrl' && Array.isArray(event.imageUrls) && event.imageUrls[0]) {
        lastResult = event.imageUrls[0];
      }
    }
  }
  if (lastResult) return lastResult;
  if (contentId) return await pollExistingContent(contentId, token);
  throw Object.assign(new Error('生成连接中断且未收到明确结果，请核对使用记录'), { taskStatus: 'needs_review' });
}

const store = createStore(dataDir, {
  // Keep the original receipt in SQLite for reconciliation. Only the model
  // selected on this site and the sanitized error belong in project responses.
  presentTask(item: any) {
    if (item.error) item.error = publicGenerationReason(item.error);
    if (item.evidence) {
      const { mode, transportMode, shots, duration } = item.evidence;
      item.evidence = { mode, transportMode, shots, duration };
    }
    for (const key of ['baseUrl','apiKey','upstreamModel','channelId','dispatchStarted']) delete item.input[key];
  },
});
const settings = analysisSettings(store, websiteAnalysisCatalog(appDbPath));
store.configureAnalysis(settings);
store.configureModels(() => buildDynamicCatalog(null));

const worker = createWorker(store, {
  requestModel: requestPrecisionAnalysis,
  settings,
  async externalExecutor({ task, input, state, directory, temp }: any) {
    if (input.mode === 'real' && task.kind === 'analysis') {
      if (existsSync(path.join(directory, task.id + '.receipt.json'))) return false;
      throw Object.assign(new Error('旧版分析任务需核实原项目归属和计费，未重新提交'), { taskStatus: 'needs_review' });
    }
    if (task.kind === 'analysis' && input.mode === 'website-text' && input.modelId) {
      const source = path.join(directory, 'source.mp4');
      const receipt = path.join(directory, `${task.id}.receipt.json`);
      const ownerId = Number(state.userId || 0);
      const updateTaskProgress = (message: string, percent: number) => {
        store.sql
          .prepare("UPDATE tasks SET input=json_set(input,'$.progressMessage',?,'$.progressPercent',?) WHERE id=?")
          .run(message, Math.max(0, Math.min(100, Math.round(percent))), task.id);
      };
      updateTaskProgress(`正在启动 ${input.model || input.modelId} 视频拆解任务…`, 5);
      const result = await runWithTextModelBilling(
        ownerId,
        input.modelId,
        `一键复刻拉片拆解 (${input.modelId})`,
        20_000,
        4_000,
        async markSubmitted => {
          const analysisRes = await analyzeVideoWithWebsiteTextModel({
            modelId: input.modelId,
            sourcePath: source,
            receiptPath: receipt,
            videoTitle: state.title || '',
            onProgress(p) {
              updateTaskProgress(p.message, p.percent);
            },
            markSending() {
              markSubmitted();
              store.sql
                .prepare("INSERT INTO analysis_attempts(task_id,phase) VALUES (?,'sending') ON CONFLICT(task_id) DO UPDATE SET phase='sending'")
                .run(task.id);
            },
          });
          return { result: analysisRes, usage: analysisRes.usage };
        },
        { taskId: task.id, projectId: task.project },
      );
      store.sql
        .prepare("UPDATE analysis_attempts SET phase='received',evidence=? WHERE task_id=?")
        .run(JSON.stringify(result.evidence), task.id);
      const totalShots = result.plan.shots.length;
      for (let i = 0; i < totalShots; i++) {
        const shot = result.plan.shots[i];
        const pct = 80 + Math.round(((i + 1) / Math.max(1, totalShots)) * 18);
        updateTaskProgress(`4/4 正在截取原片分镜参考帧 (${i + 1}/${totalShots})…`, pct);
        const span = Math.max(0, Number(shot.end) - Number(shot.start));
        const stableTs = Number((Number(shot.start) + Math.min(0.4, span * 0.25)).toFixed(2));
        await ffmpeg([
          '-ss', String(stableTs),
          '-i', source,
          '-frames:v', '1',
          '-vf', 'scale=720:-2',
          '-threads', '1',
          path.join(directory, `original-${shot.id}.png`),
        ]);
      }
      updateTaskProgress('拆解完成，正在打开剧本与分镜工作台…', 100);
      store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(result.plan), task.project);
      return true;
    }

    if (!input.real || !['role', 'frame', 'video'].includes(task.kind)) return false;
    const ownerId = Number(state.userId || 0);
    const user = sqlite.prepare('SELECT id, role, org_id FROM users WHERE id=? AND is_active=1').get(ownerId) as any;
    if (!user) throw new Error('请先登录有效账号后再使用真实计费渠道生成');
    const token = jwt.sign({ userId: user.id, role: user.role, orgId: user.org_id || null }, env.JWT_SECRET, { expiresIn: '2h' });

    // Recovery path: if contentId was already created before a restart, never re-submit!
    if (input.contentId) {
      const url = await pollExistingContent(Number(input.contentId), token);
      await copyUrlToFile(url, temp, token);
      return true;
    }

    const markDispatch = () => {
      store.sql.prepare("UPDATE tasks SET input=json_set(input,'$.dispatchStarted',1) WHERE id=?").run(task.id);
    };
    const recordContentId = (contentId: number) => {
      store.sql.prepare("UPDATE tasks SET input=json_set(input,'$.contentId',?) WHERE id=?").run(contentId, task.id);
    };

    if (task.kind === 'role' || task.kind === 'frame') {
      const referenceImages: string[] = [];
      const attachedRoleNames: string[] = [];
      let hasOriginalFrame = false;
      if (task.kind === 'role' && input.referenceTask) {
        const referenceSlot = input.referenceRoleId || task.slot;
        if (input.referenceRoleId) {
          const role = state.plan.characters.find((c: any) => c.id === task.slot);
          const previous = state.assets.role[referenceSlot];
          if (role?.faceFrom !== referenceSlot || !previous?.confirmed || previous.id !== input.referenceTask) {
            throw new Error('上一阶段人物图已更换，请重新生成');
          }
        }
        const row = store.sql.prepare("SELECT * FROM tasks WHERE id=? AND project=? AND kind='role' AND slot=? AND status='completed'")
          .get(input.referenceTask, task.project, referenceSlot);
        if (!row || !existsSync(taskFile(store, row))) throw new Error('已锁定的资产参考图不可用，请重新上传或生成');
        referenceImages.push(await fileToDataUrl(taskFile(store, row)));
      } else if (task.kind === 'role') {
        const candidateShots = matchingSources(state.plan, input.roleId)
          .filter((shot: any) => !input.sourceShots || input.sourceShots.includes(shot.id));
        for (const shot of candidateShots) {
          if (referenceImages.length >= 2) break;
          const origFile = state.plan.delivery ? await assetFrame(directory, shot)
            : path.join(directory, `original-${shot.id}.png`);
          if (existsSync(origFile)) {
            referenceImages.push(await fileToDataUrl(origFile));
            hasOriginalFrame = true;
          }
        }
      } else if (task.kind === 'frame') {
        for (const ref of input.roles || []) {
          const roleRow = store.sql.prepare("SELECT * FROM tasks WHERE id=? AND project=? AND kind='role' AND slot=? AND status='completed'")
            .get(ref.taskId, task.project, ref.slot);
          if (!roleRow || !existsSync(taskFile(store, roleRow))) throw new Error('找不到已确认的资产图，请检查「' + ref.name + '」');
          referenceImages.push(await fileToDataUrl(taskFile(store, roleRow)));
          if (ref.name) attachedRoleNames.push(ref.name);
        }
        const origFile = input.original && path.join(directory, `original-${input.original}.png`);
        if (origFile && existsSync(origFile)) {
          referenceImages.push(await fileToDataUrl(origFile));
          hasOriginalFrame = true;
        }
      }

      const roleCharacter = task.kind === 'role'
        ? (state.plan?.characters || []).find((c: any) => c.id === input.roleId)
        : null;
      const imagePayload = buildReconstructionImagePayload({
        kind: task.kind,
        modelId: input.modelId,
        prompt: input.prompt,
        aspectRatio: state.aspectRatio || '9:16',
        style: input.style,
        styleName: input.styleName,
        roleName: input.name || roleCharacter?.name,
        assetKind: input.assetType || input.assetKind || roleCharacter?.kind,
        previousPortrait: Boolean(input.referenceRoleId),
        linkedAssets: input.linkedAssets || input.roles,
        attachedRoleNames,
        hasOriginalFrame,
        referenceImages,
      });
      markDispatch();
      const resultUrl = await consumeInternalSse(
        '/api/image-gen/generate',
        token,
        imagePayload,
        'imageUrl',
        recordContentId,
      );
      await copyUrlToFile(resultUrl, temp, token);
      return true;
    }

    if (task.kind === 'video') {
      let videoPayload;
      if (input.segment) {
        // The account, prices or eligible routes may have changed while queued.
        // Do this before marking dispatch so a local failure is safe to retry.
        const checked = await preflightSegment(task.project, input, ownerId, input.expectedCost);
        videoPayload = { ...checked.payload, expectedCost: checked.cost };
      } else {
        const frameFile = videoFrameFile(store, task, input);
        const frameDataUrl = await fileToDataUrl(frameFile);
        const shotObj = (state.plan?.shots || []).find((s: any) => s.id === String(task.slot));
        const charMap = new Map<string, any>((state.plan?.characters || []).map((c: any) => [c.id, c]));
        const linkedAssets: LinkedAsset[] = input.linkedAssets || (shotObj?.characters || []).map((id: string) => charMap.get(id)).filter(Boolean);
        const characterNames = linkedAssets.filter(a => a.kind !== 'scene').map(a => a.name);
        const sceneName = linkedAssets.find(a => a.kind === 'scene')?.name ||
          (typeof shotObj?.scene === 'string' ? shotObj.scene.split(/[·，,]/)[0]?.trim() : '');
        videoPayload = buildReconstructionVideoPayload({
          modelId: input.modelId,
          prompt: input.prompt,
          aspectRatio: state.aspectRatio || '9:16',
          resolution: input.resolution || '720p',
          duration: input.duration,
          frameDataUrl,
          sourceAssetName: input.frameSource === 'asset' ? charMap.get(input.assetId)?.name : undefined,
          cameraName: input.cameraName,
          style: input.style,
          styleName: input.styleName,
          linkedAssets,
          characterNames,
          sceneName,
          caption: shotObj?.caption,
          audio: shotObj?.audio,
        });
      }
      markDispatch();
      const resultUrl = await consumeInternalSse(
        '/api/video/generate',
        token,
        videoPayload,
        'videoUrl',
        recordContentId,
      );
      await copyUrlToFile(resultUrl, temp, token);
      return true;
    }

    return false;
  },
});

let samplePathPromise: Promise<string> | null = null;
function getSamplePath() {
  if (!samplePathPromise) samplePathPromise = prepareReference(dataDir);
  return samplePathPromise;
}
worker.start();

function assertProjectAccess(state: any, req: AuthRequest) {
  if (req.userId && state.userId === req.userId) return;
  // Cross-owner admin access is read-only, including legacy projects.
  if (['GET', 'HEAD'].includes(req.method) && req.userId && ['admin', 'super_admin'].includes(req.userRole || '')) return;
  throw store.error('无权访问此复刻项目', 403);
}

const router = Router();
const upload = multer({ dest: dataDir, limits: { files: 1, fileSize: 150 * 1024 ** 2 } });
const wrap = (handler: (req: AuthRequest, res: Response) => Promise<any> | any) =>
  (req: Request, res: Response, next: NextFunction) =>
    Promise.resolve().then(() => handler(req as AuthRequest, res)).catch(next);



router.get('/health', (_req, res) => {
  res.json({
    ok: true,
    mode: settings.get().selected.mode === 'real' ? 'third-party-analysis' : 'local-simulation',
    externalCalls: (store.sql.prepare('SELECT count(*) AS count FROM analysis_attempts').get() as any)?.count ?? 0,
  });
});

router.get('/styles', (_req, res) => res.json(styles));
router.use('/fixtures', express.static(fixtureRoot));

router.get('/sample.mp4', wrap(async (_req, res) => {
  const sample = await getSamplePath();
  res.type('video/mp4').sendFile(sample, { cacheControl: false });
}));

// Both mounts share this guard. Media elements use the existing HttpOnly session.
router.use((req: AuthRequest, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.vary('Authorization');
  res.vary('Cookie');
  if (['GET', 'HEAD'].includes(req.method) && !req.headers.authorization &&
      /^\/(?:media\/[^/]+|projects\/[^/]+\/(?:source|original\/[^/]+|delivery\/(?:clip\/\d+|archive)))\/?$/.test(req.path)) {
    const userId = mediaUser(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    req.userId = userId;
    req.userRole = (sqlite.prepare('SELECT role FROM users WHERE id=?').get(userId) as any)?.role;
    return next();
  }
  return authMiddleware(req, res, next);
});

installDelivery(router, '', store, wrap, assertProjectAccess, {
  worker, authorizeModel: (model:string, req:AuthRequest) => assertUserModelAccess(req.userId, model),
  async runStoryModel({ modelId, prompt, index, count, markSending, purpose }:any, req:AuthRequest, project:any) {
    const available = buildDynamicCatalog(req.userId ?? null).text.some((m:any) => m.real && m.id === modelId);
    if (!available) throw store.error('所选文本模型不可用，请重新选择',422);
    assertUserModelAccess(req.userId,modelId);
    const label = purpose === 'suggest' ? '改编建议' : `剧情改编 ${index+1}/${count}`;
    return runWithTextModelBilling(req.userId!,modelId,`${label} (${modelId})`,12_000,8_000,
      async markSubmitted => {
        const { parsed, usage } = await requestStoryJSON({
          modelId, promptText:prompt, markSending:()=>{markSending();markSubmitted();},
        });
        return {result:parsed,usage};
      }, {projectId:project.id});
  },
});
router.get('/analysis-configuration', wrap((_req, res) => res.json(settings.get())));
router.get('/generation-models', wrap((req, res) => res.json(buildDynamicCatalog(req.userId ?? null))));

router.get('/projects', wrap((req, res) => {
  if (!['admin', 'super_admin'].includes(req.userRole || '')) {
    const rows = store.sql
      .prepare('SELECT id,name,created FROM projects WHERE user_id=? ORDER BY rowid DESC')
      .all(req.userId);
    return res.json(rows);
  }
  res.json(store.sql.prepare('SELECT id,name,created FROM projects ORDER BY rowid DESC').all());
}));

router.get('/projects/:id', wrap((req, res) => {
  const state = store.project(req.params.id);
  assertProjectAccess(state, req);
  res.json(state);
}));

router.post('/projects/sample', wrap(async (req, res) => {
  const sample = await getSamplePath();
  const preset = req.body?.preset === 'duo' ? 'duo' : '';
  const id = store.create(preset === 'duo' ? '雨夜来信 · 双人示例素材' : '雨夜来信 · 示例素材', preset, {
    userId: req.userId!,
    orgId: req.orgId || null,
  });
  await fs.copyFile(sample, path.join(store.root, id, 'source.mp4'));
  res.status(201).json(store.project(id));
}));

router.post('/projects/from-script', wrap((req, res) => {
  const catalog = buildDynamicCatalog(req.userId || null);
  const selectedVideo = catalog.video.find((m: any) => m.id === req.body?.videoModel);
  const id = store.createFromScript(req.body, {
    userId: req.userId!,
    orgId: req.orgId || null,
    aspectRatio: req.body?.aspectRatio,
    videoModel: selectedVideo?.id || req.body?.videoModel,
    allowedSeconds: selectedVideo?.allowedSeconds || req.body?.allowedSeconds,
  });
  res.status(201).json(store.project(id));
}));

async function createProjectFromVideoFile(
  filePath: string,
  title: string,
  fileSize: number,
  req: AuthRequest,
) {
  if (fileSize > MAX_SOURCE_VIDEO_BYTES) throw store.error('视频最大 5 GB', 413);
  let info: any;
  try {
    info = await probe(filePath);
  } catch {
    throw store.error('无法解析该视频文件，请确认链接对应的是有效视频（MP4 / MOV / WebM）', 422);
  }
  const duration = Number(info.format?.duration);
  if (!info.streams?.some((s: any) => s.codec_type === 'video') || !Number.isFinite(duration) || duration <= 0) {
    throw store.error('无法识别有效的视频流或时长，请确认上传或导入的是有效视频文件', 422);
  }
  const id = store.create(title.slice(0, 100), '', {
    aspectRatio: detectAspectRatio(info),
    userId: req.userId!,
    orgId: req.orgId || null,
  });
  const target = path.join(store.root, id, 'source.mp4');
  try {
    await fs.rename(filePath, target);
  } catch (error: any) {
    if (error.code !== 'EXDEV') throw error;
    await fs.copyFile(filePath, target);
  }
  return store.project(id);
}

router.post('/projects/import', wrap(async (req, res) => {
  const extracted = extractImportUrl(req.body?.url);
  if (extracted.kind === 'sample') {
    const sample = await getSamplePath();
    const id = store.create('链接导入 · 示例视频', '', { userId: req.userId!, orgId: req.orgId || null });
    await fs.copyFile(sample, path.join(store.root, id, 'source.mp4'));
    return res.status(201).json(store.project(id));
  }

  const downloaded = await importVideoFromUrl(extracted.url);
  try {
    const project = await createProjectFromVideoFile(downloaded.filePath, downloaded.title, downloaded.size, req);
    res.status(201).json(project);
  } finally {
    await fs.rm(downloaded.tempDir, { recursive: true, force: true }).catch(() => {});
  }
}));

router.post('/projects/upload', sourceVideo, wrap(async (req, res) => {
  if (!req.file) throw store.error('请上传视频', 422);
  try {
    const file=req.file;
    const state=await uploadOnce(store,req.userId,req.body,async()=>{
      const project=await createProjectFromVideoFile(file.path,file.originalname,file.size,req);
      return autoEnqueue(store,worker,project,req.body,(model:string)=>assertUserModelAccess(req.userId,model));
    });
    assertProjectAccess(state,req);
    res.status(201).json(state);
  } finally {
    await fs.rm(req.file.path, { force: true });
  }
}));

router.get('/projects/:id/source', wrap((req, res) => {
  const state = store.project(req.params.id);
  assertProjectAccess(state, req);
  const file = path.join(store.root, state.id, 'source.mp4');
  if (!existsSync(file)) throw store.error('纯剧本模式无原片视频', 404);
  res.type('video/mp4').sendFile(file, { cacheControl: false });
}));

router.get('/projects/:id/reference-part', wrap(async (req, res) => {
  const state = store.project(req.params.id);
  assertProjectAccess(state, req);
  const file = path.join(store.root, state.id, 'source.mp4');
  if (!existsSync(file)) throw store.error('纯剧本模式无原片视频', 404);
  await sendPart(file, req.query, res);
}));

router.get('/projects/:id/original/:shot', wrap(async (req, res) => {
  const state = store.project(req.params.id);
  assertProjectAccess(state, req);
  const shot = state.plan?.shots.find((s: any) => s.id === req.params.shot);
  if (!shot) throw store.error('原片首帧不存在', 404);
  const file = req.query.frame === 'asset' && state.plan.delivery
    ? await assetFrame(path.join(store.root, state.id), shot)
    : path.join(store.root, state.id, 'original-' + req.params.shot + '.png');
  if (!existsSync(file)) throw store.error('原片首帧不存在', 404);
  res.type('image/png').sendFile(file, { cacheControl: false });
}));

router.post('/projects/:id/style', wrap((req, res) => {
  assertProjectAccess(store.project(req.params.id), req);
  res.json(store.setStyle(req.params.id, req.body?.style));
}));

router.post('/projects/:id/aspect-ratio', wrap((req, res) => {
  assertProjectAccess(store.project(req.params.id), req);
  res.json(store.setAspectRatio(req.params.id, req.body?.aspectRatio));
}));

router.post('/projects/:id/audio-mode', wrap((req, res) => {
  assertProjectAccess(store.project(req.params.id), req);
  res.json(store.setAudioMode(req.params.id, req.body?.audioMode));
}));

router.post('/projects/:id/merge-shots', wrap((req, res) => {
  assertProjectAccess(store.project(req.params.id), req);
  const catalog = buildDynamicCatalog(req.userId || null);
  const selectedVideo = catalog.video.find((m: any) => m.id === req.body?.videoModel);
  const allowedSeconds = Array.isArray(req.body?.allowedSeconds) && req.body.allowedSeconds.length
    ? req.body.allowedSeconds
    : selectedVideo?.allowedSeconds || [5, 10];
  res.json(store.mergeShotsForDuration(req.params.id, {
    allowedSeconds,
    maxSeconds: req.body?.maxSeconds,
    videoModel: selectedVideo?.id || req.body?.videoModel,
  }));
}));

router.post('/projects/:id/shots/:shotId/merge-next', wrap((req, res) => {
  assertProjectAccess(store.project(req.params.id), req);
  const catalog = buildDynamicCatalog(req.userId || null);
  const selectedVideo = catalog.video.find((m: any) => m.id === req.body?.videoModel);
  const allowedSeconds = Array.isArray(req.body?.allowedSeconds) && req.body.allowedSeconds.length
    ? req.body.allowedSeconds
    : selectedVideo?.allowedSeconds || [5, 10];
  res.json(store.mergeShotWithNext(req.params.id, req.params.shotId, { allowedSeconds }));
}));

router.post('/projects/:id/shots/:shotId/duration', wrap((req, res) => {
  assertProjectAccess(store.project(req.params.id), req);
  res.json(store.setShotDuration(req.params.id, req.params.shotId, req.body?.duration));
}));

router.post('/projects/:id/characters', wrap((req, res) => {
  assertProjectAccess(store.project(req.params.id), req);
  res.status(201).json(store.addCharacter(req.params.id, req.body));
}));

router.post('/projects/:id/characters/:roleId', wrap((req, res) => {
  assertProjectAccess(store.project(req.params.id), req);
  res.json(store.updateCharacter(req.params.id, req.params.roleId, req.body));
}));

router.post('/projects/:id/characters/:roleId/reference', upload.single('file'), wrap(async (req, res) => {
  res.status(201).json(await uploadAssetReference(store, req, assertProjectAccess));
}));

router.post('/projects/:id/subjects/upload', upload.single('file'), wrap(async (req, res) => {
  res.status(201).json(await uploadAssetReference(store, req, assertProjectAccess));
}));

router.delete('/projects/:id/characters/:roleId', wrap((req, res) => {
  assertProjectAccess(store.project(req.params.id), req);
  res.json(store.removeCharacter(req.params.id, req.params.roleId));
}));

router.post('/projects/:id/shots/:shotId/characters', wrap((req, res) => {
  assertProjectAccess(store.project(req.params.id), req);
  res.json(store.setShotCharacters(req.params.id, req.params.shotId, req.body?.characters));
}));

router.post('/projects/:id/script', wrap((req, res) => {
  assertProjectAccess(store.project(req.params.id), req);
  res.json(store.updateScript(req.params.id, req.body));
}));

router.post('/projects/:id/script/rewrite', wrap(async (req, res) => {
  const state = store.project(req.params.id);
  assertProjectAccess(state, req);
  if (!state.plan) throw store.error('请先完成视频拉片分析', 422);

  const theme = typeof req.body?.theme === 'string' ? req.body.theme.trim() : '';
  const productName = typeof req.body?.productName === 'string' ? req.body.productName.trim() : '';
  const sellingPoints = typeof req.body?.sellingPoints === 'string' ? req.body.sellingPoints.trim() : '';
  const storyline = typeof req.body?.storyline === 'string' ? req.body.storyline.trim() : '';
  const audienceTone = typeof req.body?.audienceTone === 'string' ? req.body.audienceTone.trim() : '';
  const language = typeof req.body?.language === 'string' ? req.body.language.trim() : '';
  const totalLen = theme.length + productName.length + sellingPoints.length + storyline.length + audienceTone.length;
  if (!totalLen) throw store.error('请至少填写产品名称、核心卖点、剧情走线或二创主题中的一项', 422);
  if (totalLen > 12_000) throw store.error('二创需求内容总计不能超过 12,000 字', 422);

  store.assertScriptWritable(state.id, state.plan, req.body?.version);
  const rebuildCharacters = req.body?.rebuildCharacters === true;

  const requestedModelId = typeof req.body?.modelId === 'string' ? req.body.modelId.trim() : '';
  if (requestedModelId === 'mock-local') {
    return res.json(store.rewriteScript(req.params.id, { ...req.body, theme: theme || productName || storyline || sellingPoints }));
  }

  const catalog = buildDynamicCatalog(req.userId ?? null);
  const realTextModels = catalog.text.filter((m: any) => m.real);
  const chosenModelId = requestedModelId
    ? (realTextModels.find((m: any) => m.id === requestedModelId)?.id || '')
    : (realTextModels.find((m: any) => /gemini/i.test(m.id))?.id || realTextModels[0]?.id || '');

  if (!chosenModelId) {
    throw store.error(
      requestedModelId
        ? `所选文本模型「${requestedModelId}」不可用，请刷新后重新选择`
        : '当前未启用可用的文本模型，请在后台「模型管理」启用后再使用 AI 二创改写',
      422,
    );
  }
  if (req.userId) {
    assertUserModelAccess(req.userId, chosenModelId);
  }

  const userId = req.userId!;
  const count = Math.ceil(state.plan.shots.length / rewriteBatchSize);
  if (count > 1 && req.body?.confirmBatches !== count) {
    throw store.error(`全片改写分 ${count} 批独立调用并计费，请在剧本编辑器确认`,422);
  }
  const rewrittenPlan = await rewriteInBatches({
    sql:store.sql, id:state.id, plan:state.plan, model:chosenModelId,
    brief:{theme,productName,sellingPoints,storyline,audienceTone,language,rebuildCharacters},
    verify:()=>{
      const fresh=store.project(state.id);
      store.assertScriptWritable(state.id,fresh.plan,state.plan.deliveryVersion);
      if(JSON.stringify(fresh.plan)!==JSON.stringify(state.plan))throw store.error('剧本或资产已修改，已停止后续改写',409);
    },
    execute:(plan:any,brief:any,index:number,total:number,sending:()=>void) => runWithTextModelBilling(
      userId,chosenModelId,`剧本改写 ${index+1}/${total} (${chosenModelId})`,12_000,8_000,
      async markSubmitted=>{
        const rewriteRes = await rewriteScriptWithWebsiteTextModel({
          modelId:chosenModelId, markSending:()=>{sending();markSubmitted();}, plan,brief,
        });
        return {result:rewriteRes.plan,usage:rewriteRes.usage};
      }, {projectId:state.id},
    ),
  });

  res.json(store.commitRewrite(state.id, state.plan, rewrittenPlan));
}));

router.post('/projects/:id/script/restore', wrap((req, res) => {
  const state = store.project(req.params.id);
  assertProjectAccess(state, req);
  if (!state.plan?.originalPlan) throw store.error('当前剧本已是原片拆解版本，无需还原', 409);
  store.assertScriptWritable(state.id, state.plan, req.body?.version);
  res.json(store.commitRewrite(state.id, state.plan, state.plan.originalPlan, 'restore'));
}));

router.post('/projects/:id/audit', wrap((req, res) => {
  const state = store.project(req.params.id);
  assertProjectAccess(state, req);
  if (!state.plan) throw store.error('请先完成视频拉片分析', 422);
  const videoModelId = typeof req.body?.videoModel === 'string' ? req.body.videoModel.trim() : '';
  const catalog = buildDynamicCatalog(req.userId ?? null);
  const pickedVideo = catalog.video.find((m: any) => m.id === videoModelId) || catalog.video.find((m: any) => m.real) || catalog.video[0];
  const allowedSeconds = Array.isArray(pickedVideo?.allowedSeconds) ? pickedVideo.allowedSeconds : undefined;
  res.json(auditReconstructionStoryboard(state.plan, allowedSeconds));
}));

router.post('/projects/:id/audit/fix', wrap(async (req, res) => {
  const state = store.project(req.params.id);
  assertProjectAccess(state, req);
  if (!state.plan) throw store.error('请先完成视频拉片分析', 422);

  const videoModelId = typeof req.body?.videoModel === 'string' ? req.body.videoModel.trim() : '';
  const catalog = buildDynamicCatalog(req.userId ?? null);
  const pickedVideo = catalog.video.find((m: any) => m.id === videoModelId) || catalog.video.find((m: any) => m.real) || catalog.video[0];
  const allowedSeconds = Array.isArray(pickedVideo?.allowedSeconds) ? pickedVideo.allowedSeconds : undefined;

  if (state.plan.screenplay || state.plan.storyWorkflow) throw store.error('请在剧情改编或分段导演稿中修改',409);
  const preAudit = auditReconstructionStoryboard(state.plan, allowedSeconds);
  const requestedIds: string[] = Array.isArray(req.body?.shotIds) && req.body.shotIds.length
    ? req.body.shotIds.map(String)
    : preAudit.lowScoreShotIds;
  if (!requestedIds.length) {
    return res.json({ project: state, fixedCount: 0, audit: preAudit });
  }

  const realTextModels = catalog.text.filter((m: any) => m.real);
  const requestedModelId = typeof req.body?.modelId === 'string' ? req.body.modelId.trim() : '';
  const chosenModelId = requestedModelId
    ? (realTextModels.find((m: any) => m.id === requestedModelId)?.id || '')
    : (realTextModels.find((m: any) => /gemini/i.test(m.id))?.id || realTextModels[0]?.id || '');

  if (!chosenModelId) {
    throw store.error('当前未启用可用的文本模型，请在后台「模型管理」启用后再使用一键 AI 修复低分镜', 422);
  }
  if (req.userId) {
    assertUserModelAccess(req.userId, chosenModelId);
  }

  const userId = req.userId!;
  const fixed = await runWithTextModelBilling(
    userId,
    chosenModelId,
    `一键复刻分镜质检修复 (${chosenModelId})`,
    8_000,
    6_000,
    async markSubmitted => {
      const fixRes = await fixLowScoreShotsWithSkill({
        modelId: chosenModelId,
        markSending: markSubmitted,
        plan: state.plan,
        shotIds: requestedIds,
      });
      return { result: fixRes, usage: fixRes.usage };
    },
    { projectId: state.id },
  );

  if (JSON.stringify(store.project(state.id).plan)!==JSON.stringify(state.plan)) throw store.error('剧本已更新，未覆盖最新修改',409);
  store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(fixed.plan), req.params.id);
  const postAudit = auditReconstructionStoryboard(fixed.plan, allowedSeconds);
  res.json({
    project: store.project(req.params.id),
    fixedCount: fixed.fixedCount,
    audit: postAudit,
  });
}));

router.post('/projects/:id/:kind/:slot/quote', wrap(async (req, res) => {
  assertProjectAccess(store.project(req.params.id), req);
  const input = store.prepare(req.params.id, req.params.kind, req.params.slot, req.body);
  let cost = 0;
  if (input.real && input.modelId) {
    const count = req.body?.count ?? 1;
    if (!Number.isSafeInteger(count) || count < 1) throw store.error('无效的生成数量', 422);
    assertUserModelAccess(req.userId, input.modelId);
    if (req.params.kind === 'video' && input.segment) {
      const { cost } = await preflightSegment(req.params.id, input, req.userId!);
      return res.json({ cost, input, model: input.model, currency: 'CNY' });
    }
    const usage = { count: 1, seconds: input.duration, resolution: input.resolution,
      ...(req.params.kind === 'analysis' ? { promptTokens: 20_000, completionTokens: 4_000 } : {}) };
    const unit = req.params.kind === 'video'
      ? quoteVideoRequest({ model: input.modelId, seconds: input.duration, resolution: input.resolution || '720p' }, req.userId)
      : PricingService.quote(input.modelId, usage, req.params.kind === 'analysis', req.userId);
    cost = Math.round(unit.cost * count * 1e6) / 1e6;
  }
  res.json({ cost, input, model: input.model, currency: 'CNY' });
}));

router.post('/projects/:id/:kind/:slot/generate', wrap(async (req, res) => {
  assertProjectAccess(store.project(req.params.id), req);
  if (
    req.params.kind === 'analysis' &&
    typeof req.body?.analysisModel === 'string' &&
    req.body.analysisModel.trim() &&
    req.body.analysisModel.trim() !== 'mock-local' &&
    req.userId
  ) {
    assertUserModelAccess(req.userId, req.body.analysisModel.trim());
  }
  if (req.params.kind === 'analysis' && !String(req.body?.analysisModel || '').trim() && settings.get().selected.mode === 'real') {
    throw store.error('请明确选择当前账号可用的分析模型', 422);
  }
  const production = req.body?.production;
  if (req.params.kind === 'analysis' && production?.segment === true && production.video) {
    const selected = buildDynamicCatalog(req.userId).segments.find(model => model.id === production.video);
    if (!selected || (selected.real && !selected.allowedSeconds.length)) throw store.error('所选分段视频模型不可用，请重新选择', 422);
    if (selected.real) assertUserModelAccess(req.userId, selected.id);
  }
  if (req.params.kind === 'video' && req.body?.segment === true) {
    const input = store.prepare(req.params.id, 'video', req.params.slot, req.body);
    if (input.real) {
      assertUserModelAccess(req.userId, input.modelId);
      await preflightSegment(req.params.id, input, req.userId!, req.body.expectedCost);
    }
  }
  const taskIds = store.enqueueBatch(req.params.id, req.params.kind, req.params.slot, req.body);
  res.json({ ...store.project(req.params.id), taskId: taskIds[0], taskIds });
  void worker.tick().catch(console.error);
}));

router.post('/projects/:id/:kind/:slot/confirm', wrap((req, res) => {
  assertProjectAccess(store.project(req.params.id), req);
  res.json(store.confirm(req.params.id, req.params.kind, req.params.slot, req.body?.taskId));
}));

router.get('/media/:id', wrap((req, res) => {
  const row = store.sql.prepare("SELECT * FROM tasks WHERE id=? AND status='completed'").get(req.params.id) as any;
  if (!row || ['analysis','director'].includes(row.kind)) throw store.error('素材尚未完成', 404);
  assertProjectAccess(store.project(row.project), req);
  if (req.query.captions === '1' && row.kind === 'film') {
    return res.type('text/vtt').sendFile(path.join(store.root, row.project, 'captions.vtt'), { cacheControl: false });
  }
  const file = taskFile(store, row);
  if (req.query.download === '1') {
    res.attachment(row.kind === 'film' ? '复刻成片.mp4' : path.basename(file));
  }
  res.type(['video', 'film'].includes(row.kind) ? 'video/mp4' : 'image/png').sendFile(file, { cacheControl: false });
}));

router.use((error: any, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(error);
  const message = error.code === 'LIMIT_FILE_SIZE' ? '主体图片不能超过 150 MB' : error.message || '处理失败';
  res.status(error.status || 400).json({ error: publicGenerationReason(message) });
});

export default router;
