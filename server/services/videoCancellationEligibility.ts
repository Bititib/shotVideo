import { findVideoSubmissionReceipt } from './videoSubmissionReceiptService.js';

type VideoContent = { id?: number; type?: string; status?: string | null; resultUrl?: string | null; metadata?: unknown };

/** Shared by normal dispatch, restart and both cancellation paths. Locally
 * allocated request IDs and empty response slots are not upstream receipts. */
export function hasDispatchEvidence(id: number | undefined, meta: Record<string, any>, resultUrl?: string | null): boolean {
  if (resultUrl || meta.requiresReview || meta.hayaNeedsReview || meta.upstreamGenerated || meta.upstreamStatus
    || meta.videoSubmissionState && !['preparing','cancelled'].includes(meta.videoSubmissionState)) return true;
  if (['videoId', 'upstreamTaskId', 'taskId', 'task_id', 'submissionId', 'submission_id', 'zonghengOrderId',
    'submissionStartedAt', 'videoRequestStartedAt', 'billingSubmissionStarted', 'batchSubmissionStarted',
    'videoSubmissionStartedAt', 'videoSubmissionAttempt', 'zonghengSubmissionStarted', 'hayaSubmissionStarted',
    'imageSubmissionStarted', 'upstreamResultUrl'].some(key => meta[key])) return true;
  if ([meta.upstreamTaskIds, meta.imageUrls, meta.upstreamImageUrls].some(items => Array.isArray(items) && items.some(Boolean))
    || meta.imageJobs?.length || meta.pidoiImageJobs?.length || meta.upstreamWebImages?.length || meta.routingAttempts?.length
    || meta.upstreamResponses?.some?.((r: any) => r?.id || r?.state && r.state !== 'awaiting_response')) return true;
  return !!id && !!findVideoSubmissionReceipt(id);
}

/** Only durable evidence that dispatch has not started permits cancellation. */
export function canCancelVideoContent(item: VideoContent | undefined): boolean {
  if (!item || item.type !== 'video' || !['queued', 'processing'].includes(item.status || '') || item.resultUrl) return false;
  let meta: Record<string, any>;
  try { meta = typeof item.metadata === 'string' ? JSON.parse(item.metadata) : item.metadata as Record<string, any>; }
  catch { return false; }
  if (!meta || meta.videoSubmissionState !== 'preparing' || !meta.billingReservationId || meta.batchItemId || meta.queueStatus === 'running'
    || (meta.billingStatus && meta.billingStatus !== 'reserved')) return false;
  return !hasDispatchEvidence(item.id, meta, item.resultUrl);
}

export function assertVideoContentDeletable(item: VideoContent): void {
  if (item.status==='undo_wait') throw Object.assign(new Error('请先撤销任务，不能直接删除'),{status:409});
  if (item.type === 'image' && ['queued','processing','review'].includes(item.status || '')) {
    const meta = typeof item.metadata === 'string' ? JSON.parse(item.metadata || '{}') : item.metadata as Record<string, any>;
    if (meta?.billingReservationId && meta.tokenId == null && meta.source !== 'api' && ['reserved','review'].includes(meta.billingStatus))
      throw Object.assign(new Error('图片任务尚未结算，不能删除原始记录'), { status: 409 });
  }
  if (item.type === 'video' && ['queued', 'processing', 'review'].includes(item.status || '')) {
    throw Object.assign(new Error('任务尚未结束，不能删除；只有尚未提交上游的任务可以取消'), { status: 409 });
  }
}
