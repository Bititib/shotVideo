import { isImage2proSeedream55 } from './image2proPayload.js';
import { muyeCredential } from './muyeAdapter.js';
import { snumomImageData, snumomImageCredential } from './snumomImageAdapter.js';
import { snumomImagePayload } from '../../shared/snumomImage.js';
import { originalZhiyingTransport } from './zhiyingTransport.js';
import { normalizeConfiguredSnumomBody, prepareConfiguredSnumomBilling } from './snumomConfiguredExecution.js';
import { normalizeImage2proInput } from './image2proInput.js';
import { image2proCredential, Image2proError } from './image2proAdapter.js';
import { isMinikeyChannel, minikeyCredential } from './minikeyAdapter.js';
import { prepareMediaSubmission } from '../../shared/mediaReferences.js';
import type { PromptDraft } from '../../shared/editorPrompt.js';
import { isSiYueTianManagedVideoModel, siYueTianManagedVideoInputErrors } from '../../shared/siYueTianManagedVideo.js';
import { logSiYueTianSettlement, saveSiYueTianTrace } from './siYueTianSubmissionAudit.js';
import type { SiYueTianSubmissionTrace } from '../../shared/siYueTianSubmissionTrace.js';
import { CHANNEL_MODEL_ROUTE_PREFIX } from '../../shared/channelModelConfiguration.js';
import { isConfiguredZhiyingModel as isZhiyingVideoModel } from './zhiyingModelRegistry.js';
import { checkZhiyingLegacyLine, normalizeZhiyingRequest, assertZhiyingOriginalChannel, zhiyingPayloadHash } from './zhiyingVideoExecution.js';
import { createZhiyingVideo } from './zhiyingVideoAdapter.js';
import { findVideoSubmissionReceipt } from './videoSubmissionReceiptService.js';
import { videoRequestNotSent } from './videoSubmissionErrors.js';
import { shouldAutoRefundUnconfirmedSubmission } from './submissionReviewPolicy.js';
import { HUSS_MJ_MODEL, hussMjOptions } from '../../shared/hussMidjourney.js';
import { submitHussImage, queryHussImage, HussImageError } from './hussImageAdapter.js';
import { isApipathChannel, normalizeApipathVideo, apipathBase } from './apipathAdapter.js';
import { APIPATH_SUNBURST, APIPATH_IMAGE_SIZES, apipathImageSize, isApipathSunburstSpec } from '../../shared/apipathImageSizes.js';
import { isHussPersistentVideoModel } from '../../shared/hussBbVideo.js';
import { bbHssKkManaged } from './bbHssKkMigration.js';
import { isBbHssKkEntry } from '../../shared/bbHssKk.js';
import { HAYA_MO_MODEL } from '../../shared/hayaMoVideo.js';
import { isHayaChannel } from './hayaVideoAdapter.js';
import { validateHayaMedia } from './hayaMediaService.js';
import { RETIRED_VIDEO_MODEL_MESSAGE } from '../../shared/retiredVideoModels.js';
import { isBlockedRetiredVideoModel } from './snumomReconnectedModels.js';
import { activeSpecificationTasks } from './videoRecoveryAction.js';
import { normalizeSiYueTianMinimaxTask, pollSiYueTianMinimax, siYueTianVideoCredential } from './siYueTianMinimaxAdapter.js';
import { isMegabyChannel, normalizeMegabyTask, validateMegabyVideoInput, validateMegabyReferenceDurations } from './megabyVideoAdapter.js';
import { MEGABY_MODEL_ROUTE_PREFIX } from '../../shared/channelModelConfiguration.js';
import { isHussChannel, recoverHussSubmission, normalizeHussTask } from './hussVideoAdapter.js';
import { publicApiModelId } from '../../shared/publicApiModelId.js';
import { videoCapabilities, normalizeVideoParameters } from './videoCapabilities.js';
import { isZonghengChannel, normalizeZonghengTask } from './zonghengAdapter.js';
import { validateCanvasR2References } from './canvasR2References.js';
import { preparePrivateReferences } from '../middleware/privateReferences.js';
import { acceptZonghengVideoReceipt, recordZonghengSubmissionError } from './zonghengTaskService.js';
import { recordV6kDeliveryUnavailable } from './v6kDeliveryState.js';
import { zonghengProtocol, zonghengTaskChannel, isRetiredZonghengTask, RETIRED_ZONGHENG_MESSAGE, v6kQueryRetryDelay } from './zonghengProtocol.js';
import { modelAvailabilityMessage } from '../../shared/upstreamAvailability.js';
import { startSseHeartbeat } from './sseHeartbeat.js';
import { publicGenerationError, publicGenerationEvent } from '../../shared/generationMessages.js';
import { funAiCredential, isFunAiChannel, validateFunAiImageRequest } from './funAiAdapter.js';
import { acceptsCanvasUrls, muyePayload, validateSpecificationVideoParameters } from './specificationAdapters.js';
import { SNUMOM_MUSE_MODEL } from '../../shared/snumomMuse.js';
import { KK_VIDEO_MODEL } from '../../shared/kkVideoRouting.js';
import { V6K_FULL_720_MODEL, normalizeFull720VideoInput } from '../../shared/v6kFullReferenceVideo.js';
import { randomUUID } from 'node:crypto';
import { createVideoAliasChecker } from './modelSaleService.js';
import { assertExpectedVideoCost } from './videoQuoteService.js';
import { assertUserModelAccess } from './userModelAccessService.js';
import type { PricingSnapshot } from './pricingService.js';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';
import { and, eq, inArray } from 'drizzle-orm';
import { db, sqlite } from '../db/index.js';
import { contents, models, apiLogs } from '../db/schema.js';
import { ContentService, publicZhiyingDiagnostic } from './contentService.js';
import { ChannelService } from './channelService.js';
import { PricingService } from './pricingService.js';
import { BalanceService } from './balanceService.js';
import { TokenService } from './tokenService.js';
import { holdGeneration, resumeHeld, waitForUndo } from './generationUndo.js';
import { reserveUserCharge, linkReservationContent } from './billingReservation.js';
import { linkApiVideoRequest } from './apiVideoIdempotency.js';
import { withFundContext } from '../db/fundLedger.js';
import { getModelSpecification, specificationAvailability, selectModelRoutes, routeStillEnabled, routeUnavailableReason, claimRouteProbe, noteRouteResult, type RouteCandidate } from './modelRoutingService.js';
import { submitSpecificationVideo, pollSpecificationVideo, pollSpecificationImage, pollMjSpecificationImage, generateSpecificationImage, SpecificationUpstreamError, type SpecificationRequest } from './specificationAdapters.js';
import { validateAndNormalizeImageReferences } from './imageReferenceValidationService.js';
import { REFERENCE_IMAGE_DEFAULT_OUTPUT, REFERENCE_IMAGE_MJ_OUTPUT } from '../../shared/referenceImage.js';
import { isLongxiaChannel, longxiaImageBudget } from './longxiaVideoAdapter.js';
import { prepareHmReferenceImages } from './hmStudioReferenceService.js';
import { isHmStudioChannel } from './hmStudioAdapter.js';
import { hmStudioQueue, hmStudioPoolKey, HmStudioQueueFullError } from './hmStudioQueueService.js';
import { recordCanvasEvent } from '../middleware/canvasRequest.js';
import { logUsage } from '../middleware/quota.js';
import { routingMismatches, type MediaKind } from '../../shared/modelRouting.js';
import { issueUploadUrl, mediaOwnerContext } from './uploadAccess.js';
import { isMjChannel, mjBaseUrl, canResumeMjAsync, type MjAsyncImageState } from './mjAdapter.js';
import { MJ_MODEL_ID } from '../../shared/mj.js';
import { saveMjImageBatch, restoreCachedMjOriginal, type MjImageBatch } from './mjImageResults.js';
import { resolvePublicModelId } from './publicModelNameService.js';
import { batchContextForRequest, batchStore, markBatchSubmitting, recordBatchFailure } from './videoBatchService.js';
import { claimVideoSubmission, acceptVideoSubmission, endVideoSubmission, releaseVideoSubmission, videoSubmissionPending, videoSubmissionPreparation } from './videoSubmissionGuard.js';
import { v6kManualBinding } from './v6kApprovedBindings.js';
import { isSnumomWanChannel, normalizeSnumomWanTask, snumomContentUrl } from './snumomWanAdapter.js';
import { canCancelVideoContent } from './videoCancellationEligibility.js';

const active = activeSpecificationTasks;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });
function list(body: any, keys: string[]): string[] {
  const supplied = keys.filter(k => body[k] !== undefined && body[k] !== '' && (!Array.isArray(body[k]) || body[k].length));
  if (!supplied.length) return [];
  if (supplied.length > 1) throw fail('请只使用一个素材字段：' + supplied.join(' / '));
  let value = body[supplied[0]];
  if (typeof value === 'string' && value.trim().startsWith('[')) { try { value = JSON.parse(value); } catch { throw fail('素材数组格式无效'); } }
  if (typeof value === 'string') value = [value];
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string' && item.trim())) throw fail('素材必须为有效 URL 或 Base64 数组');
  return value;
}
export function privateFunAiIdentifiers(meta: any): string[] {
  return meta.funAiImage || meta.funAiCredential
    ? [meta.upstreamModel, meta.upstreamTaskId, ...(Array.isArray(meta.upstreamTaskIds) ? meta.upstreamTaskIds : [])].filter(v => typeof v === 'string')
    : [];
}
/** Normalize documented aliases before applying defaults or appending multipart files. */
export function normalizeConfiguredFunAiBody(body: Record<string, any>, kind: MediaKind) {
  if (body.aspect_ratio && body.ratio && body.aspect_ratio !== body.ratio) throw fail('aspect_ratio 与 ratio 不一致');
  if (body.resolution_name) {
    if (body.resolution && String(body.resolution).toLowerCase() !== String(body.resolution_name).toLowerCase()) {
      throw fail('resolution 与 resolution_name 不一致');
    }
    body.resolution = body.resolution_name;
  }
  if (kind === 'video') {
    const values = [body.seconds, body.duration, body.video_length].filter(v => v !== undefined).map(Number);
    if (values.some(v => !Number.isSafeInteger(v)) || new Set(values).size > 1) throw fail('seconds、duration、video_length 必须一致且为整数秒');
  }
  for (const [key, ...aliases] of [
    ['reference_images', 'image_urls', 'image_url', 'images', 'image_refs', 'input_reference', 'image'],
    ['reference_videos', 'reference_video', 'video_urls', 'video_url', 'videos', 'video'],
    ['audio_urls', 'audio_url', 'reference_audios', 'audios', 'reference_audio'],
  ]) {
    const values = list(body, [key, ...aliases]);
    for (const alias of aliases) delete body[alias];
    body[key] = values;
  }
}
export function specificationRequest(body: any, kind: MediaKind, publicBaseUrl: string, v6kConfigured = false, image2proConfigured = false, sunburstUpstream?: string, editorReferences = true): SpecificationRequest {
  if (v6kConfigured && body.aspect_ratio && body.ratio && body.aspect_ratio !== body.ratio)
    throw fail('aspect_ratio 与 ratio 不一致');
  if (kind === 'video' && isZhiyingVideoModel(body.model)) {
    try { normalizeZhiyingRequest(body); } catch (error: any) { throw fail(error.message); }
  }
  if (kind === 'video') { try { normalizeFull720VideoInput(body, v6kConfigured); } catch (error: any) { throw fail(error.message); } }
  const siYueTianMinimax = kind === 'video' && (isSiYueTianManagedVideoModel(body.model)
    || getModelSpecification(body.model)?.routes.some(route => route.siYueTianVideo));
  if (siYueTianMinimax || body.model === SNUMOM_WAN_NSFW_MODEL) {
    const seconds = [body.seconds, body.duration, body.video_length, ...(body.model === SNUMOM_WAN_NSFW_MODEL ? [body.parameters?.duration,body.duration_seconds] : [])].filter(value => value !== undefined).map(Number);
    if (seconds.some(value => !Number.isFinite(value)) || new Set(seconds).size > 1) throw fail('seconds、duration、video_length 必须一致且为有效数字');
  }
  if (body.resolution && body.output_resolution && String(body.resolution).toLowerCase() !== String(body.output_resolution).toLowerCase()) throw fail('resolution 与 output_resolution 不一致');
  if (body.mask !== undefined) throw fail('当前统一规格未配置蒙版编辑，请使用支持蒙版的独立入口');
  if (body.response_format && !['url', 'b64_json'].includes(body.response_format)) throw fail('response_format 仅支持 url 或 b64_json');
  const fullV6k = body.model === V6K_FULL_720_MODEL || v6kConfigured;
  const muye = (body.input_reference || body.image || body.videos) && getModelSpecification(body.model)?.routes.some(route => route.muye);
  const images = list(body, [...(muye ? ['input_reference','image'] : []), 'reference_images', 'image_urls', 'image_url', 'images', ...(fullV6k ? ['image_refs','reference_image_urls','Ingredients_images'] : siYueTianMinimax ? ['image_refs'] : [])]);
  const videos = list(body, ['reference_videos', 'reference_video', 'video_urls', 'video_url', ...(muye ? ['videos'] : []), ...(fullV6k ? ['videos','video','video_refs','reference_video_urls'] : isBbHssKkEntry(body.model) ? ['videos'] : siYueTianMinimax ? ['video_refs'] : [])]);
  const audios = list(body, ['audio_urls', 'audio_url', 'reference_audios', 'audios', ...(fullV6k ? ['audio','reference_audio','audio_refs','reference_audio_urls'] : siYueTianMinimax ? ['audio_refs'] : [])]);
  const firstFrame = body.first_frame || body.first_frame_url || '';
  const lastFrame = body.last_frame || body.last_frame_url || body.end_frame_url || '';
  const outputs = Number(body.n ?? 1), seconds = Number(body.video_length ?? body.seconds ?? body.duration ?? (body.model === SNUMOM_WAN_NSFW_MODEL ? body.parameters?.duration ?? body.duration_seconds : undefined) ?? 6);
  if (typeof body.prompt !== 'string' || !body.prompt.trim()) throw fail('请输入描述');
  if (!Number.isInteger(outputs) || outputs < 1 || outputs > 4) throw fail('输出数量必须为 1–4');
  if (kind === 'video' && (!Number.isFinite(seconds) || seconds <= 0 && !(body.model === SNUMOM_WAN_NSFW_MODEL && seconds === -1) || outputs !== 1)) throw fail('视频时长或输出数量无效');
  if (typeof firstFrame !== 'string' || typeof lastFrame !== 'string') throw fail('首尾帧必须是图片 URL 或 Base64');
  if (kind === 'image' && (videos.length || audios.length || firstFrame || lastFrame)) throw fail('图片生成不能传入视频、音频或独立首尾帧');
  const sizeRatios: Record<string,string> = { '1024x1024': '1:1', '1536x864': '16:9', '864x1536': '9:16', '1536x1152': '4:3', '1152x1536': '3:4', '1536x1024': '3:2', '1024x1536': '2:3', '1280x720': '16:9', '720x1280': '9:16', '1024x768': '4:3', '768x1024': '3:4' };
  const imageModel = sunburstUpstream || String(body.model || '');
  const sunburst = kind === 'image' && isApipathSunburstSpec(imageModel);
  const resolution = String(body.output_resolution || body.resolution || (sunburst
    ? imageModel === APIPATH_SUNBURST ? '1K' : imageModel.split('-').at(-1)
    : kind === 'image' ? '2K' : '720p'));
  if (sunburst) for (const [ratio, tiers] of Object.entries(APIPATH_IMAGE_SIZES)) for (const size of Object.values(tiers)) sizeRatios[size] = ratio;
  if (kind === 'image' && !image2proConfigured && body.size && !sizeRatios[body.size]) throw fail('此规格不支持该 size，请使用 aspect_ratio 和 resolution');
  if (kind === 'image' && !image2proConfigured && body.size && (body.aspect_ratio || body.ratio) && sizeRatios[body.size] !== (body.aspect_ratio || body.ratio)) throw fail('size 与宽高比不一致');
  const ratio = String(body.aspect_ratio || body.ratio || (sizeRatios[body.size] ? sizeRatios[body.size] : kind === 'image' ? '1:1' : '16:9'));
  if (sunburst) {
    try { apipathImageSize(ratio, resolution, body.size); }
    catch (error: any) { throw fail(error.message); }
  }
  let media = { prompt: body.prompt.trim(), images, videos, audios };
  if (kind === 'video' || editorReferences) {
    try {
      media = prepareMediaSubmission(media.prompt, media, Number(Boolean(firstFrame)) + Number(Boolean(lastFrame)), editorReferences);
    } catch (error: any) {
      throw fail(error.message);
    }
  }
  return { ...media, firstFrame, lastFrame, body, publicBaseUrl, v6kConfigured, editorReferences,
    input: { images: images.length, videos: videos.length, audios: audios.length, outputs, seconds,
      resolution, ratio,
      firstFrame: Boolean(firstFrame), lastFrame: Boolean(lastFrame), quality: body.quality } };
}
export async function prepareSpecificationReferenceImages(request: SpecificationRequest, candidates: RouteCandidate[], trustedOrigins: string[]) {
  // Upload the original bytes through the dedicated files endpoint. The generic
  // image normalizer recompresses references as JPEG before submission.
  if (candidates.length && candidates.every(t => t.channel.type === 'zhiying')) return;
  if (candidates.length && candidates.every(t => isHayaChannel(t.channel) && t.route.upstreamModel === HAYA_MO_MODEL)) {
    const options = { baseUrl: candidates[0].channel.baseUrl, apiKey: candidates[0].channel.apiKey,
      publicBaseUrl: request.publicBaseUrl, maxFileBytes: 30 * 1024 * 1024, imageDimensions: false };
    await validateHayaMedia(request.images, 'image', options);
    await validateHayaMedia(request.videos, 'video', options);
    await validateHayaMedia(request.audios, 'audio', options);
    return;
  }
  const count = request.images.length;
  const sources = [...request.images, ...(request.firstFrame ? [request.firstFrame] : []), ...(request.lastFrame ? [request.lastFrame] : [])];
  let websiteBytes: number | undefined;
  if (request.editorReferences) {
    websiteBytes = request.body.model === HUSS_MJ_MODEL ? REFERENCE_IMAGE_MJ_OUTPUT : REFERENCE_IMAGE_DEFAULT_OUTPUT;
    if (candidates.some(target => isLongxiaChannel(target.channel))) {
      try { websiteBytes = Math.min(websiteBytes, longxiaImageBudget(sources, request.audios)); }
      catch (error: any) { throw fail(error.message); }
    }
  }
  const normalized = candidates.some(target => isHmStudioChannel(target.channel))
    ? await prepareHmReferenceImages(sources, request.publicBaseUrl, trustedOrigins)
    : await validateAndNormalizeImageReferences(sources, { trustedOrigins, websiteBytes,
      trustedRemoteOrigins: (process.env.REFERENCE_IMAGE_REMOTE_ORIGINS || 'https://filer2.fdai.xyz').split(/[\s,]+/).filter(Boolean) });
  if (normalized.length !== count + Number(!!request.firstFrame) + Number(!!request.lastFrame) || normalized.some(src=>!src))
    throw fail('参考图处理后与原素材数量不一致，请重新选择素材');
  request.images = normalized.slice(0, count);
  if (request.lastFrame) request.lastFrame = normalized[count + Number(Boolean(request.firstFrame))];
  if (request.firstFrame) request.firstFrame = normalized[count];
}
function patch(id: number, values: Record<string, any>, status?: string) {
  const row = db.select().from(contents).where(eq(contents.id, id)).get();
  if (!row) return;
  if (row.type === 'video' && ['completed', 'failed'].includes(row.status || '') && status !== row.status) return;
  db.update(contents).set({ metadata: JSON.stringify({ ...JSON.parse(row.metadata || '{}'), ...values }), ...(status ? { status } : {}) }).where(eq(contents.id, id)).run();
}
function metadata(id: number) {
  const row = db.select().from(contents).where(eq(contents.id, id)).get();
  return row ? JSON.parse(row.metadata || '{}') : {};
}
/** Idempotent finalization, including accepted tasks resumed after a process restart. */
function finalizeReservation(id: string | undefined, actual: number, contentId: number): number {
  if (!id) return actual;
  return sqlite.transaction(() => {
    const row = sqlite.prepare('SELECT * FROM billing_reservations WHERE id=?').get(id) as any;
    if (!row) return 0;
    if (!['reserved', 'review'].includes(row.state)) return Number(row.actual) || 0;
    if (!Number.isFinite(actual) || actual < 0) throw new Error('结算金额无效');
    if (actual > row.amount) {
      if (!metadata(contentId).snumomReferenceBilling) throw new Error('结算金额无效');
      const context = JSON.parse(row.context);
      const extra = Math.round((actual-row.amount)*1e6)/1e6;
      withFundContext(sqlite, {contentId,kind:'charge'}, () => {
        if (!context.tokenId || context.unlimitedToken) {
          const supplement = BalanceService.deductWithSource(context.userId,extra,'snumom_actual_supplement',{contentId});
          if (!supplement) throw new Error('实际费用高于预扣且余额不足，结算待核实');
          const receipt = JSON.parse(row.receipt);
          const originalSource = context.tokenId ? receipt.balanceDeduction : receipt;
          if (originalSource && (supplement.source !== originalSource.source || (supplement.orgId || null) !== (originalSource.orgId || null))) throw new Error('原扣款账户已变化，实际费用结算待核实');
        }
        if (context.tokenId) TokenService.deductBalance(context.tokenId,extra);
      });
    }
    const refund = Math.max(0, Math.round((row.amount - actual) * 1e6) / 1e6);
    const receipt = JSON.parse(row.receipt), context = JSON.parse(row.context);
    if (refund > 0) {
      withFundContext(sqlite, { contentId, kind: 'refund' }, () => {
      if (context.tokenId) {
        if (context.unlimitedToken && context.userId) {
          BalanceService.refundToSource(context.userId, refund, receipt.balanceDeduction?.source || 'user', receipt.balanceDeduction?.orgId, 'specification_refund');
        }
        TokenService.refundBalance(context.tokenId, refund);
      } else {
        BalanceService.refundToSource(context.userId, refund, receipt.source, receipt.orgId, 'specification_refund');
      }
      });
    }
    sqlite.prepare("UPDATE billing_reservations SET actual=?,state=?,settled_at=datetime('now') WHERE id=?").run(actual, actual ? 'settled' : 'refunded', id);
    return actual;
  })();
}
function holdForReview(id: number, message: string, reviewKind: 'submission' | 'query' | 'settlement' | 'local' = 'submission') {
  const record = db.select().from(contents).where(eq(contents.id, id)).get();
  if (record?.type === 'video' && ['completed', 'failed'].includes(record.status || '')) return;
  const meta = metadata(id);
  if (meta.billingReservationId && reviewKind !== 'query') sqlite.prepare("UPDATE billing_reservations SET state='review' WHERE id=? AND state='reserved'").run(meta.billingReservationId);
  patch(id, { requiresReview: true, reviewKind, progressText: message, error: message,
    ...(reviewKind !== 'query' ? { billingStatus: 'review' } : {}) }, (record?.type === 'video' && reviewKind !== 'submission') || (meta.snumomImageRequest && !meta.upstreamTaskId) || !!meta.muyeImageRequest ? 'review' : undefined);
  if (meta.batchItemId) recordBatchFailure(id, message, false);
}
function hasRecoverableVideoSubmissionReceipt(meta: Record<string, any>): boolean {
  if (meta.hussIdempotencyKey && !meta.hussReceiptExhausted) return true;
  if (meta.yinheReference && !meta.yinheReceiptExhausted) return true;
  if (
    meta.zhiyingOrder
    && meta.zhiyingKey
    && originalZhiyingTransport(meta.zhiyingTransport).createPath === '/v1/generations'
    && !meta.zhiyingReplayStopped
  ) {
    return true;
  }
  return false;
}

function isAsyncPollableImageChannel(channelType?: string | null, hasFunAiRoute = false): boolean {
  return Boolean(
    hasFunAiRoute
    || ['muye', 'snumom', 'image2pro', 'minikey', 'pidoi', 'hmstudio', 'funai', 'mingfei', 'siyuetian'].includes(
      String(channelType || '').toLowerCase(),
    ),
  );
}

function handleUnexpectedGenerationError(id: number, message: string) {
  const record = db.select().from(contents).where(eq(contents.id, id)).get();
  if (!record || ['completed', 'failed'].includes(record.status || '')) return;
  const meta = metadata(id);
  const autoRefundMissingId = shouldAutoRefundUnconfirmedSubmission();
  if (record.type !== 'video') {
    const channelType = meta.actualChannel || ChannelService.getChannelRaw(Number(meta.channelId))?.type;
    const asyncPollable = isAsyncPollableImageChannel(channelType, Boolean(meta.funAiImage));
    const hasAcceptedImage = Boolean(
      meta.mjAsyncImage
      || meta.hussImage && meta.upstreamTaskId
      || meta.nativeImageBatch?.sourceUrls?.length
      || meta.upstreamImageUrls?.length
      || meta.imageJobs?.some((j: any) => Boolean(j?.sourceUrl) || (asyncPollable && Boolean(j?.taskId)))
      || (!autoRefundMissingId && (meta.upstreamTaskId || meta.imageJobs?.length)),
    );
    if (hasAcceptedImage || !autoRefundMissingId) holdForReview(id, message, hasAcceptedImage ? 'query' : 'submission');
    else failTask(id, message);
    return;
  }
  if (meta.reviewKind === 'settlement' || meta.upstreamStatus === 'completed' || record.resultUrl) holdForReview(id, message, 'settlement');
  else if (meta.videoId || meta.upstreamTaskId || findVideoSubmissionReceipt(id)) holdForReview(id, message, 'query');
  else if (hasRecoverableVideoSubmissionReceipt(meta) || (!autoRefundMissingId && (meta.submissionStartedAt || meta.videoRequestStartedAt || ['unknown', 'accepted'].includes(meta.videoSubmissionState)))) holdForReview(id, message, 'submission');
  else failTask(id, message);
}
function complete(id: number, urls: string[]) {
  sqlite.transaction(() => {
    const record = db.select().from(contents).where(eq(contents.id, id)).get();
    if (!record || record.type === 'video' && ['completed', 'failed'].includes(record.status || '')) return;
    completeContent(id, urls);
  })();
}
function completeContent(id: number, urls: string[]) {
  const meta = metadata(id), record = db.select().from(contents).where(eq(contents.id, id)).get()!;
  let actual = meta.batchItemId ? record.cost : meta.nativeImageOutputs ? meta.reservedCost || 0
    : Math.round((meta.reservedCost || 0) * urls.length / (meta.count || 1) * 1e6) / 1e6;
  if (record.type === 'video' && meta.snumomReferenceBilling) {
    actual = meta.upstreamBillingUsage ? PricingService.quoteSnapshot(meta.pricingSnapshot, {
      resolution:meta.upstreamBillingUsage.resolution || meta.resolution,seconds:meta.upstreamBillingUsage.billableSeconds,count:1,
    }).cost : meta.reservedCost ?? meta.batchReservedAmount;
    if (meta.batchItemId && Math.abs(actual-Number(meta.batchReservedAmount))>0.000001) throw new Error('批量原任务实际用量与预扣不同，保留结果和原预扣，结算待核实');
  }
  actual = finalizeReservation(meta.billingReservationId, actual, id);
  patch(id, { imageUrls: record.type === 'image' ? urls : undefined, ...(meta.nativeImageOutputs ? { count: urls.length } : {}), progress: 100, progresses: urls.map(() => 100),
    completedAt: new Date().toISOString(), billingStatus: 'settled', requiresReview: false, reviewKind: null, upstreamQueryError: null,
    resultSaveError: null, upstreamDeliveryPending: false,
    ...(meta.muyeImageRequest || meta.snumomImageRequest || meta.funAiImage ? {error:null, submissionStartedAt:null} : {}),
    ...(meta.videoDeliveryUnavailable ? { videoDeliveryUnavailable: false, v6kDeliveryDiagnostics: undefined } : {}), progressText: '生成完成' }, 'completed');
  db.update(contents).set({ resultUrl: urls[0], cost: actual }).where(eq(contents.id, id)).run();
  if (record.userId) { try { logUsage(record.userId, record.type === 'video' ? 'video' : 'generate_image', undefined, Date.now() - meta.startedAt); } catch (error: any) { console.warn('[specification] usage log failed', id, error.message); } }
}
function failTask(id: number, message: string) {
  try {
  sqlite.transaction(() => {
    const record = db.select().from(contents).where(eq(contents.id, id)).get();
    if (!record || record.type === 'video' && ['completed', 'failed'].includes(record.status || '')) return;
    failContent(id, message);
  })();
  } catch (error: any) {
    const record = db.select().from(contents).where(eq(contents.id, id)).get();
    if (record?.type === 'video') {
      patch(id, { upstreamStatus: 'failed', refundPending: true });
      holdForReview(id, error.message || '退款处理待核实', 'settlement');
    }
    throw error;
  }
}
export { failTask as finalizeFailedSpecificationTask };

function failContent(id: number, message: string) {
  const meta = metadata(id);
  if (meta.batchItemId && recordBatchFailure(id, message, true)) return;
  finalizeReservation(meta.billingReservationId, 0, id);
  patch(id, { error: message, failureReason: message, billingStatus: 'refunded', requiresReview: false, reviewKind: null, upstreamQueryError: null, refundAmount: meta.reservedCost || 0,
    progressText: message, failedAt: new Date().toISOString() }, 'failed');
  db.update(contents).set({ cost: 0 }).where(eq(contents.id, id)).run();
}
async function pollVideo(id: number, channel: any, taskId: string, onEvent: (data: any) => void) {
  const zhiying = channel.type === 'zhiying';
  const transport = zhiying ? originalZhiyingTransport(metadata(id).zhiyingTransport) : undefined;
  const zhiyingInterval = transport?.pollMs ?? 8_000;
  const wanfeng = channel.type === 'wanfeng';
  if (zhiying || metadata(id).zhiyingOrder) assertZhiyingOriginalChannel(channel, metadata(id));
  if (isZonghengChannel(channel) && isRetiredZonghengTask(metadata(id))) { holdForReview(id, RETIRED_ZONGHENG_MESSAGE, 'query'); return; }
  if (isZonghengChannel(channel)) channel = zonghengTaskChannel(channel, metadata(id));
  if (isZonghengChannel(channel)) patch(id, { v6kQueryResumeAt: null });
  const end = Date.now() + 2 * 60 * 60_000;
  let queryFailures = 0;
  if (isHussChannel(channel)) patch(id, { hussQueryResumeAt: null });
  if (isApipathChannel(channel) && !metadata(id).apipathWaitStartedAt) patch(id,{apipathWaitStartedAt:Date.now()});
  while (Date.now() < end) {
    const expectedFunAi = metadata(id).funAiCredential;
    if (expectedFunAi) {
      const current = ChannelService.getChannelRaw(channel.id, channel.apiKeyId);
      if (current?.type !== 'funai' || channel.type !== 'funai' || funAiCredential(current) !== expectedFunAi || funAiCredential(channel) !== expectedFunAi) {
        holdForReview(id, 'FunAI 原渠道地址或密钥已变化，恢复原配置后继续查询原任务', 'query');
        return;
      }
    }
    if(isApipathChannel(channel) && metadata(id).apipathBaseUrl && metadata(id).apipathBaseUrl!==apipathBase(channel.baseUrl)){
      holdForReview(id,'Vx-魅影原任务渠道地址已变化，恢复原地址后再查询原任务','query');return;
    }
    if (isApipathChannel(channel) && !metadata(id).apipathCompletedReceipt
      && Date.now()-Number(metadata(id).apipathWaitStartedAt)>=12*60*60_000) break;
    const originalMuye = metadata(id).muyeRequest;
    if (originalMuye || channel.type === 'muye') {
      const current = ChannelService.getChannelRaw(channel.id);
      if (current?.type !== 'muye' || channel.type !== 'muye' || originalMuye?.credential !== muyeCredential(current) ||
          originalMuye.credential !== muyeCredential(channel)) {
        holdForReview(id,'牧野原渠道或密钥已变化，请恢复原配置后查询原任务','query');
        return;
      }
    }
    const originalYinhe = metadata(id).yinheCredential;
    if ((originalYinhe || channel.type === 'yinhe') && (!matchesYinheCredential(channel,originalYinhe) ||
        !matchesYinheCredential(ChannelService.getChannelRaw(channel.id,channel.apiKeyId),originalYinhe))) {
      holdForReview(id, '银河原渠道或 Key 已变化，请恢复原配置后继续查询', 'query');
      return;
    }
    const expectedWanfeng = metadata(id).wanfengCredential;
    if (wanfeng || expectedWanfeng) {
      const current = ChannelService.getChannelRaw(channel.id, channel.apiKeyId);
      if (!current || !matchesWanfengCredential(current, expectedWanfeng) || !matchesWanfengCredential(channel, expectedWanfeng)) {
        holdForReview(id, '晚风原渠道或 Key 已变化，恢复原配置后可继续查询', 'query');
        return;
      }
    }
    if(channel.type==='image2pro' && metadata(id).image2proRequest?.credential!==image2proCredential(channel)){holdForReview(id,'Image2Pro 原渠道凭据已变化，请恢复原凭据后查原任务','query');return;}
    if (metadata(id).minikeyCredential && (!isMinikeyChannel(channel) || metadata(id).minikeyCredential!==minikeyCredential(ChannelService.getChannelRaw(channel.id) || {baseUrl:'',apiKey:''}))) {
      holdForReview(id,'miniKey 原渠道凭据已变化，恢复原凭据后继续查原任务','query');return;
    }
    let task: any;
    let saveRetryMs = 0;
    let localCompletion = false;
    try {
      const hussInitial = isHussChannel(channel) ? metadata(id).hussInitialTask : null;
      const hussMeta = metadata(id);
      const hussReceipt = isHussChannel(channel) ? hussMeta.hussCompletedReceipt ||
        (hussMeta.upstreamStatus === 'completed' && hussMeta.upstreamResultUrl && (hussMeta.videoId || hussMeta.upstreamTaskId) === taskId
          ? { taskId, resultUrl: hussMeta.upstreamResultUrl } : null) : null;
      const configuredSiYueTian = hussMeta.siYueTianVideoCredential;
      if (configuredSiYueTian && configuredSiYueTian !== siYueTianVideoCredential(ChannelService.getChannelRaw(channel.id)
        || { baseUrl: '', apiKey: '' })) {
        holdForReview(id, '四月天原渠道地址或密钥已变化，请恢复原配置后查询原任务', 'query');
        return;
      }
      const siYueTianReceipt = (configuredSiYueTian || isSiYueTianManagedVideoModel(hussMeta.actualModel)) ? hussMeta.siYueTianMinimaxCompletedReceipt : null;
      const completedReceipt = hussReceipt || hussMeta.yinheCompletedReceipt || metadata(id).megabyCompletedReceipt || siYueTianReceipt;
      const apipathMeta = metadata(id);
      const miniInitial=channel.type==='image2pro'?hussMeta.image2proInitialTask:isMinikeyChannel(channel)?hussMeta.minikeyInitialTask:null;
      const miniCompleted=isMinikeyChannel(channel)?hussMeta.minikeyCompletedReceipt:null;
      const wanfengReceipt = wanfeng && hussMeta.wanfengReceipt;
      if (expectedFunAi && hussMeta.upstreamResultUrl && hussMeta.videoId === taskId) {
        task = { status: 'completed', progress: 100, resultUrl: hussMeta.upstreamResultUrl };
        localCompletion = true;
      } else if (expectedFunAi && hussMeta.funAiInitialTask?.taskId === taskId) {
        task = hussMeta.funAiInitialTask;
        localCompletion = true;
      } else if (channel.type === 'muye' && (hussMeta.muyeCompletedTask || hussMeta.muyeInitialTask)?.taskId === taskId) {
        task = hussMeta.muyeCompletedTask || hussMeta.muyeInitialTask;
        localCompletion = true;
      } else if (channel.type === 'yinhe' && hussMeta.yinheInitialTask?.taskId === taskId) {
        task = hussMeta.yinheInitialTask;
        localCompletion = true;
        if (task.status === 'needs_review') patch(id, { yinheInitialTask:null });
      } else if (isApipathChannel(channel) && apipathMeta.apipathCompletedReceipt?.taskId === taskId) {
        task = { status: 'completed', progress: 100, resultUrl: apipathMeta.apipathCompletedReceipt.resultUrl }; localCompletion = true;
      } else if (isApipathChannel(channel) && ['completed', 'failed'].includes(apipathMeta.apipathInitialTask?.status)) {
        task = normalizeApipathVideo(apipathMeta.apipathInitialTask, channel, taskId); patch(id, { apipathInitialTask: null });
      } else if (wanfengReceipt?.id === taskId && (hussMeta.wanfengCompletedTask || wanfengReceipt.initial)) {
        task = hussMeta.wanfengCompletedTask || wanfengReceipt.initial;
        localCompletion = true;
      } else if(miniInitial?.taskId===taskId) {task=miniInitial;localCompletion=true;}
      else if(miniCompleted?.taskId===taskId) {task={status:'completed',progress:100,resultUrl:miniCompleted.resultUrl};localCompletion=true;}
      else if (zhiying && hussMeta.zhiyingInitialTask) {
        task = hussMeta.zhiyingInitialTask;
        if (task.taskId !== taskId) throw new Error('智赢原创建回执编号与已保存任务不符');
        // A completed job may publish its signed result later. Requery the original ID.
        if (!['failed','cancelled','canceled'].includes(task.status) && !(task.status === 'completed' && task.resultUrl)) {
          patch(id, { zhiyingInitialTask: null, ...(task.status === 'completed' ? { upstreamGenerated:true, upstreamDeliveryPending:true } : {}) });
        }
      } else if (zhiying && hussMeta.zhiyingCompletedReceipt?.taskId === taskId && hussMeta.zhiyingCompletedReceipt.resultUrl) {
        localCompletion = true;
        task = { status: 'completed', progress: 100, upstreamStatus: hussMeta.upstreamStatus || 'succeeded', resultUrl: hussMeta.zhiyingCompletedReceipt.resultUrl };
      } else if (hussInitial && ['completed','failed','cancelled','canceled'].includes(hussInitial.status)) {
        localCompletion = true;
        task = normalizeHussTask(hussInitial, channel.baseUrl, taskId);
        patch(id, { hussInitialTask: null });
      } else if ((channel.type === 'yinhe' || isMegabyChannel(channel) || hussReceipt || siYueTianReceipt) && completedReceipt?.taskId === taskId && completedReceipt.resultUrl) {
        localCompletion = Boolean(hussReceipt || siYueTianReceipt || hussMeta.yinheCompletedReceipt);
        task = { status: 'completed', progress: 100, resultUrl: completedReceipt.resultUrl };
      } else {
        const megabyInitial = metadata(id).megabyInitialTask;
        if (isMegabyChannel(channel) && megabyInitial) { task = normalizeMegabyTask(megabyInitial, channel.baseUrl, taskId, channel.apiKey); patch(id, { megabyInitialTask: undefined }); }
        else {
          const initial = metadata(id).zonghengInitialTask;
          if (isZonghengChannel(channel) && initial) { task = normalizeZonghengTask(initial, channel.baseUrl, 'v6k', taskId); patch(id, { zonghengInitialTask: undefined }); }
          else {
            const meta = metadata(id);
            if ((configuredSiYueTian || isSiYueTianManagedVideoModel(meta.actualModel)) && meta.siYueTianMinimaxInitialTask) {
              task = normalizeSiYueTianMinimaxTask(meta.siYueTianMinimaxInitialTask, channel, taskId);
              patch(id, { siYueTianMinimaxInitialTask: null });
            } else if (configuredSiYueTian) {
              task = await pollSiYueTianMinimax(channel, taskId);
            } else if ((meta.snumomConfiguredBilling || meta.snumomReferenceBilling || meta.actualModel === SNUMOM_MUSE_MODEL) && isSnumomWanChannel(channel)) {
              if (meta.snumomInitialTask) {
                patch(id,{snumomInitialTask:null});
                task=normalizeSnumomWanTask(meta.snumomInitialTask,meta.referenceVideoSeconds || 0,meta.actualModel,taskId);
                if (['completed','success'].includes(task.status) && !task.resultUrl) task.resultUrl=snumomContentUrl(channel.baseUrl,taskId);
              }
              else task = await pollSpecificationVideo(channel,taskId,meta.actualModel,meta.referenceVideoSeconds || 0);
            }
            else task = zhiying || isSiYueTianManagedVideoModel(meta.actualModel)
              ? await pollSpecificationVideo(channel, taskId, zhiying ? meta.upstreamModel : meta.actualModel, 0, transport) : await pollSpecificationVideo(channel, taskId);
          }
        }
      }
    }
    catch (error: any) {
      const status = Number(error?.status) || null;
      const message = transportDiagnostic(channel.type || 'OpenAI-compatible', '任务查询 task_id=' + taskId + '；正在重试，请勿重复提交', error, channel.apiKey);
      patch(id, { progressText: message, upstreamQueryError: message, lastQueryAt: new Date().toISOString(), lastQueryStatus: status, queryFailures: ++queryFailures });
      onEvent({ type: 'status', message, contentId: id });
      await wait(channel.type==='image2pro' ? Math.max(10000,error?.retryAfterMs||0) : zhiying ? Math.max(zhiyingInterval, Number(error?.retryAfterMs) || 0) : isZonghengChannel(channel) ? v6kQueryRetryDelay(queryFailures, error?.retryAfter) : isHussChannel(channel) ? Math.max(12_000, Number(error?.retryAfterMs) || 0) : 12_000); continue;
    }
    queryFailures = 0;
    if (channel.type === 'yinhe' && task.status === 'needs_review') {
      patch(id, { upstreamStatus:task.status });
      holdForReview(id, task.error, 'query');
      onEvent({ type:'status', message:task.error, contentId:id });
      return;
    }
    if (zhiying) {
      const points = Object.fromEntries(['costPoints','chargedPoints','refundedPoints','refunded'].filter(key => task[key] !== undefined).map(key => [key, task[key]]));
      if (Object.keys(points).length) patch(id, { zhiyingUpstreamBilling: { ...metadata(id).zhiyingUpstreamBilling, ...points } });
    }
    if (zhiying && task.status === 'completed') patch(id, { upstreamGenerated: true, upstreamDeliveryPending: true });
    if (zhiying && metadata(id).upstreamGenerated && task.status !== 'completed') {
      patch(id, { upstreamQueryError: '智赢已确认生成，后续查询状态为 ' + task.upstreamStatus + '；继续核对原任务交付',
        progressText: '原视频已生成，正在核对成品地址' });
      await wait(zhiyingInterval); continue;
    }
    patch(id, { upstreamQueryError: null });
    const progressKnown = task.progressKnown ?? (typeof task.progress === 'number' && Number.isFinite(task.progress));
    const message = zhiying && task.status === 'completed' && !task.resultUrl ? '上游已生成，正在等待原任务的成品地址'
      : zhiying && task.upstreamStatus === 'review' ? '上游正在核对原任务，继续查询'
      : zhiying && task.error ? task.error
      : (isZonghengChannel(channel) || isHussChannel(channel)) && task.progressText ? task.progressText : isHussChannel(channel) && task.storagePending ? 'HUSS 已生成，正在保存成品；继续查询原任务' : task.status === 'queued' ? '渠道已受理，正在排队'
      : ['completed', 'success', 'succeeded', 'done'].includes(task.status) ? '视频已生成，正在保存到本站存储'
      : progressKnown ? '视频生成中' : '视频生成中，渠道暂未提供百分比';
    patch(id, { progress: task.progress, progressKnown, upstreamStatus: isZonghengChannel(channel) || zhiying ? task.upstreamStatus || task.status : task.status, progressText: message,
      ...(!localCompletion ? { lastQueryAt: new Date().toISOString(), lastQueryStatus: 200, queryFailures: 0 } : {}) });
    onEvent({ type: 'progress', progress: task.progress, progressKnown, message, contentId: id });
    if (['failed', 'error', 'cancelled', 'canceled', 'failure'].includes(task.status)) {
      const meta = metadata(id);
      if (zhiying) patch(id, { zhiyingFailure: { taskId, message: task.error || '智赢未提供任务失败详情' } });
      if (!/content|policy|审核|敏感|违规/i.test(task.error || '')) noteRouteResult(meta.routingHealthKey, false, task.error || '上游生成失败', false, true);
      failTask(id, task.error || '上游生成失败'); onEvent({ type: 'error', message: task.error || '上游生成失败' }); return;
    }
    if (['completed', 'success', 'succeeded', 'done'].includes(task.status) && task.resultUrl) {
      let localized = '';
      try {
        patch(id, { upstreamResultUrl: task.resultUrl,
          ...(channel.type === 'muye' ? { muyeCompletedTask:task, upstreamGenerated:true, upstreamDeliveryPending:true } : {}),
          ...(wanfeng ? { wanfengCompletedTask: task } : {}),
          ...(isMinikeyChannel(channel)?{minikeyCompletedReceipt:{taskId,resultUrl:task.resultUrl},minikeyInitialTask:null}:{}),
          ...(zhiying ? { zhiyingCompletedReceipt: { taskId, resultUrl: task.resultUrl }, zhiyingInitialTask: null, upstreamGenerated: true, upstreamDeliveryPending: true } : {}),
          ...(metadata(id).snumomReferenceBilling && task.billingUsage ? { upstreamBillingUsage:task.billingUsage } : {}),
          ...(metadata(id).siYueTianVideoCredential || isSiYueTianManagedVideoModel(metadata(id).actualModel) ? { siYueTianMinimaxCompletedReceipt: { taskId, resultUrl: task.resultUrl } } : {}),
          ...(isHussChannel(channel) ? { hussCompletedReceipt: { taskId, resultUrl: task.resultUrl }, upstreamGenerated: true, upstreamDeliveryPending: true } : {}),
          ...(isApipathChannel(channel) ? { apipathCompletedReceipt: { taskId, resultUrl: task.resultUrl } } : {}),
          ...(channel.type === 'yinhe' ? { yinheCompletedReceipt: { taskId, resultUrl:task.resultUrl }, upstreamGenerated:true, upstreamDeliveryPending:true } : {}),
          ...(isMegabyChannel(channel) ? { megabyCompletedReceipt: { taskId, resultUrl: task.resultUrl } } : {}) });
        const { downloadAndLocalizeVideo } = await import('./videoLocalizationService.js');
        localized = await downloadAndLocalizeVideo(task.resultUrl, taskId, zhiying ? metadata(id).upstreamModel : metadata(id).actualModel, channel.id, channel.apiKeyId, progress => {
          const mb = (n: number) => (n / 1048576).toFixed(2);
          const message = progress.phase === 'validating' ? '视频已下载，正在校验或转换播放格式'
            : progress.phase === 'retrying' ? `下载中断，已保留 ${mb(progress.bytes)} MB；等待恢复原任务`
            : `视频下载中：${mb(progress.bytes)}${progress.total ? ' / ' + mb(progress.total) : ''} MB${progress.resumable ? '（支持安全续传）' : ''}`;
          patch(id, { downloadProgress: { ...progress, updatedAt: new Date().toISOString() }, progressText: message });
        }, ...(channel.type === 'yinhe' ? [undefined,undefined,undefined,undefined,originalYinhe] : zhiying
          ? (transport?.contentPath || transport?.createPath !== '/v1/generations'
            ? [metadata(id).zhiyingCredential, undefined, undefined, undefined, undefined, transport] : [metadata(id).zhiyingCredential]) : isMinikeyChannel(channel) ? [undefined,metadata(id).minikeyCredential]
          : metadata(id).siYueTianVideoCredential ? [undefined, undefined, metadata(id).siYueTianVideoCredential]
            : wanfeng ? [undefined, undefined, undefined, metadata(id).wanfengCredential] : []));
      } catch (error: any) {
        if (recordV6kDeliveryUnavailable(id, error)) {
          onEvent({ type: 'status', message: publicGenerationError(error.message, ['V6K']), contentId: id }); return;
        }
        console.warn('[specification] result save failed', id, error.message);
        const detail = transportDiagnostic(channel.type, '上游已完成，结果保存失败；正在重试保存', error, channel.apiKey);
        patch(id, { progressText: detail, resultSaveError: detail });
        if (isApipathChannel(channel)) onEvent({ type: 'status', message: detail, contentId: id });
        if (isHussChannel(channel)) {
          saveRetryMs = Math.max(60_000, Number(error?.retryAfterMs) || 0);
          onEvent({ type: 'status', message: detail, contentId: id });
          if (error?.status === 410) {
            patch(id, { hussDeliveryExpired: true });
            holdForReview(id, detail + '；成品保存期限已结束，请联系上游核对原任务', 'local');
            return;
          }
        }
      }
      if (localized) {
        try { complete(id, [localized]); patch(id, { resultSaveError: null, ...(channel.type === 'muye' || channel.type === 'yinhe' || isApipathChannel(channel) || wanfeng || isMegabyChannel(channel) || isHussChannel(channel) ? { upstreamDeliveryPending: false } : {}) }); }
        catch (error: any) {
          db.update(contents).set({ resultUrl: localized }).where(eq(contents.id, id)).run();
          holdForReview(id, error.message || '生成结果已保留，费用结算待核实', 'settlement');
          onEvent({ type: 'status', message: '生成结果已保留，费用结算待核实，请勿重复提交' }); return;
        }
        noteRouteResult(metadata(id).routingHealthKey, true);
        onEvent({ type: 'complete', videoUrl: localized, contentId: id }); return;
      }
    }
    await wait(saveRetryMs || (zhiying ? zhiyingInterval : isApipathChannel(channel) ? 5_000 : channel.type==='image2pro' ? Math.max(10000,task.pollAfterMs||0,metadata(id).image2proPollInterval||0) : isZonghengChannel(channel) ? 20_000 : isFunAiChannel(channel) ? 5_000 : isHussChannel(channel) ? 15_000 : 8_000));
  }
  if (isApipathChannel(channel) && (metadata(id).apipathCompletedReceipt || Date.now()-Number(metadata(id).apipathWaitStartedAt)<12*60*60_000)) {
    patch(id,{apipathResumeAt:Date.now()+5_000});return;
  }
  if (zhiying) {
    patch(id, { zhiyingResumeAt: Date.now() + 8_000, progressText: '正在后台继续查询或保存智赢原任务' });
    return;
  }
  if (isHussChannel(channel)) {
    patch(id, { hussQueryResumeAt: Date.now() + 60_000 });
    return; // Resume the original ID/download in the next worker cycle, not a permanent review.
  }
  if (metadata(id).siYueTianVideoCredential || isSiYueTianManagedVideoModel(metadata(id).actualModel)) {
    patch(id, { siYueTianMinimaxResumeAt: Date.now() + 60_000, progressText: '原任务尚未结束，将在后台继续查询，请勿重复提交' });
    return;
  }
  if (isZonghengChannel(channel)) {
    const message = '原任务尚未结束，将在后台继续查询，请勿重复提交';
    patch(id, { progressText: message, v6kQueryResumeAt: Date.now() + v6kQueryRetryDelay(Math.max(1, queryFailures)) });
    onEvent({ type: 'status', message }); return;
  }
  if (metadata(id).funAiCredential) {
    patch(id, { funAiResumeAt: Date.now() + 30_000, progressText: '正在后台继续查询或保存原视频' });
    return;
  }
  if (channel.type === 'muye') {
    patch(id, { muyeResumeAt:Date.now() + 60_000 });
    return;
  }
  if (channel.type === 'yinhe') {
    patch(id, { yinheResumeAt:Date.now() + 60_000 });
    return;
  }
  if (wanfeng) {
    patch(id, { wanfengResumeAt: Date.now() + 60_000 });
    return;
  }
  if (shouldAutoRefundUnconfirmedSubmission()) {
    const startedMs = Number(metadata(id).startedAt) || 0;
    if (!startedMs || Date.now() - startedMs < 3 * 60 * 60_000) {
      patch(id, { videoQueryResumeAt: Date.now() + 30_000, progressText: '原任务仍在排队或生成中，将在后台继续查询，请勿重复提交' });
      return;
    }
  }
  const reviewMessage = (metadata(id).upstreamQueryError || '') + '；原任务查询达到时限，费用保留，请核查原任务，请勿重复提交';
  holdForReview(id, reviewMessage, 'query');
  onEvent({ type: 'status', message: reviewMessage });
}
async function runVideo(id: number, candidates: RouteCandidate[], request: SpecificationRequest, onEvent: (data: any) => void) {
  for (const target of candidates) {
    const siYueTian = target.route.siYueTianVideo || (!target.route.id.startsWith(CHANNEL_MODEL_ROUTE_PREFIX)
      && isSiYueTianManagedVideoModel(target.route.executionModel));
    const localBlock = (localReason: SiYueTianSubmissionTrace['localReason']) => {
      if (siYueTian) saveSiYueTianTrace(sqlite, id, { stage:'local_block', at:new Date().toISOString(), localReason });
    };
    // Re-read manual switches immediately before submission, including queued jobs.
    const unavailable = () => routeUnavailableReason(metadata(id).requestedModel, target, request.input);
    const skippedReason = unavailable();
    if (skippedReason) {
      localBlock('route');
      patch(id, { routingAttempts: [...(metadata(id).routingAttempts || []), { routeId: target.route.id, reason: skippedReason, stage: 'pre_submit', at: new Date().toISOString() }] });
      continue;
    }
    if (!claimRouteProbe(target.healthKey)) { localBlock('capacity'); continue; }
    const attempt = async () => {
      const current = db.select().from(contents).where(eq(contents.id, id)).get();
      if (!current || ['completed', 'failed'].includes(current.status || '')) return;
      const changed = unavailable();
      if (changed) { localBlock('route'); throw new SpecificationUpstreamError(changed, true); }
      patch(id, { routingRouteId: target.route.id, routingHealthKey: target.healthKey, channelId: target.channel.id,
        channelApiKeyId: target.channel.apiKeyId, upstreamModel: target.route.upstreamModel, actualModel: target.route.executionModel,
        actualChannel: target.channel.type, progressText: '正在提交生成任务' }, 'processing');
      onEvent({ type: 'status', message: '正在提交生成任务', contentId: id });
      let taskId = '';
      let claimed = false;
      let dispatchPrepared = false;
      let pollingStarted = false;
      let beforeSend: SiYueTianSubmissionTrace['localReason'] = 'batch_guard';
      try {
        if (!['zhiying','yinhe'].includes(target.channel.type) && !markBatchSubmitting(id)) throw fail('任务已停止', 409);
        beforeSend = 'preparation';
        // A mixed specification can fall back to an adapter requiring bytes.
        // Materialize only that attempt, never mutate the stable V6K inputs.
        let selected=request;
        if (request.canvasOwner && !acceptsCanvasUrls(target.channel,'video')) {
          selected=await preparePrivateReferences(request,()=>request.canvasOwner) as SpecificationRequest;
          delete selected.canvasOwner;
          await prepareSpecificationReferenceImages(selected,[target],[request.publicBaseUrl]);
        }
        taskId = await submitSpecificationVideo(target, metadata(id).kkLogicalRequestId ? { ...selected, submissionKey: metadata(id).kkLogicalRequestId } : selected, submissionMetadata => {
          if (target.channel.type === 'zhiying') {
            if (submissionMetadata?.zhiyingInitialTask) {
              const task = submissionMetadata.zhiyingInitialTask as { taskId: string };
              taskId = task.taskId;
              sqlite.transaction(() => {
                acceptVideoSubmission(id, taskId, { provider: 'zhiying', channelId: target.channel.id, channelApiKeyId: target.channel.apiKeyId });
                patch(id, submissionMetadata);
              }).immediate();
              return;
            }
            const changedRoute = unavailable();
            if (changedRoute) throw new SpecificationUpstreamError(changedRoute, false, false, false, 0, true);
            if (metadata(id).cancelledBeforeSubmission) throw new SpecificationUpstreamError('任务已取消，尚未向智赢发送生成请求', false, false, false, 0, true);
            try {
              assertZhiyingOriginalChannel(ChannelService.getChannelRaw(target.channel.id), { ...submissionMetadata, channelId: target.channel.id });
            } catch (error: any) { throw new SpecificationUpstreamError(error.message, false, false, false, 0, true); }
            try {
              sqlite.transaction(() => {
                if (!markBatchSubmitting(id)) throw fail('批量任务已提交或停止', 409);
                claimVideoSubmission(id, target.channel.timeout || 120_000);
                claimed = true;
                patch(id, { ...submissionMetadata, submissionStartedAt: new Date().toISOString() });
              }).immediate();
            } catch (error: any) {
              if (claimed) { releaseVideoSubmission(id); claimed = false; }
              throw new SpecificationUpstreamError(error.message, false, true);
            }
            dispatchPrepared = true;
            return;
          }
          if (!claimed) {
            if (target.channel.type === 'yinhe') {
              const reason = unavailable();
              if (reason || !markBatchSubmitting(id)) throw new SpecificationUpstreamError(reason || '原任务已提交或停止',false,false,false,0,true);
            }
            beforeSend = 'submission_guard';
            try { claimVideoSubmission(id, target.channel.timeout || 120_000); claimed = true; }
            catch (error: any) { throw new SpecificationUpstreamError(error.message, false, true); }
          }
          if ((target.route.funai || ['muye','yinhe'].includes(target.channel.type)) && typeof submissionMetadata?.videoId === 'string') {
            taskId = submissionMetadata.videoId;
            sqlite.transaction(() => {
              acceptVideoSubmission(id, taskId, { provider:target.channel.type, channelId:target.channel.id, channelApiKeyId:target.channel.apiKeyId });
              patch(id, submissionMetadata);
            }).immediate();
            return;
          }
          if (target.channel.type === 'wanfeng' && submissionMetadata?.wanfengReceipt) {
            const receipt = submissionMetadata.wanfengReceipt as { id: string };
            taskId = receipt.id;
            sqlite.transaction(() => {
              acceptVideoSubmission(id, receipt.id, { provider: 'wanfeng', channelId: target.channel.id, channelApiKeyId: target.channel.apiKeyId });
              patch(id, submissionMetadata);
            }).immediate();
            return;
          }
          if ((isZonghengChannel(target.channel) || isApipathChannel(target.channel)) && typeof submissionMetadata?.videoId === 'string') {
            taskId = submissionMetadata.videoId;
            if (isApipathChannel(target.channel)) acceptVideoSubmission(id, taskId, { provider: 'apipath', channelId: target.channel.id, channelApiKeyId: target.channel.apiKeyId });
            else acceptZonghengVideoReceipt(id, taskId, { channelId: target.channel.id, channelApiKeyId: target.channel.apiKeyId });
          }
          patch(id, { ...submissionMetadata, submissionStartedAt: new Date().toISOString() });
          dispatchPrepared = true;
        }, trace => saveSiYueTianTrace(sqlite, id, trace));
        if (!target.route.funai && !['wanfeng','yinhe','muye'].includes(target.channel.type)) {
          acceptVideoSubmission(id, taskId, { provider: isSnumomWanChannel(target.channel) ? 'snumom' : target.channel.type || '',
            channelId: target.channel.id, channelApiKeyId: target.channel.apiKeyId });
        }
        patch(id, { videoId: taskId, upstreamTaskId: taskId, progressKnown: false, progressText: '渠道已受理，正在查询任务状态', requiresReview: false });
        onEvent({ type: 'progress', progress: 0, progressKnown: false, message: '渠道已受理，正在查询任务状态', contentId: id });
        pollingStarted = true;
        await pollVideo(id, target.channel, taskId, onEvent);
      } catch (e: any) {
        if (!dispatchPrepared && !taskId) localBlock(beforeSend);
        if (e instanceof SpecificationUpstreamError && e.zonghengSubmissionError) recordZonghengSubmissionError(id, e.zonghengSubmissionError);
        const notSent = videoRequestNotSent(e);
        const uncertain = !notSent && (Boolean(taskId) || e instanceof SpecificationUpstreamError && e.uncertain
          || dispatchPrepared && !(e instanceof SpecificationUpstreamError && (e.retrySafe || e.confirmedFailure)));
        if (claimed && isApipathChannel(target.channel) && !uncertain && e instanceof SpecificationUpstreamError && e.confirmedFailure) {
          // Preserve this POST's rejection if the worker stops before failTask settles it.
          sqlite.transaction(() => {
            endVideoSubmission(id, 'rejected');
            patch(id, { apipathRejection: { requestId: metadata(id).apipathLogicalRequestId, message: e.message, httpStatus: e.upstreamStatus } });
          }).immediate();
        } else if (claimed && siYueTian && !uncertain && e instanceof SpecificationUpstreamError
          && e.confirmedFailure && e.siYueTianRejection === 'route_not_found') {
          // Anchor this exact POST's rejection before refund; a restart must not
          // turn the gap between the response and settlement into permanent review.
          sqlite.transaction(() => {
            endVideoSubmission(id, 'rejected');
            patch(id, { siYueTianRejection: { kind: e.siYueTianRejection, attempt: metadata(id).videoSubmissionAttempt,
              message: e.message, httpStatus: e.upstreamStatus } });
          }).immediate();
        } else if (claimed && ['muye','yinhe'].includes(target.channel.type) && !uncertain && e instanceof SpecificationUpstreamError && e.confirmedFailure) {
          sqlite.transaction(() => {
            endVideoSubmission(id, 'rejected');
            patch(id, target.channel.type === 'muye' ? {muyeRejection:e.message} : {yinheRejection:e.message});
          }).immediate();
        } else if (claimed && target.channel.type === 'wanfeng' && !uncertain && e instanceof SpecificationUpstreamError && e.confirmedFailure) {
          sqlite.transaction(() => {
            endVideoSubmission(id, 'rejected');
            patch(id, { wanfengRejection: e.message });
          }).immediate();
        } else if (claimed && target.channel.type === 'zhiying' && !uncertain && e instanceof SpecificationUpstreamError && e.confirmedFailure) {
          // A crash between evidence and refund must never turn a rejected POST into a new generation.
          sqlite.transaction(() => {
            endVideoSubmission(id, 'rejected');
            patch(id, { zhiyingFailure: { message:e.message, httpStatus:e.upstreamStatus } });
          }).immediate();
        } else if (claimed) {
          if (uncertain && !taskId && target.channel.type === 'zhiying') {
            patch(id, { zhiyingResumeAt: Date.now() + 8_000,
              ...(metadata(id).zhiyingTransport?.createPath !== '/v1/generations' ||
                e instanceof SpecificationUpstreamError && e.upstreamStatus === 409 ? { zhiyingReplayStopped: true } : {}) });
          }
          const autoRefundMissingId = shouldAutoRefundUnconfirmedSubmission();
          const keepUnknown = uncertain && (Boolean(taskId) || hasRecoverableVideoSubmissionReceipt(metadata(id)) || !autoRefundMissingId);
          endVideoSubmission(id, keepUnknown ? 'unknown' : 'rejected');
        }
        if (uncertain) {
          if (!taskId && target.channel.type === 'zhiying' && !claimed) {
            patch(id, { zhiyingResumeAt: Date.now() + 8_000,
              ...(metadata(id).zhiyingTransport?.createPath !== '/v1/generations' ||
                e instanceof SpecificationUpstreamError && e.upstreamStatus === 409 ? { zhiyingReplayStopped: true } : {}) });
          }
          if (!taskId && shouldAutoRefundUnconfirmedSubmission() && !hasRecoverableVideoSubmissionReceipt(metadata(id))) {
            // Unaccepted submission with no receipt recovery protocol: fail directly and auto-refund without replaying.
            const reason = e.message || '提交上游失败（未取得任务 ID），已自动退款';
            noteRouteResult(target.healthKey, false, reason);
            failTask(id, reason);
            onEvent({ type: 'error', message: reason });
            return;
          }
          const message = e.message + '；' + (taskId ? '原任务处理异常，请勿重复提交' : '提交结果待核实，请勿重复提交');
          noteRouteResult(target.healthKey, false, e.message); holdForReview(id, message, taskId ? pollingStarted ? 'query' : 'local' : 'submission'); onEvent({ type: 'status', message }); return;
        }
        throw e;
      } finally {
        if (claimed) releaseVideoSubmission(id);
      }
    };
    try {
      if (target.channel.type === 'hmstudio') {
        await hmStudioQueue.enqueue({ id: 'spec-' + id, userKey: metadata(id).queueUserKey, poolKey: hmStudioPoolKey(target.channel), task: attempt,
          onUpdate: snapshot => { patch(id, { progressText: '等待生成资源', queuePosition: snapshot.position }, snapshot.status === 'queued' ? 'queued' : 'processing'); onEvent({ type: 'queue', ...snapshot }); } }).completion;
      } else await attempt();
      return;
    } catch (e: any) {
      if (e instanceof HmStudioQueueFullError) e = new SpecificationUpstreamError(e.message, true);
      if (e instanceof SpecificationUpstreamError) noteRouteResult(target.healthKey, false, e.message, e.blocked);
      if (e instanceof SpecificationUpstreamError && e.retrySafe) {
        const attempts = metadata(id).routingAttempts || [];
        patch(id, { routingAttempts: [...attempts, { routeId: target.route.id, reason: e.message, at: new Date().toISOString() }], submissionStartedAt: null, batchSubmissionStarted: null });
        onEvent({ type: 'status', message: '当前线路暂不可用，正在切换备用线路' }); continue;
      }
      failTask(id, e.message || '生成失败'); onEvent({ type: 'error', message: e.message || '生成失败' }); return;
    }
  }
  // Preserve the original per-route diagnostics for administrators. Public
  // response/event boundaries are responsible for projecting safe messages.
  const reasons = [...new Set<string>((metadata(id).routingAttempts || []).map((attempt: any) => attempt.reason).filter(Boolean))];
  const reason = reasons.length ? '所有候选线路均未完成提交：' + reasons.join('；') : '没有可用且满足参数的线路（未记录到提交尝试，请检查规格及渠道配置）';
  failTask(id, reason); onEvent({ type: 'error', message: reason });
}
async function runImages(id: number, candidates: RouteCandidate[], request: SpecificationRequest, req: Request, onEvent: (data: any) => void) {
  if (metadata(id).requestedModel === HUSS_MJ_MODEL) return runHussImages(id, candidates, request, req, onEvent);
  if (metadata(id).nativeImageOutputs === 4) return runMjImages(id, candidates, request, req, onEvent);
  const urls: string[] = [], taskIds: string[] = [], jobs: any[] = [];
  for (let index = 0; index < request.input.outputs; index++) {
    let done = false, uncertain = false;
    for (const target of candidates) {
      if (!routeStillEnabled(metadata(id).requestedModel, target, request.input) || !claimRouteProbe(target.healthKey)) continue;
      let accepted = false;
      try {
        patch(id, { routingRouteId: target.route.id, routingHealthKey: target.healthKey, channelId: target.channel.id, channelApiKeyId: target.channel.apiKeyId, upstreamModel: target.route.upstreamModel, actualModel: target.route.executionModel, actualChannel: target.channel.type });
        const invoke = () => {
          if (!routeStillEnabled(metadata(id).requestedModel, target, request.input)) throw new SpecificationUpstreamError('线路已手动禁用或修改', true);
          return generateSpecificationImage(target, request, (receipt) => patch(id, { submissionStartedAt: new Date().toISOString(), imageSubmissionIndex: index, ...(receipt?.muyeImageRequest || receipt?.snumomImageRequest ? receipt : receipt ? {image2proRequests:{...(metadata(id).image2proRequests || {}),[index]:receipt.image2proRequest}} : {}) }),
            taskId => {
              accepted = true;
              taskIds.push(taskId);
              jobs.push({ index, taskId, ...(target.route.funai ? { funAiCredential: funAiCredential(target.channel) } : {}),
                ...(target.channel.type === 'snumom' ? { snumomCredential: snumomImageCredential(target.channel) } : {}),
                ...(isMinikeyChannel(target.channel) ? { minikeyCredential: minikeyCredential(target.channel) } : {}),
                channelId: target.channel.id, apiKeyId: target.channel.apiKeyId, healthKey: target.healthKey, status: 'pending' });
              const tracked = target.route.funai || ['image2pro', 'snumom', 'muye'].includes(target.channel.type);
              patch(id, { upstreamTaskIds: taskIds, upstreamTaskId: taskId, imageJobs: jobs,
                ...(tracked ? { serverTracksImage: true } : {}) }, tracked ? 'processing' : undefined);
            },
            evidence => {
              const meta = metadata(id), responses = [...(meta.upstreamResponses || [])];
              responses[index] = evidence;
              patch(id, { upstreamResponses: responses,
                ...(evidence.id ? { upstreamTaskId: evidence.id, upstreamTaskIds: [...new Set([...(meta.upstreamTaskIds || []), evidence.id])] } : {}) });
            }, undefined, undefined, state => {
              const fallbacks = { ...(metadata(id).pidoiFallbacks || {}) };
              if (state.status === 'submitting' && fallbacks[index]) throw new SpecificationUpstreamError('备用已执行，请核对原任务', false, true);
              fallbacks[index] = { ...fallbacks[index], ...state, updatedAt: new Date().toISOString() };
              patch(id, { pidoiFallbacks: fallbacks, progressText: '正在使用异步备用生成' });
            }, error => patch(id, { upstreamQueryError: error, progressText: error ? '正在重新查询原图片任务' : '图片生成中' }));
        };
        const result = target.channel.type === 'hmstudio' ? await hmStudioQueue.enqueue({ id: 'spec-image-' + id + '-' + index + '-' + target.route.id,
          userKey: metadata(id).queueUserKey, poolKey: hmStudioPoolKey(target.channel), task: invoke,
          onUpdate: snapshot => { patch(id, { progressText: '等待图片生成资源', queuePosition: snapshot.position }, snapshot.status === 'queued' ? 'queued' : 'processing'); onEvent({ type: 'queue', ...snapshot }); } }).completion : await invoke();
        accepted = true;
        const job = jobs.find(j => j.index === index) || { index, channelId: target.channel.id, apiKeyId: target.channel.apiKeyId, healthKey: target.healthKey, status: 'saving' };
        if (!jobs.includes(job)) jobs.push(job); job.sourceUrl = result.imageUrl;
        patch(id, { imageJobs: jobs, upstreamImageUrls: [...(metadata(id).upstreamImageUrls || []), result.reportedImageUrl] });
        const { localizeGeneratedImage } = await import('../routes/imageGen.js');
        const source = target.channel.type==='snumom' ? await snumomImageData(target.channel,job.taskId,result.imageUrl,'spec_image_'+id+'_'+index) : result.imageUrl;
        const url = await localizeGeneratedImage(source, 'spec_image_' + id + '_' + index, req, target.channel, { relative: true });
        urls.push(url); job.status = 'completed'; job.localUrl = url; patch(id, { imageJobs: jobs, imageUrls: urls, upstreamTaskIds: taskIds, submissionStartedAt: null });
        noteRouteResult(target.healthKey, true);
        onEvent({ type: 'image_ready', imageUrl: url, index, total: request.input.outputs, contentId: id }); done = true; break;
      } catch (e: any) {
        if (e instanceof HmStudioQueueFullError) e = new SpecificationUpstreamError(e.message, true);
        const acceptedJob = jobs.find(j => j.index === index);
        // Only recover this slot's actual output or protocol-supported query handle.
        // A synchronous provider's request trace is not a pollable task.
        if (accepted && (acceptedJob?.sourceUrl || (acceptedJob?.taskId &&
            isAsyncPollableImageChannel(target.channel.type,Boolean(target.route.funai)))) &&
            !(e instanceof SpecificationUpstreamError && e.confirmedFailure)) {
          const detail = transportDiagnostic(target.channel.type,'图片已受理，继续查询或保存原任务',e,target.channel.apiKey);
          patch(id,{upstreamQueryError:detail,progressText:detail,serverTracksImage:true,
            ...(acceptedJob.sourceUrl ? {resultSaveError:detail} : {})},'processing');
          onEvent({type:'status',message:detail,contentId:id});
          return;
        }
        const recoverableAccepted = accepted && Boolean(
          acceptedJob?.sourceUrl
          || isAsyncPollableImageChannel(target.channel.type, Boolean(target.route.funai)),
        );
        if ((recoverableAccepted && !(e instanceof SpecificationUpstreamError && e.confirmedFailure))
          || (target.channel.type === 'image2pro' && isImage2proSeedream55(target.route.upstreamModel)
            && e instanceof SpecificationUpstreamError && e.uncertain)
          || (!shouldAutoRefundUnconfirmedSubmission() && (
            (accepted && !(e instanceof SpecificationUpstreamError && e.confirmedFailure))
            || (e instanceof SpecificationUpstreamError && e.uncertain)
          ))) {
          noteRouteResult(target.healthKey, false, e.message);
          holdForReview(id, '图片提交或结果待核实，请勿重复提交：' + e.message, recoverableAccepted ? 'query' : 'submission');
          uncertain = true;
          break;
        }
        if (e instanceof SpecificationUpstreamError) noteRouteResult(target.healthKey, false, e.message, e.blocked);
        const job = jobs.find(j => j.index === index); if (job) job.status = 'failed'; patch(id, { imageJobs: jobs, submissionStartedAt: null, failureReason: e.message || '图片生成失败' });
        if (!(e instanceof SpecificationUpstreamError && e.retrySafe)) { onEvent({ type: 'image_error', index, message: e.message }); break; }
        const attempts = metadata(id).routingAttempts || [];
        patch(id, { routingAttempts: [...attempts, { routeId: target.route.id, index, reason: e.message }], submissionStartedAt: null });
      }
    }
    if (uncertain) { onEvent({ type: 'error', message: (metadata(id).error || '') + '；部分图片任务待核实，已生成的图片保留，请勿重复提交' }); return; }
    if (!done) onEvent({ type: 'image_error', index, message: metadata(id).failureReason || '当前图片没有可用线路或生成失败' });
  }
  if (urls.length) { complete(id, urls); onEvent({ type: 'complete', imageUrls: urls, contentId: id }); }
  else { const reason = metadata(id).failureReason || '图片生成失败'; failTask(id, reason); onEvent({ type: 'error', message: reason }); }
}
function assertImageReservation(id: number) {
  const record = db.select().from(contents).where(eq(contents.id, id)).get();
  const meta = metadata(id);
  const reservation = sqlite.prepare('SELECT * FROM billing_reservations WHERE id=?').get(meta.billingReservationId) as any;
  if (!record || !reservation || !['reserved', 'review'].includes(reservation.state) || !Number.isFinite(reservation.amount)
    || reservation.amount !== meta.reservedCost) throw fail('原预扣费用已变更，请人工核对；本次未扣费', 409);
  const context = JSON.parse(reservation.context);
  if (context.contentId && context.contentId !== id || context.userId !== record.userId
    && !(meta.tokenId && context.tokenId === meta.tokenId)) throw fail('原预扣记录不匹配', 409);
  return record;
}

async function saveMjResults(id: number, channel: any, req: Request, onEvent: (data: any) => void) {
  assertImageReservation(id);
  const batch = metadata(id).nativeImageBatch as MjImageBatch;
  const persist = () => patch(id, { nativeImageBatch: batch, imageJobs: batch.jobs,
    imageUrls: batch.jobs.map(job => job.localUrl).filter(Boolean) });
  const urls = await saveMjImageBatch(batch, id, req, channel, persist,
    (imageUrl, index) => onEvent({ type: 'image_ready', imageUrl, index, total: batch.sourceUrls.length, contentId: id }));
  if (urls.length !== batch.sourceUrls.length) throw new Error('MJ 原图片尚未完整保存，需要核实原任务');
  sqlite.transaction(() => {
    // An administrator may resolve the held funds while a download is running.
    assertImageReservation(id);
    patch(id, { submissionStartedAt: null, error: null, failureReason: null });
    complete(id, urls);
  })();
  onEvent({ type: 'complete', imageUrls: urls, contentId: id });
}

/** Admin recovery of a verified original MJ result; never creates a task or a new charge. */
export async function recoverMjSpecificationImages(id: number, resultUrls: unknown, actorId: number, req: Request) {
  if (!Number.isSafeInteger(id) || id <= 0) throw fail('记录 ID 无效');
  const record = db.select().from(contents).where(eq(contents.id, id)).get();
  if (!record) throw fail('任务记录不存在', 404);
  const meta = metadata(id);
  if (record.type !== 'image' || meta.nativeImageOutputs !== 4) throw fail('仅支持 MJ 原任务');
  if (record.status === 'completed' && record.resultUrl) return { status: 'completed', alreadyRecovered: true, message: '原任务已经恢复，未重复扣费' };
  if (active.has(id) || !meta.requiresReview || !['queued', 'processing', 'review'].includes(record.status)) throw fail('原任务不处于待核实状态', 409);
  const channel = ChannelService.getChannelRaw(meta.channelId, meta.channelApiKeyId);
  if (!channel || !isMjChannel(channel)) throw fail('原 MJ 渠道不存在', 409);
  if (!Array.isArray(resultUrls) || !resultUrls.length || resultUrls.length > 4) throw fail('请填写原任务实际返回的图片下载地址（1–4 个）');
  const origin = new URL(mjBaseUrl(channel.baseUrl)).origin;
  const sources = resultUrls.map(source => {
    let url: URL; try { url = new URL(source); } catch { throw fail('图片下载地址无效'); }
    if (typeof source !== 'string' || source.length > 2048 || url.protocol !== 'https:' || url.origin !== origin
      || url.username || url.password || url.search || url.hash || !/^\/v1\/public\/image\/[\w-]+$/.test(url.pathname)) {
      throw fail('请从原渠道日志复制该任务的公开图片下载地址');
    }
    return url.href;
  });
  if (new Set(sources).size !== sources.length) throw fail('图片下载地址不能重复');
  const checkReservation = () => assertImageReservation(id);
  checkReservation();
  const batch = meta.nativeImageBatch as MjImageBatch | undefined;
  if (batch && JSON.stringify(batch.sourceUrls) !== JSON.stringify(sources)) throw fail('已记录原结果地址，请使用相同地址继续恢复', 409);
  active.add(id);
  try {
    patch(id, { nativeImageBatch: batch || { sourceUrls: sources, jobs: [] }, upstreamImageUrls: sources,
      mjRecovery: { actorId, startedAt: new Date().toISOString(), previousError: meta.error || null } });
    // Downloads may fail; settle only after every original image is available.
    const currentBatch = metadata(id).nativeImageBatch as MjImageBatch;
    await mediaOwnerContext.run(record.userId, () => saveMjImageBatch(currentBatch, id, req, channel, () => {
      patch(id, { nativeImageBatch: currentBatch, imageJobs: currentBatch.jobs });
    }, () => {}));
    const urls = currentBatch.jobs.map(job => job.localUrl).filter((url): url is string => Boolean(url));
    if (urls.length !== sources.length || urls.some(url => !url.startsWith('/api/uploads/'))) throw fail('原任务图片尚未完整保存，请使用相同地址重试', 502);
    sqlite.transaction(() => {
      checkReservation();
      complete(id, urls);
      patch(id, { error: null, failureReason: null, submissionStartedAt: null,
        mjRecovery: { ...metadata(id).mjRecovery, completedAt: new Date().toISOString() } });
    })();
    return { status: 'completed', message: '原任务完整图片已恢复，使用原预扣费用结算，未重复扣费' };
  } finally { active.delete(id); }
}

function recordMjAsyncState(id: number, state: MjAsyncImageState, onEvent: (data: any) => void) {
  patch(id, { mjAsyncImage: state, upstreamStatus: state.status,
    ...(state.progress !== undefined ? { progress: Math.min(99, state.progress) } : {}), progressText: '图片生成中' });
  onEvent({ type: 'progress', progress: Math.min(99, state.progress || 0), contentId: id });
}
function recordMjReceipt(id: number, evidence: import('./imageTaskMetadataService.js').ImageResponseEvidence) {
  patch(id, { upstreamResponses: [evidence],
    ...(evidence.id ? { upstreamTaskId: evidence.id, upstreamTaskIds: [evidence.id] } : {}) });
}
async function runMjImages(id: number, candidates: RouteCandidate[], request: SpecificationRequest, req: Request, onEvent: (data: any) => void) {
  let failureReason = 'MJ 图片生成失败';
  for (const target of candidates) {
    if (!isMjChannel(target.channel) || !routeStillEnabled(metadata(id).requestedModel, target, request.input) || !claimRouteProbe(target.healthKey)) continue;
    let accepted = false;
    let phase: 'submit' | 'save' = 'submit';
    const startedAt = Date.now();
    try {
      patch(id, { routingRouteId: target.route.id, routingHealthKey: target.healthKey, channelId: target.channel.id,
        channelApiKeyId: target.channel.apiKeyId, upstreamModel: target.route.upstreamModel, actualModel: target.route.executionModel,
        actualChannel: target.channel.type, upstreamTaskId: '', upstreamTaskIds: [], mjAsyncImage: null,
        upstreamResponses: [{ id: '', state: 'awaiting_response' }] });
      const result = await generateSpecificationImage(target, request,
        () => patch(id, { submissionStartedAt: new Date().toISOString() }),
        upstreamTaskId => { accepted = true; patch(id, { upstreamTaskId }); },
        evidence => recordMjReceipt(id, evidence),
        state => { accepted = true; recordMjAsyncState(id, state, onEvent); },
        () => { assertImageReservation(id); });
      accepted = true;
      const sourceUrls = 'imageUrls' in result && Array.isArray(result.imageUrls) ? result.imageUrls : [result.imageUrl];
      patch(id, { nativeImageBatch: { sourceUrls, jobs: [] }, upstreamImageUrls: sourceUrls });
      phase = 'save';
      await saveMjResults(id, target.channel, req, onEvent);
      noteRouteResult(target.healthKey, true); return;
    } catch (error: any) {
      // Never undo an administrator's reconciliation during a long-running query/save.
      try { assertImageReservation(id); } catch { return; }
      const httpStatus = error instanceof SpecificationUpstreamError ? error.upstreamStatus : 0;
      const diagnosticPhase = phase === 'submit' && metadata(id).mjAsyncImage ? 'poll' : phase;
      patch(id, { mjSubmissionDiagnostics: { phase: diagnosticPhase, elapsedMs: Math.max(0, Date.now() - startedAt), finishedAt: new Date().toISOString(),
        ...(httpStatus ? { httpStatus } : {}),
        reason: diagnosticPhase === 'save' ? 'result_save' : diagnosticPhase === 'poll' ? 'async_query' : [502, 504, 524].includes(httpStatus) ? 'gateway_timeout'
          : error instanceof SpecificationUpstreamError && error.uncertain ? 'response_uncertain' : 'submission_rejected' } });
      if (accepted && error instanceof SpecificationUpstreamError && error.confirmedFailure) {
        patch(id, { requiresReview: false, submissionStartedAt: null });
        failTask(id, error.message); onEvent({ type: 'error', message: error.message }); return;
      }
      // MJ records trace IDs as evidence even on a definitive pre-acceptance
      // rejection. Keep the trace, but don't treat it as an accepted task.
      const rejectedBeforeAcceptance = error instanceof SpecificationUpstreamError && error.confirmedFailure && !error.uncertain;
      if (accepted || Boolean(metadata(id).mjAsyncImage) || (Boolean(metadata(id).upstreamTaskId) && !rejectedBeforeAcceptance)
        || (!shouldAutoRefundUnconfirmedSubmission() && error instanceof SpecificationUpstreamError && error.uncertain)) {
        holdForReview(id, error.message || 'MJ 原任务结果待核实，请勿重复提交');
        onEvent({ type: 'error', message: 'MJ 原任务结果待核实，已保存图片保留，请勿重复提交' }); return;
      }
      failureReason = error.message || 'MJ 图片生成失败';
      patch(id, { routingAttempts: [...(metadata(id).routingAttempts || []), {
        routeId: target.route.id, reason: failureReason, at: new Date().toISOString(),
        ...(error instanceof SpecificationUpstreamError ? { upstreamStatus: error.upstreamStatus } : {}),
      }], submissionStartedAt: null });
      if (error instanceof SpecificationUpstreamError) noteRouteResult(target.healthKey, false, error.message, error.blocked);
      if (!(error instanceof SpecificationUpstreamError && error.retrySafe)) break;
    }
  }
  failTask(id, failureReason); onEvent({ type: 'error', message: failureReason });
}
/** Image receipts have their own protocol: never replay an ambiguous image POST. */
async function runHussImages(id: number, candidates: RouteCandidate[], request: SpecificationRequest, req: Request, emit: (data: any) => void) {
  const target = candidates.find(t => isHussChannel(t.channel) && t.route.upstreamModel === HUSS_MJ_MODEL && routeStillEnabled(HUSS_MJ_MODEL, t, request.input));
  if (!target) { failTask(id, 'Midjourney V8.2 没有可用 HUSS 线路'); return; }
  patch(id, { hussImage: true, channelId: target.channel.id, channelApiKeyId: target.channel.apiKeyId,
    upstreamModel: target.route.upstreamModel, actualModel: HUSS_MJ_MODEL, actualChannel: 'huss',
    submissionStartedAt: new Date().toISOString(), hussImageOptions: hussMjOptions(request.body) }, 'processing');
  try {
    const task = await submitHussImage(target.channel, { ...request.body, prompt:request.prompt,
      resolution:request.input.resolution, aspect_ratio:request.input.ratio }, request.images,
      upstreamTaskId => patch(id, { upstreamTaskId, upstreamTaskIds:[upstreamTaskId], submissionStartedAt:null }));
    patch(id, { hussImageInitial: task });
  } catch (error: any) {
    if (metadata(id).upstreamTaskId) {
      patch(id, { upstreamQueryError:error.message, hussImageResumeAt:Date.now()+5000 });
    } else if ((error instanceof HussImageError && error.rejected) || shouldAutoRefundUnconfirmedSubmission()) {
      failTask(id, error.message || 'HUSS 图片提交未取得任务 ID，已自动失败并退款');
      emit({type:'error', message:error.message || 'HUSS 图片提交失败'});
      return;
    } else {
      holdForReview(id, error.message, 'submission');
      emit({type:'error', message:error.message});
      return;
    }
  }
  await continueHussImages(id, req, emit);
  if (db.select().from(contents).where(eq(contents.id,id)).get()?.status === 'processing') emit({type:'status',status:metadata(id).upstreamGenerated ? 'saving' : 'processing',background:true,contentId:id,message:metadata(id).progressText || '图片正在后台处理'});
}
async function continueHussImages(id: number, req: Request, emit: (data: any) => void) {
  const record = assertImageReservation(id);
  const m = metadata(id), channel = ChannelService.getChannelRaw(m.channelId, m.channelApiKeyId || null);
  if (!channel || !isHussChannel(channel)) { holdForReview(id, '原 HUSS 图片渠道不存在', 'query'); return; }
  let phase = 'query';
  try {
    const cached = m.nativeImageBatch as MjImageBatch | undefined;
    // A fully saved batch only needs local settlement. Do not depend on an upstream
    // query remaining available after all original candidates have been delivered.
    if (cached?.sourceUrls.length && cached.jobs.length === cached.sourceUrls.length && cached.jobs.every(job => job.localUrl)) {
      phase = 'save';
      await mediaOwnerContext.run(record.userId, () => saveMjResults(id, channel, req, emit));
      patch(id, {resultSaveError:null,upstreamQueryError:null,hussImageResumeAt:null,hussImageStopped:false});
      return;
    }
    let queryError: string | null = null;
    let task = m.hussImageInitial || await queryHussImage(channel, m.upstreamTaskId).catch(error => {
      if (cached?.sourceUrls?.length) {
        queryError = error.message;
        return {id:m.upstreamTaskId,status:'completed',urls:cached.sourceUrls,delay:30000,generated:true};
      }
      throw error;
    });
    // Once completion is evidenced, a later status regression/expiry must not
    // prevent trying already recorded original result URLs or cause a refund.
    if (cached?.sourceUrls.length && (task.status !== 'completed' || task.resultError)) {
      queryError = task.error || task.resultError || '上游原任务状态变为 ' + task.status + '，继续恢复已生成图片';
      task = {id:m.upstreamTaskId,status:'completed',urls:cached.sourceUrls,delay:30000,generated:true};
    }
    patch(id, { hussImageInitial:null, upstreamStatus:task.generated ? 'completed' : task.status,
      ...(task.generated ? {upstreamGenerated:true} : {}), lastQueryAt:new Date().toISOString(),
      upstreamQueryError:queryError, hussImageResumeAt:Date.now()+task.delay });
    if (task.status === 'expired') {
      patch(id, {hussImageStopped:true});
      holdForReview(id,task.error || '上游图片结果已过期，需要核实原任务交付', 'local');
      return;
    }
    if (['failed','cancelled'].includes(task.status)) {
      if (m.upstreamGenerated) throw new Error(task.error || '上游已生成图片，后续状态不一致，正在查询原结果');
      failTask(id, task.error); emit({type:'error',message:task.error}); return;
    }
    if (task.status !== 'completed') {
      patch(id, { progressText:task.generated || m.upstreamGenerated ? '图片已生成，等待上游保存结果' : '图片生成中' }); return;
    }
    phase = 'save';
    if (task.resultError || !task.urls.length) throw new Error(task.resultError || '上游已生成图片，尚未提供结果地址');
    const previous = m.nativeImageBatch as MjImageBatch | undefined;
    if (previous && previous.sourceUrls.length !== task.urls.length) throw new Error('原图片候选数量发生变化，保留已保存结果等待核实');
    const jobs = previous?.jobs || [];
    // Refresh signed URLs from the original task; retain successfully saved candidates by index.
    const batch = { sourceUrls:task.urls, jobs:task.urls.map((sourceUrl: string,index: number) => ({
      index,sourceUrl,status:jobs[index]?.localUrl ? 'completed' as const : 'saving' as const, localUrl:jobs[index]?.localUrl })) };
    patch(id, { nativeImageBatch:batch, upstreamImageUrls:task.urls, upstreamGenerated:true,
      requiresReview:false, reviewKind:null, error:null, progressText:'图片已生成，正在保存', progress:99 }, 'processing');
    emit({type:'status',status:'saving',message:'图片已生成，正在保存',contentId:id});
    phase = 'save';
    await mediaOwnerContext.run(record.userId, () => saveMjResults(id, channel, req, emit));
    patch(id, { resultSaveError:null, upstreamQueryError:null, hussImageResumeAt:null });
  } catch (error: any) {
    try { assertImageReservation(id); } catch { return; }
    const reason = transportDiagnostic('HUSS Midjourney', phase === 'save' ? '原图片保存' : '原图片查询', error, channel.apiKey);
    patch(id, { [phase === 'save' ? 'resultSaveError' : 'upstreamQueryError']:reason,
      progressText:metadata(id).upstreamGenerated ? '图片已生成，保存暂时失败，正在重试' : '查询暂时失败，正在重试原任务',
      hussImageResumeAt:Date.now()+30000, requiresReview:false, reviewKind:null }, 'processing');
  } finally { scheduleHussImage(id); }
}
const hussImageTimers = new Map<number, ReturnType<typeof setTimeout>>();
function scheduleHussImage(id: number) {
  if (hussImageTimers.has(id)) return;
  const row = db.select().from(contents).where(eq(contents.id,id)).get();
  if (!row || row.status !== 'processing') return;
  const m = metadata(id);
  if (m.hussImageStopped) return;
  const timer = setTimeout(() => {
    hussImageTimers.delete(id);
    const row = db.select().from(contents).where(eq(contents.id,id)).get();
    if (!row || row.status !== 'processing') return;
    if (active.has(id)) { scheduleHussImage(id); return; }
    const meta = metadata(id);
    if (Number(meta.hussImageResumeAt || 0) > Date.now()) { scheduleHussImage(id); return; }
    const req = { protocol:new URL(meta.publicBaseUrl).protocol.slice(0,-1),get:() => new URL(meta.publicBaseUrl).host } as unknown as Request;
    active.add(id);
    void continueHussImages(id,req,() => {}).catch((e:any) => holdForReview(id,e.message,'local')).finally(() => active.delete(id));
  }, Math.max(1000,Number(m.hussImageResumeAt || 0)-Date.now()));
  timer.unref?.(); hussImageTimers.set(id,timer);
}

type ApiContext = { token: any; reserve: (amount: number, model: string, pricingSnapshot?: PricingSnapshot) => any };
// Express accepts case variations and an optional trailing slash on this route.
export function isVideoValidationPath(path: string) { return /^\/validate\/?$/i.test(path); }
export async function handleSpecificationGeneration(req: Request, res: Response, kind: MediaKind, apiContext?: ApiContext, canvasOwner?: number, editorPrompt?: PromptDraft): Promise<boolean> {
  let suppliedId: string;
  try { suppliedId = typeof req.body?.model === 'string' ? resolvePublicModelId(req.body.model, req.body) : ''; }
  catch (error: any) { res.status(error.status || 400).json({ error:error.message }); return true; }
  if (isBlockedRetiredVideoModel(sqlite, suppliedId)) { res.status(410).json({ error:RETIRED_VIDEO_MODEL_MESSAGE }); return true; }
  const spec = getModelSpecification(suppliedId);
  if (!apiContext && kind==='image' && req.body?.canvasR2Direct===true && /^\/generate\/?$/i.test(req.path)) {
    delete req.body.canvasR2Direct;
    const routes=spec?.routes.filter(route=>route.enabled);
    const owner=(req as any).userId;
    if (owner && routes?.length && routes.every(route=>acceptsCanvasUrls(ChannelService.getChannelRaw(route.channelId),'image'))) {
      canvasOwner=owner;
    } else {
      try { req.body=await preparePrivateReferences(req.body,()=>owner); }
      catch (error:any) { res.status(400).json({error:error.message});return true; }
    }
  }
  if (!spec && isZhiyingVideoModel(suppliedId)) {
    res.status(503).json({ error: '智赢视频缺少模型规格与原渠道映射，请先同步渠道模型' }); return true;
  }
  const modelId = spec?.modelId || suppliedId;
  const v6kBinding = kind === 'video' ? v6kManualBinding(sqlite, modelId) : undefined;
  const v6kConfigured = Boolean(v6kBinding);
  if (!spec && v6kBinding) {
    res.status(503).json({ error: '此模型缺少 V6K 线路规格，请在渠道后台恢复配置' }); return true;
  }
  if (!spec && bbHssKkManaged(sqlite,suppliedId)) {
    res.status(503).json({error:'BB/HSS 的规格配置缺失，请在后台恢复对应规格；未提交或扣费'});return true;
  }
  if (isSiYueTianManagedVideoModel(suppliedId) && !spec) {
    res.status(503).json({ error: '四月天视频尚未关联模型规格与渠道，请在后台同步该渠道模型' }); return true;
  }
  if (!spec && db.select({ provider:models.provider }).from(models).where(eq(models.modelId, suppliedId)).get()?.provider === 'yinhe') {
    res.status(503).json({ error:'银河模型缺少执行规格，请同步渠道模型' }); return true;
  }
  if (!spec) return false;
  let id: number | undefined;
  let stopHeartbeat = () => {};
  try {
    if (spec.kind !== kind) throw fail('模型类型与接口不匹配');
    const model = db.select().from(models).where(eq(models.modelId, modelId)).get();
    if (!spec.enabled || !model?.isActive) throw fail('该模型规格已禁用', 403);
    const token = apiContext?.token, checkAlias = createVideoAliasChecker();
    const userId = token?.userId ?? (req as any).userId ?? 0;
    assertUserModelAccess(userId, modelId);
    if (token?.allowedModels?.length && !token.allowedModels.includes(modelId)
      && !(isZhiyingVideoModel(modelId) && token.allowedModels.includes(publicApiModelId(modelId)))
      && !spec.aliases.some(alias => token.allowedModels.includes(alias) && !checkAlias(spec, alias))) throw fail('Token 无权调用此模型', 403);
    const body = { ...req.body };
    const configuredFunAi = spec.routes.some(route => route.funai);
    if (configuredFunAi) normalizeConfiguredFunAiBody(body, kind);
    if (spec.routes.some(r=>r.snumom)) { try { normalizeConfiguredSnumomBody(body); } catch(error:any) { throw fail(error.message); } }
    const image2proConfigured = model.provider === 'image2pro';
    if (image2proConfigured) { try { normalizeImage2proInput(body, kind); } catch (error:any) { throw fail(error.message); } }
    if (kind === 'video') normalizeVideoParameters(body, videoCapabilities(modelId, spec).parameterSchema, Boolean(req.is?.('multipart/form-data')));
    if (isZhiyingVideoModel(modelId)) {
      body.model = modelId;
      try { normalizeZhiyingRequest(body, spec.limits.defaultSeconds); } catch (error: any) { throw fail(error.message); }
    }
    const configuredSiYueTian = kind === 'video' && spec.routes.some(route => route.siYueTianVideo);
    const preferredRatio = kind === 'image' ? '1:1' : '16:9';
    body.aspect_ratio = body.aspect_ratio || body.ratio || (!v6kConfigured && !configuredSiYueTian && spec.limits.ratios.includes(preferredRatio) ? preferredRatio : spec.limits.ratios[0]);
    const files = Array.isArray(req.files) ? req.files : [];
    const fields: Record<string, string[]> = { reference_images: ['image', 'image[]', 'images', 'input_reference[]', 'reference_images'], reference_videos: ['video', 'video[]', 'videos', 'reference_video', 'reference_videos'], audio_urls: ['audio', 'audio[]', 'audios', 'audio_urls'], first_frame: ['first_frame', 'first_frame_url'], last_frame: ['last_frame', 'last_frame_url'] };
    if (configuredFunAi) fields.audio_urls.push('reference_audio');
    for (const file of files) {
      const field = Object.keys(fields).find(key => fields[key].includes(file.fieldname));
      if (!field) throw fail('不支持的上传字段：' + file.fieldname);
      if (isZhiyingVideoModel(modelId) && field.endsWith('_frame')) throw fail('该型号不支持独立首尾帧，请使用普通参考图');
      const expected = field === 'reference_videos' ? 'video/' : field === 'audio_urls' ? 'audio/' : 'image/';
      if (!file.mimetype.startsWith(expected)) throw fail('上传素材类型与字段不一致');
      const data = 'data:' + file.mimetype + ';base64,' + (file.buffer || fs.readFileSync(file.path)).toString('base64');
      if (field.endsWith('_frame')) { if (body[field]) throw fail('首尾帧不能重复传入'); body[field] = data; }
      else { const values = list(body, field === 'reference_images' ? ['reference_images', 'image_urls', 'image_url', 'images'] : field === 'reference_videos' ? ['reference_videos', 'reference_video', 'video_urls', 'video_url'] : ['audio_urls', 'audio_url']);
        for (const key of field === 'reference_images' ? ['image_urls','image_url','images'] : field === 'reference_videos' ? ['reference_video','video_urls','video_url'] : ['audio_url','reference_audios','audios']) delete body[key];
        body[field] = [...values, data]; }
    }
    const nativeImageOutputs = kind === 'image' ? modelId === MJ_MODEL_ID ? 4 : modelId === HUSS_MJ_MODEL ? 1 : undefined : undefined;
    if (modelId === HUSS_MJ_MODEL) {
      if (req.is?.('multipart/form-data') && ['true','false'].includes(body.tile)) body.tile = body.tile === 'true';
      if (body.n !== undefined && Number(body.n) !== 1) throw fail('Midjourney V8.2 每次只能提交一次生成');
      try { hussMjOptions(body); } catch (e: any) { throw fail(e.message); }
    }
    if (kind === 'video' && (modelId === V6K_FULL_720_MODEL || v6kConfigured)) {
      body.model = modelId;
      try { normalizeFull720VideoInput(body, v6kConfigured); } catch (error: any) { throw fail(error.message); }
    }
    if (nativeImageOutputs && body.n !== undefined && ![1, 4].includes(Number(body.n))) throw fail('MJ 每次仅提交一次任务，图片数量以上游实际结果为准');
    if (configuredSiYueTian) body.model = modelId;
    const defaultSeconds = (model.provider === 'yinhe' || model.provider === 'muye' || v6kConfigured || configuredSiYueTian || spec.routes.some(r=>r.snumom || r.huss || r.funai) ? spec.limits.defaultSeconds : undefined)
      ?? (model.provider === 'megaby' && !spec.routes.some(route => route.id.startsWith(MEGABY_MODEL_ROUTE_PREFIX)) ? 5
        : spec.limits.duration.mode === 'options' ? spec.limits.duration.values[0] : spec.limits.duration.min);
    const request = specificationRequest({ ...body, ...(nativeImageOutputs ? { n: nativeImageOutputs } : {}), resolution: body.resolution || body.output_resolution || spec.limits.resolutions[0], video_length: body.video_length ?? body.seconds ?? body.duration ?? (modelId === SNUMOM_WAN_NSFW_MODEL ? body.parameters?.duration ?? body.duration_seconds : undefined) ?? defaultSeconds }, kind, process.env.BACKEND_URL || req.protocol + '://' + req.get('host'), v6kConfigured, image2proConfigured, model.provider === 'apipath' ? spec.routes[0]?.upstreamModel : undefined, !apiContext);
    let snumomBilling: Awaited<ReturnType<typeof prepareSnumomNsfwReferences>> | undefined;
    if (isZhiyingVideoModel(modelId)) request.ownerId = userId;
    try { snumomBilling = kind === 'video' && isSnumomWanVideoModel(modelId) ? await prepareSnumomNsfwReferences(request) : undefined; }
    catch(error:any) { throw fail(error.message); }
    const mismatch = routingMismatches(spec.limits, request.input, kind);
    if (mismatch.length) throw fail(mismatch.join('；'));
    request.input.resolution = spec.limits.resolutions.find(r => r.toLowerCase() === request.input.resolution.toLowerCase()) || request.input.resolution;
    const candidates = selectModelRoutes(spec, request.input);
    if (!candidates.length) throw fail(modelAvailabilityMessage(specificationAvailability(spec)) || '该规格暂时没有满足参数的可用线路', 503);
    if (v6kBinding && candidates.some(target => target.route.channelId !== v6kBinding.channelId
      || target.route.upstreamModel !== v6kBinding.upstreamModel)) throw fail('V6K 线路与后台核对的型号不一致，请重新保存配置', 503);
    if (canvasOwner && !candidates.some(t=>acceptsCanvasUrls(t.channel,kind))) {
      // Filtering by resolution/availability removed all URL routes. Restore
      // the ordinary validation and billing inputs before reserving a charge.
      try { Object.assign(request,await preparePrivateReferences(request,()=>userId)); }
      catch (error:any) { throw fail(error.message); }
      canvasOwner=undefined;
    }
    if (kind === 'video') { try { validateSpecificationVideoParameters(request, candidates); } catch (error: any) { throw fail(error.message); } }
    if (kind === 'video' && isZhiyingVideoModel(modelId)) await checkZhiyingLegacyLine(candidates);
    if (kind === 'image') {
      for (const target of candidates) if (target.route.funai) {
        try { validateFunAiImageRequest(target.route.upstreamModel, request, target.route); }
        catch (error: any) { throw fail(error.message); }
      }
    }
    const configuredSnumomBilling = await prepareConfiguredSnumomBilling(spec, request).catch((error:any)=>{throw fail(error.message);});
    if (snumomBilling && !candidates.every(t => isSnumomWanChannel(t.channel) && t.route.upstreamModel === modelId && t.route.executionModel === modelId)) throw fail('Wan 3.0 必须关联对应型号的 snumom 线路，未扣费');
    if (kind === 'video' && candidates.every(target => isMegabyChannel(target.channel))) {
      try {
        if (body.first_image !== undefined || body.last_image !== undefined) throw new Error('Megaby 暂不支持独立首尾帧');
        for (const target of candidates) validateMegabyVideoInput({ ...request, model: target.route.upstreamModel,
          seconds: request.input.seconds, ratio: request.input.ratio, resolution: request.input.resolution }, target.route.id.startsWith(MEGABY_MODEL_ROUTE_PREFIX));
        await validateMegabyReferenceDurations(request.videos, request.audios);
      }
      catch (error: any) { throw fail(error.message); }
    }
    const trustedOrigins = [request.publicBaseUrl, req.protocol + '://' + req.get('host')];
    if (canvasOwner) {
      if (apiContext || userId!==canvasOwner)
        throw fail('画布素材线路已变化，请重新提交');
      try { validateCanvasR2References(canvasOwner,request,candidates.every(t=>isZonghengChannel(t.channel))?'v6k':'url'); }
      catch (error:any) { throw fail(error.message); }
      request.canvasOwner=canvasOwner;
    } else await prepareSpecificationReferenceImages(request, kind === 'video' ? candidates : [], trustedOrigins);
    const batch = !apiContext && kind === 'video' ? batchContextForRequest(req as any) : null;
    const usage = { resolution: request.input.resolution, seconds: configuredSnumomBilling?.billableSeconds ?? snumomBilling?.billableSeconds ?? request.input.seconds, count: nativeImageOutputs ? 1 : request.input.outputs };
    const quote = batch?.pricingSnapshot ? { ...PricingService.quoteSnapshot(batch.pricingSnapshot, usage), pricingSnapshot: batch.pricingSnapshot }
      : PricingService.quote(modelId, usage, false, userId || null);
    if (!quote.billingType) throw fail('该规格尚未配置用户售价');
    if (candidates.some(t => t.channel.type === 'muye')) {
      if (request.input.outputs !== 1) throw fail('牧野每次生成一份结果');
      if (kind === 'image') {
        if (quote.billingType !== 'per_call') throw fail('牧野图片请配置按次计费');
        try {
          for (const t of candidates.filter(t=>t.channel.type === 'muye')) {
            muyePayload('image',t,request,false);
          }
        } catch (error:any) { throw fail(error.message); }
      }
    }
    if (kind==='image' && candidates.some(t=>t.channel.type==='snumom')) {
      if (quote.billingType!=='per_call' || request.input.outputs!==1) throw fail('snumom 图片按次计费，每次仅生成一张');
      if (['quality','background','mask','output_format','output_compression','video','audio','videos','reference_audio'].some(k=>body[k]!=null)) throw fail('snumom 图片仅接受提示词、画幅、分辨率和参考图片');
      for (const t of candidates.filter(t=>t.channel.type==='snumom')) {
        try { snumomImagePayload(t.route.upstreamModel,request.prompt,request.input.ratio,request.input.resolution,request.images); }
        catch(e:any) { throw fail(e.message); }
      }
    }
    if(configuredSnumomBilling && quote.billingType!==configuredSnumomBilling.snumomConfiguredBilling.billingType)throw fail('售价计费方式与 snumom 参数配置不一致，未扣费');
    if(configuredSnumomBilling && batch && Math.abs(quote.cost-batch.item.unit_cost)>0.000001)throw fail('参考素材或价格已变化，请重新预估批次，未提交');
    if ((modelId === SNUMOM_MUSE_MODEL || candidates.some(t=>t.route.upstreamModel===SNUMOM_MUSE_MODEL)) && quote.billingType !== 'per_call') throw fail('Muse Video 需配置按次售价，本次未扣费');
    if (nativeImageOutputs && quote.billingType !== 'per_call') throw fail('MJ 图片任务请配置按次售价，完整保留原结果');
    if (kind === 'video') {
      if (!['per_call', 'per_second'].includes(quote.billingType)) throw fail('视频用户售价必须按条或按秒配置');
      if (!batch) assertExpectedVideoCost(body, quote.cost);
    }
    if (snumomBilling && quote.billingType !== 'per_second') throw fail('Wan 3.0 NSFW 需配置按秒售价，本次未扣费');
    if (!apiContext && kind === 'video' && isVideoValidationPath(req.path)) {
      res.json({ unitCost: quote.cost, resolution: request.input.resolution, reference_images: request.images,
        first_frame: request.firstFrame, last_frame: request.lastFrame, pricingSnapshot: quote.pricingSnapshot });
      return true;
    }
    if (snumomBilling && batch && Math.abs(quote.cost-batch.item.unit_cost)>0.000001) throw fail('参考视频或计费用量已变化，请重新预估批次，本次未提交上游');
    const create = () => ContentService.save({ userId, orgId: (req as any).orgId || null, type: kind, modelId,
      title: request.prompt.slice(0, 200), inputText: request.prompt, status: 'queued', cost: batch ? 0 : quote.cost,
      metadata: { managedSpecification: true, ...(kind === 'image' && candidates.some(t => t.route.funai) ? { funAiImage: true } : {}), requestedModel: modelId, model: modelId, count: request.input.outputs, nativeImageOutputs,
        ...(editorPrompt && {editorPrompt}),
        ...(isZhiyingVideoModel(modelId) ? { zhiyingOrder: true } : {}),
        ...(modelId === KK_VIDEO_MODEL ? { kkLogicalRequestId: randomUUID() } : {}),
        ...snumomBilling,
        ...configuredSnumomBilling,
        ...(kind === 'video' ? videoSubmissionPreparation() : {}),
        pricingSnapshot: quote.pricingSnapshot,
        seconds: request.input.seconds, resolution: request.input.resolution, aspect_ratio: request.input.ratio,
        reference_images: request.images, reference_videos: request.videos, audio_urls: request.audios,
        first_frame: request.firstFrame, last_frame: request.lastFrame, queueUserKey: token ? 'token:' + token.id : 'user:' + userId,
        tokenId: token?.id, billingSource: token ? 'api' : 'user', publicBaseUrl: request.publicBaseUrl, startedAt: Date.now(), imageUrls: [], routingAttempts: [],
        ...(batch ? { batchId: batch.batch.id, batchItemId: batch.item.id, batchAttempt: batch.item.attempts, batchReservedAmount:batch.item.unit_cost, reservedCost:batch.item.unit_cost, billingStatus: 'batch_reserved' } : {}) } });
    let charge: any;
    sqlite.transaction(() => {
      const resumed=!batch && !apiContext ? resumeHeld(req,'spec',userId,modelId,quote.cost) : undefined;
      if(resumed){id=resumed.id;charge=resumed.charge;return}
      id = batch ? batchStore.attach(batch.item.id, batch.item.attempts, userId, create) : create();
      if (apiContext && kind === 'video') linkApiVideoRequest(req, id!);
      if (!batch) {
        charge = apiContext ? apiContext.reserve(quote.cost, modelId, quote.pricingSnapshot) : reserveUserCharge(userId, quote.cost, 'specification_generate', { contentId: id, model: modelId, pricingSnapshot: quote.pricingSnapshot });
        linkReservationContent(charge.id, id!);
        patch(id!, { billingReservationId: charge.id, reservedCost: quote.cost, billingStatus: 'reserved' });
        if(!apiContext)holdGeneration(req,id!,'spec');
      }
    })();
    const emit = (data: any) => {
      if (apiContext) return;
      const current = db.select().from(contents).where(eq(contents.id, id!)).get();
      const event = publicGenerationEvent({ ...data, ...(kind === 'video' ? { canCancel: canCancelVideoContent(current) } : {}) });
      if (configuredFunAi && current && typeof event.message === 'string' && ['error', 'image_error'].includes(data.type)) {
        event.message = publicGenerationError(data.message, privateFunAiIdentifiers(JSON.parse(current.metadata || '{}')));
      }
      if (isZhiyingVideoModel(modelId) && typeof event.message === 'string' && current)
        event.message = publicZhiyingDiagnostic(event.message, JSON.parse(current.metadata || '{}'));
      recordCanvasEvent(req, event);
      if (!res.writableEnded && !res.destroyed) res.write('data: ' + JSON.stringify(event) + '\n\n');
    };
    if (!apiContext) {
      res.setHeader('Content-Type', 'text/event-stream'); res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive'); res.setHeader('X-Accel-Buffering', 'no'); res.flushHeaders();
      stopHeartbeat = startSseHeartbeat(res);
      emit({ type: 'content_id', contentId: id });
      if(!batch && !await waitForUndo(req,id!,emit)){res.end('data: [DONE]\n\n');return true}
      emit({ type: 'status', message: '任务已保存，正在选择可用线路', contentId: id, total: request.input.outputs });
    }
    active.add(id!);
    const run = async () => {
      try { if (kind === 'video') await runVideo(id!, candidates, request, emit); else await runImages(id!, candidates, request, req, emit); }
      catch (e: any) { handleUnexpectedGenerationError(id!, e.message || '任务处理异常'); emit({ type: kind === 'video' ? 'status' : 'error', message: '请在生成记录查看任务状态' }); }
      finally {
        active.delete(id!);
        if (kind === 'video' && (configuredSiYueTian || isSiYueTianManagedVideoModel(modelId))) logSiYueTianSettlement(sqlite, id!);
        if (apiContext) { const record = db.select().from(contents).where(eq(contents.id, id!)).get();
          if (record) { const meta = JSON.parse(record.metadata); try { db.insert(apiLogs).values({ tokenId: token.id, channelId: meta.channelId, model: modelId, upstreamModel: meta.upstreamModel, cost: record.cost, status: record.status === 'completed' ? 'success' : 'error', errorMessage: record.status === 'completed' ? null : meta.error || meta.upstreamQueryError || null, durationMs: Date.now() - meta.startedAt }).run(); } catch (error: any) { console.warn('[specification] api log failed', id, error.message); } }
        }
      }
    };
    if (apiContext && kind === 'video') {
      void run();
      res.json({ id: 'task_' + id, task_id: 'task_' + id, object: 'video', model: publicApiModelId(modelId), status: 'processing', phase: 'submitting', progress: 0, progress_known: false,
        status_url: req.protocol + '://' + req.get('host') + '/v1/videos/task_' + id });
    } else {
      await run();
      if (apiContext) {
        const row = db.select().from(contents).where(eq(contents.id, id!)).get()!, meta = JSON.parse(row.metadata);
        if ((meta.hussImage || meta.snumomImageRequest || meta.muyeImageRequest || meta.funAiImage && !meta.requiresReview) && row.status === 'processing' && (meta.upstreamTaskId || (meta.funAiImage || meta.muyeImageRequest) && meta.imageJobs?.length)) res.status(202).json({id:'task_'+id, task_id:'task_'+id, status:'processing', status_url:request.publicBaseUrl+'/v1/images/tasks/task_'+id});
        else if (row.status !== 'completed') res.status(meta.requiresReview ? 202 : 502).json({ id: 'task_' + id, status: row.status, requires_review: Boolean(meta.requiresReview), error: publicGenerationError((meta.error || meta.upstreamQueryError || '生成失败') + (meta.requiresReview ? '；提交结果待核实，请勿重复提交' : ''), privateFunAiIdentifiers(meta)) });
        else {
          const data = [];
          for (const url of meta.imageUrls as string[]) {
            if (request.body.response_format !== 'b64_json') {
              data.push({url:issueUploadUrl(url,request.publicBaseUrl)});
              continue;
            }
            const {withImageFile} = await import('./historyImageRestore.js');
            const resource = new URL(url,request.publicBaseUrl).pathname.replace(/^\/api\/uploads\//,'/uploads/');
            await withImageFile(resource,async file=>{ data.push({b64_json: (await fs.promises.readFile(file)).toString('base64')}); });
          }
          res.json({created: Math.floor(Date.now()/1000),data});
        }
      } else if (!res.writableEnded && !res.destroyed) res.end('data: [DONE]\n\n');
    }
    return true;
  } catch (e: any) {
    if (id) handleUnexpectedGenerationError(id, e.message);
    if (!res.headersSent) res.status(e.status || 500).json({ error: e.message || '生成失败' });
    else if (!res.writableEnded) res.end();
    return true;
  } finally {
    stopHeartbeat();
    for (const file of Array.isArray(req.files) ? req.files : []) { if (file.path) { try { fs.unlinkSync(file.path); } catch {} } }
  }
}
async function recoverImages(id: number) {
  const initial = metadata(id), jobs = initial.imageJobs as any[];
  const req = { protocol: new URL(initial.publicBaseUrl).protocol.slice(0,-1), get: () => new URL(initial.publicBaseUrl).host } as unknown as Request;
  if (initial.nativeImageBatch) {
    const record = assertImageReservation(id);
    const channel = ChannelService.getChannelRaw(initial.channelId, initial.channelApiKeyId || null);
    if (!channel) { holdForReview(id, 'MJ 原渠道已删除，请管理员核实'); return; }
    await mediaOwnerContext.run(record.userId, () => saveMjResults(id, channel, req, () => {})); return;
  }

  if (initial.nativeImageOutputs === 4 && initial.mjAsyncImage) {
    const record = assertImageReservation(id);
    const channel = ChannelService.getChannelRaw(initial.channelId, initial.channelApiKeyId || null);
    if (!channel || !isMjChannel(channel)) { holdForReview(id, 'MJ 原渠道已删除，请管理员核实'); return; }
    try {
      const result = await pollMjSpecificationImage(channel, initial.mjAsyncImage,
        upstreamTaskId => patch(id, { upstreamTaskId, upstreamTaskIds: [upstreamTaskId] }),
        evidence => recordMjReceipt(id, evidence), state => recordMjAsyncState(id, state, () => {}),
        () => { assertImageReservation(id); });
      patch(id, { nativeImageBatch: { sourceUrls: result.imageUrls, jobs: [] }, upstreamImageUrls: result.imageUrls });
      await mediaOwnerContext.run(record.userId, () => saveMjResults(id, channel, req, () => {}));
      noteRouteResult(initial.routingHealthKey, true);
    } catch (error: any) {
      try { assertImageReservation(id); } catch { return; }
      if (error instanceof SpecificationUpstreamError && error.confirmedFailure) {
        patch(id, { requiresReview: false, submissionStartedAt: null }); failTask(id, error.message);
      } else holdForReview(id, error.message || 'MJ 原任务结果待核实');
    }
    return;
  }

  let deadline = Date.now() + 20 * 60_000;
  while (Date.now() < deadline) {
    let pending = false;
    let pollDelay = initial.image2proRequests || initial.snumomImageRequest ? 10000 : 8000;
    for (const job of jobs) {
      if (['completed','failed'].includes(job.status)) continue;
      const channel = ChannelService.getChannelRaw(job.channelId, job.apiKeyId || null);
      if (job.funAiCredential && (channel?.type !== 'funai' || funAiCredential(channel) !== job.funAiCredential)) {
        holdForReview(id, 'FunAI 原图片渠道地址或密钥已变化，恢复原配置后继续查询原任务', 'query');
        return;
      }
      if (initial.muyeImageRequest || channel?.type === 'muye') {
        assertImageReservation(id);
        if (channel?.type !== 'muye' || initial.muyeImageRequest?.credential !== muyeCredential(channel)) {
          holdForReview(id,'牧野原图片渠道或密钥已变化，请恢复后查询原任务','query');
          return;
        }
      }
      if ((job.snumomCredential || channel?.type==='snumom') && (!channel || channel.type!=='snumom' || job.snumomCredential!==snumomImageCredential(channel))) {
        holdForReview(id,'snumom 原图片渠道或凭据已变化，请恢复原配置','query');return;
      }
      if(channel?.type==='image2pro' && initial.image2proRequests?.[job.index]?.credential!==image2proCredential(channel)){holdForReview(id,'Image2Pro 原图片凭据已变化，请恢复原凭据后查原任务','query');return;}
      if(job.minikeyCredential && (!isMinikeyChannel(channel) || !channel || job.minikeyCredential!==minikeyCredential(channel))) {holdForReview(id,'miniKey 原图片渠道凭据已变化，恢复原凭据后继续查原任务','query');return;}
      if (!channel) { holdForReview(id, '图片原渠道已删除，请管理员核实'); return; }
      try {
        if (!job.sourceUrl) {
          const result = await pollSpecificationImage(channel, job.taskId);
          if (result.status === 'failed') { job.status = 'failed'; job.error = result.error || '图片生成失败'; noteRouteResult(job.healthKey, false, job.error, false, true); continue; }
          if (result.status !== 'completed' || !result.imageUrl) {
            if (channel.type === 'image2pro' && ['queued', 'processing'].includes(result.status)) {
              const interval = Number('pollAfterMs' in result && result.pollAfterMs) || 10000;
              pollDelay = Math.max(pollDelay, interval);
              deadline = Date.now() + pollDelay + 20 * 60_000;
            }
            pending = true; continue;
          }
          job.sourceUrl = result.imageUrl; patch(id, { imageJobs: jobs });
        }
        const { localizeGeneratedImage } = await import('../routes/imageGen.js');
        const source = channel.type==='snumom' ? await snumomImageData(channel,job.taskId,job.sourceUrl,'spec_image_'+id+'_'+job.index) : job.sourceUrl;
        job.localUrl = await localizeGeneratedImage(source, 'spec_image_' + id + '_' + job.index, req, channel, { relative: true });
        delete job.queryError;
        job.status = 'completed'; noteRouteResult(job.healthKey, true);
      } catch (error: any) {
        pending = true;
        if (job.snumomCredential && job.sourceUrl) delete job.sourceUrl;
        if (error instanceof Image2proError) pollDelay = Math.max(pollDelay, error.retryAfterMs);
        const message = transportDiagnostic(channel.type || 'OpenAI-compatible', '图片恢复查询或保存 task_id=' + job.taskId + '；请勿重复提交', error, channel.apiKey);
        job.queryError = message; patch(id, { upstreamQueryError: message, progressText: message, resultSaveError:job.sourceUrl ? message : null });
      }
    }
    const urls = jobs.filter(j => j.status === 'completed').sort((a,b) => a.index - b.index).map(j => j.localUrl);
    patch(id, { imageJobs: jobs, imageUrls: urls });
    if (!pending) {
      if (!shouldAutoRefundUnconfirmedSubmission() && initial.submissionStartedAt && !jobs.some(j => j.index === initial.imageSubmissionIndex)) {
        holdForReview(id, '有一张图片的提交结果仍待核实，请勿重提');
        return;
      }
      patch(id,{resultSaveError:null,upstreamQueryError:null});
      if (urls.length) complete(id, urls); else failTask(id, jobs.map(j => j.error).filter(Boolean).join('；') || '图片生成失败'); return;
    }
    await wait(pollDelay);
  }
  const startedAtMs = Number(initial.startedAt) || 0;
  if (!startedAtMs || Date.now() - startedAtMs < 2 * 60 * 60_000) {
    patch(id, { funAiResumeAt: Date.now() + 30_000, ...(initial.muyeImageRequest ? { muyeResumeAt: Date.now() + 30_000 } : {}) });
    return;
  }
  holdForReview(id, '图片原任务超过 2 小时仍未完成，请勿重复提交', 'query');
}

let legacyMjRepaired = false;

/** Repair only the identifiable old crop when its original local file still exists. */
export function restoreLegacyMjCompletedImages(): number {
  const rows = sqlite.prepare("SELECT id,metadata FROM contents WHERE type='image' AND status='completed' AND instr(metadata,'nativeImageBatch')>0 AND CASE WHEN json_valid(metadata) THEN json_array_length(metadata,'$.nativeImageBatch.sourceUrls')=1 AND json_array_length(metadata,'$.nativeImageBatch.jobs')=4 END").all() as { id: number; metadata: string }[];
  let restored = 0;
  for (const row of rows) {
    const meta = JSON.parse(row.metadata), batch = meta.nativeImageBatch as MjImageBatch;
    if (meta.nativeImageOutputs !== 4) continue;
    const original = restoreCachedMjOriginal(batch);
    if (!original) continue;
    const previousImageUrls = meta.imageUrls;
    Object.assign(meta, { nativeImageBatch: batch, imageJobs: batch.jobs, imageUrls: [original], count: 1, progresses: [100],
      mjRecovery: { ...meta.mjRecovery, originalRestoredAt: new Date().toISOString(), previousImageUrls } });
    sqlite.prepare('UPDATE contents SET result_url=?,metadata=? WHERE id=? AND status=\'completed\'').run(original, JSON.stringify(meta), row.id);
    restored++;
  }
  if (restored) console.log('[mj-original-repair] Restored original images for ' + restored + ' tasks; billing unchanged');
  return restored;
}

async function resumeHussReceipt(id: number, channel: any, key: string) {
  const before = metadata(id);
  if (before.videoId || before.upstreamTaskId) return;
  if ([before.upstreamModel, before.actualModel, before.requestedModel].some(isHussPersistentVideoModel) && !isHussPersistentVideoModel(before.hussPayload?.model)) throw new Error('HUSS 异步原请求快照缺失，未发送请求');
  let receipt;
  try { receipt = await recoverHussSubmission(channel, key, before.hussPayload); }
  catch (error: any) {
    patch(id, { hussReceiptRetryAt: Date.now() + Math.max(60_000, Number(error?.retryAfterMs) || 0) });
    throw error;
  }
  const row = db.select().from(contents).where(eq(contents.id, id)).get();
  if (!row || !['queued','processing','review'].includes(row.status)) return;
  const meta = metadata(id);
  if (meta.videoId || meta.hussIdempotencyKey !== key) return;
  if (receipt.state === 'accepted') {
    try { acceptVideoSubmission(id, receipt.taskId, { provider: 'huss', channelId: channel.id, channelApiKeyId: channel.apiKeyId }); }
    catch (error: any) {
      holdForReview(id, transportDiagnostic('HUSS', '已受理任务凭据保存异常，保留原任务核查', error, channel.apiKey), 'local');
      return;
    }
    patch(id, { ...('initialTask' in receipt ? { hussInitialTask: receipt.initialTask } : {}), error: null, progressText: '已从 HUSS 原提交回执找回任务，正在查询结果' });
    await pollVideo(id, channel, receipt.taskId, () => {});
  } else if (receipt.state === 'rejected') {
    endVideoSubmission(id, 'rejected');
    failTask(id, receipt.error);
  } else if (receipt.state === 'pending') {
    patch(id, { requiresReview: false, reviewKind: null, error: null, progressText: 'HUSS 原提交仍在处理，正在自动核对回执，请勿重复提交' }, 'processing');
  } else if (shouldAutoRefundUnconfirmedSubmission()) {
    patch(id, { hussReceiptExhausted: true });
    endVideoSubmission(id, 'rejected');
    failTask(id, receipt.error || 'HUSS 未查到原提交任务回执，已自动失败并退款');
  } else {
    holdForReview(id, receipt.error);
  }
}

// Never replay against a replaced or already settled reservation, including a batch retry.
function assertOriginalVideoReservation(id: number, meta: Record<string, any>, provider = '智赢') {
  const row = db.select().from(contents).where(eq(contents.id, id)).get();
  if (!row || !['processing','review','queued'].includes(row.status) || meta.queueRefunded || meta.refundPending || meta.billingShortfall
    || ['settled','charged','refunded'].includes(meta.billingStatus)) throw new Error('原订单已结束或费用待核对，停止恢复' + provider + '任务');
  if (meta.batchItemId) {
    const item = batchStore.item(meta.batchItemId);
    if (!item || item.content_id !== id || item.user_id !== row.userId || item.attempts !== meta.batchAttempt || item.billing_state !== 'reserved'
      || !['running','review'].includes(item.status) || item.unit_cost !== meta.batchReservedAmount) throw new Error('批量原订单或预扣已改变，停止恢复' + provider + '任务');
  } else {
    const reservation = sqlite.prepare('SELECT state,amount,context FROM billing_reservations WHERE id=?').get(meta.billingReservationId || '') as any;
    const context = reservation && JSON.parse(reservation.context);
    if (!context || !['reserved','review'].includes(reservation.state) || reservation.amount !== meta.reservedCost
      || Number(context.contentId) !== id || Number(context.userId) !== Number(row.userId)
      || Number(context.tokenId || 0) !== Number(meta.tokenId || 0)) throw new Error(provider + '原订单、预扣金额或归属不匹配，停止恢复');
  }
}

async function resumeZhiyingOrder(id: number) {
  const meta = metadata(id);
  assertOriginalVideoReservation(id, meta);
  const receipt = findVideoSubmissionReceipt(id);
  const taskId = meta.videoId || meta.upstreamTaskId || receipt?.upstreamTaskId;
  if (receipt && (receipt.upstreamTaskId !== taskId || receipt.channelId !== meta.channelId || receipt.provider !== 'zhiying')) {
    throw new Error('智赢已保存的任务回执与订单不一致，请核对原记录');
  }
  if (meta.zhiyingFailure?.message && (meta.zhiyingFailure.taskId ? meta.zhiyingFailure.taskId === taskId : !taskId && meta.videoSubmissionState === 'rejected')) {
    failTask(id, meta.zhiyingFailure.message); return;
  }
  if (meta.zhiyingFailure || meta.videoSubmissionState === 'rejected') throw new Error('智赢拒绝回执与原订单不一致，保留原单核对');
  // The claim and frozen payload commit together before the first paid POST.
  if (!taskId && !meta.zhiyingKey && !meta.submissionStartedAt && meta.videoSubmissionState === 'preparing') {
    failTask(id, '服务重启时仍在准备智赢请求，尚未发送生成任务'); return;
  }
  const channel = ChannelService.getChannelRaw(Number(meta.channelId));
  assertZhiyingOriginalChannel(channel, meta);
  if (taskId) {
    patch(id, { videoId: taskId, error: null, requiresReview: false, reviewKind: null }, 'processing');
    await pollVideo(id, channel, taskId, () => {}); return;
  }
  if (!meta.zhiyingKey || !meta.zhiyingPayload || meta.zhiyingPayload.model !== meta.upstreamModel
    || zhiyingPayloadHash(meta.zhiyingKey, meta.zhiyingPayload, meta.zhiyingTransport) !== meta.zhiyingPayloadHash)
    throw new Error('智赢原请求快照或幂等键缺失或不一致，无法安全恢复原提交');
  // The dedicated APIs document a mandatory key, but no safe replay contract.
  if (originalZhiyingTransport(meta.zhiyingTransport).createPath !== '/v1/generations') {
    patch(id, { zhiyingReplayStopped: true });
    throw new Error('智赢独立接口未确认受理，请核对原回执，禁止自动重发');
  }
  if (meta.zhiyingReplayStopped) throw new Error(meta.error || '智赢原提交需要核对，已停止自动重放');
  // The upstream documents same-key retries but gives no retention period.
  // Only recent lost acknowledgements get automatic replay; known IDs are GET-only at any age.
  const replayClaim = sqlite.transaction(() => {
    const latest = metadata(id);
    assertOriginalVideoReservation(id, latest);
    const now = Date.now();
    if (latest.videoId || latest.upstreamTaskId || findVideoSubmissionReceipt(id) || Number(latest.zhiyingReplayLeaseUntil || 0) > now) return false;
    const sentAt = Date.parse(latest.submissionStartedAt || '');
    const count = Number(latest.zhiyingReplayCount || 0);
    if (!Number.isFinite(sentAt) || now < sentAt || now - sentAt > 10 * 60_000 || !Number.isSafeInteger(count) || count < 0 || count >= 3) {
      patch(id, { zhiyingReplayStopped:true });
      return 'stopped';
    }
    patch(id, { zhiyingReplayCount:count + 1, zhiyingReplayLeaseUntil:now + Math.max(120_000, Number(channel!.timeout) || 0) + 30_000 });
    return true;
  }).immediate();
  if (!replayClaim) return;
  if (replayClaim === 'stopped') throw new Error('智赢原提交仍无任务编号，已达到本站自动核对范围（首次发送后10分钟内、最多3次同键恢复）；保留预扣，请核实原单');
  let original;
  try { original = await createZhiyingVideo(channel!, meta.zhiyingPayload, meta.zhiyingKey, meta.upstreamModel, meta.zhiyingTransport); }
  finally { patch(id, { zhiyingReplayLeaseUntil: null }); }
  sqlite.transaction(() => {
    assertOriginalVideoReservation(id, metadata(id));
    acceptVideoSubmission(id, original.taskId, { provider:'zhiying', channelId:channel!.id, channelApiKeyId:channel!.apiKeyId });
    patch(id, { zhiyingInitialTask: original, error: null, reviewKind: null, requiresReview: false });
  }).immediate();
  await pollVideo(id, channel, original.taskId, () => {});
}

function scheduleZhiyingRecovery(id: number) {
  active.add(id);
  patch(id, { zhiyingResumeAt: Date.now() + 60_000 });
  void resumeZhiyingOrder(id).catch((error: any) => {
    const meta = metadata(id);
    const hasId = Boolean(meta.videoId || meta.upstreamTaskId || findVideoSubmissionReceipt(id));
    if (!hasId && Number(error?.status) === 409) patch(id, { zhiyingReplayStopped: true });
    const latest = metadata(id);
    if (!hasId && shouldAutoRefundUnconfirmedSubmission() && !hasRecoverableVideoSubmissionReceipt(latest)) {
      endVideoSubmission(id, 'rejected');
      failTask(id, error.message || '智赢原提交未取得任务编号且无法恢复，已自动失败并退款');
      return;
    }
    holdForReview(id, error.message, hasId ? 'query' : 'submission');
  }).finally(() => active.delete(id));
}

async function recoverYinheReceipt(id: number) {
  const meta = metadata(id);
  assertOriginalVideoReservation(id, meta, '银河');
  const channel = ChannelService.getChannelRaw(meta.channelId,meta.channelApiKeyId);
  if (!channel || !matchesYinheCredential(channel,meta.yinheCredential)) throw new Error('银河原配置已变化，无法核对原提交');
  const result = await findYinheReceipt(channel, meta.yinheReference, meta.yinheListOffset || 0);
  if (!result.id) {
    const startedMs = Date.parse(meta.submissionStartedAt || '');
    if (Number.isFinite(startedMs) && Date.now() - startedMs > 5 * 60_000) {
      patch(id, { yinheReceiptExhausted: true });
      endVideoSubmission(id, 'rejected');
      failTask(id, '银河任务列表超时未查到原提交回执，已自动失败并退款');
      return;
    }
    patch(id, { yinheListOffset:result.nextOffset, progressText:'原任务列表尚无匹配的请求号，保留原预扣继续核对' });
    return;
  }
  assertOriginalVideoReservation(id, metadata(id), '银河');
  sqlite.transaction(() => {
    acceptVideoSubmission(id,result.id,{ provider:'yinhe',channelId:channel.id,channelApiKeyId:channel.apiKeyId });
    patch(id, { videoId:result.id, upstreamTaskId:result.id, requiresReview:false, reviewKind:null, error:null }, 'processing');
  }).immediate();
  await pollVideo(id,channel,result.id,() => {});
}
export function resumeSpecificationTasks(onlyContentId?: number) {
  if (onlyContentId !== undefined) {
    if (active.has(onlyContentId)) return;
  } else if (!legacyMjRepaired) {
    legacyMjRepaired = true;
    restoreLegacyMjCompletedImages();
  }
  const pendingRows = onlyContentId !== undefined
    ? db.select().from(contents).where(and(eq(contents.id, onlyContentId), inArray(contents.status, ['processing', 'queued', 'review']))).all()
    : db.select().from(contents).where(inArray(contents.status, ['processing', 'queued', 'review'])).all();
  for (const row of pendingRows) {
    let meta: any; try { meta = JSON.parse(row.metadata || '{}'); } catch { continue; }
    if (!meta.managedSpecification || active.has(row.id)) continue;
    if (Number(meta.funAiResumeAt || 0) > Date.now()) continue;
    if (Number(meta.videoQueryResumeAt || 0) > Date.now()) continue;
    if (row.type === 'video' && meta.funAiCredential && meta.videoId && row.status === 'review' && meta.reviewKind === 'query') {
      const original = ChannelService.getChannelRaw(Number(meta.channelId), Number(meta.channelApiKeyId) || null);
      if (original?.type !== 'funai' || funAiCredential(original) !== meta.funAiCredential) continue;
      try { assertOriginalVideoReservation(row.id, meta, 'FunAI'); } catch { continue; }
      patch(row.id, { requiresReview: false, reviewKind: null, error: null }, 'processing');
      row.status = 'processing';
    }
    if (row.type === 'video' && meta.siYueTianRejection?.kind === 'route_not_found') {
      if (meta.refundPending || meta.billingShortfall) continue;
      try {
        sqlite.transaction(() => {
          const latest = db.select().from(contents).where(eq(contents.id, row.id)).get();
          if (!latest || latest.metadata !== row.metadata || ['completed', 'failed'].includes(latest.status || '')) return;
          const current = JSON.parse(latest.metadata), rejection = current.siYueTianRejection;
          if (latest.resultUrl || !rejection.attempt || rejection.attempt !== current.videoSubmissionAttempt
            || current.videoSubmissionState !== 'rejected' || rejection.httpStatus !== 404 || !rejection.message
            || !(current.siYueTianVideoCredential || isSiYueTianManagedVideoModel(current.actualModel))
            || current.videoId || current.upstreamTaskId || current.taskId || current.task_id || findVideoSubmissionReceipt(row.id)) {
            holdForReview(row.id, '四月天提交拒绝记录与原任务不一致，请核实原回执');
            return;
          }
          assertOriginalVideoReservation(row.id, current, '四月天');
          patch(row.id, { requiresReview: false, reviewKind: null, upstreamQueryError: null });
          failTask(row.id, rejection.message);
        }).immediate();
      } catch (error: any) {
        patch(row.id, { refundPending: true });
        holdForReview(row.id, error.message || '四月天原提交退款处理待核实', 'settlement');
      }
      continue;
    }
    if (row.type === 'image' && meta.hussImage && meta.upstreamTaskId) {
      if (meta.hussImageStopped && !meta.nativeImageBatch?.sourceUrls?.length) continue;
      if (meta.hussImageStopped) patch(row.id,{hussImageStopped:false});
      if (Number(meta.hussImageResumeAt || 0) > Date.now()) continue;
      try { assertImageReservation(row.id); } catch { continue; }
      const req = { protocol:new URL(meta.publicBaseUrl).protocol.slice(0,-1), get:() => new URL(meta.publicBaseUrl).host } as unknown as Request;
      active.add(row.id);
      void continueHussImages(row.id, req, () => {}).catch((e: any) => holdForReview(row.id,e.message,'local')).finally(() => active.delete(row.id));
      continue;
    }
    if ((meta.siYueTianVideoCredential || isSiYueTianManagedVideoModel(meta.actualModel)) && Number(meta.siYueTianMinimaxResumeAt) > Date.now()) continue;
    if (meta.zonghengProtocol === 'v6k' && Number(meta.v6kQueryResumeAt) > Date.now()) continue;
    if (row.type === 'video' && videoSubmissionPending(row.id, meta)) continue;
    if (row.type === 'video' && meta.actualChannel === 'apipath' && meta.videoSubmissionState === 'rejected'
      && meta.apipathRejection?.message && !meta.refundPending && !meta.reviewKind) {
      try {
        sqlite.transaction(() => {
          const latest = db.select().from(contents).where(eq(contents.id, row.id)).get();
          if (!latest || latest.resultUrl || latest.metadata !== row.metadata) return;
          const current = JSON.parse(latest.metadata);
          if (!current.apipathLogicalRequestId || current.apipathRejection.requestId !== current.apipathLogicalRequestId
            || current.videoId || current.upstreamTaskId || current.taskId || current.task_id || findVideoSubmissionReceipt(row.id)) {
            holdForReview(row.id, '通联拒绝回执与原提交记录不一致，请核实原任务', 'submission');
            return;
          }
          assertOriginalVideoReservation(row.id, current, '通联');
          failTask(row.id, current.apipathRejection.message);
        }).immediate();
      } catch (error: any) { console.error('[specification] 通联退款恢复失败', row.id, error.message); }
      continue;
    }
    if (Number(meta.muyeResumeAt || 0) > Date.now()) continue;
    if (Number(meta.yinheResumeAt || 0) > Date.now()) continue;
    if ((meta.muyeRejection || meta.yinheRejection || meta.wanfengRejection) && !meta.videoId) {
      if (!meta.refundPending) {
        try { failTask(row.id, meta.muyeRejection || meta.yinheRejection || meta.wanfengRejection); }
        catch (error: any) { console.error('[specification] 晚风退款恢复失败', row.id, error.message); }
      }
      continue;
    }
    if (meta.yinheReference && !meta.videoId && !meta.upstreamTaskId && !meta.refundPending && !meta.billingShortfall &&
        (!meta.reviewKind || meta.reviewKind === 'submission')) {
      active.add(row.id);
      patch(row.id, { yinheResumeAt:Date.now() + 60_000 });
      void recoverYinheReceipt(row.id).catch((e: Error) => holdForReview(row.id,e.message,'submission')).finally(() => active.delete(row.id));
      continue;
    }
    if (Number(meta.wanfengResumeAt || 0) > Date.now()) continue;
    if (Number(meta.apipathResumeAt || 0) > Date.now()) continue;
    if (row.type === 'video' && meta.zhiyingOrder) {
      if ((!meta.zhiyingReplayStopped || meta.videoId || meta.upstreamTaskId) && !meta.refundPending && !meta.billingShortfall && meta.reviewKind !== 'settlement' && Number(meta.zhiyingResumeAt || 0) <= Date.now())
        scheduleZhiyingRecovery(row.id);
      continue;
    }
    if (row.type === 'video' && !meta.videoId && !meta.upstreamTaskId && meta.hussIdempotencyKey && !meta.billingShortfall
      && (!meta.reviewKind || meta.reviewKind === 'submission')) {
      const channel = ChannelService.getChannelRaw(Number(meta.channelId), Number(meta.channelApiKeyId) || null);
      if (channel && isHussChannel(channel)) {
        if (Date.now() < Number(meta.hussReceiptRetryAt || 0)) continue;
        active.add(row.id);
        patch(row.id, { hussReceiptRetryAt: Date.now() + 60_000 });
        void resumeHussReceipt(row.id, channel, meta.hussIdempotencyKey)
          .catch((error: any) => holdForReview(row.id, transportDiagnostic('HUSS', '原提交回执查询失败；保留原编号稍后重查', error, channel.apiKey)))
          .finally(() => active.delete(row.id));
        continue;
      }
    }
    const knownMjResult = row.type === 'image' && meta.nativeImageOutputs === 4
      && Array.isArray(meta.nativeImageBatch?.sourceUrls) && meta.nativeImageBatch.sourceUrls.length > 0;
    const resumableMj = row.type === 'image' && meta.nativeImageOutputs === 4 && canResumeMjAsync(meta.mjAsyncImage);
    // Resume only known originals or a saved live query handle, never the paid POST.
    const hussChannel = row.type === 'video' && (meta.videoId || meta.upstreamTaskId)
      ? ChannelService.getChannelRaw(Number(meta.channelId), Number(meta.channelApiKeyId) || null) : null;
    const resumableHuss = isHussChannel(hussChannel) && !meta.hussDeliveryExpired && !meta.refundPending
      && !meta.billingShortfall && meta.billingStatus !== 'refunded' && !meta.queueRefunded
      && (!meta.reviewKind || ['query', 'submission'].includes(meta.reviewKind) || meta.reviewKind === 'local' && meta.hussCompletedReceipt);
    if (resumableHuss && Date.now() < Number(meta.hussQueryResumeAt || 0)) continue;
    const miniReservation = (meta.minikeyCredential || meta.imageJobs?.some((j:any)=>j.minikeyCredential)) && meta.billingReservationId
      ? sqlite.prepare('SELECT state FROM billing_reservations WHERE id=?').get(meta.billingReservationId) as any : null;
    const resumableMini = miniReservation && ['reserved','review'].includes(miniReservation.state)
      && ['query','local'].includes(meta.reviewKind) && !meta.billingShortfall && !meta.refundPending;
    const resumableWanfeng = meta.wanfengCredential && meta.wanfengReceipt?.id === meta.videoId
      && meta.videoId && !meta.billingShortfall && !meta.refundPending && !meta.queueRefunded
      && !['refunded', 'settled', 'charged'].includes(meta.billingStatus) && ['query', 'local'].includes(meta.reviewKind);
    if (row.status === 'review' && (meta.muyeImageRequest || meta.muyeRequest) && meta.reviewKind === 'query' &&
        !meta.refundPending && !meta.billingShortfall && !meta.queueRefunded && !['refunded','charged','settled'].includes(meta.billingStatus)) {
      const original = ChannelService.getChannelRaw(Number(meta.channelId));
      if (original?.type !== 'muye' || muyeCredential(original) !== (meta.muyeImageRequest || meta.muyeRequest).credential) continue;
      if (row.type === 'image') {
        if (!meta.imageJobs?.length) continue;
        try { assertImageReservation(row.id); } catch { continue; }
      } else if (!meta.videoId) continue;
      patch(row.id,{requiresReview:false,reviewKind:null,error:null},'processing');
      row.status = 'processing';
    }
    if (row.status === 'review' && !knownMjResult && !resumableMj && !resumableHuss && !resumableMini && !resumableWanfeng) continue;
    if (resumableHuss) {
      meta.videoId = meta.videoId || meta.upstreamTaskId;
      patch(row.id, { videoId: meta.videoId, requiresReview: false, reviewKind: null, error: null }, 'processing');
    }
    if (knownMjResult || resumableMj || ((meta.muyeImageRequest || meta.snumomImageRequest || meta.funAiImage) && meta.imageJobs?.length)) { try { assertImageReservation(row.id); } catch { continue; } }
    if (row.type === 'image' && (meta.nativeImageBatch || meta.imageJobs?.length || resumableMj)) {
      active.add(row.id);
      const recovery = meta.muyeImageRequest || meta.snumomImageRequest || meta.funAiImage
        ? mediaOwnerContext.run(row.userId, () => recoverImages(row.id))
        : recoverImages(row.id);
      void recovery.catch((error: any) => {
        if (knownMjResult || resumableMj) { try { assertImageReservation(row.id); } catch { return; } }
        holdForReview(row.id, transportDiagnostic('图片原渠道', '图片结果待核实，请勿重复提交', error));
      }).finally(() => active.delete(row.id));
      continue;
    }
    if (!meta.videoId || row.type !== 'video') {
      const savedImage = meta.image2proRequests?.[meta.imageSubmissionIndex];
      if (row.type === 'image' && meta.submissionStartedAt && savedImage && isImage2proSeedream55(savedImage.payload?.model)) {
        if (!meta.requiresReview) holdForReview(row.id, 'Seedream 5.5 同步提交中断，需核对原请求', 'submission');
        continue;
      }
      if (
        shouldAutoRefundUnconfirmedSubmission()
        && row.status !== 'review'
        && !meta.videoId
        && !meta.upstreamTaskId
        && !meta.imageJobs?.length
        && !meta.nativeImageBatch
        && !meta.mjAsyncImage
        && !row.resultUrl
        && meta.reviewKind !== 'settlement'
        && !hasRecoverableVideoSubmissionReceipt(meta)
      ) {
        if (row.type === 'video') endVideoSubmission(row.id, 'rejected');
        failTask(row.id, meta.error || '服务重启中断提交且未取得上游任务 ID，已自动失败并退款');
        continue;
      }
      if (!meta.requiresReview) holdForReview(row.id, '服务重启后提交状态待核实，请勿重复提交');
      continue;
    }
    const channel = ChannelService.getChannelRaw(Number(meta.channelId), Number(meta.channelApiKeyId) || null);
    if (!channel) { holdForReview(row.id, '原任务渠道已删除，需要管理员核实'); continue; }
    active.add(row.id);
    void pollVideo(row.id, channel, meta.videoId, () => {}).catch((error: any) => handleUnexpectedGenerationError(row.id, transportDiagnostic(channel.type, '原任务处理异常', error, channel.apiKey))).finally(() => active.delete(row.id));
  }
}
import { transportDiagnostic } from './upstreamDiagnostic.js';
import { findYinheReceipt, matchesYinheCredential } from './yinheVideoAdapter.js';
import { matchesWanfengCredential } from './wanfengVideoAdapter.js';

/** Resume the original specification executor and reservation; never create a new paid task. */
export function recoverSpecificationVideo(id: number) {
  const row = db.select().from(contents).where(eq(contents.id, id)).get();
  if (!row || row.type !== 'video') throw fail('视频任务不存在', 404);
  if (row.status === 'undo_wait') throw fail('任务仍在撤销等待期，不能恢复提交', 409);
  const meta = metadata(id);
  if (!meta.managedSpecification || meta.batchItemId && !meta.zhiyingOrder && !meta.yinheCredential) throw fail('该记录不属于单条规格视频任务', 409);
  if (row.status === 'completed') return { status: 'completed', message: '任务已完成，未重复扣费', item: row, chargedAmount: 0 };
  if (active.has(id)) return { status: 'processing', message: '原任务正在查询或保存结果，未重复启动' +
    (meta.upstreamQueryError || meta.resultSaveError || meta.progressText ? '\n' + (meta.upstreamQueryError || meta.resultSaveError || meta.progressText) : ''), chargedAmount: 0 };
  if (['failed', 'cancelled', 'canceled'].includes(row.status) || meta.billingStatus === 'refunded' || meta.queueRefunded)
    throw fail('该任务已结束或退款，不能按原预扣自动恢复，请先核查账单', 409);
  if (meta.zhiyingOrder) {
    try {
      assertOriginalVideoReservation(id, meta);
      if (meta.zhiyingReplayStopped && !meta.videoId && !meta.upstreamTaskId) throw new Error(meta.error || '智赢原提交存在冲突，请核实原请求');
      if (meta.zhiyingKey || meta.videoId) assertZhiyingOriginalChannel(ChannelService.getChannelRaw(Number(meta.channelId)), meta);
      if (meta.reviewKind === 'settlement') {
        if (!row.resultUrl) throw new Error('智赢原任务费用处理待核对，保留原单');
        complete(id, [row.resultUrl]);
        return { status: 'completed', message: '原视频已保存，已按原预扣完成结算', chargedAmount: 0 };
      }
    } catch (error: any) { throw fail(error.message, 409); }
    if (!videoSubmissionPending(id, meta)) scheduleZhiyingRecovery(id);
    return { status: 'processing', message: '正在核对智赢原提交及任务回执', chargedAmount: 0 };
  }
  const yinheBatch = Boolean(meta.yinheCredential && meta.batchItemId);
  if (yinheBatch) {
    try { assertOriginalVideoReservation(id,meta,'银河'); }
    catch (e) { throw fail((e as Error).message,409); }
  }
  const reservation = meta.billingReservationId
    ? sqlite.prepare('SELECT * FROM billing_reservations WHERE id=?').get(meta.billingReservationId) as any : null;
  const context = reservation ? JSON.parse(reservation.context || '{}') : {};
  if (!yinheBatch && (!reservation || !['reserved', 'review'].includes(reservation.state)
    || Number(context.contentId) !== id || Number(context.userId) !== Number(row.userId)
    || (context.tokenId || meta.tokenId) && Number(context.tokenId) !== Number(meta.tokenId)
    || !Number.isFinite(Number(meta.reservedCost)) || Math.abs(Number(reservation.amount) - Number(meta.reservedCost)) > 0.000001
    || Math.abs(Number(reservation.amount) - Number(row.cost)) > 0.000001))
    throw fail('原预扣账本状态、金额或归属不匹配，未恢复也未扣费', 409);
  const channel = ChannelService.getChannelRaw(Number(meta.channelId), Number(meta.channelApiKeyId) || null);
  if (!channel) throw fail('原任务渠道不可用，未重新生成', 409);
  if(isApipathChannel(channel) && meta.apipathBaseUrl && meta.apipathBaseUrl!==apipathBase(channel.baseUrl))throw fail('Vx-魅影原任务渠道地址已变化，请恢复原地址后查询',409);
  const taskId = String(meta.videoId || meta.upstreamTaskId || '').trim();
  if (!taskId && !(isHussChannel(channel) && meta.hussIdempotencyKey)) throw fail('缺少原任务 ID，请先补录；不会重新提交生成', 409);
  if (videoSubmissionPending(id, meta)) return { status: 'processing', message: '原提交仍在执行，请等待保存任务编号', chargedAmount: 0 };
  active.add(id);
  try {
    patch(id, { ...(taskId ? { videoId: taskId } : {}), ...(isApipathChannel(channel)?{apipathWaitStartedAt:Date.now(),apipathResumeAt:null}:{}), requiresReview: false, reviewKind: null,
      error: null, failureReason: null, upstreamQueryError: null, recoveryPreviousError: meta.error || meta.recoveryPreviousError,
      progressText: '正在恢复原任务查询，未重新生成或扣费', recoveryRequestedAt: new Date().toISOString() }, 'processing');
    const pending = taskId ? pollVideo(id, channel, taskId, () => {}) : resumeHussReceipt(id, channel, meta.hussIdempotencyKey);
    void pending.catch((error: any) => handleUnexpectedGenerationError(id, transportDiagnostic(channel.type, '原任务恢复', error, channel.apiKey)))
      .finally(() => active.delete(id));
  } catch (error) { active.delete(id); throw error; }
  return { status: 'processing', message: '已恢复原任务查询和结果保存，未重新生成或扣费', chargedAmount: 0 };
}
import { isSnumomWanVideoModel, snumomOutputOnlySpec, SNUMOM_WAN_NSFW_MODEL } from '../../shared/snumomWanNsfw.js';
import { prepareSnumomNsfwReferences } from './snumomNsfwReferences.js';
