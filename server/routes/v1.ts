import { edgeEnabled, transferImage, readEdgeBytes } from '../services/r2Edge.js';
import { musicDeliveryFile, redirectMusic } from '../services/r2PrivateFiles.js';
import { image2proChatParameterError } from '../services/image2proInput.js';
import { shouldAutoRefundUnconfirmedSubmission } from '../services/submissionReviewPolicy.js';
import { channelSupportsChatImages } from '../services/websiteChatAttachments.js';
import { createMusicResourceRouter, apiMusicResult } from './musicResources.js';
import { songOperation } from '../../shared/sunoMusic.js';
import { musicBinding, musicPrices } from '../services/musicModelRegistry.js';
import { videoApiProgress } from '../services/videoApiProgress.js';
import { sendVideoFile } from '../services/videoRangeDelivery.js';
import { isImage2proChannel, image2proBase } from '../services/image2proAdapter.js';
import {
  arunosApiKey,
  arunosChatParameterError,
  arunosChatUrl,
  arunosResponsesParameterError,
  arunosResponsesUrl,
  classifyArunosChatError,
  extractArunosResponsesUsage,
  isArunosChannel,
} from '../services/arunosAdapter.js';
import { resolveArunosModelConfig } from '../services/arunosModelConfigService.js';
import { createMusicTask, getMusicTask, getMusicTaskByRequest, listMusicTasks, musicFile, processMusicTask, type MusicOwner } from '../services/musicGenerationService.js';
import { prepareMediaSubmission } from '../../shared/mediaReferences.js';
import { publicApiModelId } from '../services/publicApiModelId.js';
import type { PublicModelPricing } from '../services/pricingService.js';
import { ZHIYING_CHANNEL_TYPE } from '../../shared/zhiyingVideo.js';
import { preparePrivateReferences } from '../middleware/privateReferences.js';
import { publicApiModelMetadata } from '../services/publicModelMetadataService.js';
import { videoCapabilities, normalizeVideoParameters } from '../services/videoCapabilities.js';
import { zonghengProtocol, zonghengProtocolSnapshot } from '../services/zonghengProtocol.js';
import { publicGenerationError } from '../../shared/generationMessages.js';
import { normalizeSnumomNsfwRequestBody, validateSnumomMuseInput } from '../services/snumomWanAdapter.js';
import { RETIRED_VIDEO_MODEL_MESSAGE } from '../../shared/retiredVideoModels.js';
import { isBlockedRetiredVideoModel } from '../services/snumomReconnectedModels.js';
import { SNUMOM_MUSE_MODEL } from '../../shared/snumomMuse.js';
import { publicApiErrorResponse } from '../middleware/publicApiErrorResponse.js';
import { publicApiDiagnostics } from '../services/publicApiDiagnostics.js';
import { upstreamDiagnostic } from '../services/upstreamDiagnostic.js';
import { getZonghengVideoSpec, normalizeZonghengVideoResolution } from '../../shared/zonghengVideo.js';
import { isZonghengChannel, zonghengBaseUrl, buildZonghengVideoPayload, validateZonghengVideoAliases, buildZonghengImagePayload, validateZonghengImageReferences, zonghengImageSize, submitZonghengVideo, ZonghengSubmissionError } from '../services/zonghengAdapter.js';
import { prepareZonghengMedia, validateZonghengMedia } from '../services/zonghengMediaService.js';
import { patchZonghengTask, reviewZonghengTask, zonghengOrder, recordZonghengSubmissionError, acceptZonghengVideoReceipt } from '../services/zonghengTaskService.js';
import { generateZonghengImages } from '../services/zonghengImageService.js';
import { handleSpecificationGeneration, privateFunAiIdentifiers } from '../services/specificationGenerationService.js';
import { getModelSpecification } from '../services/modelRoutingService.js';
import { CHANNEL_MODEL_ROUTE_PREFIX } from '../../shared/channelModelConfiguration.js';
import { resolveApiModelId } from '../services/publicModelNameService.js';
import { mirrorFileToR2InBackground } from '../services/r2StorageService.js';
import { issueUploadUrl, mediaOwnerContext } from '../services/uploadAccess.js';
import { publishUpstreamReference } from '../services/publicReferenceService.js';
import { reserveCharge } from '../services/billingReservation.js';
import { withFundContext } from '../db/fundLedger.js';
import { getHayaVideoSpec, HAYA_XG_SEEDANCE_20_MODEL, validateHayaVideoInput } from '../../shared/hayaVideo.js';
import { isHayaChannel, submitHayaVideo, HayaSubmissionError } from '../services/hayaVideoAdapter.js';
import { prepareHayaMedia, validateHayaMedia } from '../services/hayaMediaService.js';
import { patchHayaTask, reviewHayaTask } from '../services/hayaTaskService.js';
import { Router, Request, Response } from 'express';
import { TokenService } from '../services/tokenService.js';
import { ChannelService } from '../services/channelService.js';
import { getAccessibleModels, getAccessibleModelIds, callableModelId } from '../services/modelAccessService.js';
export { filterRoutableModels, getAccessibleModels, getAccessibleModelIds } from '../services/modelAccessService.js';
import { PricingService, type PricingSnapshot } from '../services/pricingService.js';
import { userModelDenied } from '../services/userModelAccessService.js';
import { extractImageUpstreamTaskId } from '../services/imageTaskMetadataService.js';
import { BalanceService, type BalanceDeduction } from '../services/balanceService.js';
import { db, sqlite } from '../db/index.js';
import { apiLogs, settings, models, contents, channels } from '../db/schema.js';
import { and, desc, eq, sql } from 'drizzle-orm';
import multer from 'multer';
import os from 'os';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { env } from '../config/env.js';
import {
  buildHmStudioImageForm,
  buildHmStudioVideoPayload,
  hmStudioCreateUrl,
  hmStudioTaskUrl,
  isHmStudioChannel,
  normalizeHmStudioTask,
  waitForHmStudioTask,
} from '../services/hmStudioAdapter.js';
import { hmStudioPoolKey, hmStudioQueue } from '../services/hmStudioQueueService.js';
import {
  buildMjNewApiVideoPayload,
  findInvalidMjNewApiMaterialUrls,
  isMjNewApiChannel,
} from '../services/mjNewApiAdapter.js';
import {
  buildNewTokenVideoPayload,
  isNewTokenChannel,
  isNewTokenVideoModel,
  newTokenVideoCreateUrl,
} from '../services/newTokenAdapter.js';
import {
  buildSnumomWanPayload,
  canonicalSnumomVideoModel,
  isSnumomWanChannel,
  isSnumomWan30VideoModel,
  extractSnumomTaskId,
  normalizeSnumomWanInputMedia,
  SNUMOM_GROK_IMAGINE_VIDEO_MAX_IMAGES,
  SNUMOM_GROK_IMAGINE_VIDEO_MODEL,
  SNUMOM_GROK_IMAGINE_VIDEO_SECONDS,
  snumomWanBillableSeconds,
} from '../services/snumomWanAdapter.js';
import { probeReferenceAudioSeconds, probeReferenceVideoSeconds } from '../services/videoDurationProbe.js';
import {
  buildSudaShuiVideoPayload,
  sudaShuiVideoCreateUrl,
} from '../services/sudaShuiAdapter.js';
import {
  buildJulunMinimaxH3Payload,
  isJulunChannel,
  isJulunMinimaxH3Model,
  JULUN_MINIMAX_H3_MODEL,
  JULUN_MINIMAX_H3_RESOLUTION,
} from '../services/julunMinimaxAdapter.js';
import {
  HM_STUDIO_PRIMARY_VIDEO_MODEL,
  isHmStudioConcurrencyError,
  MJ_OVERFLOW_VIDEO_MODEL,
  SI_YUE_TIAN_PRIMARY_VIDEO_MODEL,
} from '../services/videoFailoverService.js';
import { normalizeHmStudioVideoResolution, validateHmStudioAdditionalVideoInput } from '../services/hmStudioVideoModels.js';
import {
  findHmStudioOverflowPlan,
} from '../services/hmStudioOverflowChannelService.js';
import {
  findSiYueTianOverflowPlan,
  isSiYueTianChannel,
  selectSiYueTianRoute,
  submitSiYueTianOverflowPlan,
} from '../services/siYueTianChannelService.js';
import {
  buildSiYueTianSeedance25VideoPayload,
  getSiYueTianC2Model,
  validateSiYueTianSeedance20C2Input,
  getSiYueTianSeedance25VideoSpec,
  SI_YUE_TIAN_SEEDANCE_25_VIDEO_MODELS,
  validateSiYueTianSeedance25VideoInput,
} from '../services/siYueTianVideoModels.js';
import {
  generateSiYueTianImage,
  isSiYueTianImageChannel,
  isSiYueTianImageModel,
  isSiYueTianUpstreamImageModel,
  siYueTianAspectRatioFromSize,
} from '../services/siYueTianImageAdapter.js';
import {
  generateMingFeiImage,
  isMingFeiImageChannel,
  isMingFeiImageModel,
  normalizeMingFeiResolution,
} from '../services/mingFeiImageAdapter.js';
import {
  buildWxHaidiYueVideoPayload,
  isWxHaidiYueChannel,
  resolveWxHaidiYueFaceSplit,
  validateWxHaidiYueVideoInput,
  wxHaidiYueCreateUrl,
  WX_HAIDIYUE_FACE_SPLIT_MODEL,
} from '../services/wxHaidiYueAdapter.js';
import { prepareWxHaidiYueImageUrls } from '../services/wxHaidiYueImageService.js';
import {
  buildMiaowuVideoPayload,
  isMiaowuChannel,
  MIAOWU_SEEDANCE_25_DEAL_MODEL,
  MIAOWU_SEEDANCE_25_PRO_MODEL,
  miaowuVideoCreateUrl,
  validateMiaowuSeedance25DealInput,
  validateMiaowuSeedance25ProInput,
} from '../services/miaowuVideoAdapter.js';
import { buildLongxiaVideoPayload, isLongxiaChannel, isLongxiaModel, longxiaResolution, longxiaVideoCreateUrl } from '../services/longxiaVideoAdapter.js';
import { prepareMiaowuPublicMediaUrls } from '../services/miaowuMediaService.js';
import { enqueueHmStudioVideoContent, resumePollForTask, holdHayaSubmission, releaseHayaSubmission, holdZonghengSubmission, releaseZonghengSubmission } from './video.js';
import { localizeGeneratedImage } from './imageGen.js';
import { extractVideoFailureMessage, isVideoFailurePayload, withVideoFailureMetadata } from '../services/videoFailureService.js';
import { ContentService, sanitizeContentRoutingForClient } from '../services/contentService.js';
import { prepareVideoForDelivery, cacheVideoForDelivery, videoDeliveryContentType } from '../services/videoCompatibilityService.js';
import { validateAndNormalizeImageReferences } from '../services/imageReferenceValidationService.js';
import { prepareHmReferenceImages } from '../services/hmStudioReferenceService.js';
import { validateVideoPrompt } from '../services/videoPromptValidation.js';
import { extractVideoUpstreamTaskId, sanitizeUpstreamCreateResponse } from '../services/videoTaskMetadataService.js';
import { claimVideoSubmission, acceptVideoSubmission, endVideoSubmission, releaseVideoSubmission, videoSubmissionPreparation } from '../services/videoSubmissionGuard.js';
import { submissionFailure, SpecificationUpstreamError } from '../services/specificationAdapters.js';
import { videoRequestNotSent, explicitVideoCreateError, isGatewayModelUnavailableRejection } from '../services/videoSubmissionErrors.js';
import { videoReviewKind, videoReviewMessage } from '../../shared/videoReview.js';
import { isSnumomSubmissionRejection } from '../services/snumomSubmissionRejection.js';
import { refundUnreservedVideo } from '../services/directVideoBillingService.js';
import { claimApiVideoRequest, captureApiVideoResponse, linkApiVideoRequest, isApiVideoRequestId, getApiVideoRequest, respondPendingApiVideoRequest } from '../services/apiVideoIdempotency.js';

const router = Router();
const privateChannelNames = () => db.select({ name: channels.name, type: channels.type, baseUrl: channels.baseUrl }).from(channels).all()
  .flatMap(channel => {
    let hostname = ''; try { hostname = new URL(channel.baseUrl).hostname; } catch {}
    return [channel.name, channel.type, hostname].filter(Boolean);
  });
router.use(publicApiErrorResponse(privateChannelNames));
const upload = multer({ dest: os.tmpdir(), limits: { fileSize: 150 * 1024 * 1024 } });

function persistVideoContentFailure(
  contentId: number,
  error: unknown,
  billingMetadata: Record<string, unknown> = {},
): void {
  const current = db.select().from(contents).where(eq(contents.id, contentId)).get();
  if (!current || ['completed', 'failed'].includes(current.status || '')) return;
  const metadata = {
    ...withVideoFailureMetadata(current?.metadata, error),
    ...billingMetadata,
  };
  db.update(contents).set({
    status: 'failed',
    cost: 0,
    metadata: JSON.stringify(metadata),
  }).where(eq(contents.id, contentId)).run();
}

function persistVideoContentReview(
  contentId: number,
  reason: string,
  reviewMetadata: Record<string, unknown> = {},
): void {
  const current = db.select().from(contents).where(eq(contents.id, contentId)).get();
  if (!current || ['completed', 'failed'].includes(current.status || '')) return;
  let metadata: Record<string, unknown> = {};
  try { metadata = JSON.parse(current?.metadata || '{}'); } catch { }
  db.update(contents).set({
    status: 'review',
    metadata: JSON.stringify({
      ...metadata,
      ...reviewMetadata,
      billingStatus: 'review',
      upstreamFundsHeld: true,
      queueRefunded: false,
      refundAmount: 0,
      requiresReview: true,
      reviewKind: reviewMetadata.reviewKind || 'submission',
      submissionReviewReason: reason,
      progressText: videoReviewMessage({ reviewKind: reviewMetadata.reviewKind || 'submission' }),
      reviewStartedAt: new Date().toISOString(),
    }),
  }).where(eq(contents.id, contentId)).run();
}

/** 从请求头中提取 Bearer Token */
export function extractToken(req: Pick<Request, 'headers'>): string | null {
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }

  const apiKeyHeader = req.headers['x-api-key'];
  const apiKey = Array.isArray(apiKeyHeader) ? apiKeyHeader[0] : apiKeyHeader;
  return typeof apiKey === 'string' && apiKey.trim() ? apiKey.trim() : null;
}

/** 仅允许创建任务的 Token（或同一用户的旧任务）访问本地视频记录。 */
export function canAccessVideoRecord(record: any, token: any): boolean {
  try {
    const metadata = JSON.parse(record.metadata || '{}');
    if (metadata.tokenId !== undefined && metadata.tokenId !== null) {
      return Number(metadata.tokenId) === Number(token.id);
    }
  } catch { }

  return token.userId !== null
    && token.userId !== undefined
    && Number(record.userId) === Number(token.userId);
}

export function createVideoContentSignature(contentId: number, expiresAt: number): string {
  return crypto.createHmac('sha256', env.JWT_SECRET)
    .update(`${contentId}:${expiresAt}`)
    .digest('base64url');
}

export function verifyVideoContentSignature(contentId: number, expiresAtValue: unknown, signatureValue: unknown): boolean {
  const expiresAt = Number(expiresAtValue);
  const signature = typeof signatureValue === 'string' ? signatureValue : '';
  if (!Number.isInteger(expiresAt) || expiresAt <= Math.floor(Date.now() / 1000) || !signature) return false;
  const expected = createVideoContentSignature(contentId, expiresAt);
  const providedBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  return providedBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(providedBuffer, expectedBuffer);
}

async function recoverHmStudioVideoUrl(metadata: Record<string, any>): Promise<string> {
  const upstreamTaskId = String(metadata.videoId || '').trim();
  const channelId = Number(metadata.channelId);
  if (!upstreamTaskId || !Number.isInteger(channelId)) return '';

  const channel = ChannelService.getChannelRaw(channelId, Number(metadata.channelApiKeyId) || null);
  if (!channel || !isHmStudioChannel(channel)) return '';

  const headers: Record<string, string> = {};
  if (channel.apiKey) headers.Authorization = `Bearer ${channel.apiKey}`;
  const response = await fetch(hmStudioTaskUrl(channel.baseUrl, upstreamTaskId), {
    headers,
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return '';

  const normalized = normalizeHmStudioTask(await response.json(), channel.baseUrl);
  return ['success', 'completed'].includes(normalized.status) ? normalized.resultUrl : '';
}

export function videoTaskFailureDetails(metadata: Record<string, any>): {
  error: string;
  error_message: string;
  failed_at?: string;
  billing_status?: string;
  refunded?: boolean;
  refund_amount?: number;
  refund_target?: string;
  refunded_at?: string;
} {
  const rawError = metadata?.error;
  const message = typeof rawError === 'object' && rawError
    ? String(rawError.message || JSON.stringify(rawError))
    : String(rawError || 'Video generation failed');
  return {
    error: publicGenerationError(message),
    error_message: publicGenerationError(message),
    ...(metadata?.failedAt ? { failed_at: String(metadata.failedAt) } : {}),
    ...(metadata?.billingStatus ? { billing_status: String(metadata.billingStatus) } : {}),
    ...(metadata?.queueRefunded !== undefined ? { refunded: Boolean(metadata.queueRefunded) } : {}),
    ...(Number.isFinite(Number(metadata?.refundAmount)) ? { refund_amount: Number(metadata.refundAmount) } : {}),
    ...(metadata?.refundTarget ? { refund_target: String(metadata.refundTarget) } : {}),
    ...(metadata?.refundedAt ? { refunded_at: String(metadata.refundedAt) } : {}),
  };
}

export { normalizeVideoApiStatus } from '../services/videoApiProgress.js';

/** Queue/concurrency fields belong exclusively to locally queued HM Studio tasks. */
export function videoTaskQueueDetails(
  metadata: Record<string, any>,
  channelType: unknown,
  status: string,
): Record<string, number> {
  if (String(channelType || '').toLowerCase() !== 'hmstudio') return {};
  const fields = { queue_position: 'queuePosition', queue_running: 'queueRunning', queue_limit: 'queueLimit',
    channel_running: 'queuePoolRunning', channel_limit: 'queuePoolLimit' };
  const result: Record<string, number> = {};
  for (const [name, key] of Object.entries(fields)) {
    const value = metadata[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) result[name] = value;
  }
  if (status !== 'queued') result.queue_position = 0;
  return result;
}

/** 检查 Token 或关联用户的余额 */
function checkTokenOrUserBalance(token: any, cost: number): { sufficient: boolean; balance: number } {
  if (cost <= 0) return { sufficient: true, balance: 0 };
  if (token.balance === -1) {
    if (token.userId) {
      const check = BalanceService.checkBalance(token.userId, cost);
      return { sufficient: check.sufficient, balance: check.balance };
    }
    return { sufficient: true, balance: 999999 };
  }
  return { sufficient: token.balance >= cost, balance: token.balance };
}

type TokenBillingDeduction = {
  target: 'organization_balance' | 'user_balance' | 'api_token' | 'not_charged';
  balanceDeduction?: BalanceDeduction;
  contentId?: number;
};

/** 扣除 Token 或关联用户的余额，并保留真实扣款来源供失败时原路退回。 */
function deductTokenOrUserBalance(token: any, cost: number, model: string, contentId?: number): TokenBillingDeduction {
  return withFundContext(sqlite, { contentId }, () => {
  const receipt = sqlite.transaction((): TokenBillingDeduction => {
  if (cost <= 0) return { target: 'not_charged' };
  if (token.balance === -1) {
    if (token.userId) {
      const balanceDeduction = BalanceService.deductWithSource(token.userId, cost, 'api_call', { tokenKey: token.tokenKey, model });
      if (!balanceDeduction) throw Object.assign(new Error('Insufficient linked user balance'), {status:402});
      TokenService.deductBalance(token.id, cost);
      return {
        target: balanceDeduction.source === 'org' ? 'organization_balance' : 'user_balance',
        balanceDeduction,
      };
    }
    TokenService.deductBalance(token.id, cost);
    return { target: 'api_token' };
  }
  TokenService.deductBalance(token.id, cost);
  return { target: 'api_token' };
  })();
  return { ...receipt, contentId };
  });
}

/** Return a failed async request's pre-deducted amount to the same billing source. */
function refundTokenOrUserBalance(
  token: any,
  cost: number,
  deduction?: TokenBillingDeduction | null,
): 'organization_balance' | 'user_balance' | 'api_token' | 'not_charged' {
  return withFundContext(sqlite, { contentId: deduction?.contentId, kind: 'refund' }, () => {
  if (cost <= 0) return 'not_charged';
  if (token.balance === -1 && token.userId) {
    const balanceDeduction = deduction?.balanceDeduction;
    BalanceService.refundToSource(
      token.userId,
      cost,
      balanceDeduction?.source || 'user',
      balanceDeduction?.orgId,
      'generate_video_refund',
    );
    // Unlimited linked tokens still track usedAmount, so reverse that counter too.
    TokenService.refundBalance(token.id, cost);
    return balanceDeduction?.source === 'org' ? 'organization_balance' : 'user_balance';
  }
  TokenService.refundBalance(token.id, cost);
  return 'api_token';
  });
}

/** 获取视频计费费率 */
function getVideoRate(model: string, resolution: string): number {
  if (model === 'grok-video-1.5（按秒）') {
    return 0.09;
  } else if (model === SNUMOM_GROK_IMAGINE_VIDEO_MODEL) {
    return 0.60;
  } else if (model === 'grok-imagine-video-1.5-preview') {
    return 0.70;
  } else if (model === 'seedance-2.5-deal') {
    return 1.80;
  } else if (model === MIAOWU_SEEDANCE_25_PRO_MODEL) {
    return 0.20;
  } else if (model === 'seedance-2.5m') {
    return 3.00;
  } else if (model === 'wan3.0th') {
    return 0.14;
  } else if (model === JULUN_MINIMAX_H3_MODEL) {
    return 0.18;
  } else if (model === 'ad-seedance-2.5-480p') {
    return 0.35;
  } else if (model === 'xd-seedance-2.5-720p') {
    const row = db.select().from(settings).where(eq(settings.key, 'xd_seedance_2_5_720p_rate')).get();
    return parseFloat(row?.value || '1.20');
  } else if (model === 'sdas-bl-sd2.0-933-pro-720p') {
    const row = db.select().from(settings).where(eq(settings.key, 'sdas_bl_sd20_933_pro_720p_rate')).get();
    return parseFloat(row?.value || '4.50');
  } else if (model === 'sdas-bl-sd2.0-933-pro-noface-720p') {
    const row = db.select().from(settings).where(eq(settings.key, 'sdas_bl_sd20_933_pro_noface_720p_rate')).get();
    return parseFloat(row?.value || '4.00');
  } else if (model === 'cd-seedance-2.0-720p') {
    const row = db.select().from(settings).where(eq(settings.key, 'cd_seedance_2_0_720p_rate')).get();
    return parseFloat(row?.value || '3.00');
  } else if (model === 'nd-seedance-2.0-480p') {
    const row = db.select().from(settings).where(eq(settings.key, 'nd_seedance_2_0_480p_rate')).get();
    return parseFloat(row?.value || '3.75');
  } else if (model === 'nd-seedance-2.0-720p') {
    const row = db.select().from(settings).where(eq(settings.key, 'nd_seedance_2_0_720p_rate')).get();
    return parseFloat(row?.value || '4.30');
  } else if (model === 'ld-sdas-cvk-pro-933-720p') {
    const row = db.select().from(settings).where(eq(settings.key, 'ld_sdas_cvk_pro_933_720p_rate')).get();
    return parseFloat(row?.value || '3.80');
  } else if (model === 'sdas-mj-minimax-h3-2k') {
    const row = db.select().from(settings).where(eq(settings.key, 'sdas_mj_minimax_h3_2k_rate')).get();
    return parseFloat(row?.value || '3.00');
  } else if (model === SI_YUE_TIAN_PRIMARY_VIDEO_MODEL) {
    const row = db.select().from(settings).where(eq(settings.key, 'sd2_5_rate')).get();
    return parseFloat(row?.value || '3.50');
  } else if (model === 'sd2-c6') {
    const row = db.select().from(settings).where(eq(settings.key, 'sd2_c6_rate')).get();
    return parseFloat(row?.value || '2.50');
  } else if (model === 'sora-v4-fast' || model === 'seedance-2.0-fast') {
    const row = db.select().from(settings).where(eq(settings.key, 'sora_v4_fast_rate')).get();
    return parseFloat(row?.value || '0.189');
  } else if (model === 'sora-v4-pro' || model === 'seedance-2.0') {
    const row = db.select().from(settings).where(eq(settings.key, 'sora_v4_pro_rate')).get();
    return parseFloat(row?.value || '0.25');
  } else if (model === 'seedance-720') {
    const row = db.select().from(settings).where(eq(settings.key, 'seedance_720_rate')).get();
    return parseFloat(row?.value || '3.00');
  } else if (model === 'veo-omni-flash') {
    const row = db.select().from(settings).where(eq(settings.key, 'veo_omni_flash_rate')).get();
    return parseFloat(row?.value || '0.25');
  } else if (model === 'veo-omni-flash-video-edit') {
    return 0.09;
  } else if (model === 'veo-3-1') {
    const row = db.select().from(settings).where(eq(settings.key, 'veo_3_1_rate')).get();
    return parseFloat(row?.value || '0.20');
  } else {
    const rate480 = db.select().from(settings).where(eq(settings.key, 'video_rate_480p')).get();
    const rate720 = db.select().from(settings).where(eq(settings.key, 'video_rate_720p')).get();
    const BASE_RATE: Record<string, number> = {
      '480p': parseFloat(rate480?.value || '0.03'),
      '720p': parseFloat(rate720?.value || '0.05'),
    };
    const isV1_5 = model.includes('1.5');
    const seriesMultiplier = isV1_5 ? 1.2 : 1.0;
    return Math.round((BASE_RATE[resolution] || BASE_RATE['720p']) * seriesMultiplier * 100) / 100;
  }
}

/** 查找视频中转渠道配置 */
function findUpstreamVideoConfig() {
  const active = ChannelService.getActiveChannels();
  let ch = active.find(c => c.supportedModels.includes('video') || c.supportedModels.includes('*'));
  if (ch) return { baseUrl: ch.baseUrl, apiKey: ch.apiKey };
  return null;
}

/** 清理 Multer 临时文件 */
function cleanupFiles(files: any) {
  if (Array.isArray(files)) {
    for (const f of files) {
      try { fs.unlinkSync(f.path); } catch { }
    }
  }
}

function normalizeImageExtension(value: unknown): string {
  const format = String(value || 'png').toLowerCase().replace('jpg', 'jpeg');
  return ['png', 'jpeg', 'webp'].includes(format) ? format : 'png';
}

/** 将开放 API 返回的每张图片保存为独立内容资产。资产入库失败不影响已成功的上游响应。 */
// Keep API response formats intact. Only the durable history copy is rewritten.
export async function persistApiImages(req:Request,options:Parameters<typeof saveApiImageAssets>[0]) {
  if (!Array.isArray(options.responseBody?.data)) return saveApiImageAssets(options);
  const direct=edgeEnabled();
  const data=await Promise.all(options.responseBody.data.map(async(item:any)=>{
    const url=String(item?.url || '');
    if (/^\/(?:api\/)?uploads\//.test(url) || (!url && !item?.b64_json)) return item;
    if (/^https?:\/\//i.test(url)) {
      const parsed=new URL(url);
      const site=process.env.BACKEND_URL || req.protocol+'://'+req.get('host');
      if (/^\/(?:api\/)?uploads\//.test(parsed.pathname) && new URL(site).origin===parsed.origin) return item;
    }
    if (!direct) {
      if (!url || !/^(?:https?:\/\/|data:image\/)/i.test(url)) return item;
      try {
        const saved=await localizeGeneratedImage(url,'api_'+crypto.randomUUID(),req,undefined,{relative:true});
        return {...item,url:saved.replace(/^\/api\/uploads\//,'/uploads/'),upstream_url:item.upstream_url || (/^https?:/i.test(url)?url:undefined)};
      } catch {
        // Keep the original result available if a provider link is temporarily unavailable.
        console.warn('[api-images] 未能保存本地图片，保留原始响应');
        return item;
      }
    }
    const source=url && !url.startsWith('data:') ? url :
      Buffer.from(String(item.b64_json || url).replace(/^data:image\/[^;]+;base64,/,''),'base64');
    const saved=await transferImage('api-images/api_'+crypto.randomUUID(),source);
    return {...item,url:saved,upstream_url:item.upstream_url || (url.startsWith('https://')?url:undefined)};
  }));
  return saveApiImageAssets({...options,responseBody:{...options.responseBody,data}});
}

export function saveApiImageAssets(options: {
  pricingSnapshot?: PricingSnapshot;
  token: any;
  responseBody: any;
  model: string;
  prompt: string;
  size: string;
  responseFormat: string;
  outputFormat?: string;
  operation: 'generation' | 'edit';
  totalCost: number;
  referenceFileNames?: string[];
  channel?: { id?: number; name?: string; type?: string };
  upstreamModel?: string;
  durationMs?: number;
  upstreamRequestId?: string;
}): number[] {
  const items = Array.isArray(options.responseBody?.data) ? options.responseBody.data : [];
  const validItems = items.filter((item: any) => item?.url || item?.b64_json);
  if (validItems.length === 0) return [];

  const totalMicros = Math.max(0, Math.round(options.totalCost * 1_000_000));
  const baseMicros = Math.floor(totalMicros / validItems.length);
  const remainder = totalMicros % validItems.length;
  const assetIds: number[] = [];

  validItems.forEach((item: any, index: number) => {
    let resultUrl = item.url || '';

    if (!resultUrl && item.b64_json) {
      const outputDir = path.join(process.cwd(), 'data', 'uploads', 'api-images');
      fs.mkdirSync(outputDir, { recursive: true });
      const extension = normalizeImageExtension(options.outputFormat);
      const filename = `api_${Date.now()}_${crypto.randomUUID()}.${extension}`;
      const base64 = String(item.b64_json).replace(/^data:image\/[^;]+;base64,/, '');
      fs.writeFileSync(path.join(outputDir, filename), Buffer.from(base64, 'base64'));
      resultUrl = `/uploads/api-images/${filename}`;
      void mirrorFileToR2InBackground(path.join(outputDir,filename),resultUrl.slice(1),'image/'+(extension==='jpg'?'jpeg':extension));
    }

    const assetCost = (baseMicros + (index < remainder ? 1 : 0)) / 1_000_000;
    const upstreamTaskId = String(
      item.upstream_task_id
      || item.task_id
      || item.taskId
      || item.id
      || options.responseBody?.upstream_task_id
      || options.responseBody?.task_id
      || options.responseBody?.taskId
      || options.upstreamRequestId
      || '',
    ).trim();
    const upstreamImageUrl = String(item.upstream_url || item.upstreamUrl || item.url || '').trim();
    const inserted = db.insert(contents).values({
      userId: options.token.userId || 1,
      orgId: null,
      type: 'image',
      title: options.prompt.slice(0, 200),
      inputText: options.prompt.slice(0, 5000),
      resultUrl,
      modelId: options.model,
      cost: assetCost,
      status: 'completed',
      metadata: JSON.stringify({
        source: 'api',
        operation: options.operation,
        pricingSnapshot: options.pricingSnapshot,
        tokenId: options.token.id,
        tokenName: options.token.name || '',
        size: options.size,
        response_format: options.responseFormat,
        output_format: normalizeImageExtension(options.outputFormat),
        response_index: index,
        reference_file_names: options.referenceFileNames || [],
        channelId: options.channel?.id,
        channelName: options.channel?.name || '',
        actualChannel: options.channel?.type || '',
        upstreamModel: options.upstreamModel || options.model,
        upstreamImageUrl,
        upstreamImageUrls: upstreamImageUrl ? [upstreamImageUrl] : [],
        upstreamTaskId,
        taskId: upstreamTaskId,
        durationMs: options.durationMs,
        completedAt: new Date().toISOString(),
      }),
    }).run();
    assetIds.push(Number(inserted.lastInsertRowid));
  });

  return assetIds;
}

/** 重写视频 URL 指向本地代理接口 */
function rewriteVideoUrl(urlStr: string, req: Request, id: string): string {
  if (!urlStr) return urlStr;
  const host = req.get('host');
  const protocol = req.protocol;
  return `${protocol}://${host}/v1/files/video?id=${id}`;
}


/** Convert the public name once; all downstream accounting and adapters keep canonical IDs. */
function normalizeApiModel(req: Request, res: Response): boolean {
  if (req.body?.model === undefined) return true;
  if (typeof req.body.model !== 'string') {
    cleanupFiles(req.files);
    res.status(400).json({ error: { message: 'model must be a string', type: 'invalid_request_error' } });
    return false;
  }
  try {
    req.body.model = resolveApiModelId(req.body.model, req.body);
    return true;
  } catch (error: any) {
    cleanupFiles(req.files);
    res.status(error.status || 500).json({ error: { message: error.message, type: 'invalid_request_error' } });
    return false;
  }
}

/** GET /v1/models — 返回当前 Token 可用的模型列表 */
router.get('/models', (req: Request, res: Response) => {
  const tokenKey = extractToken(req);
  if (!tokenKey) return res.status(401).json({ error: { message: 'Missing API key', type: 'invalid_request_error' } });

  const { valid, error, token } = TokenService.validateToken(tokenKey);
  if (!valid) return res.status(401).json({ error: { message: error, type: 'invalid_request_error' } });

  const modelList = getAccessibleModels(token);

  res.setHeader('Cache-Control', 'no-store');
  res.json({
    object: 'list',
    data: modelList.map(model => ({
      id: callableModelId(model),
      name: callableModelId(model),
      canonical_id: callableModelId(model),
      ...(JSON.parse(model.capabilities || '[]').includes('video') ? { ...videoCapabilities(model.modelId),
        description: model.provider === ZHIYING_CHANNEL_TYPE ? publicApiModelMetadata(model).description : model.description || '' } : {}),
      object: 'model',
      created: Math.floor(Date.now() / 1000),
      owned_by: 'system',
    })),
  });
});

function publicPrice(row: PublicModelPricing) {
  const model = publicApiModelId(row.model);
  return { ...row, model, display_name: model, canonical_id: model,
    matched_pattern: row.matched_pattern === row.model && model.startsWith('Lx-') ? model : row.matched_pattern };
}

/** GET /v1/pricing — 返回当前 Token 可用模型的公开价格。 */
router.get('/pricing', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const tokenKey = extractToken(req);
  if (!tokenKey) return res.status(401).json({ error: { message: 'Missing API key', type: 'invalid_request_error' } });

  const { valid, error, token } = TokenService.validateToken(tokenKey);
  if (!valid) return res.status(401).json({ error: { message: error, type: 'invalid_request_error' } });

  const modelList = getAccessibleModels(token).map(model => model.modelId);
  res.json({
    object: 'list',
    currency: 'CNY',
    data: PricingService.getPublicPricingForModels(modelList, token.userId ?? null).map(publicPrice),
  });
});

/** GET /v1/pricing/:model — 返回一个可用模型的公开价格。 */
router.get('/pricing/:model', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const tokenKey = extractToken(req);
  if (!tokenKey) return res.status(401).json({ error: { message: 'Missing API key', type: 'invalid_request_error' } });

  const { valid, error, token } = TokenService.validateToken(tokenKey);
  if (!valid) return res.status(401).json({ error: { message: error, type: 'invalid_request_error' } });

  const modelId = resolveApiModelId(req.params.model);
  const accessibleModels = getAccessibleModelIds(token);
  if (!accessibleModels.includes(modelId)) {
    return res.status(404).json({
      error: { message: `Model '${publicApiModelId(modelId)}' is not available`, type: 'invalid_request_error' },
    });
  }

  const pricing = PricingService.getPublicPricingForModels([modelId], token.userId ?? null)[0];
  if (!pricing) {
    return res.status(404).json({
      error: { message: `Model '${publicApiModelId(modelId)}' has no pricing rule`, type: 'invalid_request_error' },
    });
  }

  res.json(publicPrice(pricing));
});

/** GET /v1/billing/balance — 余额查询 */
router.get('/billing/balance', (req: Request, res: Response) => {
  const tokenKey = extractToken(req);
  if (!tokenKey) return res.status(401).json({ error: { message: 'Missing API key', type: 'invalid_request_error' } });

  const { valid, error, token } = TokenService.validateToken(tokenKey);
  if (!valid) return res.status(401).json({ error: { message: error, type: 'invalid_request_error' } });

  let balance = token.balance;
  if (balance === -1 && token.userId) {
    const check = BalanceService.checkBalance(token.userId, 0.01);
    balance = check.balance;
  }

  res.json({
    billing: true,
    key_name: token.name || 'API Token',
    balance: balance === -1 ? 999999 : balance,
    total_charged: token.usedAmount,
    status: token.status === 1 ? 'active' : 'disabled',
    group: 'default',
    is_admin: false
  });
});

/** GET /v1/billing/usage — 当前 Token 的调用明细与汇总 */
router.get('/billing/usage', (req: Request, res: Response) => {
  const tokenKey = extractToken(req);
  if (!tokenKey) return res.status(401).json({ error: { message: 'Missing API key', type: 'invalid_request_error' } });

  const { valid, error, token } = TokenService.validateToken(tokenKey);
  if (!valid) return res.status(401).json({ error: { message: error, type: 'invalid_request_error' } });

  const page = Math.max(1, Number.parseInt(String(req.query.page || '1'), 10) || 1);
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(String(req.query.page_size || '50'), 10) || 50));
  const startTime = req.query.start_time === undefined ? null : Number(req.query.start_time);
  const endTime = req.query.end_time === undefined ? null : Number(req.query.end_time);

  if ((startTime !== null && (!Number.isFinite(startTime) || startTime < 0))
    || (endTime !== null && (!Number.isFinite(endTime) || endTime < 0))) {
    return res.status(400).json({ error: { message: 'start_time and end_time must be millisecond timestamps', type: 'invalid_request_error' } });
  }
  if (startTime !== null && endTime !== null && startTime > endTime) {
    return res.status(400).json({ error: { message: 'start_time must not be greater than end_time', type: 'invalid_request_error' } });
  }

  const conditions: any[] = [eq(apiLogs.tokenId, token.id)];
  if (startTime !== null) {
    conditions.push(sql`${apiLogs.createdAt} >= datetime(${Math.floor(startTime / 1000)}, 'unixepoch')`);
  }
  if (endTime !== null) {
    conditions.push(sql`${apiLogs.createdAt} <= datetime(${Math.floor(endTime / 1000)}, 'unixepoch')`);
  }
  const where = and(...conditions);

  const rows = db.select({
    id: apiLogs.id,
    model: apiLogs.model,
    upstreamModel: apiLogs.upstreamModel,
    promptTokens: apiLogs.promptTokens,
    completionTokens: apiLogs.completionTokens,
    totalTokens: apiLogs.totalTokens,
    cost: apiLogs.cost,
    durationMs: apiLogs.durationMs,
    status: apiLogs.status,
    errorMessage: apiLogs.errorMessage,
    createdAt: apiLogs.createdAt,
  }).from(apiLogs)
    .where(where)
    .orderBy(desc(apiLogs.createdAt), desc(apiLogs.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize)
    .all();

  const aggregate = db.select({
    totalRequests: sql<number>`count(*)`,
    totalPromptTokens: sql<number>`coalesce(sum(${apiLogs.promptTokens}), 0)`,
    totalCompletionTokens: sql<number>`coalesce(sum(${apiLogs.completionTokens}), 0)`,
    totalTokens: sql<number>`coalesce(sum(${apiLogs.totalTokens}), 0)`,
    totalCost: sql<number>`coalesce(sum(${apiLogs.cost}), 0)`,
    successCount: sql<number>`coalesce(sum(case when ${apiLogs.status} = 'success' then 1 else 0 end), 0)`,
    errorCount: sql<number>`coalesce(sum(case when ${apiLogs.status} != 'success' then 1 else 0 end), 0)`,
  }).from(apiLogs).where(where).get();

  let balance = token.balance;
  if (balance === -1 && token.userId) {
    balance = BalanceService.checkBalance(token.userId, 0.01).balance;
  }

  res.json({
    balance: balance === -1 ? 999999 : balance,
    summary: {
      total_requests: Number(aggregate?.totalRequests || 0),
      total_prompt_tokens: Number(aggregate?.totalPromptTokens || 0),
      total_completion_tokens: Number(aggregate?.totalCompletionTokens || 0),
      total_tokens: Number(aggregate?.totalTokens || 0),
      total_cost: Number(aggregate?.totalCost || 0),
      success_count: Number(aggregate?.successCount || 0),
      error_count: Number(aggregate?.errorCount || 0),
    },
    items: rows.map(row => ({
      id: row.id,
      model: row.model,
      upstream_model: row.upstreamModel,
      prompt_tokens: row.promptTokens,
      completion_tokens: row.completionTokens,
      total_tokens: row.totalTokens,
      cost: row.cost,
      duration_ms: row.durationMs,
      status: row.status,
      error_message: row.errorMessage,
      created_at: row.createdAt,
    })),
    total: Number(aggregate?.totalRequests || 0),
    page,
    page_size: pageSize,
  });
});

/** POST /v1/chat/completions — 核心对话代理转发 */

function reserveApiCharge(token: any, cost: number, model: string, pricingSnapshot?: PricingSnapshot, operation?: string) {
  return reserveCharge(cost, amount => deductTokenOrUserBalance(token, amount, model),
    (amount, receipt) => { refundTokenOrUserBalance(token, amount, receipt); }, { tokenId: token.id, userId: token.userId, unlimitedToken: token.balance === -1, model, pricingSnapshot, operation });
}

function musicApiOwner(req:Request):MusicOwner {
  const key=extractToken(req);
  const result=key ? TokenService.validateToken(key,{allowExhausted:true}) : null;
  if(!result?.valid || !result.token) throw Object.assign(new Error(result?.error || 'Missing API key'),{status:401});
  const token=result.token;
  return {userId:token.userId,tokenId:token.id,allowedModels:token.allowedModels,
    reserve:(cost,model,snapshot,operation)=>{
      if(!checkTokenOrUserBalance(token,cost).sufficient)throw Object.assign(new Error('余额不足'),{status:402});
      return reserveApiCharge(token,cost,model,snapshot,operation);
    }};
}
router.use('/music',createMusicResourceRouter(musicApiOwner,(_req,_res,next)=>next(),undefined,apiMusicResult));
router.get('/music/models',(req,res,next)=>{
  try{
    const owner=musicApiOwner(req);
    res.json({data:getAccessibleModels({allowedModels:owner.allowedModels||[],userId:owner.userId}).filter(model=>JSON.parse(model.capabilities).includes('music'))
      .map(model=>({id:model.modelId,prices:musicPrices(musicBinding(model.modelId,owner.userId),owner.userId)}))});
  }catch(e){next(e);}
});
router.post('/music',(req,res,next)=>{
  try{
    const owner=musicApiOwner(req);
    if(req.body?.operation!==undefined&&!songOperation(req.body.operation))return res.status(400).json({error:'请通过素材或音色接口提交'});
    const {task}=createMusicTask(req.body,owner);res.status(202).json(apiMusicResult(task));void processMusicTask(task.id);
  }catch(e){next(e);}
});
router.get('/music',(req,res,next)=>{try{res.json({data:listMusicTasks(musicApiOwner(req)).map(apiMusicResult)});}catch(e){next(e);}});
router.get('/music/:id/results/:resultId/file',async (req,res,next)=>{
  try{res.setHeader('Cache-Control','private, no-store');const file=musicFile(req.params.id,musicApiOwner(req),req.params.resultId);if (redirectMusic(res,file,'music.mp3')) return;res.download(await musicDeliveryFile(file),'music.mp3');}catch(e){next(e);}
});
router.get('/music/:id/file',async (req,res,next)=>{
  try{res.setHeader('Cache-Control','private, no-store');const file=musicFile(req.params.id,musicApiOwner(req));if (redirectMusic(res,file,'music.mp3')) return;res.download(await musicDeliveryFile(file),'music.mp3');}catch(e){next(e);}
});
router.get('/music/by-request/:key',(req,res,next)=>{try{res.json(apiMusicResult(getMusicTaskByRequest(req.params.key,musicApiOwner(req))));}catch(e){next(e);}});
router.get('/music/:id',(req,res,next)=>{try{res.json(apiMusicResult(getMusicTask(req.params.id,musicApiOwner(req))));}catch(e){next(e);}});

export interface WebsiteChatReply {
  userId: number;
  deadline: number;
  imageCount?: number;
  reserve(cost: number, model: string, snapshot?: PricingSnapshot): Pick<ReturnType<typeof reserveApiCharge>, 'id' | 'settle' | 'review' | 'cancel'>;
  delta(text: string): void;
  finish(result: { status: 'complete' | 'failed' | 'review'; error?: string; promptTokens?: number; completionTokens?: number; totalTokens?: number; cost?: number }): void;
}

export async function handleChatCompletion(req: Request, res: Response, website?: WebsiteChatReply) {
  const startTime = Date.now();
  const clientIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.socket.remoteAddress || '';

  const tokenKey = website ? null : extractToken(req);
  const auth = tokenKey ? TokenService.validateToken(tokenKey) : null;
  if (!website && !auth?.valid) {
    return res.status(401).json({ error: { message: auth?.error || 'Missing API key', type: 'invalid_request_error' } });
  }
  const token = auth?.token;
  const userId = website?.userId ?? token?.userId ?? null;
  const tokenId = token?.id ?? null;
  if (!website && !normalizeApiModel(req, res)) return;

  const replyError = (status: number, error: unknown, review = false, names?: readonly string[]) => {
    if (!website) return res.status(status).json({ error });
    const safe = publicApiDiagnostics({ error }, names ?? privateChannelNames()).error;
    const message = typeof safe === 'string' ? safe : safe?.message || '上游未提供错误详情';
    const code = typeof safe?.code === 'string' ? ' · ' + safe.code : '';
    website.finish({ status: review ? 'review' : 'failed', error: 'HTTP ' + status + code + ' · ' + message });
  };
  const invalid = (status: number, message: string, type = 'invalid_request_error') => replyError(status, { message, type });

  const { model, messages, stream = false, ...otherParams } = req.body;
  if (!model) return invalid(400, 'model is required');
  if (getModelSpecification(model)?.routes.some(route => route.id.startsWith(CHANNEL_MODEL_ROUTE_PREFIX))) {
    return invalid(400, '模型类型与聊天接口不匹配');
  }
  if (!messages) return invalid(400, 'messages is required');

  if (userModelDenied(userId, model) || (token?.allowedModels.length && !token.allowedModels.includes(model))) {
    return invalid(403, 'Token has no access to model ' + model, 'permission_error');
  }

  const activeChatChannels = website?.imageCount
    ? ChannelService.getActiveChannels().filter(candidate =>
        channelSupportsChatImages(candidate)
        && (!isArunosChannel(candidate)
          || resolveArunosModelConfig(candidate.id, model, candidate.modelMapping?.[model] || model).imageInput),
      )
    : undefined;
  const channel = ChannelService.findChannelForModel(model, activeChatChannels);
  const candidateUpstreamModel = channel ? (channel.modelMapping[model] || model) : model;
  const arunosCfg = channel && isArunosChannel(channel)
    ? resolveArunosModelConfig(channel.id, model, candidateUpstreamModel)
    : undefined;
  const maxOutputTokens = arunosCfg ? arunosCfg.maxOutputTokens : 65536;
  const outputLimit = Number(otherParams.max_completion_tokens ?? otherParams.max_tokens ?? 4096);
  const choices = Number(otherParams.n ?? 1);
  if (!Number.isInteger(outputLimit) || outputLimit < 1 || outputLimit > maxOutputTokens || !Number.isInteger(choices) || choices < 1 || choices > 4)
    return invalid(400, `max_tokens must be 1..${maxOutputTokens} and n must be 1..4`);
  if (channel && isArunosChannel(channel)) {
    const arunosParamError = arunosChatParameterError(req.body, candidateUpstreamModel, arunosCfg);
    if (arunosParamError) return invalid(400, arunosParamError);
  }
  if (otherParams.max_completion_tokens !== undefined) { otherParams.max_completion_tokens = outputLimit; delete otherParams.max_tokens; }
  else otherParams.max_tokens = outputLimit;
  if (stream) otherParams.stream_options = { ...otherParams.stream_options, include_usage: true };
  // UTF-8 bytes conservatively cover text tokens; reserve extra for each media item.
  const serialized = website?.imageCount
    ? JSON.stringify({ messages, ...otherParams }, (key, value) => key === 'url' ? undefined : value)
    : JSON.stringify({ messages, ...otherParams });
  const mediaCount = website?.imageCount ?? (serialized.match(/"(?:image_url|input_audio|video_url)"/g) || []).length;
  const reasoningEffort = typeof otherParams.reasoning_effort === 'string' && otherParams.reasoning_effort.trim()
    ? otherParams.reasoning_effort.trim().toLowerCase()
    : undefined;
  const quote = PricingService.createQuoteResolver(true, userId);
  const calculateCost = (promptTokens: number, completionTokens: number) =>
    quote(model, { promptTokens, completionTokens, ...(reasoningEffort ? { reasoningEffort } : {}) }).cost;
  const reservedCost = calculateCost(Buffer.byteLength(serialized, 'utf8') + 1024 + mediaCount * 65536, outputLimit * choices);
  // Check for a useful error first; the reservation below performs the atomic deduction.
  const { sufficient, balance: currentBalance } = website ? BalanceService.checkBalance(website.userId, reservedCost) : checkTokenOrUserBalance(token, reservedCost);
  if (!sufficient) {
    if (website) return invalid(402, '余额不足。当前余额 ¥' + currentBalance.toFixed(2), 'insufficient_balance_error');
    return res.status(402).json({ error: { message: `Insufficient balance. Current: ¥${currentBalance.toFixed(2)}`, type: 'insufficient_balance_error' } });
  }

  if (!channel) {
    return invalid(404, 'No available channel for model ' + model, 'not_found_error');
  }

  const upstreamModel = channel.modelMapping[model] || model;
  if(isImage2proChannel(channel) && (choices!==1 || typeof stream!=='boolean' || req.body.max_tokens!==undefined && req.body.max_completion_tokens!==undefined))return invalid(400,'Image2Pro 文本 n 只能为 1，stream 必须为布尔值，max_tokens 与 max_completion_tokens 不能同时传入');
  if (isImage2proChannel(channel)) {
    const message = image2proChatParameterError(req.body);
    if (message) return invalid(400, message);
  }
  const upstreamUrl = isArunosChannel(channel)
    ? arunosChatUrl(channel.baseUrl)
    : isImage2proChannel(channel)
      ? image2proBase(channel.baseUrl) + '/chat/completions'
      : (isZonghengChannel(channel) ? zonghengBaseUrl(channel.baseUrl) : channel.baseUrl.replace(/\/+$/, '')) + '/v1/chat/completions';
  const upstreamBody = JSON.stringify({
    model: upstreamModel,
    messages,
    stream,
    ...otherParams,
  });

  let reservation: ReturnType<WebsiteChatReply['reserve']> | undefined;
  try {
    const pricingSnapshot = quote(model, { ...(reasoningEffort ? { reasoningEffort } : {}) }).pricingSnapshot;
    reservation = website
      ? website.reserve(reservedCost, model, pricingSnapshot)
      : reserveApiCharge(token, reservedCost, model, pricingSnapshot);
    if (!website) res.setHeader('X-Billing-Reservation', reservation.id);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), channel.timeout || 120000);

    let upstreamRes: globalThis.Response;
    try { upstreamRes = await fetch(upstreamUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${isArunosChannel(channel) ? arunosApiKey(channel.apiKey) : channel.apiKey}`,
        ...(isImage2proChannel(channel)?{'Idempotency-Key':reservation.id}:{}),
      },
      body: upstreamBody,
      signal: website ? AbortSignal.any([controller.signal, AbortSignal.timeout(Math.max(1, website.deadline - Date.now()))]) : controller.signal,
      redirect: isImage2proChannel(channel) || isArunosChannel(channel) ? 'error' : 'follow',
    }); } finally { clearTimeout(timer); }

    if (!upstreamRes.ok) {
      const errBody = await upstreamRes.text();
      if (isArunosChannel(channel)) {
        const classified = classifyArunosChatError(upstreamRes.status, errBody, upstreamRes.headers, channel.apiKey);
        const rejected = classified.rejected || shouldAutoRefundUnconfirmedSubmission();
        if (!rejected) reservation.review();
        else reservation.cancel();
        db.insert(apiLogs).values({
          tokenId, channelId: channel.id, model, upstreamModel,
          durationMs: Date.now() - startTime, status: 'error', errorMessage: classified.diagnostic, clientIp,
        }).run();
        return replyError(
          upstreamRes.status,
          classified.errorPayload,
          !rejected,
          website ? [...privateChannelNames(), arunosApiKey(channel.apiKey)] : undefined,
        );
      }
      if(isImage2proChannel(channel)){
        let raw:any;try{raw=JSON.parse(errBody);}catch{}
        const errCode = typeof raw?.error?.code === 'string' ? raw.error.code.trim() : '';
        const rejected=([400,401,402,403,404,405,413,415,422,429].includes(upstreamRes.status)
          || (upstreamRes.status === 503 && ['origin_draining', 'no_available_channel', 'model_not_found', 'channel_not_found', 'service_unavailable'].includes(errCode)))
          && typeof raw?.error?.message==='string'
          || shouldAutoRefundUnconfirmedSubmission();
        if(!rejected)reservation.review();else reservation.cancel();
        db.insert(apiLogs).values({tokenId,channelId:channel.id,model,upstreamModel,durationMs:Date.now()-startTime,status:'error',errorMessage:upstreamDiagnostic('Image2Pro','文本提交',raw||{message:'非 JSON 响应'},channel.apiKey,upstreamRes.status),clientIp}).run();
        return replyError(upstreamRes.status, {message:upstreamDiagnostic('Image2Pro','文本提交',raw||{message:'上游未返回 JSON 错误体'},channel.apiKey,upstreamRes.status),type:raw?.error?.type||'upstream_error',code:raw?.error?.code}, !rejected, website ? [...privateChannelNames(), channel.apiKey] : undefined);
      }
      const durationMs = Date.now() - startTime;

      db.insert(apiLogs).values({
        tokenId, channelId: channel.id, model, upstreamModel,
        durationMs, status: 'error', errorMessage: `HTTP ${upstreamRes.status}: ${errBody.slice(0, 500)}`, clientIp,
      }).run();

      if (website) {
        let error: { error?: { message?: string; code?: string } } = {};
        try { error = JSON.parse(errBody); } catch { /* Non-JSON responses may contain private HTML. */ }
        const review = !shouldAutoRefundUnconfirmedSubmission()
          && (upstreamRes.status < 400 || upstreamRes.status >= 500 || typeof error?.error?.message !== 'string');
        if (review) reservation.review();
        else reservation.cancel();
        return replyError(upstreamRes.status, error?.error || '上游未返回结构化错误详情', review, [...privateChannelNames(), channel.apiKey]);
      }
      return res.status(upstreamRes.status).json(JSON.parse(errBody));
    }

    if (stream && (website || isArunosChannel(channel)) && upstreamRes.headers.get('content-type')?.includes('application/json')) {
      const body = await upstreamRes.json().catch(() => ({ message: '流式响应返回无法解析的 JSON' }));
      reservation.review();
      const diag = upstreamDiagnostic(
        isArunosChannel(channel) ? 'Arunos' : channel.type,
        '对话响应',
        body,
        isArunosChannel(channel) ? arunosApiKey(channel.apiKey) : channel.apiKey,
        upstreamRes.status,
      );
      if (isArunosChannel(channel)) {
        db.insert(apiLogs).values({
          tokenId, channelId: channel.id, model, upstreamModel,
          durationMs: Date.now() - startTime, status: 'billing_review', errorMessage: diag, clientIp,
        }).run();
      }
      return replyError(
        502,
        website ? diag : { message: diag, type: 'upstream_error' },
        true,
        website ? [...privateChannelNames(), arunosApiKey(channel.apiKey)] : undefined,
      );
    }

    if (stream) {
      if (!website) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
      }

      const reader = upstreamRes.body?.getReader();
      if (!reader) {
        if (website || isImage2proChannel(channel) || isArunosChannel(channel)) reservation.review();
        return replyError(website ? 502 : 500, { message: 'No response body', type: 'server_error' }, Boolean(website));
      }

      const decoder = new TextDecoder();
      let totalPromptTokens = 0;
      let totalCompletionTokens = 0;
      let sawUsage = false;
      let sawDone = false;
      let pending = "";
      let streamError: string | undefined;
      let websiteStreamReason: string | undefined;
      let receivedText = false;

      try {
        while (true) {
          const { done, value } = await reader.read();
          const chunk = done ? decoder.decode() : decoder.decode(value, { stream: true });
          pending += chunk;
          const lines = pending.split('\n');
          pending = done ? '' : lines.pop()!;
          for (const line of lines) {
            let forwarded = line;
            if(line.startsWith('data:')&&line.slice(5).trim()==='[DONE]')sawDone=true;
            if (line.startsWith('data:') && line.slice(5).trim() !== '[DONE]' && (!website || line.slice(5).trim())) {
              let data: any;
              try { data = JSON.parse(line.slice(5).trim()); } catch {
                if (isImage2proChannel(channel)) streamError = 'Image2Pro 响应流含不完整 JSON，原请求待核对';
                else if (isArunosChannel(channel)) streamError = 'Arunos 响应流含不完整 JSON，原请求待核对';
              }
              if (website && !data) streamError = '上游对话流包含无效 JSON';
              const delta = data?.choices?.[0]?.delta?.content;
              if (website && typeof delta === 'string' && delta) {
                receivedText = true;
                website.delta(delta);
              }
              if (data?.error) {
                const secretKey = isArunosChannel(channel) ? arunosApiKey(channel.apiKey) : channel.apiKey;
                if (website) {
                  const safe = publicApiDiagnostics({ error: data.error }, [...privateChannelNames(), secretKey]).error;
                  const code = safe?.code ? ' · ' + safe.code : '';
                  websiteStreamReason = '对话响应' + code + ' · ' + (safe?.message || safe);
                }
                const providerLabel = isArunosChannel(channel) ? 'Arunos' : (channel.type || 'OpenAI-compatible');
                streamError = upstreamDiagnostic(providerLabel, '响应流', data, secretKey);
                forwarded = 'data: ' + JSON.stringify(
                  isArunosChannel(channel)
                    ? publicApiDiagnostics({ error: { message: streamError } }, [...privateChannelNames(), secretKey])
                    : isImage2proChannel(channel)
                      ? { error: { message: streamError } }
                      : publicApiDiagnostics(data, privateChannelNames()),
                );
              }
              if (data?.usage && ((!website && !isArunosChannel(channel)) || (
                Number.isSafeInteger(data.usage.prompt_tokens) && data.usage.prompt_tokens >= 0 &&
                Number.isSafeInteger(data.usage.completion_tokens) && data.usage.completion_tokens >= 0
              ))) {
                sawUsage = true;
                totalPromptTokens = data.usage.prompt_tokens || 0;
                totalCompletionTokens = data.usage.completion_tokens || 0;
              }
            }
            if (!website) res.write(forwarded + '\n');
          }
          if (done) break;
        }
      } finally {
        reader.releaseLock();
      }

      const cost = sawUsage ? calculateCost(totalPromptTokens, totalCompletionTokens) : reservedCost;
      if (website) {
        if (streamError || !sawDone || !sawUsage) reservation.review();
        else reservation.settle(cost);
        if (streamError || !sawDone || !sawUsage || cost > reservedCost + 0.000001) {
          const error = websiteStreamReason || streamError || (!sawDone ? '上游对话流未正常结束'
            : !sawUsage ? '上游未返回 Token 用量' : '上游用量超过预扣金额');
          website.finish({ status: 'review', error });
        } else {
          website.finish(receivedText ? { status: 'complete', promptTokens: totalPromptTokens, completionTokens: totalCompletionTokens, totalTokens: totalPromptTokens + totalCompletionTokens, cost } : { status: 'failed', error: '上游已结束回复，但未返回文本内容' });
        }
      } else if (isArunosChannel(channel) && (streamError || !sawDone || !sawUsage)) {
        reservation.review();
        if (!streamError && !sawDone) {
          res.write('data: ' + JSON.stringify({ error: { message: '对话响应流未正常结束，原请求待核对，请勿重发' } }) + '\n\n');
        }
      } else if(isImage2proChannel(channel) && (streamError || !sawDone)){reservation.review();if(!streamError)res.write('data: '+JSON.stringify({error:{message:'Image2Pro 响应流未正常结束，原请求待核对，请勿重发'}})+'\n\n');}
      else if (sawUsage) reservation.settle(cost); else reservation.review();
      if (!website) res.end();

      db.insert(apiLogs).values({
        tokenId, channelId: channel.id, model, upstreamModel,
        promptTokens: totalPromptTokens, completionTokens: totalCompletionTokens,
        totalTokens: totalPromptTokens + totalCompletionTokens,
        cost, durationMs: Date.now() - startTime, status: streamError ? 'error' : (website || isImage2proChannel(channel) || isArunosChannel(channel))&&!sawDone ? 'billing_review' : sawUsage && cost <= reservedCost ? 'success' : 'billing_review', errorMessage: streamError, clientIp,
      }).run();
      return;
    }

    let responseBody: any;
    try {
      responseBody = await upstreamRes.json();
    } catch (parseErr: any) {
      if (isArunosChannel(channel)) {
        reservation.review();
        throw new Error(upstreamDiagnostic('Arunos', '文本响应非 JSON', { message: parseErr?.message || '响应无法解析为 JSON' }, arunosApiKey(channel.apiKey), upstreamRes.status));
      }
      throw parseErr;
    }
    if (isArunosChannel(channel) && (responseBody?.error || !Array.isArray(responseBody?.choices) || !responseBody.choices.length)) {
      reservation.review();
      throw new Error(upstreamDiagnostic('Arunos', '文本响应不完整', responseBody, arunosApiKey(channel.apiKey), upstreamRes.status));
    }
    if(isImage2proChannel(channel) && (responseBody.error || !Array.isArray(responseBody.choices) || !responseBody.choices.length)){reservation.review();throw new Error(upstreamDiagnostic('Image2Pro','文本响应不完整',responseBody,channel.apiKey,upstreamRes.status));}
    const durationMs = Date.now() - startTime;

    const validUsage = isArunosChannel(channel)
      ? Boolean(
          responseBody.usage
          && Number.isSafeInteger(responseBody.usage.prompt_tokens) && responseBody.usage.prompt_tokens >= 0
          && Number.isSafeInteger(responseBody.usage.completion_tokens) && responseBody.usage.completion_tokens >= 0,
        )
      : Boolean(responseBody.usage);
    const promptTokens = validUsage ? (responseBody.usage?.prompt_tokens || 0) : 0;
    const completionTokens = validUsage ? (responseBody.usage?.completion_tokens || 0) : 0;
    const totalTokens = validUsage ? (responseBody.usage?.total_tokens || promptTokens + completionTokens) : 0;

    const cost = validUsage ? calculateCost(promptTokens, completionTokens) : reservedCost;
    if (validUsage) reservation.settle(cost); else reservation.review();
    res.setHeader('X-Billing-Status', validUsage && cost <= reservedCost ? 'settled' : 'review');

    db.insert(apiLogs).values({
      tokenId, channelId: channel.id, model, upstreamModel,
      promptTokens, completionTokens, totalTokens,
      cost, durationMs, status: validUsage && cost <= reservedCost ? 'success' : 'billing_review', clientIp,
    }).run();

    res.json(responseBody);
  } catch (err: any) {
    if (website || isImage2proChannel(channel) || isArunosChannel(channel)) reservation?.review();
    const durationMs = Date.now() - startTime;
    const rawErrorMessage = err.name === 'AbortError' ? 'upstream timeout' : err.message;
    const errorMessage = isArunosChannel(channel)
      ? (typeof rawErrorMessage === 'string' && rawErrorMessage.startsWith('[上游诊断 ')
        ? rawErrorMessage
        : upstreamDiagnostic('Arunos', '对话请求', { message: rawErrorMessage }, arunosApiKey(channel.apiKey)))
      : rawErrorMessage;

    db.insert(apiLogs).values({
      tokenId, channelId: channel.id, model, upstreamModel,
      durationMs, status: 'error', errorMessage, clientIp,
    }).run();

    if (website) {
      const message = isArunosChannel(channel)
        ? errorMessage
        : upstreamDiagnostic(channel.type, '对话请求', { message: errorMessage }, channel.apiKey);
      return replyError(err.status || 502, message, Boolean(reservation));
    }
    if (res.headersSent) res.end();
    else res.status(err.status || 502).json({ error: { message: isArunosChannel(channel) ? errorMessage : `Upstream error: ${errorMessage}`, type: 'server_error' } });
  } finally { reservation?.cancel(); }
}

router.post('/chat/completions', (req, res) => handleChatCompletion(req, res));

/** POST /v1/responses — OpenAI 原生 Responses API 转发（当前支持 Arunos 渠道） */
export async function handleResponses(req: Request, res: Response) {
  const startTime = Date.now();
  const clientIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.socket.remoteAddress || '';

  const tokenKey = extractToken(req);
  const auth = tokenKey ? TokenService.validateToken(tokenKey) : null;
  if (!auth?.valid || !auth.token) {
    return res.status(401).json({ error: { message: auth?.error || 'Missing API key', type: 'invalid_request_error' } });
  }
  const token = auth.token;
  const userId = token.userId ?? null;
  const tokenId = token.id ?? null;
  if (!normalizeApiModel(req, res)) return;

  const invalid = (status: number, message: string, type = 'invalid_request_error') =>
    res.status(status).json({ error: { message, type } });

  const { model, input, stream = false, ...otherParams } = req.body ?? {};
  if (!model || typeof model !== 'string') return invalid(400, 'model is required');
  if (getModelSpecification(model)?.routes.some(route => route.id.startsWith(CHANNEL_MODEL_ROUTE_PREFIX))) {
    return invalid(400, '模型类型与 Responses 接口不匹配');
  }
  if (userModelDenied(userId, model) || (token.allowedModels.length && !token.allowedModels.includes(model))) {
    return invalid(403, 'Token has no access to model ' + model, 'permission_error');
  }

  const channel = ChannelService.findChannelForModel(model);
  if (channel && !isArunosChannel(channel)) {
    return invalid(400, '当前模型所属渠道尚未接入 /v1/responses 协议，请改用 /v1/chat/completions');
  }
  const upstreamModel = channel ? (channel.modelMapping[model] || model) : model;
  const arunosCfg = channel ? resolveArunosModelConfig(channel.id, model, upstreamModel) : undefined;
  const paramError = arunosResponsesParameterError(req.body ?? {}, upstreamModel, arunosCfg);
  if (paramError) return invalid(400, paramError);

  const outputLimit = Number(otherParams.max_output_tokens ?? 4096);
  otherParams.max_output_tokens = outputLimit;
  const serialized = JSON.stringify({ input, ...otherParams });
  const mediaCount = (serialized.match(/"(?:input_image|image_url|input_audio|input_file)"/g) || []).length;
  const reasoningEffort = typeof otherParams.reasoning?.effort === 'string' && otherParams.reasoning.effort.trim()
    ? otherParams.reasoning.effort.trim().toLowerCase()
    : undefined;
  const quote = PricingService.createQuoteResolver(true, userId);
  const calculateCost = (promptTokens: number, completionTokens: number) =>
    quote(model, { promptTokens, completionTokens, ...(reasoningEffort ? { reasoningEffort } : {}) }).cost;
  const reservedCost = calculateCost(Buffer.byteLength(serialized, 'utf8') + 1024 + mediaCount * 65536, outputLimit);

  const { sufficient, balance: currentBalance } = checkTokenOrUserBalance(token, reservedCost);
  if (!sufficient) {
    return res.status(402).json({
      error: { message: `Insufficient balance. Current: ¥${currentBalance.toFixed(2)}`, type: 'insufficient_balance_error' },
    });
  }
  if (!channel) {
    return invalid(404, 'No available channel for model ' + model, 'not_found_error');
  }

  const secretKey = arunosApiKey(channel.apiKey);
  const upstreamUrl = arunosResponsesUrl(channel.baseUrl);
  const upstreamBody = JSON.stringify({
    model: upstreamModel,
    input,
    ...(req.body?.stream !== undefined ? { stream } : {}),
    ...otherParams,
  });

  let reservation: ReturnType<typeof reserveApiCharge> | undefined;
  try {
    const pricingSnapshot = quote(model, { ...(reasoningEffort ? { reasoningEffort } : {}) }).pricingSnapshot;
    reservation = reserveApiCharge(token, reservedCost, model, pricingSnapshot, 'responses');
    res.setHeader('X-Billing-Reservation', reservation.id);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), channel.timeout || 120000);

    let upstreamRes: globalThis.Response;
    try {
      upstreamRes = await fetch(upstreamUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${secretKey}`,
        },
        body: upstreamBody,
        signal: controller.signal,
        redirect: 'error',
      });
    } finally {
      clearTimeout(timer);
    }

    if (!upstreamRes.ok) {
      const errBody = await upstreamRes.text();
      const classified = classifyArunosChatError(upstreamRes.status, errBody, upstreamRes.headers, secretKey, 'Responses 提交');
      const rejected = classified.rejected || shouldAutoRefundUnconfirmedSubmission();
      if (!rejected) reservation.review();
      else reservation.cancel();
      db.insert(apiLogs).values({
        tokenId, channelId: channel.id, model, upstreamModel,
        durationMs: Date.now() - startTime, status: 'error', errorMessage: classified.diagnostic, clientIp,
      }).run();
      return res.status(upstreamRes.status).json({ error: classified.errorPayload });
    }

    if (stream && upstreamRes.headers.get('content-type')?.includes('application/json')) {
      const body = await upstreamRes.json().catch(() => ({ message: '流式 Responses 返回无法解析的 JSON' }));
      reservation.review();
      const diag = upstreamDiagnostic('Arunos', 'Responses 对话响应', body, secretKey, upstreamRes.status);
      db.insert(apiLogs).values({
        tokenId, channelId: channel.id, model, upstreamModel,
        durationMs: Date.now() - startTime, status: 'billing_review', errorMessage: diag, clientIp,
      }).run();
      return res.status(502).json({ error: { message: diag, type: 'upstream_error' } });
    }

    if (stream) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');

      const reader = upstreamRes.body?.getReader();
      if (!reader) {
        reservation.review();
        return res.status(502).json({ error: { message: 'No response body', type: 'server_error' } });
      }

      const decoder = new TextDecoder();
      let totalPromptTokens = 0;
      let totalCompletionTokens = 0;
      let totalTokens = 0;
      let sawUsage = false;
      let sawTerminal = false;
      let pending = '';
      let streamError: string | undefined;

      try {
        while (true) {
          const { done, value } = await reader.read();
          const chunk = done ? decoder.decode() : decoder.decode(value, { stream: true });
          pending += chunk;
          const lines = pending.split('\n');
          pending = done ? '' : lines.pop()!;
          for (const line of lines) {
            let forwarded = line;
            if (line.startsWith('data:')) {
              const payloadText = line.slice(5).trim();
              if (payloadText === '[DONE]') {
                sawTerminal = true;
              } else if (payloadText) {
                let data: any;
                try {
                  data = JSON.parse(payloadText);
                } catch {
                  streamError = 'Arunos Responses 响应流含不完整 JSON，原请求待核对';
                }
                if (data) {
                  if (data.type === 'response.completed' || data.type === 'response.incomplete') {
                    sawTerminal = true;
                  }
                  if (data.type === 'error' || data.type === 'response.failed' || data.error) {
                    streamError = upstreamDiagnostic('Arunos', 'Responses 响应流', data.response?.error ?? data.error ?? data, secretKey);
                    forwarded = 'data: ' + JSON.stringify(
                      publicApiDiagnostics({ error: { message: streamError } }, [...privateChannelNames(), secretKey]),
                    );
                  }
                  const parsedUsage = extractArunosResponsesUsage(data);
                  if (parsedUsage) {
                    sawUsage = true;
                    totalPromptTokens = parsedUsage.promptTokens;
                    totalCompletionTokens = parsedUsage.completionTokens;
                    totalTokens = parsedUsage.totalTokens;
                  }
                }
              }
            }
            res.write(forwarded + '\n');
          }
          if (done) break;
        }
      } finally {
        reader.releaseLock();
      }

      const cost = sawUsage ? calculateCost(totalPromptTokens, totalCompletionTokens) : reservedCost;
      if (streamError || !sawTerminal || !sawUsage) {
        reservation.review();
        if (!streamError && !sawTerminal) {
          res.write('data: ' + JSON.stringify({ error: { message: 'Responses 响应流未正常结束，原请求待核对，请勿重发' } }) + '\n\n');
        }
      } else {
        reservation.settle(cost);
      }
      res.end();

      db.insert(apiLogs).values({
        tokenId, channelId: channel.id, model, upstreamModel,
        promptTokens: totalPromptTokens, completionTokens: totalCompletionTokens, totalTokens,
        cost, durationMs: Date.now() - startTime,
        status: streamError ? 'error' : !sawTerminal || !sawUsage || cost > reservedCost ? 'billing_review' : 'success',
        errorMessage: streamError, clientIp,
      }).run();
      return;
    }

    let responseBody: any;
    try {
      responseBody = await upstreamRes.json();
    } catch (parseErr: any) {
      reservation.review();
      throw new Error(upstreamDiagnostic('Arunos', 'Responses 响应非 JSON', { message: parseErr?.message || '响应无法解析为 JSON' }, secretKey, upstreamRes.status));
    }
    if (
      responseBody?.error
      || responseBody?.status === 'failed'
      || (!Array.isArray(responseBody?.output) && typeof responseBody?.output_text !== 'string')
    ) {
      reservation.review();
      throw new Error(upstreamDiagnostic('Arunos', 'Responses 响应不完整', responseBody, secretKey, upstreamRes.status));
    }
    const durationMs = Date.now() - startTime;
    const parsedUsage = extractArunosResponsesUsage(responseBody);
    const promptTokens = parsedUsage?.promptTokens ?? 0;
    const completionTokens = parsedUsage?.completionTokens ?? 0;
    const totalTokens = parsedUsage?.totalTokens ?? 0;
    const cost = parsedUsage ? calculateCost(promptTokens, completionTokens) : reservedCost;
    if (parsedUsage) reservation.settle(cost);
    else reservation.review();
    res.setHeader('X-Billing-Status', parsedUsage && cost <= reservedCost ? 'settled' : 'review');

    db.insert(apiLogs).values({
      tokenId, channelId: channel.id, model, upstreamModel,
      promptTokens, completionTokens, totalTokens,
      cost, durationMs, status: parsedUsage && cost <= reservedCost ? 'success' : 'billing_review', clientIp,
    }).run();

    res.json(responseBody);
  } catch (err: any) {
    reservation?.review();
    const durationMs = Date.now() - startTime;
    const rawErrorMessage = err.name === 'AbortError' ? 'upstream timeout' : err.message;
    const errorMessage = typeof rawErrorMessage === 'string' && rawErrorMessage.startsWith('[上游诊断 ')
      ? rawErrorMessage
      : upstreamDiagnostic('Arunos', 'Responses 请求', { message: rawErrorMessage }, secretKey);

    db.insert(apiLogs).values({
      tokenId, channelId: channel.id, model, upstreamModel,
      durationMs, status: 'error', errorMessage, clientIp,
    }).run();

    if (res.headersSent) res.end();
    else res.status(err.status || 502).json({ error: { message: errorMessage, type: 'server_error' } });
  } finally {
    reservation?.cancel();
  }
}

router.post('/responses', (req, res) => handleResponses(req, res));

/** Original image results remain available to their issuing token even when exhausted. */
router.get('/images/tasks/:id', async (req: Request, res: Response) => {
  const key = extractToken(req);
  if (!key) return res.status(401).json({error:'Missing API key'});
  const auth = TokenService.validateToken(key, {allowExhausted:true});
  if (!auth.valid || !auth.token) return res.status(401).json({error:auth.error});
  const match = /^task_([1-9][0-9]*)$/.exec(String(req.params.id));
  const row = match ? db.select().from(contents).where(eq(contents.id,Number(match[1]))).get() : undefined;
  const meta = row ? JSON.parse(row.metadata || '{}') : {};
  if (!row || row.type !== 'image' || (!meta.hussImage && !meta.muyeImageRequest && !meta.snumomImageRequest && !meta.funAiImage) || meta.tokenId !== auth.token.id || row.userId !== (auth.token.userId || 0)) return res.status(404).json({error:'Task not found'});
  if (row.status==='completed' && Array.isArray(meta.imageUrls)) {
    try {
      const {ensureHistoryImage}=await import('../services/historyImageRestore.js');
      const {uploadPath}=await import('../services/uploadAccess.js');
      for (const url of meta.imageUrls) {
        const resource=uploadPath(url);
        if(resource) await ensureHistoryImage(resource);
      }
    } catch {return res.status(502).json({error:'图片原件暂不可用，请稍后重试'});}
  }
  return res.json({task_id:req.params.id,status:row.status,
    phase:row.status === 'completed' ? 'completed' : meta.upstreamGenerated ? 'saving' : row.status,
    poll_after_ms:5000, ...(row.status === 'completed' ? {data:(meta.imageUrls || []).map((url:string) => ({url:issueUploadUrl(url,req.protocol+'://'+req.get('host'))}))} : {}),
    ...(row.status === 'failed' || meta.requiresReview ? {error:publicGenerationError(meta.error || meta.failureReason || '上游未提供具体原因', privateFunAiIdentifiers(meta))} : {})});
});

// API keys are not website JWTs. Resolve references only after authentication
// and (for video) the idempotency claim. Never use the billing fallback user.
type ApiGeneration = { token: ReturnType<typeof TokenService.validateToken>['token']; startTime: number; clientIp: string };
async function withApiReferences(req: Request, res: Response, context: ApiGeneration,
  submit: (req: Request, res: Response, context: ApiGeneration) => Promise<unknown>) {
  const id = Number(context.token.userId);
  let owner: number | undefined;
  try {
    if (Number.isSafeInteger(id) && id > 0 && sqlite.prepare('SELECT 1 FROM users WHERE id=? AND is_active=1').get(id)) owner = id;
    req.body = await preparePrivateReferences(req.body, () => owner);
  } catch (error) {
    cleanupFiles(req.files);
    return res.status(400).json({error:(error as Error).message});
  }
  return owner ? mediaOwnerContext.run(owner, submit, req, res, context) : submit(req, res, context);
}

/** POST /v1/images/generations — 图片生成代理转发 */
router.post('/images/generations', async (req: Request, res: Response) => {
  const startTime = Date.now();
  const clientIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.socket.remoteAddress || '';

  const tokenKey = extractToken(req);
  if (!tokenKey) return res.status(401).json({ error: { message: 'Missing API key', type: 'invalid_request_error' } });

  const { valid, error, token } = TokenService.validateToken(tokenKey);
  if (!valid) return res.status(401).json({ error: { message: error, type: 'invalid_request_error' } });

  if (!normalizeApiModel(req, res)) return;
  return withApiReferences(req, res, { token, startTime, clientIp }, submitApiImage);
});

async function submitApiImage(req: Request, res: Response, { token, startTime, clientIp }: ApiGeneration) {
  if (await handleSpecificationGeneration(req, res, 'image', { token, reserve: (amount, id, snapshot) => reserveApiCharge(token, amount, id, snapshot) })) return;
  const { model, prompt, n = 1, size = '1024x1024', response_format = 'url', ...otherParams } = req.body;
  if (!model) return res.status(400).json({ error: { message: 'model is required', type: 'invalid_request_error' } });
  if (!prompt) return res.status(400).json({ error: { message: 'prompt is required', type: 'invalid_request_error' } });

  const count = Number(n);
  if (!Number.isInteger(count) || count < 1 || count > 4) {
    return res.status(400).json({ error: { message: 'n must be an integer between 1 and 4', type: 'invalid_request_error' } });
  }

  if (userModelDenied(token.userId, model) || (token.allowedModels.length > 0 && !token.allowedModels.includes(model))) {
    return res.status(403).json({ error: { message: `Token has no access to model ${model}`, type: 'permission_error' } });
  }

  const channel = (isMingFeiImageModel(model)
    ? ChannelService.findChannelsForModel(model).find(candidate => isMingFeiImageChannel(candidate))
    : isSiYueTianImageModel(model)
    ? ChannelService.findChannelsForModel(model).find(candidate => isSiYueTianImageChannel(candidate, model))
    : null) || ChannelService.findChannelForModel(model);
  if (!channel) {
    return res.status(404).json({ error: { message: `No available channel for model ${model}`, type: 'not_found_error' } });
  }

  let zonghengSize = size;
  if (isZonghengChannel(channel)) {
    try {
      validateZonghengImageReferences(req.body);
      if (!['url', 'b64_json'].includes(response_format)) throw new Error('response_format 仅支持 url 或 b64_json');
      zonghengSize = req.body.size || zonghengImageSize(otherParams.aspect_ratio || '1:1', otherParams.output_resolution || otherParams.resolution || '1K');
      buildZonghengImagePayload({ model, prompt, size: zonghengSize, aspectRatio: otherParams.aspect_ratio, quality: otherParams.quality, n: count,
      referenceImages: otherParams.reference_images || otherParams.images || otherParams.image_urls || (otherParams.image_url ? [otherParams.image_url] : []) }); }
    catch (e: any) { return res.status(400).json({ error: { message: e.message, type: 'invalid_request_error' } }); }
    if (PricingService.quote(model, {count:1}, false, token.userId ?? null).billingType !== 'per_call') return res.status(400).json({ error: { message: '请先配置模型价格', type: 'invalid_request_error' } });
  }
  const billingResolution = isMingFeiImageModel(model)
    ? normalizeMingFeiResolution(otherParams.output_resolution || otherParams.resolution)
    : isZonghengChannel(channel) ? String(otherParams.output_resolution || otherParams.resolution || '1K')
    : String(otherParams.resolution || '');
  const pricingQuote = PricingService.quote(model, { resolution: billingResolution, count }, false, token.userId ?? null);
  const unitCost = pricingQuote.cost / count;
  const totalCost = Math.round(pricingQuote.cost * 1_000_000) / 1_000_000;

  const { sufficient, balance: currentBalance } = checkTokenOrUserBalance(token, totalCost);
  if (!sufficient) {
    return res.status(402).json({ error: { message: `Insufficient balance. Required: ¥${totalCost.toFixed(2)}, Current: ¥${currentBalance.toFixed(2)}`, type: 'insufficient_balance_error' } });
  }

  const upstreamModel = channel.modelMapping[model] || model;
  const baseUrl = channel.baseUrl.replace(/\/+$/, '');
  const upstreamUrl = `${baseUrl}/v1/images/generations`;

  let reservation: ReturnType<typeof reserveApiCharge> | undefined;
  try {
    reservation = reserveApiCharge(token, totalCost, model, pricingQuote.pricingSnapshot);
    if (isZonghengChannel(channel)) {
      const imageId = ContentService.save({ userId: token.userId || 1, type: 'image', modelId: model, title: prompt.slice(0,200), cost: totalCost, status: 'processing',
        metadata: { source: 'api', pricingSnapshot: pricingQuote.pricingSnapshot, resolution: billingResolution, channelId: channel.id, upstreamModel, billingReservationId: reservation.id, billingStatus: 'reserved', count } });
      let accepted = false;
      let submitted = false;
      let upstreamImages: string[] = [];
      try {
        const images = await generateZonghengImages(channel.baseUrl, channel.apiKey, { model: upstreamModel, prompt, size: zonghengSize,
          aspectRatio: otherParams.aspect_ratio, quality: otherParams.quality, n: count }, () => {
            db.update(contents).set({ metadata: JSON.stringify({source:'api',pricingSnapshot:pricingQuote.pricingSnapshot,resolution:billingResolution,channelId:channel.id,upstreamModel,billingReservationId:reservation!.id,
              billingStatus:'reserved',count,zonghengSubmissionStarted:new Date().toISOString()}) }).where(eq(contents.id,imageId)).run();
            submitted = true;
          }, channel.timeout);
        accepted = true; upstreamImages = images.map((item: any) => item.url);
        const urls = await Promise.all(images.map((item: any, index: number) => localizeGeneratedImage(item.url, 'zongheng_api_' + imageId + '_' + index, req, { ...channel, apiKey: '' }, {relative:true})));
        const data = await Promise.all(urls.map(async (url: string) => response_format === 'b64_json'
          ? { b64_json: (await readEdgeBytes(url.replace(/^\/(?:api\/)?/,'')) ??
                fs.readFileSync(path.resolve('data',url.replace(/^\/(?:api\/)?/,'')))).toString('base64') }
          : { url: req.protocol + '://' + req.get('host') + url }));
        const cost = Math.min(totalCost, Math.round(totalCost * urls.length / count * 1_000_000) / 1_000_000);
        reservation.settle(cost);
        db.update(contents).set({ status: 'completed', resultUrl: urls[0], cost, metadata: JSON.stringify({ source: 'api', pricingSnapshot: pricingQuote.pricingSnapshot, resolution: billingResolution, channelId: channel.id,
          billingReservationId: reservation.id, billingStatus: 'settled', imageUrls: urls, upstreamImageUrls: upstreamImages, count, completedAt: new Date().toISOString() }) }).where(eq(contents.id,imageId)).run();
        db.insert(apiLogs).values({tokenId:token.id,channelId:channel.id,model,upstreamModel,cost,durationMs:Date.now()-startTime,status:'success',clientIp}).run();
        return res.json({ created: Math.floor(Date.now()/1000), data });
      } catch (e: any) {
        const uncertain = (accepted && upstreamImages.length > 0)
          || (!shouldAutoRefundUnconfirmedSubmission() && (accepted || submitted && (!(e instanceof ZonghengSubmissionError) || e.uncertain)));
        if (uncertain) reservation.review(); else reservation.cancel();
        db.update(contents).set({ status: uncertain ? 'review' : 'failed', cost: uncertain ? totalCost : 0,
          metadata: JSON.stringify({ source:'api',pricingSnapshot:pricingQuote.pricingSnapshot,resolution:billingResolution,channelId:channel.id,billingReservationId:reservation.id,billingStatus:uncertain?'review':'refunded',
            requiresReview:uncertain,progressText:e.message,upstreamImageUrls:upstreamImages }) }).where(eq(contents.id,imageId)).run();
        return res.status(uncertain ? 202 : 502).json({ id:imageId,requires_review:uncertain,error:{message:e.message,type:uncertain?'submission_uncertain':'upstream_error'} });
      }
    }
    if (isMingFeiImageChannel(channel) && isMingFeiImageModel(model)) {
      const referenceImages = Array.isArray(otherParams.reference_images)
        ? otherParams.reference_images.filter((value: unknown) => typeof value === 'string' && value)
        : [];
      const settled = await Promise.allSettled(Array.from({ length: count }, () => generateMingFeiImage({
        baseUrl,
        apiKey: channel.apiKey,
        prompt,
        aspectRatio: otherParams.aspect_ratio || siYueTianAspectRatioFromSize(size),
        resolution: otherParams.output_resolution || otherParams.resolution,
        referenceImages,
        quality: otherParams.quality,
      })));
      const generated = settled
        .filter((item): item is PromiseFulfilledResult<Awaited<ReturnType<typeof generateMingFeiImage>>> => item.status === 'fulfilled');
      const localized = await Promise.allSettled(generated.map(async item => ({
        url: await localizeGeneratedImage(item.value.imageUrl, `api_mingfei_${item.value.taskId}`, req, channel),
        task_id: item.value.taskId,
        upstream_url: item.value.reportedImageUrl || item.value.imageUrl,
      })));
      const completed = localized
        .filter((item): item is PromiseFulfilledResult<{ url: string; task_id: string; upstream_url: string }> => item.status === 'fulfilled')
        .map(item => item.value);
      if (completed.length === 0) {
        const localizationFailure = localized.find((item): item is PromiseRejectedResult => item.status === 'rejected');
        const generationFailure = settled.find((item): item is PromiseRejectedResult => item.status === 'rejected');
        throw localizationFailure?.reason || generationFailure?.reason || new Error('MingFei 图片生成失败');
      }

      const actualCost = Math.round(unitCost * completed.length * 1_000_000) / 1_000_000;
      const responseBody = {
        created: Math.floor(Date.now() / 1000),
        data: completed.map(({ upstream_url: _upstreamUrl, ...item }) => item),
      };
      const durationMs = Date.now() - startTime;
      reservation.settle(actualCost);
      db.insert(apiLogs).values({
        tokenId: token.id, channelId: channel.id, model, upstreamModel,
        cost: actualCost, durationMs, status: 'success', clientIp,
      }).run();
      try {
        await persistApiImages(req,{
          pricingSnapshot: pricingQuote.pricingSnapshot,
          token,
          responseBody: { ...responseBody, data: completed },
          model,
          prompt,
          size,
          responseFormat: response_format,
          outputFormat: otherParams.output_format,
          operation: 'generation',
          totalCost: actualCost,
          channel: { ...channel, type: 'mingfei' },
          upstreamModel,
          durationMs,
        });
      } catch (assetError) {
        console.error('[v1/images/generations] MingFei 图片资产保存失败:', assetError);
      }
      return res.json(responseBody);
    }

    if (isHmStudioChannel(channel)) {
      const queueUserKey = token.userId ? `user:${token.userId}` : `token:${token.id}`;
      hmStudioQueue.assertCanEnqueue(queueUserKey, count);
      const executeOne = async () => {
        const formData = buildHmStudioImageForm({
          localMediaBaseUrl: process.env.BACKEND_URL || `${req.protocol}://${req.get('host')}`,
          model: upstreamModel,
          prompt,
          ratio: otherParams.ratio || otherParams.aspect_ratio || '1:1',
          resolution: otherParams.resolution || '2k',
          negativePrompt: otherParams.negative_prompt,
          sampleStrength: otherParams.sample_strength !== undefined ? Number(otherParams.sample_strength) : undefined,
          intelligentRatio: otherParams.intelligent_ratio,
          upstreamChannel: otherParams.channel,
          face: otherParams.face,
        });
        const requestHeaders: Record<string, string> = {};
        if (channel.apiKey) requestHeaders.Authorization = `Bearer ${channel.apiKey}`;
        const createResponse = await fetch(hmStudioCreateUrl(baseUrl, 'image'), {
          method: 'POST',
          headers: requestHeaders,
          body: formData,
          signal: AbortSignal.timeout(channel.timeout || 120_000),
        });
        if (!createResponse.ok) {
          const detail = await createResponse.text().catch(() => '');
          throw new Error(`HTTP ${createResponse.status}: ${detail.slice(0, 500)}`);
        }
        const job = await createResponse.json() as any;
        const taskId = job.task_id || job.id;
        if (!taskId) throw new Error('HM Studio did not return a task ID');
        const task = await waitForHmStudioTask({ baseUrl, taskId, apiKey: channel.apiKey });
        return { url: task.resultUrl, task_id: taskId };
      };
      const submitOne = async () => hmStudioQueue.enqueue({
        id: `image:api:${token.id}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
        userKey: queueUserKey,
        poolKey: hmStudioPoolKey(channel),
        task: executeOne,
      }).completion;

      const data = await Promise.all(Array.from({ length: count }, () => submitOne()));
      const responseBody = { created: Math.floor(Date.now() / 1000), data };
      const durationMs = Date.now() - startTime;
      reservation.settle(totalCost);
      db.insert(apiLogs).values({
        tokenId: token.id, channelId: channel.id, model, upstreamModel,
        cost: totalCost, durationMs, status: 'success', clientIp,
      }).run();
      try {
        await persistApiImages(req,{
          pricingSnapshot: pricingQuote.pricingSnapshot,
          token,
          responseBody,
          model,
          prompt,
          size,
          responseFormat: response_format,
          outputFormat: otherParams.output_format,
          operation: 'generation',
          totalCost,
          channel,
          upstreamModel,
          durationMs,
        });
      } catch (assetError) {
        console.error('[v1/images/generations] HM Studio asset save failed:', assetError);
      }
      return res.json(responseBody);
    }

    if (isSiYueTianImageChannel(channel, model)) {
      if (!isSiYueTianUpstreamImageModel(upstreamModel)) {
        throw new Error(`四月天图片模型映射无效: ${upstreamModel}`);
      }
      const referenceImages = Array.isArray(otherParams.reference_images)
        ? otherParams.reference_images.filter((value: unknown) => typeof value === 'string' && value)
        : [];
      const aspectRatio = otherParams.aspect_ratio || siYueTianAspectRatioFromSize(size);
      const settled = await Promise.allSettled(Array.from({ length: count }, () => generateSiYueTianImage({
        baseUrl,
        apiKey: channel.apiKey,
        model: upstreamModel,
        prompt,
        aspectRatio,
        resolution: otherParams.resolution,
        referenceImages,
        quality: otherParams.quality,
        watermark: typeof otherParams.watermark === 'boolean' ? otherParams.watermark : undefined,
        maxAttempts: 3,
      })));
      const generated = settled
        .filter((item): item is PromiseFulfilledResult<Awaited<ReturnType<typeof generateSiYueTianImage>>> => item.status === 'fulfilled');
      const localized = await Promise.allSettled(generated.map(async item => ({
        url: await localizeGeneratedImage(
          item.value.imageUrl,
          `api_siyuetian_${item.value.taskId}`,
          req,
          channel,
        ),
        task_id: item.value.taskId,
        upstream_url: item.value.reportedImageUrl || item.value.imageUrl,
      })));
      localized.forEach((item, index) => {
        if (item.status === 'rejected') {
          console.error(
            `[v1/images/generations] 四月天图片本地化失败 (${generated[index]?.value.taskId || 'unknown'}):`,
            item.reason,
          );
        }
      });
      const completed = localized
        .filter((item): item is PromiseFulfilledResult<{ url: string; task_id: string; upstream_url: string }> => item.status === 'fulfilled')
        .map(item => item.value);
      if (completed.length === 0) {
        const localizationFailure = localized.find((item): item is PromiseRejectedResult => item.status === 'rejected');
        const generationFailure = settled.find((item): item is PromiseRejectedResult => item.status === 'rejected');
        throw localizationFailure?.reason || generationFailure?.reason || new Error('四月天图片生成失败');
      }

      const actualCost = Math.round(unitCost * completed.length * 1_000_000) / 1_000_000;
      const responseBody = {
        created: Math.floor(Date.now() / 1000),
        data: completed.map(({ upstream_url: _upstreamUrl, ...item }) => item),
      };
      const durationMs = Date.now() - startTime;
      reservation.settle(actualCost);
      db.insert(apiLogs).values({
        tokenId: token.id, channelId: channel.id, model, upstreamModel,
        cost: actualCost, durationMs, status: 'success', clientIp,
      }).run();
      try {
        await persistApiImages(req,{
          pricingSnapshot: pricingQuote.pricingSnapshot,
          token,
          responseBody: { ...responseBody, data: completed },
          model,
          prompt,
          size,
          responseFormat: response_format,
          outputFormat: otherParams.output_format,
          operation: 'generation',
          totalCost: actualCost,
          channel: { ...channel, type: 'siyuetian' },
          upstreamModel,
          durationMs,
        });
      } catch (assetError) {
        console.error('[v1/images/generations] 四月天图片资产保存失败:', assetError);
      }
      return res.json(responseBody);
    }

    const upstreamRes = await fetch(upstreamUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${channel.apiKey}`,
      },
      body: JSON.stringify({
        model: upstreamModel,
        prompt,
        n: count,
        size,
        response_format,
        ...otherParams,
      }),
      signal: AbortSignal.timeout(180_000),
    });

    if (!upstreamRes.ok) {
      const errText = await upstreamRes.text();
      const durationMs = Date.now() - startTime;
      db.insert(apiLogs).values({
        tokenId: token.id, channelId: channel.id, model, upstreamModel,
        durationMs, status: 'error', errorMessage: `HTTP ${upstreamRes.status}: ${errText.slice(0, 500)}`, clientIp,
      }).run();
      return res.status(upstreamRes.status).json({ error: { message: `Upstream error: ${errText}`, type: 'upstream_error' } });
    }

    const responseBody = await upstreamRes.json() as any;
    const durationMs = Date.now() - startTime;

    const successfulCount = Array.isArray(responseBody.data) ? responseBody.data.filter((item: any) => item && (item.url || item.b64_json)).length : 0;
    if (!successfulCount) throw new Error('Upstream returned no images');
    const actualCost = Math.min(totalCost, Math.round(totalCost * successfulCount / n * 1_000_000) / 1_000_000);
    reservation.settle(actualCost);

    db.insert(apiLogs).values({
      tokenId: token.id, channelId: channel.id, model, upstreamModel,
      cost: actualCost, durationMs: durationMs, status: 'success', clientIp,
    }).run();

    // 补全相对路径
    if (responseBody.data && Array.isArray(responseBody.data)) {
      responseBody.data = responseBody.data.map((item: any) => {
        if (item.url && item.url.startsWith('/')) {
          return { ...item, url: baseUrl + item.url };
        }
        return item;
      });
    }

    try {
      await persistApiImages(req,{
          pricingSnapshot: pricingQuote.pricingSnapshot,
        token,
        responseBody,
        model,
        prompt,
        size,
        responseFormat: response_format,
        outputFormat: otherParams.output_format,
        operation: 'generation',
        totalCost: actualCost,
        channel,
        upstreamModel,
        durationMs,
        upstreamRequestId: extractImageUpstreamTaskId(responseBody, upstreamRes.headers),
      });
    } catch (assetError) {
      console.error('[v1/images/generations] 保存图片资产失败:', assetError);
    }

    res.json(responseBody);
  } catch (err: any) {
    const durationMs = Date.now() - startTime;
    const errorMessage = err.name === 'AbortError' ? 'upstream timeout' : err.message;
    db.insert(apiLogs).values({
      tokenId: token.id, channelId: channel.id, model, upstreamModel,
      durationMs, status: 'error', errorMessage, clientIp,
    }).run();
    const status = err.status || 502;
    res.status(status).json({ error: { message: status === 429 ? errorMessage : `Upstream error: ${errorMessage}`, type: status === 429 ? 'queue_full_error' : 'server_error' } });
  } finally { reservation?.cancel(); }
}

/** POST /v1/images/edits — 图像编辑与图生图代理转发 */
router.post('/images/edits', upload.any(), async (req: Request, res: Response) => {
  const startTime = Date.now();
  const clientIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.socket.remoteAddress || '';

  const tokenKey = extractToken(req);
  if (!tokenKey) {
    cleanupFiles(req.files);
    return res.status(401).json({ error: { message: 'Missing API key', type: 'invalid_request_error' } });
  }

  const { valid, error, token } = TokenService.validateToken(tokenKey);
  if (!valid) {
    cleanupFiles(req.files);
    return res.status(401).json({ error: { message: error, type: 'invalid_request_error' } });
  }

  if (!normalizeApiModel(req, res)) return;
  return withApiReferences(req, res, { token, startTime, clientIp }, submitApiImageEdit);
});

async function submitApiImageEdit(req: Request, res: Response, { token, startTime, clientIp }: ApiGeneration) {
  if (await handleSpecificationGeneration(req, res, 'image', { token, reserve: (amount, id, snapshot) => reserveApiCharge(token, amount, id, snapshot) })) return;
  const { model, prompt, n = 1, size = '1024x1024', response_format = 'url', ...otherParams } = req.body;
  if (!model) {
    cleanupFiles(req.files);
    return res.status(400).json({ error: { message: 'model is required', type: 'invalid_request_error' } });
  }
  if (!prompt) {
    cleanupFiles(req.files);
    return res.status(400).json({ error: { message: 'prompt is required', type: 'invalid_request_error' } });
  }

  const uploadedFiles = Array.isArray(req.files) ? req.files : [];
  const imageFiles = uploadedFiles.filter(file => file.fieldname === 'image' || file.fieldname === 'image[]');
  if (imageFiles.length === 0) {
    cleanupFiles(req.files);
    return res.status(400).json({ error: { message: 'at least one image file is required', type: 'invalid_request_error' } });
  }
  if (imageFiles.length > 5) {
    cleanupFiles(req.files);
    return res.status(400).json({ error: { message: 'a maximum of 5 image files is allowed', type: 'invalid_request_error' } });
  }

  const count = Number(n);
  if (!Number.isInteger(count) || count < 1 || count > 4) {
    cleanupFiles(req.files);
    return res.status(400).json({ error: { message: 'n must be an integer between 1 and 4', type: 'invalid_request_error' } });
  }

  if (userModelDenied(token.userId, model) || (token.allowedModels.length > 0 && !token.allowedModels.includes(model))) {
    cleanupFiles(req.files);
    return res.status(403).json({ error: { message: `Token has no access to model ${model}`, type: 'permission_error' } });
  }

  const channel = ChannelService.findChannelForModel(model);
  if (!channel) {
    cleanupFiles(req.files);
    return res.status(404).json({ error: { message: `No available channel for model ${model}`, type: 'not_found_error' } });
  }

  if (isZonghengChannel(channel)) {
    cleanupFiles(req.files); return res.status(400).json({ error: { message: '纵横科技尚未确认图片编辑协议，请使用文生图', type: 'invalid_request_error' } });
  }
  const pricingQuote = PricingService.quote(model, {count:1,resolution:String(otherParams.resolution || '')}, false, token.userId ?? null);
  const unitCost = pricingQuote.cost;
  const totalCost = Math.round(unitCost * count * 1_000_000) / 1_000_000;

  const { sufficient, balance: currentBalance } = checkTokenOrUserBalance(token, totalCost);
  if (!sufficient) {
    cleanupFiles(req.files);
    return res.status(402).json({ error: { message: `Insufficient balance. Required: ¥${totalCost.toFixed(2)}, Current: ¥${currentBalance.toFixed(2)}`, type: 'insufficient_balance_error' } });
  }

  const upstreamModel = channel.modelMapping[model] || model;
  const baseUrl = channel.baseUrl.replace(/\/+$/, '');
  const upstreamUrl = `${baseUrl}/v1/images/edits`;

  let reservation: ReturnType<typeof reserveApiCharge> | undefined;
  try {
    reservation = reserveApiCharge(token, totalCost, model, pricingQuote.pricingSnapshot);
    if (isHmStudioChannel(channel)) {
      const queueUserKey = token.userId ? `user:${token.userId}` : `token:${token.id}`;
      hmStudioQueue.assertCanEnqueue(queueUserKey, count);
      const imageSources = imageFiles.map(file => {
        const content = fs.readFileSync(file.path).toString('base64');
        return `data:${file.mimetype || 'image/png'};base64,${content}`;
      });
      const executeOne = async () => {
        const hmForm = buildHmStudioImageForm({
          localMediaBaseUrl: process.env.BACKEND_URL || `${req.protocol}://${req.get('host')}`,
          model: upstreamModel,
          prompt,
          ratio: otherParams.ratio || otherParams.aspect_ratio || '1:1',
          resolution: otherParams.resolution || '2k',
          imageSources,
          negativePrompt: otherParams.negative_prompt,
          sampleStrength: otherParams.sample_strength !== undefined ? Number(otherParams.sample_strength) : 0.5,
          intelligentRatio: otherParams.intelligent_ratio,
          upstreamChannel: otherParams.channel,
          face: otherParams.face,
        });
        const hmHeaders: Record<string, string> = {};
        if (channel.apiKey) hmHeaders.Authorization = `Bearer ${channel.apiKey}`;
        const createResponse = await fetch(hmStudioCreateUrl(baseUrl, 'image'), {
          method: 'POST', headers: hmHeaders, body: hmForm,
          signal: AbortSignal.timeout(channel.timeout || 120_000),
        });
        if (!createResponse.ok) {
          const detail = await createResponse.text().catch(() => '');
          throw new Error(`HTTP ${createResponse.status}: ${detail.slice(0, 500)}`);
        }
        const job = await createResponse.json() as any;
        const taskId = job.task_id || job.id;
        if (!taskId) throw new Error('HM Studio did not return a task ID');
        const task = await waitForHmStudioTask({ baseUrl, taskId, apiKey: channel.apiKey });
        return { url: task.resultUrl, task_id: taskId };
      };
      const submitOne = async () => hmStudioQueue.enqueue({
        id: `image-edit:api:${token.id}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
        userKey: queueUserKey,
        poolKey: hmStudioPoolKey(channel),
        task: executeOne,
      }).completion;

      const data = await Promise.all(Array.from({ length: count }, () => submitOne()));
      cleanupFiles(req.files);
      const responseBody = { created: Math.floor(Date.now() / 1000), data };
      const durationMs = Date.now() - startTime;
      reservation.settle(totalCost);
      db.insert(apiLogs).values({
        tokenId: token.id, channelId: channel.id, model, upstreamModel,
        cost: totalCost, durationMs, status: 'success', clientIp,
      }).run();
      try {
        await persistApiImages(req,{
          pricingSnapshot: pricingQuote.pricingSnapshot,
          token, responseBody, model, prompt, size,
          responseFormat: response_format,
          outputFormat: otherParams.output_format,
          operation: 'edit', totalCost,
          referenceFileNames: imageFiles.map(file => file.originalname),
          channel,
          upstreamModel,
          durationMs,
        });
      } catch (assetError) {
        console.error('[v1/images/edits] HM Studio asset save failed:', assetError);
      }
      return res.json(responseBody);
    }

    const formData = new FormData();
    formData.append('model', upstreamModel);
    formData.append('prompt', prompt);
    formData.append('n', String(count));
    formData.append('size', size);
    formData.append('response_format', response_format);

    for (const key of Object.keys(otherParams)) {
      formData.append(key, otherParams[key]);
    }

    if (Array.isArray(req.files)) {
      for (const file of req.files) {
        const fileContent = fs.readFileSync(file.path);
        const blob = new Blob([fileContent], { type: file.mimetype });
        const name = file.fieldname === 'image' ? 'image[]' : file.fieldname;
        formData.append(name, blob, file.originalname);
      }
    }

    const headers: Record<string, string> = {};
    if (channel.apiKey) headers['Authorization'] = `Bearer ${channel.apiKey}`;

    const upstreamRes = await fetch(upstreamUrl, {
      method: 'POST',
      headers,
      body: formData,
      signal: AbortSignal.timeout(180_000),
    });

    cleanupFiles(req.files);

    if (!upstreamRes.ok) {
      const errText = await upstreamRes.text();
      const durationMs = Date.now() - startTime;
      db.insert(apiLogs).values({
        tokenId: token.id, channelId: channel.id, model, upstreamModel,
        durationMs, status: 'error', errorMessage: `HTTP ${upstreamRes.status}: ${errText.slice(0, 500)}`, clientIp,
      }).run();
      return res.status(upstreamRes.status).json({ error: { message: `Upstream error: ${errText}`, type: 'upstream_error' } });
    }

    const responseBody = await upstreamRes.json() as any;
    const durationMs = Date.now() - startTime;

    const successfulCount = Array.isArray(responseBody.data) ? responseBody.data.filter((item: any) => item && (item.url || item.b64_json)).length : 0;
    if (!successfulCount) throw new Error('Upstream returned no images');
    const actualCost = Math.min(totalCost, Math.round(totalCost * successfulCount / n * 1_000_000) / 1_000_000);
    reservation.settle(actualCost);

    db.insert(apiLogs).values({
      tokenId: token.id, channelId: channel.id, model, upstreamModel,
      cost: actualCost, durationMs, status: 'success', clientIp,
    }).run();

    if (responseBody.data && Array.isArray(responseBody.data)) {
      responseBody.data = responseBody.data.map((item: any) => {
        if (item.url && item.url.startsWith('/')) {
          return { ...item, url: baseUrl + item.url };
        }
        return item;
      });
    }

    try {
      await persistApiImages(req,{
          pricingSnapshot: pricingQuote.pricingSnapshot,
        token,
        responseBody,
        model,
        prompt,
        size,
        responseFormat: response_format,
        outputFormat: otherParams.output_format,
        operation: 'edit',
        totalCost: actualCost,
        referenceFileNames: imageFiles.map(file => file.originalname),
        channel,
        upstreamModel,
        durationMs,
        upstreamRequestId: extractImageUpstreamTaskId(responseBody, upstreamRes.headers),
      });
    } catch (assetError) {
      console.error('[v1/images/edits] 保存图片资产失败:', assetError);
    }

    res.json(responseBody);
  } catch (err: any) {
    cleanupFiles(req.files);
    const durationMs = Date.now() - startTime;
    const errorMessage = err.name === 'AbortError' ? 'upstream timeout' : err.message;
    db.insert(apiLogs).values({
      tokenId: token.id, channelId: channel.id, model, upstreamModel,
      durationMs, status: 'error', errorMessage, clientIp,
    }).run();
    const status = err.status || 502;
    res.status(status).json({ error: { message: status === 429 ? errorMessage : `Upstream error: ${errorMessage}`, type: status === 429 ? 'queue_full_error' : 'server_error' } });
  } finally { reservation?.cancel(); }
}

/** 统一视频任务创建核心逻辑 (Unified Video Creation Controller) */
async function handleVideoCreation(req: Request, res: Response) {
  if (req.body.model === 'sdas-xh-sd2.0-933-3-pro-720p') {
    req.body.model = 'sdas-pd-sd2.0-pro-933-5-720p';
  }
  const startTime = Date.now();
  const clientIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.socket.remoteAddress || '';

  const tokenKey = extractToken(req);
  if (!tokenKey) {
    cleanupFiles(req.files);
    return res.status(401).json({ error: { message: 'Missing API key', type: 'invalid_request_error' } });
  }

  const { valid, error, token } = TokenService.validateToken(tokenKey, { allowExhausted: true });
  if (!valid) {
    cleanupFiles(req.files);
    return res.status(401).json({ error: { message: error, type: 'invalid_request_error' } });
  }

  // Persist a logical request before model preparation, order creation, money, or dispatch.
  try {
    const request = await claimApiVideoRequest(req, token!);
    if (!request.fresh) {
      cleanupFiles(req.files);
      res.setHeader('X-Idempotency-Replayed', 'true');
      req.params.id = request.record.id;
      return handleVideoQuery(req, res);
    }
    captureApiVideoResponse(req, res, request.record.id);
  } catch (error: any) {
    cleanupFiles(req.files);
    return res.status(error.status || 503).json({ error: { message: error.status ? error.message : '请求去重记录暂不可用，本次未提交或扣费', type: 'invalid_request_error', ...(error.code ? { code: error.code } : {}) } });
  }

  if (typeof req.body?.model === 'string') req.body.model = canonicalSnumomVideoModel(req.body.model);
  if (!normalizeApiModel(req, res)) return;
  return withApiReferences(req, res, { token, startTime, clientIp }, submitApiVideo);
}

async function submitApiVideo(req: Request, res: Response, { token, startTime, clientIp }: ApiGeneration) {
  if (isBlockedRetiredVideoModel(sqlite, req.body?.model)) { cleanupFiles(req.files);return res.status(410).json({error:RETIRED_VIDEO_MODEL_MESSAGE}); }
  // Discovery hides disabled models; direct video submissions must honor that same switch.
  const registeredVideoModel = db.select().from(models).where(eq(models.modelId, String(req.body?.model || ''))).get();
  if (registeredVideoModel?.isActive === 0) {
    cleanupFiles(req.files);
    return res.status(404).json({ error: '视频模型未开放' });
  }
  if (req.body.model === HAYA_XG_SEEDANCE_20_MODEL) {
    const input = req.body;
    if (input.metadata?.content !== undefined) {
      cleanupFiles(req.files); return res.status(400).json({ error: '此模型的参考素材不能放在 metadata.content' });
    }
    if (input.content !== undefined) {
      const aliases = ['reference_images', 'image_urls', 'Ingredients_images', 'images', 'image_refs',
        'reference_videos', 'video_urls', 'video_url', 'videos', 'video_refs', 'reference_audios', 'audio_urls', 'audios', 'audio_refs'];
      if (!Array.isArray(input.content) || aliases.some(key => input[key] !== undefined) || (Array.isArray(req.files) && req.files.length)) {
        cleanupFiles(req.files); return res.status(400).json({ error: 'content 必须是数组，且不能与其他参考素材参数混用' });
      }
      const images: string[] = [], videos: string[] = [], audios: string[] = [];
      for (const item of input.content) {
        const url = item?.type === 'image_url' ? item.image_url?.url : item?.type === 'video_url' ? item.video_url?.url : item?.type === 'audio_url' ? item.audio_url?.url : undefined;
        if (typeof url !== 'string' || !url.trim()) {
          cleanupFiles(req.files); return res.status(400).json({ error: '此模型 content 仅支持 image_url、video_url 和 audio_url，并须提供有效 url' });
        }
        (item.type === 'image_url' ? images : item.type === 'video_url' ? videos : audios).push(url);
      }
      input.reference_images = images; input.reference_videos = videos; input.audio_urls = audios;
      delete input.content;
    }
    if ([input.seconds, input.duration, input.video_length, input.parameters?.duration].every(value => value === undefined)) input.seconds = 5;
  }
  try { normalizeVideoParameters(req.body, videoCapabilities(req.body.model).parameterSchema, Boolean(req.is('multipart/form-data'))); }
  catch (error: any) { cleanupFiles(req.files); return res.status(400).json({ error: error.message }); }
  try { req.body=normalizeSnumomNsfwRequestBody(req.body); } catch(error:any) { cleanupFiles(req.files);return res.status(400).json({error:error.message}); }
  if (await handleSpecificationGeneration(req, res, 'video', { token, reserve: (amount, id, snapshot) => reserveApiCharge(token, amount, id, snapshot) })) return;
  const body = req.body || {};

  const model = body.model;
  let prompt = body.prompt;

  if (!model) {
    cleanupFiles(req.files);
    return res.status(400).json({ error: 'model is required' });
  }
  const promptValidationError = validateVideoPrompt(prompt);
  if (promptValidationError) {
    cleanupFiles(req.files);
    return res.status(400).json({ error: promptValidationError });
  }

  if (userModelDenied(token.userId, model) || (token.allowedModels.length > 0 && !token.allowedModels.includes(model))) {
    cleanupFiles(req.files);
    return res.status(403).json({ error: `Token has no access to model ${model}` });
  }

  // Keep the website/API duration aliases consistent for the legacy video route.
  const parameterDuration = body.parameters?.duration ?? body.duration_seconds;
  const suppliedDurations = [body.seconds, body.duration, body.video_length, parameterDuration].filter(value => value !== undefined).map(Number);
  if (suppliedDurations.some(value => !Number.isFinite(value)) || new Set(suppliedDurations).size > 1) {
    cleanupFiles(req.files);
    return res.status(400).json({ error: 'seconds, duration and video_length must agree and be valid numbers' });
  }
  let seconds = body.seconds !== undefined ? Number(body.seconds)
    : body.video_length !== undefined ? Number(body.video_length)
    : parameterDuration !== undefined ? Number(parameterDuration)
    : undefined;
  const duration = body.duration !== undefined ? Number(body.duration) : undefined;

  if (seconds !== undefined && duration !== undefined && seconds !== duration) {
    cleanupFiles(req.files);
    return res.status(400).json({ error: 'seconds and duration must be equal when both are provided' });
  }
  if (seconds === undefined) {
    seconds = duration !== undefined ? duration : model === HAYA_XG_SEEDANCE_20_MODEL ? 5 : getZonghengVideoSpec(model)?.seconds[0] || 6;
  }

  const ratio = body.ratio || body.aspect_ratio || '16:9';
  const siYueTianSeedance25Spec = getSiYueTianSeedance25VideoSpec(model);
  const resolution = normalizeZonghengVideoResolution(model, body.resolution || body.resolution_name) || normalizeHmStudioVideoResolution(model, body.resolution || body.resolution_name) || body.resolution || body.resolution_name
    || getHayaVideoSpec(model)?.resolution
    || siYueTianSeedance25Spec?.resolution
    || (isLongxiaModel(model) ? longxiaResolution(model) : undefined)
    || (isJulunMinimaxH3Model(model) ? JULUN_MINIMAX_H3_RESOLUTION : '720p');

  // 提取图片素材别名
  let image_urls: string[] = [];
  if (Array.isArray(body.reference_images)) {
    image_urls = body.reference_images.map((item: any) => typeof item === 'string' ? item : item?.url).filter(Boolean);
  } else if (Array.isArray(body.image_urls)) {
    image_urls = body.image_urls;
  } else if (Array.isArray(body.Ingredients_images)) {
    image_urls = body.Ingredients_images;
  } else if (Array.isArray(body.images)) {
    image_urls = body.images;
  } else if (Array.isArray(body.image_refs)) {
    image_urls = body.image_refs;
  } else if (typeof body.image_urls === 'string') {
    image_urls = [body.image_urls];
  } else if (typeof body.images === 'string') {
    image_urls = [body.images];
  } else if (typeof body.Ingredients_images === 'string') {
    image_urls = [body.Ingredients_images];
  }

  if (model === MJ_OVERFLOW_VIDEO_MODEL) {
    cleanupFiles(req.files);
    return res.status(404).json({ error: `Model ${model} is not available` });
  }

  if (Array.isArray(req.files)) {
    const uploadedImages = req.files
      .filter((f: any) => f.fieldname === 'input_reference[]' || f.fieldname === 'image' || f.fieldname === 'images')
      .map((f: any) => {
        const fileContent = fs.readFileSync(f.path);
        const filename = `uploaded_${Date.now()}_${Math.random().toString(36).substring(2, 8)}${path.extname(f.originalname)}`;
        const destPath = path.join(process.cwd(), 'data/uploads', filename);
        fs.writeFileSync(destPath, fileContent);
        const backendUrl = process.env.BACKEND_URL || `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;
        return issueUploadUrl(`${backendUrl.replace(/\/+$/, '')}/uploads/${filename}`);
      });
    if (uploadedImages.length > 0) {
      image_urls = [...image_urls, ...uploadedImages];
    }
  }

  let snumomInputMedia: Array<{ type: 'file' | 'link'; url: string }> = [];
  let snumomPromptExtend: boolean | undefined;
  if (isSnumomWan30VideoModel(model)) {
    try {
      snumomInputMedia = normalizeSnumomWanInputMedia(body.input?.media);
    } catch (error: any) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: error.message });
    }
    const promptExtend = body.parameters?.prompt_extend ?? body.prompt_extend;
    if (promptExtend !== undefined && typeof promptExtend !== 'boolean') {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'prompt_extend must be a boolean' });
    }
    snumomPromptExtend = promptExtend;
  }

  // 提取视频素材别名
  let video_urls: string[] = [];
  if (Array.isArray(body.reference_videos)) {
    video_urls = body.reference_videos.map((item: any) => typeof item === 'string' ? item : item?.url).filter(Boolean);
  } else if (Array.isArray(body.video_urls)) {
    video_urls = body.video_urls;
  } else if (typeof body.video_url === 'string') {
    video_urls = [body.video_url];
  } else if (Array.isArray(body.videos)) {
    video_urls = body.videos;
  } else if (typeof body.video_urls === 'string') {
    video_urls = [body.video_urls];
  } else if (typeof body.videos === 'string') {
    video_urls = [body.videos];
  }

  if (Array.isArray(req.files)) {
    const uploadedVideos = req.files
      .filter((f: any) => f.fieldname === 'video' || f.fieldname === 'videos' || f.fieldname === 'reference_video')
      .map((f: any) => {
        const fileContent = fs.readFileSync(f.path);
        const filename = `uploaded_${Date.now()}_${Math.random().toString(36).substring(2, 8)}${path.extname(f.originalname)}`;
        const destPath = path.join(process.cwd(), 'data/uploads', filename);
        fs.writeFileSync(destPath, fileContent);
        const backendUrl = process.env.BACKEND_URL || `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;
        return issueUploadUrl(`${backendUrl.replace(/\/+$/, '')}/uploads/${filename}`);
      });
    if (uploadedVideos.length > 0) {
      video_urls = [...video_urls, ...uploadedVideos];
    }
  }

  // 提取音频素材别名
  let audio_urls: string[] = [];
  if (Array.isArray(body.reference_audios)) {
    audio_urls = body.reference_audios.map((item: any) => typeof item === 'string' ? item : item?.url).filter(Boolean);
  } else if (Array.isArray(body.audio_urls)) {
    audio_urls = body.audio_urls;
  } else if (Array.isArray(body.audios)) {
    audio_urls = body.audios;
  } else if (typeof body.audio_urls === 'string') {
    audio_urls = [body.audio_urls];
  } else if (typeof body.audios === 'string') {
    audio_urls = [body.audios];
  }

  if (Array.isArray(req.files)) {
    const uploadedAudios = req.files
      .filter((f: any) => f.fieldname === 'audio' || f.fieldname === 'audios' || f.fieldname === 'reference_audio')
      .map((f: any) => {
        const fileContent = fs.readFileSync(f.path);
        const filename = `uploaded_${Date.now()}_${Math.random().toString(36).substring(2, 8)}${path.extname(f.originalname)}`;
        const destPath = path.join(process.cwd(), 'data/uploads', filename);
        fs.writeFileSync(destPath, fileContent);
        const backendUrl = process.env.BACKEND_URL || `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;
        return issueUploadUrl(`${backendUrl.replace(/\/+$/, '')}/uploads/${filename}`);
      });
    if (uploadedAudios.length > 0) {
      audio_urls = [...audio_urls, ...uploadedAudios];
    }
  }

  try {
    prompt = prepareMediaSubmission(prompt, { images: image_urls, videos: video_urls, audios: audio_urls },
      Number(Boolean(body.first_frame || body.first_frame_url)) + Number(Boolean(body.last_frame || body.last_frame_url))).prompt;
  } catch (error: any) {
    cleanupFiles(req.files);
    return res.status(400).json({ error: error.message });
  }

  // 动态查找支持该模型的渠道 (从后台注册的渠道中选取)
  if (model === 'wan3.0th') {
    const allowedRatios = ['1:1', '16:9', '9:16', '4:3', '3:4'];
    if (!Number.isInteger(seconds) || seconds < 4 || seconds > 30) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'wan3.0th seconds must be an integer from 4 to 30' });
    }
    if (!allowedRatios.includes(ratio)) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'wan3.0th ratio must be one of 1:1, 16:9, 9:16, 4:3, 3:4' });
    }
    if (resolution !== '720p') {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'wan3.0th only supports 720p' });
    }
    if (image_urls.length > 10 || video_urls.length > 5 || audio_urls.length > 5) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'wan3.0th supports at most 10 images, 5 videos, and 5 audio files' });
    }
    const invalidAudio = audio_urls.some(audio => {
      const value = String(audio).toLowerCase();
      if (value.startsWith('data:audio/wav') || value.startsWith('data:audio/x-wav')) return false;
      try { return !new URL(value).pathname.endsWith('.wav'); } catch { return !value.split('?')[0].endsWith('.wav'); }
    });
    if (invalidAudio) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'wan3.0th audio references must be WAV files' });
    }
  }

  const siYueTianSeedance25ValidationError = validateSiYueTianSeedance25VideoInput(model, {
    seconds,
    resolution,
    imageCount: image_urls.length,
    videoCount: video_urls.length,
    audioCount: audio_urls.length,
  });
  if (siYueTianSeedance25ValidationError) {
    cleanupFiles(req.files);
    return res.status(400).json({ error: siYueTianSeedance25ValidationError });
  }
  const c2Error = validateSiYueTianSeedance20C2Input(model, image_urls.length, video_urls.length, audio_urls.length);
  if (c2Error) {
    cleanupFiles(req.files);
    return res.status(400).json({ error: c2Error });
  }
  const c2Spec = getSiYueTianC2Model(model);
  if (c2Spec
    && (resolution !== c2Spec.resolution || !Number.isInteger(seconds) || seconds < c2Spec.minSeconds || seconds > c2Spec.maxSeconds)) {
    cleanupFiles(req.files);
    return res.status(400).json({ error: `${model} 仅支持${c2Spec.resolution}、${c2Spec.minSeconds}-${c2Spec.maxSeconds}秒整数时长` });
  }

  if (model === 'ad-seedance-2.5-480p') {
    if (!Number.isInteger(seconds) || seconds < 4 || seconds > 30) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'ad-seedance-2.5-480p seconds must be an integer from 4 to 30' });
    }
    if (resolution !== '480p') {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'ad-seedance-2.5-480p only supports 480p' });
    }
    if (image_urls.length > 30 || video_urls.length > 10 || audio_urls.length > 10) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'ad-seedance-2.5-480p supports at most 30 images, 10 videos, and 10 audio files' });
    }
  }

  if (model === 'vd-seedance-2.5-480p' || model === 'vd-seedance-2.5-720p') {
    const requiredResolution = model.endsWith('480p') ? '480p' : '720p';
    if (!Number.isInteger(seconds) || seconds < 4 || seconds > 30) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: `${model} seconds must be an integer from 4 to 30` });
    }
    if (resolution !== requiredResolution) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: `${model} only supports ${requiredResolution}` });
    }
    if (image_urls.length > 9 || video_urls.length > 3 || audio_urls.length > 0) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: `${model} supports at most 9 images, 3 videos, and no audio files` });
    }
  }

  if (model === 'seedance_v2.5') {
    if (!Number.isInteger(seconds) || seconds < 4 || seconds > 30) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'seedance_v2.5 seconds must be an integer from 4 to 30' });
    }
    if (resolution !== '720p') {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'seedance_v2.5 only supports 720p' });
    }
    if (image_urls.length > 10 || video_urls.length > 0 || audio_urls.length > 0) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'seedance_v2.5 supports at most 10 images and does not support video/audio references' });
    }
  }

  if (isJulunMinimaxH3Model(model)) {
    if (![10, 15].includes(Number(seconds))) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: `${JULUN_MINIMAX_H3_MODEL} seconds must be 10 or 15` });
    }
    if (resolution !== JULUN_MINIMAX_H3_RESOLUTION) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: `${JULUN_MINIMAX_H3_MODEL} only supports ${JULUN_MINIMAX_H3_RESOLUTION}` });
    }
    if (image_urls.length > 9 || video_urls.length > 3 || audio_urls.length > 3) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: `${JULUN_MINIMAX_H3_MODEL} supports at most 9 images, 3 videos, and 3 audio files` });
    }
  }

  if (isSnumomWan30VideoModel(model)) {
    const allowedRatios = ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
    const smartDuration = supportsSnumomSmartDuration(model) && seconds === -1;
    if (!smartDuration && (!Number.isInteger(seconds) || seconds < 2 || seconds > 30)) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: `${model} seconds must be an integer from 2 to 30, or -1 with reference videos` });
    }
    if (!allowedRatios.includes(ratio)) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: `${model} ratio must be one of ${allowedRatios.join(', ')}` });
    }
    if (!['480p', '720p', '1080p'].includes(String(resolution).toLowerCase())) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: `${model} resolution must be 480p, 720p, or 1080p` });
    }
    if (image_urls.length > 10 || video_urls.length > 5 || audio_urls.length > 5) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: `${model} supports at most 10 images, 5 videos, and 5 audio files` });
    }
    if (smartDuration && video_urls.length === 0) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: `${model} smart duration -1 requires reference_videos` });
    }
    if (snumomInputMedia.length > 0 && (body.first_frame_url || body.last_frame_url || body.end_frame_url)) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'input.media cannot be mixed with first_frame or last_frame' });
    }
    if (image_urls.length + video_urls.length + audio_urls.length + snumomInputMedia.length > 20) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: `${model} supports at most 20 reference materials in total` });
    }
  }

  if (model === 'xd-seedance-2.5-720p') {
    if (!Number.isInteger(seconds) || seconds < 4 || seconds > 30) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'xd-seedance-2.5-720p seconds must be an integer from 4 to 30' });
    }
    if (resolution !== '720p') {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'xd-seedance-2.5-720p only supports 720p' });
    }
    if (image_urls.length > 9 || video_urls.length > 0 || audio_urls.length > 0) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'xd-seedance-2.5-720p supports at most 9 images and does not support video/audio references' });
    }
  }

  if (model === 'veo-omni-flash-video-edit') {
    if (seconds !== 10) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'veo-omni-flash-video-edit only supports 10 seconds' });
    }
    if (!['16:9', '9:16'].includes(ratio)) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'veo-omni-flash-video-edit ratio must be 16:9 or 9:16' });
    }
    if (video_urls.length !== 1 || audio_urls.length > 0) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'veo-omni-flash-video-edit requires exactly one video and does not support audio references' });
    }
  }

  if (model === SI_YUE_TIAN_PRIMARY_VIDEO_MODEL) {
    if (seconds !== 30) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'sd2.5 only supports exactly 30 seconds' });
    }
    if (resolution !== '720p') {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'sd2.5 only supports 720p' });
    }
    if (image_urls.length > 9 || video_urls.length > 0 || audio_urls.length > 0) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'sd2.5 supports at most 9 images and does not support video/audio references' });
    }
  }

  if (isLongxiaModel(model)) {
    try {
      buildLongxiaVideoPayload({ model, prompt, seconds, ratio, resolution, imageUrls: image_urls, videoUrls: video_urls,
        audioUrls: audio_urls, firstFrame: body.first_frame_url, lastFrame: body.end_frame_url || body.last_frame_url });
    } catch (error: any) { cleanupFiles(req.files); return res.status(400).json({ error: error.message }); }
  }

  if (model === MIAOWU_SEEDANCE_25_DEAL_MODEL) {
    const validationError = validateMiaowuSeedance25DealInput({
      seconds,
      resolution,
      imageCount: image_urls.length,
      videoCount: video_urls.length,
      audioCount: audio_urls.length,
    });
    if (validationError) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: validationError });
    }
  }

  if (model === MIAOWU_SEEDANCE_25_PRO_MODEL) {
    const validationError = validateMiaowuSeedance25ProInput({
      seconds,
      resolution,
      imageCount: image_urls.length,
      videoCount: video_urls.length,
      audioCount: audio_urls.length,
    });
    if (validationError) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: validationError });
    }
  }

  const hmStudioAdditionalValidationError = validateHmStudioAdditionalVideoInput(model, {
    functionMode: body.function_mode,
    ratio,
    seconds,
    resolution,
    imageCount: image_urls.length,
    videoCount: video_urls.length,
    audioCount: audio_urls.length,
    hasFirstFrame: Boolean(body.first_frame_url),
    hasLastFrame: Boolean(body.end_frame_url || body.last_frame_url),
  });
  if (hmStudioAdditionalValidationError) {
    cleanupFiles(req.files);
    return res.status(400).json({ error: hmStudioAdditionalValidationError });
  }

  const wxHaidiYueValidationError = validateWxHaidiYueVideoInput(model, {
    seconds,
    resolution,
    ratio,
    imageCount: image_urls.length,
    videoCount: video_urls.length,
    audioCount: audio_urls.length,
    hasFirstFrame: Boolean(body.first_frame_url),
    hasLastFrame: Boolean(body.end_frame_url || body.last_frame_url),
  });
  if (wxHaidiYueValidationError) {
    cleanupFiles(req.files);
    return res.status(400).json({ error: wxHaidiYueValidationError });
  }

  if (model === 'td-seedance-2.5-720p') {
    if (!Number.isInteger(seconds) || seconds < 4 || seconds > 30) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'td-seedance-2.5-720p seconds must be an integer from 4 to 30' });
    }
    if (resolution !== '720p') {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'td-seedance-2.5-720p only supports 720p' });
    }
    if (image_urls.length > 30 || video_urls.length > 10 || audio_urls.length > 10) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'td-seedance-2.5-720p supports at most 30 images, 10 videos, and 10 audio files' });
    }
  }

  if (model === SNUMOM_MUSE_MODEL) {
    try { validateSnumomMuseInput({model,prompt,seconds,resolution,aspectRatio:ratio,images:image_urls.map(url=>({url})),videos:video_urls.map(url=>({url})),audios:audio_urls.map(url=>({url}))}); }
    catch(error:any){cleanupFiles(req.files);return res.status(400).json({error:error.message});}
  }
  if (model === SNUMOM_GROK_IMAGINE_VIDEO_MODEL) {
    if (!SNUMOM_GROK_IMAGINE_VIDEO_SECONDS.includes(Number(seconds))) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: `${model} seconds must be an integer from 1 to 15` });
    }
    if (image_urls.length > SNUMOM_GROK_IMAGINE_VIDEO_MAX_IMAGES) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: `${model} supports at most ${SNUMOM_GROK_IMAGINE_VIDEO_MAX_IMAGES} images` });
    }
    if (video_urls.length > 0 || audio_urls.length > 0) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: `${model} does not support video or audio references` });
    }
    if (body.last_frame_url || body.end_frame_url || body.last_frame) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: `${model} does not support a last frame` });
    }
  }

  const siYueTianInput = {
    requestedModel: model,
    resolution,
    seconds,
    imageCount: image_urls.length,
    videoCount: video_urls.length,
    audioCount: audio_urls.length,
  };
  const siYueTianSelection = model === SI_YUE_TIAN_PRIMARY_VIDEO_MODEL
    ? selectSiYueTianRoute(siYueTianInput)
    : null;
  let channel = model === SI_YUE_TIAN_PRIMARY_VIDEO_MODEL
    ? siYueTianSelection?.channel || null
    : ChannelService.findChannelForModel(model, isSnumomWanVideoModel(model) || model === SNUMOM_MUSE_MODEL
      ? ChannelService.getActiveChannels().filter(isSnumomWanChannel)
      : undefined);
  let executionModel = siYueTianSelection?.executionModel || model;
  if (model === SNUMOM_MUSE_MODEL && channel?.modelMapping?.[model] && channel.modelMapping[model] !== SNUMOM_MUSE_MODEL) { cleanupFiles(req.files); return res.status(400).json({error:'Muse Video 上游型号映射不一致，本次未扣费'}); }
  let failoverReason = siYueTianSelection?.reason || '';
  let failoverFrom = siYueTianSelection?.kind === 'julun' ? 'siyuetian' : '';
  let upstreamModel = model;
  let baseUrl = '';
  let apiKey = '';
  let channelId: number | null = null;

  if (!channel && model === HM_STUDIO_PRIMARY_VIDEO_MODEL) {
    const overflowPlan = findHmStudioOverflowPlan({
      requestedModel: model,
      resolution,
      seconds,
      imageCount: image_urls.length,
      videoCount: video_urls.length,
      audioCount: audio_urls.length,
    });
    if (overflowPlan) {
      channel = overflowPlan.channel;
      executionModel = overflowPlan.executionModel;
      failoverFrom = 'hmstudio';
      failoverReason = 'hmstudio_disabled';
    }
  }
  if (channel) {
    if (isHmStudioChannel(channel)) {
      const poolLoad = hmStudioQueue.getPoolLoad(hmStudioPoolKey(channel));
      const overflowPlan = poolLoad.limit > 0 && poolLoad.load >= poolLoad.limit
        ? findHmStudioOverflowPlan({
            requestedModel: model,
            resolution,
            seconds,
            imageCount: image_urls.length,
            videoCount: video_urls.length,
            audioCount: audio_urls.length,
          })
        : null;
      if (overflowPlan) {
        channel = overflowPlan.channel;
        executionModel = overflowPlan.executionModel;
        failoverFrom = 'hmstudio';
        failoverReason = 'hmstudio_capacity';
      }
    }

    upstreamModel = executionModel;
    if (channel.modelMapping) {
      try {
        const mapping = typeof channel.modelMapping === 'string' ? JSON.parse(channel.modelMapping) : channel.modelMapping;
        upstreamModel = mapping[executionModel] || executionModel;
      } catch { /* skip */ }
    }
    baseUrl = channel.baseUrl.replace(/\/+$/, '');
    apiKey = channel.apiKey;
    channelId = channel.id;
  } else {
    cleanupFiles(req.files);
    return res.status(404).json({ error: `No available channel for model ${model}` });
  }

  if (isZonghengChannel(channel)) {
    try {
      validateZonghengVideoAliases(body);
      const firstFrame = body.start_frame || body.first_frame_url || body.first_frame || '';
      const lastFrame = body.end_frame || body.end_frame_url || body.last_frame_url || body.last_frame || '';
      buildZonghengVideoPayload({ model: upstreamModel, prompt, seconds, ratio, resolution, images: image_urls, videos: video_urls, audios: audio_urls,
        firstFrame, lastFrame, quality: body.quality, negativePrompt: body.negative_prompt, generateAudio: body.generate_audio }, zonghengProtocol(channel));
      const options = { baseUrl, apiKey, publicBaseUrl: process.env.BACKEND_URL || req.protocol + '://' + req.get('host') };
      await validateZonghengMedia([...image_urls, firstFrame, lastFrame].filter(Boolean), 'image', options);
      await validateZonghengMedia(video_urls, 'video', options); await validateZonghengMedia(audio_urls, 'audio', options);
    } catch (error: any) { cleanupFiles(req.files); return res.status(400).json({ error: error.message }); }
  }
  // 计费计算与校验
  const rate = getVideoRate(model, resolution);
  const isFlatRate = [
    SNUMOM_GROK_IMAGINE_VIDEO_MODEL,
    'grok-imagine-video-1.5-preview',
    'seedance-2.5-deal',
    'seedance-2.5m',
    'seedance-2.0-fast',
    'sd2-c7',
    'sd2.5',
    'seedance-2.0-720p',
    'seedance-2.0-fast-720p',
    'seedance-720',
    'ld-sdas-cvk-pro-933-720p',
    'sdas-mj-minimax-h3-2k',
    'sdas-bl-sd2.0-933-pro-720p',
    'sdas-bl-sd2.0-933-pro-noface-720p',
    'cd-seedance-2.0-720p',
    'nd-seedance-2.0-480p',
    'nd-seedance-2.0-720p',
    'xd-seedance-2.5-720p',
    ...SI_YUE_TIAN_SEEDANCE_25_VIDEO_MODELS,
    'sd2-c6'
  ].includes(model);
  if (isHayaChannel(channel)) {
    const error = validateHayaVideoInput(upstreamModel, { seconds, resolution, ratio, imageCount: image_urls.length,
      videoCount: video_urls.length, audioCount: audio_urls.length, firstFrame: body.first_frame_url || body.first_frame,
      lastFrame: body.end_frame_url || body.last_frame_url || body.last_frame, metadata: body.metadata });
    if (error) { cleanupFiles(req.files); return res.status(400).json({ error }); }
    if (body.size) { cleanupFiles(req.files); return res.status(400).json({ error: 'Haya 模型请使用 ratio 和 resolution，不要同时传 size' }); }
    if (body.metadata !== undefined && (!body.metadata || typeof body.metadata !== 'object' || Array.isArray(body.metadata))) {
      cleanupFiles(req.files); return res.status(400).json({ error: 'metadata 必须为对象' });
    }
    try {
      const options = { baseUrl, apiKey, publicBaseUrl: process.env.BACKEND_URL || req.protocol + '://' + req.get('host') };
      await validateHayaMedia(image_urls, 'image', options);
      await validateHayaMedia(video_urls, 'video', options);
      await validateHayaMedia(audio_urls, 'audio', options);
    } catch (error: any) { cleanupFiles(req.files); return res.status(400).json({ error: error.message }); }
  }
  let referenceVideoDurations: number[] = [];
  let referenceVideoRawDurations: number[] = [];
  let referenceVideoSeconds = 0;
  let referenceAudioDurations: number[] = [];
  let referenceAudioRawDurations: number[] = [];
  let referenceAudioSeconds = 0;
  let billingOutputSeconds = seconds;
  const smartSnumomDuration = supportsSnumomSmartDuration(model) && seconds === -1;
  if (isSnumomWanChannel(channel) && isSnumomWan30VideoModel(model) && video_urls.length > 0) {
    try {
      const probed = await probeReferenceVideoSeconds(video_urls);
      referenceVideoRawDurations = probed.rawDurations;
      referenceVideoDurations = probed.durations;
      referenceVideoSeconds = probed.total;
      if (smartSnumomDuration) billingOutputSeconds = referenceVideoDurations[0];
      if (referenceVideoDurations.some(value => value < 1 || value > 15) || referenceVideoSeconds > 15) {
        cleanupFiles(req.files);
        return res.status(400).json({ error: 'Wan 3.0 reference videos must be 1-15 seconds each and at most 15 seconds total' });
      }
      if (model === SNUMOM_WAN_NSFW_MODEL && billingOutputSeconds + referenceVideoSeconds > 30) {
        cleanupFiles(req.files);
        return res.status(400).json({ error: 'Wan 3.0 output plus reference video duration must not exceed 30 seconds' });
      }
    } catch (error: any) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: `Unable to probe reference video duration: ${error?.message || 'unknown error'}` });
    }
  }
  if (isSnumomWanChannel(channel) && isSnumomWan30VideoModel(model) && audio_urls.length > 0) {
    try {
      const probed = await probeReferenceAudioSeconds(audio_urls);
      referenceAudioRawDurations = probed.rawDurations;
      referenceAudioDurations = probed.durations;
      referenceAudioSeconds = probed.total;
      if (referenceAudioSeconds > 15) {
        cleanupFiles(req.files);
        return res.status(400).json({ error: 'Wan 3.0 reference audio duration must not exceed 15 seconds total' });
      }
    } catch (error: any) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: `Unable to probe reference audio duration: ${error?.message || 'unknown error'}` });
    }
  }
  try {
    const requestOrigin = `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;
    if (isHmStudioChannel(channel)) {
      const first = body.first_frame_url || body.first_frame || '';
      const last = body.end_frame_url || body.last_frame_url || body.last_frame || '';
      const count = image_urls.length;
      const prepared = await prepareHmReferenceImages([...image_urls, ...(first ? [first] : []), ...(last ? [last] : [])],
        process.env.BACKEND_URL || requestOrigin, [requestOrigin]);
      image_urls = prepared.slice(0, count);
      if (first) body.first_frame_url = prepared[count];
      if (last) body.end_frame_url = prepared[count + Number(Boolean(first))];
    } else {
      image_urls = await validateAndNormalizeImageReferences(image_urls, {
        trustedOrigins: [requestOrigin, process.env.BACKEND_URL || ''],
        trustedRemoteOrigins: (process.env.REFERENCE_IMAGE_REMOTE_ORIGINS || 'https://filer2.fdai.xyz').split(/[\s,]+/).filter(Boolean),
      });
    }
  } catch (error: any) {
    cleanupFiles(req.files);
    return res.status(400).json({ error: error.message });
  }
  const billableSeconds = snumomWanBillableSeconds(model, billingOutputSeconds, referenceVideoSeconds);
  const pricingQuote = PricingService.quote(model, { resolution, seconds: billableSeconds, count: 1 }, false, token.userId ?? null);
  if (isSnumomWanVideoModel(model) && pricingQuote.billingType !== 'per_second') { cleanupFiles(req.files); return res.status(400).json({error:'Wan 3.0 NSFW 需配置按秒售价，本次未扣费'}); }
  if (model === SNUMOM_MUSE_MODEL && pricingQuote.billingType !== 'per_call') { cleanupFiles(req.files); return res.status(400).json({error:'Muse Video 需配置按次售价，本次未扣费'}); }
  if (!pricingQuote.billingType) {
    cleanupFiles(req.files);
    return res.status(400).json({ error: `Model ${model} has no pricing rule. Configure it in Admin > Pricing.` });
  }
  const totalCost = pricingQuote.cost;

  const { sufficient, balance: currentBalance } = checkTokenOrUserBalance(token, totalCost);
  if (!sufficient) {
    cleanupFiles(req.files);
    return res.status(402).json({ error: `Insufficient balance. Required: ¥${totalCost.toFixed(2)}, Current: ¥${currentBalance.toFixed(2)}` });
  }

  // 先在本地 contents 数据库创建初始任务记录 (status = 'processing')
  let contentId: number | null = null;
  try {
    const create = () => ContentService.save({
      userId: token.userId || 1,
      orgId: null,
      type: 'video',
      title: prompt.slice(0, 200),
      inputText: prompt,
      modelId: model,
      cost: totalCost,
      status: 'processing',
      metadata: {
        source: 'api',
        resolution,
        ...videoSubmissionPreparation(),
        pricingSnapshot: pricingQuote.pricingSnapshot,
        seconds: billingOutputSeconds,
        requestedSeconds: seconds,
        billableSeconds,
        referenceVideoSeconds,
        referenceVideoRawDurations,
        referenceVideoDurations,
        referenceAudioSeconds,
        referenceAudioRawDurations,
        referenceAudioDurations,
        aspect_ratio: ratio,
        model,
        prompt,
        channelId,
        channelApiKeyId: channel.apiKeyId,
        upstreamModel,
        requestedModel: model,
        actualModel: executionModel,
        actualChannel: failoverFrom === 'siyuetian' ? 'julun'
          : isMjNewApiChannel(channel) ? 'mjnewapi' : channel.type,
        fallbackFrom: failoverReason ? failoverFrom : undefined,
        fallbackReason: failoverReason || undefined,
        fallbackAt: failoverReason ? new Date().toISOString() : undefined,
        image_urls,
        reference_images: image_urls,
        video_urls,
        reference_videos: video_urls,
        audio_urls,
        first_frame: body.first_frame_url,
        last_frame: body.end_frame_url || body.last_frame_url,
        face_split: isWxHaidiYueChannel(channel)
          ? (model === WX_HAIDIYUE_FACE_SPLIT_MODEL ? true : resolveWxHaidiYueFaceSplit(channel, body.face_split))
          : undefined,
        face: isHmStudioChannel(channel) ? true : undefined,
        face_processing: isHmStudioChannel(channel) ? false : undefined,
        function_mode: body.function_mode,
        upstream_channel: body.channel,
        tokenId: token.id,
        billingSource: token.balance === -1 && token.userId ? 'user' : 'token',
        queueUserKey: token.userId ? `user:${token.userId}` : `token:${token.id}`,
        queueEnqueuedAt: new Date().toISOString(),
        publicBaseUrl: process.env.BACKEND_URL || `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`
      }
    });
    contentId = sqlite.transaction(() => {
      const createdId = create();
      linkApiVideoRequest(req, createdId);
      return createdId;
    })();
  } catch (e) {
    console.error('[v1-video] Failed to save content record:', e);
    cleanupFiles(req.files);
    return res.status(500).json({ error: 'Database error' });
  }

  const isNewToken = isNewTokenChannel(channel);
  const isNewTokenModel = isNewToken && isNewTokenVideoModel(model);
  const isSudaShuiModel = !isNewToken && ([
    'ld-sdas-cvk-pro-933-720p',
    'sdas-mj-minimax-h3-2k',
    'sdas-bl-sd2.0-933-pro-720p',
    'sdas-bl-sd2.0-933-pro-noface-720p',
    'veo-omni-flash',
    'veo-3-1',
    'omni-flash',
    'omni-flash-vref'
  ].includes(model) || model.startsWith('omni-') || model.startsWith('veo-omni-'));
  const isHmStudio = isHmStudioChannel(channel);
  const isWxHaidiYue = isWxHaidiYueChannel(channel);
  const isMjNewApi = isMjNewApiChannel(channel);
  const isLongxia = isLongxiaChannel(channel);
  const isMiaowu = isMiaowuChannel(channel);
  const isJulunSd25 = model === SI_YUE_TIAN_PRIMARY_VIDEO_MODEL && isJulunChannel(channel);

  if (isHmStudio) {
    let billingDeduction: TokenBillingDeduction;
    try { billingDeduction = deductTokenOrUserBalance(token, totalCost, model, contentId!); }
    catch (error: any) { cleanupFiles(req.files); persistVideoContentFailure(contentId!, error.message, {billingStatus:'not_charged'}); return res.status(error.status || 500).json({error:error.message}); }
    const queuedRecord = db.select().from(contents).where(eq(contents.id, contentId)).get();
    let queuedMetadata: Record<string, any> = {};
    try { queuedMetadata = JSON.parse(queuedRecord?.metadata || '{}'); } catch { }
    queuedMetadata.billingBalanceSource = billingDeduction.balanceDeduction?.source;
    queuedMetadata.billingOrgId = billingDeduction.balanceDeduction?.orgId;
    db.update(contents).set({ status: 'queued', metadata: JSON.stringify(queuedMetadata) }).where(eq(contents.id, contentId)).run();
    cleanupFiles(req.files);
    try {
      const queue = enqueueHmStudioVideoContent(contentId);
      return res.status(202).json({
        id: `task_${contentId}`,
        task_id: `task_${contentId}`,
        object: 'video',
        model,
        status: queue.status === 'queued' ? 'queued' : 'processing',
        progress: 0,
        progress_known: false,
        phase: queue.status === 'queued' ? 'website_queue' : 'submitting',
        queue_scope: queue.status === 'queued' ? 'website' : null,
        progress_text: queue.status === 'queued' ? '等待网站生成名额' : '正在向生成服务提交',
        queue_position: queue.position,
        queue_running: queue.running,
        queue_limit: queue.concurrencyLimit,
        channel_running: queue.poolRunning,
        channel_limit: queue.poolConcurrencyLimit,
        status_url: `${req.protocol}://${req.get('host')}/v1/videos/task_${contentId}`,
        retry_after: 5,
      });
    } catch (queueError: any) {
      const refundTarget = refundTokenOrUserBalance(token, totalCost, billingDeduction);
      const refundedAt = new Date().toISOString();
      persistVideoContentFailure(contentId, queueError.message || '视频任务排队失败', {
        billingStatus: totalCost > 0 ? 'refunded' : 'not_charged',
        queueRefunded: totalCost > 0,
        refundAmount: totalCost,
        refundTarget,
        ...(totalCost > 0 ? { refundedAt } : {}),
      });
      return res.status(queueError.status || 503).json({ error: '视频任务暂时无法排队，请稍后重试' });
    }
  }

  if (isZonghengChannel(channel)) {
    holdZonghengSubmission(contentId!);
    let deduction: TokenBillingDeduction | null = null;
    let taskId = '';
    try {
      const options = { baseUrl, apiKey, publicBaseUrl: process.env.BACKEND_URL || req.protocol + '://' + req.get('host') };
      const images = await prepareZonghengMedia(image_urls, 'image', options);
      const videos = await prepareZonghengMedia(video_urls, 'video', options);
      const audios = await prepareZonghengMedia(audio_urls, 'audio', options);
      const frames = await prepareZonghengMedia([body.start_frame || body.first_frame_url || body.first_frame, body.end_frame || body.end_frame_url || body.last_frame_url || body.last_frame].filter(Boolean), 'image', options);
      deduction = deductTokenOrUserBalance(token, totalCost, model, contentId!);
      const job = await submitZonghengVideo(baseUrl, apiKey, { model: upstreamModel, prompt, seconds, ratio, resolution, images, videos, audios,
        firstFrame: frames[0], lastFrame: frames[1], quality: body.quality, negativePrompt: body.negative_prompt, generateAudio: body.generate_audio }, zonghengOrder(contentId!),
        () => {
          claimVideoSubmission(contentId!, channel.timeout || 120_000);
          patchZonghengTask(contentId!, { ...zonghengProtocolSnapshot(channel), zonghengSubmissionStarted: new Date().toISOString(), billingStatus: 'reserved',
            billingBalanceSource: deduction?.balanceDeduction?.source, billingOrgId: deduction?.balanceDeduction?.orgId });
        }, channel.timeout, zonghengProtocol(channel), id => {
          taskId = id;
          acceptZonghengVideoReceipt(contentId!, id, { channelId: channel.id, channelApiKeyId: channel.apiKeyId });
        });
      if (job.warning) recordZonghengSubmissionError(contentId!, job.warning);
      taskId = job.taskId;
      patchZonghengTask(contentId!, { ...zonghengProtocolSnapshot(channel), videoId: taskId, zonghengPollDelay: job.pollDelay, zonghengInitialTask: job.initialTask });
      acceptVideoSubmission(contentId!, taskId, { provider: 'zongheng', channelId: channel.id, channelApiKeyId: channel.apiKeyId });
      releaseZonghengSubmission(contentId!);
      const record = db.select().from(contents).where(eq(contents.id, contentId!)).get();
      if (record) void resumePollForTask(contentId!, record);
      db.insert(apiLogs).values({ tokenId: token.id, channelId, model, upstreamModel, cost: totalCost, durationMs: Date.now() - startTime, status: 'success', clientIp }).run();
      return res.status(202).json({ id: 'task_' + contentId, task_id: 'task_' + contentId, object: 'video', model, status: 'processing', phase: 'accepted', progress: 0, progress_known: false,
        status_url: req.protocol + '://' + req.get('host') + '/v1/videos/task_' + contentId, retry_after: job.pollDelay / 1000 });
    } catch (error: any) {
      recordZonghengSubmissionError(contentId!, error);
      const keepUnknown = Boolean(taskId) || (!shouldAutoRefundUnconfirmedSubmission() && error instanceof ZonghengSubmissionError && error.uncertain);
      endVideoSubmission(contentId!, keepUnknown ? 'unknown' : 'rejected');
      if (keepUnknown) {
        reviewZonghengTask(contentId!, error.message || '提交结果待核实，上游未提供具体原因');
        return res.status(202).json({ id: 'task_' + contentId, task_id: 'task_' + contentId, object: 'video', model,
          status: 'queued', progress: 0, requires_review: true,
          message: publicGenerationError(error.message, ['V6K']) + '；提交结果待核实，请勿重复提交' });
      }
      sqlite.transaction(() => {
        const target = deduction ? refundTokenOrUserBalance(token, totalCost, deduction) : 'not_charged';
        persistVideoContentFailure(contentId!, error.message, { billingStatus: deduction ? 'refunded' : 'not_charged',
          queueRefunded: Boolean(deduction), refundAmount: deduction ? totalCost : 0, refundTarget: target });
      })();
      return res.status(502).json({ error: publicGenerationError(error.message) });
    } finally { releaseVideoSubmission(contentId!); releaseZonghengSubmission(contentId!); cleanupFiles(req.files); }
  }
  if (isHayaChannel(channel)) {
    holdHayaSubmission(contentId!);
    let deduction: TokenBillingDeduction | null = null;
    let submittedTaskId = '';
    try {
      const options = { baseUrl, apiKey, publicBaseUrl: process.env.BACKEND_URL || req.protocol + '://' + req.get('host') };
      const images = await prepareHayaMedia(image_urls, 'image', options);
      const videos = await prepareHayaMedia(video_urls, 'video', options);
      const audios = await prepareHayaMedia(audio_urls, 'audio', options);
      deduction = deductTokenOrUserBalance(token, totalCost, model, contentId!);
      const job = await submitHayaVideo(baseUrl, apiKey, { model: upstreamModel, prompt, seconds, ratio, resolution, images, videos, audios, metadata: body.metadata },
        () => {
          claimVideoSubmission(contentId!, channel.timeout || 120_000);
          patchHayaTask(contentId!, { hayaSubmissionStarted: new Date().toISOString(), hayaMedia: { images, videos, audios },
            billingStatus: 'reserved', billingBalanceSource: deduction?.balanceDeduction?.source, billingOrgId: deduction?.balanceDeduction?.orgId });
        },
        requestId => patchHayaTask(contentId!, { requestId }));
      submittedTaskId = job.taskId;
      patchHayaTask(contentId!, { videoId: job.taskId, requestId: job.requestId });
      acceptVideoSubmission(contentId!, job.taskId, { provider: 'haya', channelId: channel.id, channelApiKeyId: channel.apiKeyId });
      const record = db.select().from(contents).where(eq(contents.id, contentId!)).get();
      releaseHayaSubmission(contentId!);
      if (record) void resumePollForTask(contentId!, record);
      db.insert(apiLogs).values({ tokenId: token.id, channelId, model, upstreamModel, cost: totalCost,
        durationMs: Date.now() - startTime, status: 'success', clientIp }).run();
      return res.status(202).json({ id: 'task_' + contentId, task_id: 'task_' + contentId, object: 'video', model,
        status: 'processing', phase: 'accepted', progress: 0, progress_known: false, retry_after: 12 });
    } catch (error: any) {
      releaseHayaSubmission(contentId!);
      const keepUnknown = Boolean(submittedTaskId) || (!shouldAutoRefundUnconfirmedSubmission() && error instanceof HayaSubmissionError && error.uncertain);
      if (keepUnknown) {
        reviewHayaTask(contentId!, 'Haya 提交结果待核实，请勿重复创建任务');
        return res.status(202).json({ id: 'task_' + contentId, task_id: 'task_' + contentId, object: 'video', model,
          status: 'queued', progress: 0, requires_review: true, message: '提交结果待核实，请勿重提', retry_after: 12 });
      }
      const target = deduction ? refundTokenOrUserBalance(token, totalCost, deduction) : 'not_charged';
      persistVideoContentFailure(contentId!, error.message, { billingStatus: deduction ? 'refunded' : 'not_charged',
        queueRefunded: Boolean(deduction), refundAmount: deduction ? totalCost : 0, refundTarget: target });
      return res.status(502).json({ error: publicGenerationError(error.message) });
    } finally { endVideoSubmission(contentId!, 'unknown'); releaseVideoSubmission(contentId!); cleanupFiles(req.files); }
  }

  const upstreamUrl = isHmStudio
    ? hmStudioCreateUrl(baseUrl, 'video')
    : isWxHaidiYue
    ? wxHaidiYueCreateUrl(baseUrl)
    : isNewTokenModel
    ? newTokenVideoCreateUrl(baseUrl)
    : isLongxia
    ? longxiaVideoCreateUrl(baseUrl)
    : isMiaowu
    ? miaowuVideoCreateUrl(baseUrl)
    : isSudaShuiModel
    ? sudaShuiVideoCreateUrl(baseUrl)
    : `${baseUrl}/v1/videos`;

  let balanceDeducted = false;
  let billingDeduction: TokenBillingDeduction | null = null;
  let upstreamSubmissionStarted = false;
  let recognizedUpstreamTaskId = '';
  let confirmedSubmissionRejection = false;
  const stableReferences = { image_urls, video_urls, audio_urls };
  const submitUpstream: typeof fetch = (url, options) => {
    upstreamSubmissionStarted = true;
    return fetch(url, options);
  };
  try {
    claimVideoSubmission(contentId!, channel.timeout || 120_000);
    // URL-only adapters consume a separate copy. The specialized adapters below
    // validate their own formats before publishing, so keep their input intact.
    const base = process.env.BACKEND_URL || `${req.protocol}://${req.get('host')}`;
    const toProvider = (source: string) => isHmStudio || isWxHaidiYue || isMiaowu || isSudaShuiModel
      ? source : publishUpstreamReference(source, base);
    const image_urls = stableReferences.image_urls.map(toProvider);
    const video_urls = stableReferences.video_urls.map(toProvider);
    const audio_urls = stableReferences.audio_urls.map(toProvider);
    billingDeduction = sqlite.transaction(() => {
      const receipt = deductTokenOrUserBalance(token, totalCost, model, contentId!);
      db.update(contents).set({ metadata: JSON.stringify({ ...JSON.parse(db.select().from(contents).where(eq(contents.id, contentId!)).get()?.metadata || '{}'), billingStatus: 'reserved', billingBalanceSource: receipt.balanceDeduction?.source, billingOrgId: receipt.balanceDeduction?.orgId }) }).where(eq(contents.id, contentId!)).run();
      return receipt;
    })();
    balanceDeducted = totalCost > 0;
    let upstreamRes;
    const { ...otherParams } = body;
    delete otherParams.model;
    delete otherParams.prompt;
    delete otherParams.seconds;
    delete otherParams.duration;
    delete otherParams.ratio;
    delete otherParams.aspect_ratio;
    delete otherParams.resolution;
    delete otherParams.resolution_name;
    delete otherParams.image_urls;
    delete otherParams.images;
    delete otherParams.image_refs;
    delete otherParams.video_urls;
    delete otherParams.videos;
    delete otherParams.audio_urls;
    delete otherParams.audios;
    delete otherParams.face_processing;

    if (isHmStudio) {
      const payload = buildHmStudioVideoPayload({
        localMediaBaseUrl: process.env.BACKEND_URL || `${req.protocol}://${req.get('host')}`,
        model: upstreamModel,
        prompt,
        duration: seconds,
        ratio,
        resolution,
        imageSources: image_urls,
        videoSources: video_urls,
        audioSources: audio_urls,
        firstFrame: body.first_frame_url,
        lastFrame: body.end_frame_url || body.last_frame_url,
        functionMode: body.function_mode,
        upstreamChannel: body.channel,
        face: true,
      });
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      upstreamRes = await submitUpstream(upstreamUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(channel.timeout || 120_000),
      });
    } else if (isWxHaidiYue) {
      const requestPublicBaseUrl = process.env.BACKEND_URL
        || `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;
      const preparedImages = await prepareWxHaidiYueImageUrls(image_urls, {
        publicBaseUrl: requestPublicBaseUrl,
        mediaBaseUrl: env.WX_HAIDIYUE_IMAGE_BASE_URL || requestPublicBaseUrl,
      });
      const payload = buildWxHaidiYueVideoPayload({
        model: upstreamModel,
        prompt,
        duration: seconds,
        aspectRatio: ratio,
        images: preparedImages,
        videos: video_urls.map(source => publishUpstreamReference(source, env.WX_HAIDIYUE_IMAGE_BASE_URL || requestPublicBaseUrl)),
        audios: audio_urls.map(source => publishUpstreamReference(source, env.WX_HAIDIYUE_IMAGE_BASE_URL || requestPublicBaseUrl)),
        faceSplit: model === WX_HAIDIYUE_FACE_SPLIT_MODEL
          ? true
          : resolveWxHaidiYueFaceSplit(channel, body.face_split),
      });
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      upstreamRes = await submitUpstream(upstreamUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(channel.timeout || 120_000),
      });
    } else if (isJulunSd25) {
      upstreamSubmissionStarted = true;
      upstreamRes = await submitSiYueTianOverflowPlan({
        channel,
        executionModel: SI_YUE_TIAN_PRIMARY_VIDEO_MODEL,
        kind: 'julun',
      }, {
        prompt,
        ratio,
        imageUrls: image_urls,
      });
    } else if (isMjNewApi) {
      const invalidUrls = findInvalidMjNewApiMaterialUrls(image_urls, video_urls, audio_urls);
      if (invalidUrls.length > 0) {
        cleanupFiles(req.files);
        const error = 'Reference materials must use publicly accessible HTTPS URLs. Check BACKEND_URL.';
        endVideoSubmission(contentId!, 'rejected');
        refundUnreservedVideo(contentId!, error); balanceDeducted = false;
        return res.status(400).json({ error });
      }

      const payload = buildMjNewApiVideoPayload({
        model: upstreamModel,
        prompt,
        duration: seconds,
        aspectRatio: ratio,
        resolution,
        images: image_urls,
        videos: video_urls,
        audios: audio_urls,
      });

      console.log(`[v1-video] MJNewAPI create: model=${model} upstreamModel=${upstreamModel} duration=${seconds} resolution=${resolution} images=${image_urls.length} videos=${video_urls.length} audios=${audio_urls.length}`);

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      upstreamRes = await submitUpstream(upstreamUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(channel.timeout || 120_000),
      });
    } else if (isLongxia) {
      const payload = buildLongxiaVideoPayload({ model: upstreamModel, prompt, seconds, ratio, resolution,
        imageUrls: image_urls, videoUrls: video_urls, audioUrls: audio_urls });
      upstreamRes = await submitUpstream(upstreamUrl, {
        method: 'POST', headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(channel.timeout || 120_000),
      });
    } else if (isMiaowu) {
      const miaowuPublicBaseUrl = process.env.BACKEND_URL
        || `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;
      const publicImageUrls = prepareMiaowuPublicMediaUrls(image_urls, 'image', { publicBaseUrl: miaowuPublicBaseUrl });
      const publicVideoUrls = prepareMiaowuPublicMediaUrls(video_urls, 'video', { publicBaseUrl: miaowuPublicBaseUrl });
      const publicAudioUrls = prepareMiaowuPublicMediaUrls(audio_urls, 'audio', { publicBaseUrl: miaowuPublicBaseUrl });
      const payload = buildMiaowuVideoPayload({
        model: upstreamModel,
        prompt,
        seconds,
        ratio,
        resolution,
        imageUrls: publicImageUrls,
        videoUrls: publicVideoUrls,
        audioUrls: publicAudioUrls,
      });
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      upstreamRes = await submitUpstream(upstreamUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(channel.timeout || 120_000),
      });
    } else if (isNewTokenModel) {
      const payload = buildNewTokenVideoPayload({
        model,
        upstreamModel,
        prompt,
        duration: seconds,
        aspectRatio: ratio,
        images: image_urls,
        videos: video_urls,
        audios: audio_urls,
        firstFrame: body.first_frame_url,
        lastFrame: body.end_frame_url || body.last_frame_url,
        complianceEnabled: body.compliance_enabled,
        complianceMode: body.compliance_mode,
      });
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      upstreamRes = await submitUpstream(upstreamUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(channel.timeout || 120_000),
      });
    } else if (siYueTianSeedance25Spec || c2Spec) {
      const payload = buildSiYueTianSeedance25VideoPayload({
        model: upstreamModel,
        prompt,
        seconds,
        aspectRatio: ratio,
        imageUrls: image_urls,
        videoUrls: video_urls,
        audioUrls: audio_urls,
      });
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      upstreamRes = await submitUpstream(upstreamUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(channel.timeout || 120_000),
      });
    } else if (!isSnumomWanChannel(channel) && !isSudaShuiModel && Array.isArray(req.files) && req.files.length > 0) {
      const formData = new FormData();
      formData.append('model', upstreamModel);
      formData.append('prompt', prompt);

      if (isSudaShuiModel) {
        formData.append('duration', String(seconds));
        formData.append('aspect_ratio', ratio);
        formData.append('resolution', resolution);
        if (image_urls.length > 0) formData.append('images', JSON.stringify(image_urls));
        if (video_urls.length > 0) formData.append('video', video_urls[0]);
      } else {
        formData.append('seconds', String(seconds));
        formData.append('ratio', ratio);
        formData.append('resolution', resolution);
        if (image_urls.length > 0) formData.append('image_urls', JSON.stringify(image_urls));
        if (video_urls.length > 0) formData.append('video_urls', JSON.stringify(video_urls));
        if (audio_urls.length > 0) formData.append('audio_urls', JSON.stringify(audio_urls));
      }

      for (const key of Object.keys(otherParams)) {
        formData.append(key, String(otherParams[key]));
      }

      for (const file of req.files) {
        const fileContent = fs.readFileSync(file.path);
        const blob = new Blob([fileContent], { type: file.mimetype });
        formData.append(file.fieldname, blob, file.originalname);
      }

      const headers: Record<string, string> = {};
      if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

      upstreamRes = await submitUpstream(upstreamUrl, {
        method: 'POST',
        headers,
        body: formData,
        signal: AbortSignal.timeout(120_000),
      });
    } else {
      let payload: Record<string, any>;
      if (isJulunMinimaxH3Model(model)) {
        payload = buildJulunMinimaxH3Payload({
          model: upstreamModel,
          prompt,
          seconds,
          ratio,
          imageUrls: image_urls,
          videoUrls: video_urls,
          audioUrls: audio_urls,
        });
      } else if (isSnumomWanChannel(channel)) {
        const firstFrame = typeof body.first_frame_url === 'string' ? body.first_frame_url : '';
        const lastFrameValue = body.end_frame_url || body.last_frame_url;
        const lastFrame = typeof lastFrameValue === 'string' ? lastFrameValue : '';
        if ((firstFrame || lastFrame) && (image_urls.length > 0 || video_urls.length > 0 || audio_urls.length > 0 || snumomInputMedia.length > 0)) {
          cleanupFiles(req.files);
          return res.status(400).json({ error: 'snumom first/last frames cannot be mixed with reference images, videos, audio, file, or link input' });
        }
        if (lastFrame && !firstFrame) {
          cleanupFiles(req.files);
          return res.status(400).json({ error: 'snumom last_frame_url requires first_frame_url' });
        }
        const frameImages: Array<{ url: string; role: 'first_frame' | 'last_frame' }> = [];
        if (firstFrame) frameImages.push({ url: toProvider(firstFrame), role: 'first_frame' });
        if (lastFrame) frameImages.push({ url: toProvider(lastFrame), role: 'last_frame' });
        payload = buildSnumomWanPayload({
          model: upstreamModel,
          prompt,
          seconds: billingOutputSeconds,
          resolution,
          aspectRatio: ratio,
          images: frameImages.length > 0
            ? frameImages
            : image_urls.map(url => ({ url, role: 'reference_image' })),
          videos: video_urls.map(url => ({ url })),
          audios: audio_urls.map(url => ({ url })),
          smartDuration: smartSnumomDuration,
          promptExtend: snumomPromptExtend,
          inputMedia: snumomInputMedia,
        });
      } else if (isSudaShuiModel) {
        const referenceBase = process.env.BACKEND_URL || `${req.protocol}://${req.get('host')}`;
        payload = buildSudaShuiVideoPayload({
          model: upstreamModel,
          prompt,
          duration: seconds,
          aspectRatio: ratio,
          imageUrls: image_urls.map(source => publishUpstreamReference(source, referenceBase)),
          videoUrls: video_urls.map(source => publishUpstreamReference(source, referenceBase)),
          audioUrls: audio_urls.map(source => publishUpstreamReference(source, referenceBase)),
        });
        console.log(`[v1-video] SudaShui create: model=${model} upstreamModel=${upstreamModel} duration=${seconds} images=${image_urls.length} videos=${video_urls.length} audios=${audio_urls.length}`);
      } else if (model.includes('grok-imagine-video') || model.includes('grok-video')) {
        const extra: Record<string, any> = {
          aspect_ratio: ratio,
          resolution: resolution
        };
        if (image_urls.length > 1) {
          extra.reference_images = image_urls.map(url => ({ url }));
        }
        payload = {
          model: upstreamModel,
          prompt,
          duration: seconds,
          extra,
          input_reference: image_urls.length === 1 ? image_urls[0] : undefined,
          ...otherParams,
        };
      } else {
        payload = {
          model: upstreamModel,
          prompt,
          seconds,
          ratio,
          resolution,
          image_urls: image_urls.length > 0 ? image_urls : undefined,
          video_urls: video_urls.length > 0 ? video_urls : undefined,
          audio_urls: audio_urls.length > 0 ? audio_urls : undefined,
          ...otherParams,
        };
      }

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

      upstreamRes = await submitUpstream(upstreamUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(120_000),
      });
    }

    cleanupFiles(req.files);

    if (!upstreamRes.ok) {
      let errText = await upstreamRes.text();
      const canRetrySiYueTian = model === SI_YUE_TIAN_PRIMARY_VIDEO_MODEL
        && (isSiYueTianChannel(channel) || failoverFrom === 'siyuetian')
        && isHmStudioConcurrencyError(upstreamRes.status, errText);

      if (canRetrySiYueTian) {
        ChannelService.disableExecutionTarget(channel, errText);
        failoverFrom = 'siyuetian';
        failoverReason = 'siyuetian_upstream_concurrency';
        const overflowPlan = findSiYueTianOverflowPlan({
          requestedModel: model,
          resolution,
          seconds,
          imageCount: image_urls.length,
          videoCount: video_urls.length,
          audioCount: audio_urls.length,
        });

        if (overflowPlan) {
          const fallbackResponse = await submitSiYueTianOverflowPlan(overflowPlan, {
            prompt,
            ratio,
            imageUrls: image_urls,
          });
          if (fallbackResponse.ok) {
            upstreamRes = fallbackResponse;
            channel = overflowPlan.channel;
            executionModel = overflowPlan.executionModel;
            upstreamModel = overflowPlan.executionModel;
            baseUrl = channel.baseUrl.replace(/\/+$/, '');
            apiKey = channel.apiKey;
            channelId = channel.id;
          } else {
            upstreamRes = fallbackResponse;
            errText = await fallbackResponse.text().catch(() => '');
            if (isHmStudioConcurrencyError(fallbackResponse.status, errText)) {
              ChannelService.disableExecutionTarget(overflowPlan.channel, errText);
            }
          }
        }
      }

      if (!upstreamRes.ok) {
        const durationMs = Date.now() - startTime;
        db.insert(apiLogs).values({
          tokenId: token.id, channelId, model, upstreamModel,
          durationMs, status: 'error', errorMessage: `HTTP ${upstreamRes.status}: ${errText.slice(0, 500)}`, clientIp,
        }).run();

        const rejection = submissionFailure(upstreamRes.status, errText, channel, true, upstreamRes.headers);
        if (rejection.uncertain) throw rejection;
        confirmedSubmissionRejection = true;
        endVideoSubmission(contentId!, 'rejected');
        refundUnreservedVideo(contentId!, `HTTP ${upstreamRes.status}: ${errText}`); balanceDeducted = false;
        return res.status(upstreamRes.status).json({ error: errText });
      }
    }

    const durationMs = Date.now() - startTime;
    const responseText = await upstreamRes.text();
    let responseBody: any = null;
    try {
      responseBody = responseText ? JSON.parse(responseText) : null;
    } catch {
      const reason = 'Upstream accepted the request but returned malformed JSON without a task ID';
      if (shouldAutoRefundUnconfirmedSubmission()) {
        endVideoSubmission(contentId!, 'rejected');
        confirmedSubmissionRejection = true;
        refundUnreservedVideo(contentId!, reason);
        balanceDeducted = false;
        db.insert(apiLogs).values({ tokenId: token.id, channelId, model, upstreamModel,
          cost: 0, durationMs, status: 'error', errorMessage: reason, clientIp }).run();
        return res.status(502).json({ error: reason });
      }
      endVideoSubmission(contentId!, 'unknown');
      db.insert(apiLogs).values({ tokenId: token.id, channelId, model, upstreamModel,
        cost: totalCost, durationMs, status: 'review', errorMessage: reason, clientIp }).run();
      persistVideoContentReview(contentId, reason, {
        upstreamCreateHttpStatus: upstreamRes.status,
        upstreamCreateResponse: sanitizeUpstreamCreateResponse(responseText),
        upstreamRequestId: upstreamRes.headers.get('x-request-id') || undefined,
      });
      return res.status(202).json({ id: `task_${contentId}`, task_id: `task_${contentId}`, object: 'video', model,
        status: 'queued', progress: 0, requires_review: true, message: '上游已受理，任务编号待核实，请勿重复提交',
        status_url: `${req.protocol}://${req.get('host')}/v1/videos/task_${contentId}` });
    }

    if(isSnumomWanVideoModel(model) || model === SNUMOM_MUSE_MODEL){
      const immediateId=extractSnumomTaskId(responseBody,upstreamRes.headers);
      if(immediateId)acceptVideoSubmission(contentId!,immediateId,{channelId:Number(channel.id)||null,channelApiKeyId:Number(channel.apiKeyId)||null,provider:'snumom'});
    }
    if (isSnumomSubmissionRejection(upstreamRes.status, responseText, channel, upstreamRes.headers)
      || isGatewayModelUnavailableRejection(upstreamRes.status, responseText, channel, upstreamRes.headers)
      || explicitVideoCreateError(responseBody, upstreamRes.headers)
      || isSnumomWanChannel(channel) && isVideoFailurePayload(responseBody)) {
      endVideoSubmission(contentId!, 'rejected');
      const reason = extractVideoFailureMessage(responseBody) || 'Upstream explicitly rejected the video task';
      confirmedSubmissionRejection = true;
      refundUnreservedVideo(contentId!, reason);
      balanceDeducted = false;
      db.insert(apiLogs).values({ tokenId: token.id, channelId, model, upstreamModel,
        cost: 0, durationMs, status: 'error', errorMessage: reason, clientIp }).run();
      return res.status(502).json({ error: reason });
    }

    const upstreamTaskId = isSnumomWanChannel(channel)
      ? extractSnumomTaskId(responseBody, upstreamRes.headers)
      : extractVideoUpstreamTaskId(responseBody, upstreamRes.headers);
    recognizedUpstreamTaskId = upstreamTaskId;
    if (!upstreamTaskId) {
      const reason = 'Upstream accepted the request but did not return a recognizable task ID';
      if (shouldAutoRefundUnconfirmedSubmission()) {
        endVideoSubmission(contentId!, 'rejected');
        confirmedSubmissionRejection = true;
        refundUnreservedVideo(contentId!, reason);
        balanceDeducted = false;
        db.insert(apiLogs).values({ tokenId: token.id, channelId, model, upstreamModel,
          cost: 0, durationMs, status: 'error', errorMessage: reason, clientIp }).run();
        return res.status(502).json({ error: reason });
      }
      endVideoSubmission(contentId!, 'unknown');
      db.insert(apiLogs).values({ tokenId: token.id, channelId, model, upstreamModel,
        cost: totalCost, durationMs, status: 'review', errorMessage: reason, clientIp }).run();
      persistVideoContentReview(contentId, reason, {
        upstreamCreateHttpStatus: upstreamRes.status,
        upstreamCreateResponse: sanitizeUpstreamCreateResponse(responseBody),
        upstreamRequestId: upstreamRes.headers.get('x-request-id') || undefined,
      });
      return res.status(202).json({ id: `task_${contentId}`, task_id: `task_${contentId}`, object: 'video', model,
        status: 'queued', progress: 0, requires_review: true, message: '上游已受理，任务编号待核实，请勿重复提交',
        status_url: `${req.protocol}://${req.get('host')}/v1/videos/task_${contentId}` });
    }

    {
      acceptVideoSubmission(contentId!, upstreamTaskId, {
        channelId: Number(channel.id) || null,
        channelApiKeyId: Number(channel.apiKeyId) || null,
        provider: isSnumomWanChannel(channel) ? 'snumom' : channel.type || '',
      });
    }

    let persistedMeta: Record<string, any> = {};
    try {
      const savedRecord = db.select().from(contents).where(eq(contents.id, contentId)).get();
      persistedMeta = JSON.parse(savedRecord?.metadata || '{}');
    } catch { /* keep the submission metadata below */ }
    const localMeta = {
      ...persistedMeta,
      ...((isSnumomWanVideoModel(model) || model === SNUMOM_MUSE_MODEL) && responseBody?.status==='completed'?{snumomInitialTask:responseBody}:{}),
      model,
      prompt,
      seconds: billingOutputSeconds,
      requestedSeconds: seconds,
      ratio,
      resolution,
      image_urls: persistedMeta.image_urls || stableReferences.image_urls,
      video_urls: persistedMeta.video_urls || stableReferences.video_urls,
      audio_urls: persistedMeta.audio_urls || stableReferences.audio_urls,
      videoId: upstreamTaskId,
      channelId: channel.id,
      channelApiKeyId: channel.apiKeyId,
      upstreamModel,
      requestedModel: model,
      actualModel: executionModel,
      actualChannel: failoverFrom === 'siyuetian' ? 'julun'
        : isMjNewApiChannel(channel) ? 'mjnewapi' : channel.type,
      fallbackFrom: failoverReason ? failoverFrom : undefined,
      fallbackReason: failoverReason || undefined,
      progress: 0,
      tokenId: token.id,
      billingBalanceSource: billingDeduction?.balanceDeduction?.source,
      billingOrgId: billingDeduction?.balanceDeduction?.orgId,
    };
    db.update(contents).set({ metadata: JSON.stringify(localMeta) }).where(eq(contents.id, contentId)).run();
    db.insert(apiLogs).values({
      tokenId: token.id, channelId, model, upstreamModel,
      cost: totalCost, durationMs, status: 'success', clientIp,
    }).run();

    // 开启后台轮询
    try {
      const updatedRecord = db.select().from(contents).where(eq(contents.id, contentId)).get();
      if (updatedRecord) {
        resumePollForTask(contentId, updatedRecord);
      }
    } catch (pollErr: any) {
      console.warn('[v1-video] resumePollForTask failed:', pollErr.message);
    }

    res.json({
      id: `task_${contentId}`,
      task_id: `task_${contentId}`,
      object: 'video',
      model: publicApiModelId(model),
      status: 'processing',
      phase: 'accepted',
      progress: 0,
      progress_known: false,
      status_url: `${req.protocol}://${req.get('host')}/v1/videos/task_${contentId}`,
      retry_after: 5,
    });
  } catch (err: any) {
    cleanupFiles(req.files);
    const durationMs = Date.now() - startTime;
    const errorMessage = err.name === 'AbortError' ? 'upstream timeout' : err.message;
    if (err.code === 'VIDEO_SUBMISSION_CONFLICT') return res.status(202).json({ id: `task_${contentId}`, status: 'queued', message: '原任务已提交，请查询原任务，勿重复提交' });
    const saved = contentId !== null ? db.select().from(contents).where(eq(contents.id, contentId)).get() : null;
    if (saved && ['completed', 'failed'].includes(saved.status || '')) return res.status(saved.status === 'failed' ? 502 : 200).json({ id: `task_${contentId}`, status: saved.status });
    if (contentId !== null && confirmedSubmissionRejection) {
      persistVideoContentReview(contentId, errorMessage, { reviewKind: 'settlement', upstreamStatus: 'failed', refundPending: true });
      return res.status(202).json({ id: `task_${contentId}`, status: 'queued', requires_review: true, review_kind: 'settlement', generation_status: 'failed', message: videoReviewMessage({ reviewKind: 'settlement', upstreamStatus: 'failed' }) });
    }
    const submissionUncertain = contentId !== null && (Boolean(recognizedUpstreamTaskId)
      || (!shouldAutoRefundUnconfirmedSubmission()
        && upstreamSubmissionStarted && !videoRequestNotSent(err)
        && !(err instanceof SpecificationUpstreamError && err.confirmedFailure)));
    if (contentId !== null) endVideoSubmission(contentId, submissionUncertain ? 'unknown' : 'rejected');
    db.insert(apiLogs).values({
      tokenId: token.id, channelId, model, upstreamModel,
      cost: submissionUncertain ? totalCost : 0,
      durationMs, status: submissionUncertain ? 'review' : 'error', errorMessage, clientIp,
    }).run();

    if (contentId !== null) {
      if (submissionUncertain) {
        if (recognizedUpstreamTaskId) {
          persistVideoContentReview(contentId, errorMessage, { videoId: recognizedUpstreamTaskId, upstreamTaskId: recognizedUpstreamTaskId, reviewKind: 'local' });
          return res.status(202).json({ id: `task_${contentId}`, task_id: `task_${contentId}`, object: 'video', model,
            status: 'queued', requires_review: true, review_kind: 'local', upstream_task_id: recognizedUpstreamTaskId,
            message: videoReviewMessage({ reviewKind: 'local' }) });
        }
        persistVideoContentReview(contentId, errorMessage, {
          ...(recognizedUpstreamTaskId ? { videoId: recognizedUpstreamTaskId } : {}),
          upstreamTransportError: sanitizeUpstreamCreateResponse(errorMessage),
        });
        return res.status(202).json({ id: `task_${contentId}`, task_id: `task_${contentId}`, object: 'video', model,
          status: 'queued', progress: 0, requires_review: true, message: '上游提交结果待核实，请勿重复提交',
          status_url: `${req.protocol}://${req.get('host')}/v1/videos/task_${contentId}` });
      }
      if (balanceDeducted) {
        refundUnreservedVideo(contentId, errorMessage);
      } else {
        persistVideoContentFailure(contentId, errorMessage, { billingStatus: 'not_charged' });
      }
    }

    res.status(502).json({ error: `Upstream error: ${errorMessage}` });
  } finally {
    if (contentId !== null) releaseVideoSubmission(contentId);
  }
}

/** 统一视频任务轮询核心逻辑 (Unified Video Query Controller) */
async function handleVideoQuery(req: Request, res: Response) {
  const tokenKey = extractToken(req);
  if (!tokenKey) return res.status(401).json({ error: { message: 'Missing API key', type: 'invalid_request_error' } });

  const { valid, error, token } = TokenService.validateToken(tokenKey, { allowExhausted: true });
  if (!valid) return res.status(401).json({ error: { message: error, type: 'invalid_request_error' } });

  const idParam = req.params.id;
  const apiRequest = isApiVideoRequestId(idParam) ? getApiVideoRequest(idParam) : undefined;
  if (isApiVideoRequestId(idParam)) {
    if (!apiRequest || apiRequest.tokenId !== token!.id || apiRequest.userId !== (Number(token!.userId) || 0))
      return res.status(404).json({ error: 'Task not found' });
    if (apiRequest.contentId === null) return respondPendingApiVideoRequest(req, res, apiRequest);
  }
  let contentId = NaN;
  if (apiRequest) {
    contentId = apiRequest.contentId!;
  } else if (idParam.startsWith('task_')) {
    contentId = parseInt(idParam.slice(5), 10);
  } else {
    contentId = parseInt(idParam, 10);
  }

  let record = null;
  if (!isNaN(contentId)) {
    record = db.select().from(contents).where(eq(contents.id, contentId)).get();
  }

  if (record) {
    if (!canAccessVideoRecord(record, token)) {
      return res.status(404).json({ error: 'Task not found' });
    }

    // Status polling is also a self-healing entry point. If a worker restarted
    // or a previous in-memory poller exited, reattach it while returning the
    // current persisted status immediately.
    if (record.type === 'video' && record.status === 'processing') {
      void resumePollForTask(record.id, record).catch((error: any) => {
        console.warn(`[v1-video] Failed to resume poller for task ${record.id}: ${error?.message || error}`);
      });
    }

    const status = record.status;
    let metadata: Record<string, any> = {};
    let displayProgress = videoApiProgress(status, metadata);
    try {
      metadata = JSON.parse(record.metadata || '{}');
      displayProgress = videoApiProgress(status, metadata);
      if (metadata.zhiyingOrder || metadata.actualChannel === ZHIYING_CHANNEL_TYPE) {
        metadata = sanitizeContentRoutingForClient({ status, metadata }).metadata;
      }
    } catch {}

    const mappedStatus = displayProgress.status;
    const wasInternallyRouted = Boolean(
      metadata.fallbackFrom
      || metadata.fallbackReason
      || metadata.actualChannel === 'wx-haidiyue'
    );

    const host = req.get('host');
    const protocol = req.protocol;
    const taskId = apiRequest?.id || `task_${record.id}`;
    const contentUrl = `${protocol}://${host}/v1/videos/${taskId}/content`;

    const responseJson: Record<string, any> = {
      id: taskId,
      task_id: taskId,
      object: 'video',
      model: publicApiModelId(record.modelId),
      status: mappedStatus,
      ...((metadata.hayaNeedsReview || metadata.requiresReview) ? { requires_review: true, message: metadata.progressText || '提交结果待核实，请勿重提' } : {}),
      review_kind: videoReviewKind(metadata) || undefined,
      billing_status: metadata.billingStatus || undefined,
      generation_status: videoReviewKind(metadata) === 'settlement' ? (record.resultUrl ? 'completed' : metadata.upstreamStatus === 'failed' ? 'failed' : mappedStatus) : mappedStatus,
      ...(videoReviewKind(metadata) ? { message: videoReviewMessage(metadata) } : {}),
      ...displayProgress,
      progress_text: videoReviewKind(metadata) ? videoReviewMessage(metadata) : mappedStatus === 'completed'
        ? undefined
        : (wasInternallyRouted ? '视频生成中' : (metadata.progressText || undefined)),
      upstream_task_id: metadata.videoId || undefined,
      upstream_status: metadata.upstreamStatus || undefined,
      status_url: `${protocol}://${host}/v1/videos/${taskId}`,
      ...(!['completed', 'failed'].includes(mappedStatus) ? { retry_after: 5 } : {}),
    };
    const persistedChannel = metadata.channelId
      ? ChannelService.getChannelRaw(Number(metadata.channelId), Number(metadata.channelApiKeyId) || null)
      : null;
    if (displayProgress.phase === 'website_queue') Object.assign(responseJson, videoTaskQueueDetails(
      metadata,
      metadata.actualChannel || persistedChannel?.type,
      mappedStatus,
    ));

    if (mappedStatus === 'completed') {
      responseJson.url = contentUrl;
      responseJson.result_url = contentUrl;
    } else if (mappedStatus === 'failed') {
      Object.assign(responseJson, videoTaskFailureDetails(metadata));
    }

    return res.json(responseJson);
  }

  if (apiRequest) return res.status(410).json({ error: '原任务记录已不存在；为防止重复生成和扣费，不会重新提交', id: apiRequest.id, task_id: apiRequest.id });
  // 兜底回退：若本地找不到记录，按旧逻辑向上游查询
  const config = findUpstreamVideoConfig();
  if (!config) return res.status(404).json({ error: 'Task not found locally and no video channel configured' });

  const upstreamUrl = idParam.includes('task_') || idParam.startsWith('zerof:')
    ? `${config.baseUrl.replace(/\/+$/, '')}/v1/video/generations/${idParam}`
    : `${config.baseUrl.replace(/\/+$/, '')}/v1/videos/${idParam}`;

  try {
    const headers: Record<string, string> = {};
    if (config.apiKey) headers['Authorization'] = `Bearer ${config.apiKey}`;

    const upstreamRes = await fetch(upstreamUrl, { headers, signal: AbortSignal.timeout(15_000) });
    if (!upstreamRes.ok) {
      const txt = await upstreamRes.text();
      return res.status(upstreamRes.status).json({ error: txt });
    }

    const responseBody = await upstreamRes.json() as any;
    const taskStatus = (responseBody.status || responseBody.data?.status || '').toLowerCase();
    if (taskStatus === 'completed' || taskStatus === 'success') {
      const origUrl = responseBody.url || responseBody.video_url || responseBody.result_url || responseBody.data?.url || responseBody.data?.result_url;
      if (origUrl) {
        responseBody.url = rewriteVideoUrl(origUrl, req, idParam);
        if (responseBody.video_url) responseBody.video_url = responseBody.url;
        if (responseBody.result_url) responseBody.result_url = responseBody.url;
        if (responseBody.data) {
          responseBody.data.url = responseBody.url;
          responseBody.data.result_url = responseBody.url;
        }
      }
    }

    res.json(responseBody);
  } catch (err: any) {
    res.status(502).json({ error: `Upstream query failed: ${publicGenerationError(err.message)}` });
  }
}

/** 注册统一视频接口路由 */
router.post('/videos', upload.any(), handleVideoCreation);
router.post('/videos/generations', upload.any(), handleVideoCreation);
router.post('/video/generations', upload.any(), handleVideoCreation);
router.get('/videos/:id', handleVideoQuery);
router.get('/videos/generations/:id', handleVideoQuery);
router.get('/video/generations/:id', handleVideoQuery);

/** GET /v1/videos/:id/content — 统一视频内容直连下载/播放 */
router.get('/videos/:id/content', async (req: Request, res: Response) => {
  const idParam = req.params.id;
  const apiRequest = isApiVideoRequestId(idParam) ? getApiVideoRequest(idParam) : undefined;
  if (!/^(?:task_)?[1-9]\d*$/.test(idParam) && !apiRequest?.contentId) return res.status(404).json({ error: 'Video not found' });
  let contentId = NaN;
  if (apiRequest?.contentId) {
    contentId = apiRequest.contentId;
  } else if (idParam.startsWith('task_')) {
    contentId = parseInt(idParam.slice(5), 10);
  } else {
    contentId = parseInt(idParam, 10);
  }

  let record = null;
  if (!isNaN(contentId)) {
    record = db.select().from(contents).where(eq(contents.id, contentId)).get();
  }

  // Public binary delivery only. Task details, generation and billing remain
  // authenticated; old signed URLs also work without checking their expiration.
  if (!record || record.type !== 'video' || record.status !== 'completed') {
    return res.status(404).json({ error: 'Video not found' });
  }
  res.setHeader('Cache-Control', 'no-store');

  const url = record.resultUrl;
  if (!url) {
    return res.status(404).json({ error: 'Video URL not found in completed task' });
  }

  let isLocalFile = false;
  let localFilePath = '';

  if (url.startsWith('/uploads/')) {
    isLocalFile = true;
    const cleanPath = url.replace(/^.*\/uploads\//, '');
    localFilePath = path.join(process.cwd(), 'data/uploads', cleanPath);
  } else if (url.startsWith('http://') || url.startsWith('https://')) {
    try {
      const parsedUrl = new URL(url);
      if (parsedUrl.host === req.get('host') && parsedUrl.pathname.startsWith('/uploads/')) {
        isLocalFile = true;
        const cleanPath = parsedUrl.pathname.slice('/uploads/'.length);
        localFilePath = path.join(process.cwd(), 'data/uploads', cleanPath);
      }
    } catch { }
  } else {
    return res.status(502).json({ error: 'Invalid stored video URL' });
  }

  try {
    if (isLocalFile) {
      const resource = new URL(url,'http://local.invalid').pathname;
      if (await (await import('../services/r2VideoDelivery.js')).serveReplica(req,res,resource)) return;
      if (!fs.existsSync(localFilePath)) await (await import('../services/r2WorkingFiles.js')).ensureWorkingFile(resource).catch(()=>{});
    }
    if (isLocalFile && fs.existsSync(localFilePath)) {
      const downloadPath = await prepareVideoForDelivery(localFilePath);
      res.setHeader('Content-Type', videoDeliveryContentType(downloadPath));
      return await sendVideoFile(res, downloadPath);
    }

    let metadata: any = {};
    try { metadata = JSON.parse(record.metadata || '{}'); } catch { }

    const zhiying = metadata.zhiyingOrder || metadata.actualChannel === ZHIYING_CHANNEL_TYPE;
    const yinhe = metadata.actualChannel === 'yinhe' || Boolean(metadata.yinheCredential);
    if (yinhe && (!metadata.yinheCredential || metadata.yinheCompletedReceipt?.taskId !== metadata.videoId))
      return res.status(409).json({ error:'原任务的下载回执不完整' });
    if (isLocalFile && !metadata.upstreamResultUrl && !zhiying && !yinhe) {
      try {
        metadata.upstreamResultUrl = await recoverHmStudioVideoUrl(metadata);
      } catch (error) {
        console.warn(`[v1/videos/content] Failed to recover HM Studio task ${metadata.videoId || ''}:`, error);
      }
      if (!metadata.upstreamResultUrl) {
        return res.status(410).json({ error: 'Local video file is missing and no upstream recovery URL is available' });
      }
    }

    const { downloadAndLocalizeVideo } = await import('./video.js');
    const sourceUrl = isLocalFile ? (metadata.upstreamResultUrl || metadata.yinheCompletedReceipt?.resultUrl || metadata.zhiyingCompletedReceipt?.resultUrl || '') : url;
    const localizedUrl = await downloadAndLocalizeVideo(
      sourceUrl,
      yinhe ? metadata.videoId : zhiying ? String(metadata.videoId || metadata.upstreamTaskId || metadata.zhiyingCompletedReceipt?.taskId || '') : idParam,
      zhiying ? metadata.upstreamModel || metadata.actualModel : record.modelId || metadata.model || 'video',
      metadata.channelId,
      metadata.channelApiKeyId,
      undefined,
      zhiying ? metadata.zhiyingCredential : undefined,
      undefined, undefined, undefined,
      yinhe ? metadata.yinheCredential : undefined,
      zhiying ? metadata.zhiyingTransport : undefined,
      {deliveryOnly:true},
    );
    // A historical GET cannot publish to the current bucket or change the original record.
    if (localizedUrl.startsWith('/uploads/') &&
        await (await import('../services/r2VideoDelivery.js')).serveReplica(req,res,localizedUrl)) return;
    const downloadPath = localizedUrl.startsWith('/uploads/')
      ? await prepareVideoForDelivery(path.resolve('data',localizedUrl.slice(1))) : localizedUrl;
    res.setHeader('Content-Type', videoDeliveryContentType(downloadPath));
    return await sendVideoFile(res, downloadPath);
  } catch (err: any) {
    console.warn('[v1/videos/content] Delivery failed:', upstreamDiagnostic('video', '结果交付', { message: err.message }));
    res.status(502).json({ error: `Video localization failed: ${publicGenerationError(err.message)}` });
  }
});

/** GET /v1/files/video — 视频下载管道代理 */
router.get('/files/video', async (req: Request, res: Response) => {
  const tokenKey = extractToken(req);
  if (!tokenKey) return res.status(401).json({ error: { message: 'Missing API key', type: 'invalid_request_error' } });

  const { valid, error, token } = TokenService.validateToken(tokenKey, { allowExhausted: true });
  if (!valid) return res.status(401).json({ error: { message: error, type: 'invalid_request_error' } });

  const id = req.query.id as string;
  if (typeof id !== 'string' || !id) return res.status(400).json({ error: 'Missing video id' });
  if (isApiVideoRequestId(id)) {
    const original = getApiVideoRequest(id);
    if (!original || original.tokenId !== token!.id || original.userId !== (Number(token!.userId) || 0)) return res.status(404).json({ error: 'Video not found' });
    return res.redirect(307, '/v1/videos/' + encodeURIComponent(original.id) + '/content');
  }

  const config = findUpstreamVideoConfig();
  if (!config) return res.status(503).json({ error: 'No video channel configured' });

  const upstreamUrl = `${config.baseUrl.replace(/\/+$/, '')}/v1/files/video?id=${id}`;

  try {
    const headers: Record<string, string> = {};
    if (config.apiKey) headers['Authorization'] = `Bearer ${config.apiKey}`;

    if (await (await import('../services/r2VideoDelivery.js')).redirectRemoteVideo(req,res,upstreamUrl,headers)) return;
    const compatiblePath = await cacheVideoForDelivery(upstreamUrl, headers);
    res.type(videoDeliveryContentType(compatiblePath));
    return await sendVideoFile(res, compatiblePath);
  } catch (err: any) {
    console.warn('[v1/files/video] Delivery failed:', upstreamDiagnostic('video', '结果交付', { message: err.message }));
    res.status(502).json({ error: `Video stream failed: ${publicGenerationError(err.message)}` });
  }
});

export default router;
import { isSnumomWanVideoModel, snumomOutputOnlySpec, SNUMOM_WAN_NSFW_MODEL, supportsSnumomSmartDuration } from '../../shared/snumomWanNsfw.js';
