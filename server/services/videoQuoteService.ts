import { db, sqlite } from '../db/index.js';
import { assertReconnectedSnumomDuration, snumomConfiguredPolicy } from './snumomConfiguredExecution.js';
import { probeReferenceVideoSeconds } from './videoDurationProbe.js';
import { RETIRED_VIDEO_MODEL_MESSAGE } from '../../shared/retiredVideoModels.js';
import { isBlockedRetiredVideoModel } from './snumomReconnectedModels.js';
import { SNUMOM_MUSE_MODEL } from '../../shared/snumomMuse.js';
import { normalizeSnumomMuseRequestBody } from './snumomWanAdapter.js';
import { models } from '../db/schema.js';
import { resolvePublicModelId } from './publicModelNameService.js';
import { getModelSpecification } from './modelRoutingService.js';
import { configuredZhiyingProfile } from './zhiyingModelRegistry.js';
import { existingModelLimits } from './modelInputPresets.js';
import { PricingService } from './pricingService.js';
import { assertUserModelAccess } from './userModelAccessService.js';
import { isSnumomWan30VideoModel, snumomWanBillableSeconds } from './snumomWanAdapter.js';
import { isSnumomWanVideoModel, snumomOutputOnlySpec, SNUMOM_WAN_NSFW_MODEL } from '../../shared/snumomWanNsfw.js';
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });
/** Quote customer prices only. No uploads, upstream calls, reservations or task creation. */
export function quoteVideoRequest(body: any, userId?: number, probedReferenceSeconds = 0) {
  const model = resolvePublicModelId(String(body?.model || ''));
  if (model === SNUMOM_MUSE_MODEL) body = normalizeSnumomMuseRequestBody({...body,model});
  if (isBlockedRetiredVideoModel(sqlite, model)) throw fail(RETIRED_VIDEO_MODEL_MESSAGE,410);
  assertUserModelAccess(userId, model);
  const row = db.select().from(models).all().find(m => m.modelId === model);
  const spec = getModelSpecification(model);
  if (!row || !row.isActive || !JSON.parse(row.capabilities).includes('video') || spec?.enabled === false) throw fail('视频模型未开放', 404);
  const seconds = Number(body.video_length ?? body.seconds);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600) throw fail('请选择有效的视频时长');
  if (typeof body.resolution !== 'string' || !body.resolution.trim()) throw fail('请选择输出分辨率');
  const limits = spec?.limits || existingModelLimits(model, 'video');
  const resolution = limits?.resolutions.find(r => r.toLowerCase() === body.resolution.toLowerCase()) || body.resolution;
  if (limits) {
    if (!limits.resolutions.includes(resolution)) throw fail('该模型不支持所选分辨率');
    const pairs = row.provider === 'zhiying' && configuredZhiyingProfile(model)?.durationsByResolution;
    if (pairs && !pairs[resolution]?.includes(seconds)) throw fail(`${resolution} 不支持 ${seconds} 秒视频`);
    const d = limits.duration;
    if (!(d.mode === 'fixed' ? seconds === d.min : d.mode === 'options' ? d.values.includes(seconds)
      : seconds >= d.min && seconds <= d.max && Math.abs((seconds-d.min)/d.step - Math.round((seconds-d.min)/d.step)) < 1e-8)) throw fail('该模型不支持所选时长');
  }
  const configured = spec && snumomConfiguredPolicy(spec);
  const referenceVideoSeconds = configured?.referenceVideoBilling ? probedReferenceSeconds : isSnumomWan30VideoModel(model) ? Number(body.reference_video_seconds || 0) : 0;
  if (!Number.isFinite(referenceVideoSeconds) || referenceVideoSeconds < 0 || !configured && referenceVideoSeconds > 15) {
    throw fail('参考视频总时长无效');
  }
  const billableSeconds = configured ? seconds+referenceVideoSeconds : snumomWanBillableSeconds(model, seconds, referenceVideoSeconds);
  if (configured) {
    try { assertReconnectedSnumomDuration(model, billableSeconds); }
    catch (error) { throw fail((error as Error).message); }
  }
  if (isSnumomWan30VideoModel(model) && billableSeconds > 30) throw fail('输出时长与参考视频总时长合计不能超过 30 秒');
  const quote = PricingService.quote(model, { resolution, seconds: billableSeconds, count: 1 }, false, userId);
  if(configured && quote.billingType!==configured.billingType)throw fail('售价计费方式与 snumom 参数配置不一致');
  if (model === SNUMOM_MUSE_MODEL && quote.billingType !== 'per_call') throw fail('Muse Video 需配置按次售价，本次未扣费');
  if (isSnumomWanVideoModel(model) && quote.billingType !== 'per_second') throw fail('Wan 3.0 NSFW 需配置按秒售价');
  if (!['per_call', 'per_second'].includes(quote.billingType || '') || !Number.isFinite(quote.cost) || quote.cost < 0) throw fail('该模型尚未配置有效视频售价');
  return { model, resolution, seconds, referenceVideoSeconds, billableSeconds, cost: quote.cost, rate: quote.rate, billingType: quote.billingType };
}
export async function quoteVideoRequestWithReferences(body: any, userId?: number) {
  // Check access and price before doing any media I/O.
  const initial=quoteVideoRequest(body,userId);
  const spec=getModelSpecification(initial.model), policy=spec && snumomConfiguredPolicy(spec);
  if(!policy?.referenceVideoBilling)return initial;
  const videos=body.reference_videos??[];
  if(!Array.isArray(videos)||videos.length>spec!.limits.maxVideos||!videos.every((v:any)=>typeof v==='string'&&v.trim()))throw fail('参考视频格式或数量无效');
  // The browser first requests a quote without disclosing any media. Only
  // models charging for reference duration require a second, measured quote.
  if (!videos.length) return { ...initial, referenceVideoBilling: true };
  const {preparePrivateReferences}=await import('../middleware/privateReferences.js');
  const originals=await preparePrivateReferences(videos,()=>userId).catch((error:any)=>{throw fail(error.message);});
  const measured=await probeReferenceVideoSeconds(originals).catch((error:any)=>{throw fail(error.message);});
  return quoteVideoRequest(body,userId,measured.total);
}
/** Browser clients pin the displayed total; old API clients may omit expectedCost. */
export function assertExpectedVideoCost(body: any, actualCost: number) {
  if (body.expectedCost === undefined) return;
  if (typeof body.expectedCost !== 'number' || !Number.isFinite(body.expectedCost) || body.expectedCost < 0) throw fail('预计消费金额无效');
  if (Math.abs(body.expectedCost - actualCost) > 0.0000001) throw fail('售价已更新，请刷新预计费用后重新提交，本次未扣费', 409);
}
