import { randomBytes } from 'crypto';
import { FUNAI_MODEL_ROUTE_PREFIX } from '../../shared/channelModelConfiguration.js';
import { isSnumomWanVideoModel } from '../../shared/snumomWanNsfw.js';
import { PricingService } from './pricingService.js';
import jwt from 'jsonwebtoken';
import { sqlite } from '../db/index.js';
import { env } from '../config/env.js';
import { BalanceService } from './balanceService.js';
import { captureFundEntries } from '../db/fundLedger.js';
import { BATCH_DISPATCH_TIMEOUT_MS, isDisabledModelDiagnostic, VideoBatchStore } from './videoBatchStore.js';
import { findVideoSubmissionReceipt } from './videoSubmissionReceiptService.js';
import { hasDispatchEvidence } from './videoCancellationEligibility.js';
import { logSiYueTianSettlement } from './siYueTianSubmissionAudit.js';
import type { TierRequest } from '../middleware/tier.js';
import { v6kManualBinding } from './v6kApprovedBindings.js';
import { shouldAutoRefundUnconfirmedSubmission } from './submissionReviewPolicy.js';

function ownsContent(item: any, row: any, meta: any) {
  return item && row && item.content_id === row.id && item.user_id === row.user_id && item.id === meta.batchItemId
    && (meta.batchAttempt == null || meta.batchAttempt === item.attempts);
}

function taskIds(id: number, meta: any) {
  const ids = [meta.videoId, meta.upstreamTaskId, meta.taskId, meta.task_id, findVideoSubmissionReceipt(id)?.upstreamTaskId];
  return [...new Set(ids.filter(Boolean).map(String))];
}

function canRetryAttempt(item: any) {
  const row = sqlite.prepare('SELECT id,user_id,status,metadata,result_url FROM contents WHERE id=?').get(item.content_id) as any;
  const meta = JSON.parse(row?.metadata || '{}');
  if (!ownsContent(item, row, meta) || row.status !== 'failed' || row.result_url || meta.upstreamGenerated
    || meta.upstreamResultUrl || meta.batchConfirmedFailure !== true) return false;
  const ids = taskIds(row.id, meta);
  // A confirmed terminal result may carry the original accepted ID. A newer
  // or conflicting receipt must never be retried, cancelled or refunded.
  return ids.length <= 1 && (ids[0] ?? null) === (meta.batchFailureTaskId ?? null)
    && (meta.batchFailureAttempt == null || meta.batchFailureAttempt === item.attempts);
}

export const batchStore = new VideoBatchStore(sqlite, {
  canRetryAttempt,
  deduct: (userId, amount) => {
    const captured = captureFundEntries(sqlite, () => BalanceService.deductWithSource(userId, amount, 'video_batch_prededuct'));
    return captured.value ? { ...captured.value, fundLedgerEntryIds: captured.entryIds } : null;
  },
  refund: (userId, amount, receipt, contentId) => { BalanceService.refundToSource(userId, amount, receipt.source, receipt.orgId, 'video_batch_refund', { contentId }); },
  onReleased: (item, error) => {
    if (!item.content_id) return;
    const row = sqlite.prepare('SELECT metadata,status FROM contents WHERE id=?').get(item.content_id) as any;
    if (!row || row.status === 'completed') return;
    const meta = JSON.parse(row.metadata || '{}');
    const receipt = JSON.parse(item.receipt);
    Object.assign(meta, { billingStatus: 'refunded', queueRefunded: true, refundAmount: item.unit_cost,
      refundTarget: receipt.source === 'org' ? 'organization_balance' : 'user_balance', refundedAt: new Date().toISOString(),
      error: meta.error || error, failedAt: meta.failedAt || new Date().toISOString() });
    sqlite.prepare("UPDATE contents SET status='failed',cost=0,metadata=? WHERE id=?").run(JSON.stringify(meta), item.content_id);
  },
});
const internalSecret = randomBytes(32).toString('hex');
const interrupted = new Set<number>();
let started = false;
let ticking = false;
const concurrency = (value: string | undefined, fallback: number) => Math.max(1, Math.min(20, Number.parseInt(value || '', 10) || fallback));
const maxActive = concurrency(process.env.VIDEO_BATCH_MAX_ACTIVE, 6);
const maxPerUser = concurrency(process.env.VIDEO_BATCH_USER_ACTIVE, 3);

/** A browser body can never enable prepaid mode. Only this process's worker can. */
export function batchContextForRequest(req: TierRequest) {
  if (!req.headers['x-video-batch-key']) return null;
  if (req.headers['x-video-batch-key'] !== internalSecret) throw new Error('无效的批量任务凭证');
  return batchStore.context(Number(req.headers['x-video-batch-item']), Number(req.headers['x-video-batch-attempt']), req.userId!);
}

/** Returns true when this is a batch failure and the batch ledger owns settlement. */
export function recordBatchFailure(contentId: number, message: string, confirmed = false): boolean {
  return sqlite.transaction(() => {
    const row = sqlite.prepare('SELECT id,user_id,status,result_url,metadata FROM contents WHERE id=?').get(contentId) as any;
    const meta = JSON.parse(row?.metadata || '{}');
    if (!meta.batchItemId) return false;
    const item = batchStore.item(meta.batchItemId);
    if (!ownsContent(item, row, meta) || !['running', 'review'].includes(item.status) || item.billing_state !== 'reserved'
      || row.result_url || ['completed', 'failed'].includes(row.status)) return true;
    // Only the adapter can confirm rejection or terminal failure. Diagnostics
    // may contain user input, quoted HTTP errors or an earlier route's message.
    const ids = taskIds(contentId, meta);
    const terminal = confirmed && ids.length <= 1 && !meta.upstreamGenerated && !meta.upstreamResultUrl;
    meta.error = message;
    meta.batchConfirmedFailure = terminal;
    meta.billingStatus = 'batch_reserved';
    if (terminal) {
      meta.batchFailureTaskId = ids[0] ?? null;
      meta.batchFailureAttempt = item.attempts;
      meta.failedAt = new Date().toISOString();
    } else meta.progressText = '上游结果待核实，不会重复生成，请联系管理员核实';
    sqlite.prepare('UPDATE contents SET status=?,cost=0,metadata=? WHERE id=?')
      .run(terminal ? 'failed' : 'review', JSON.stringify(meta), contentId);
    return true;
  }).immediate();
}

export function isBatchChannelAtCapacity(channel: any) {
  if (!channel?.id || channel.type === 'hmstudio') return false; // HM has its own persistent-task queue.
  const records = sqlite.prepare("SELECT metadata FROM contents WHERE type='video' AND status IN ('processing','queued','review')").all() as any[];
  const load = records.filter(r => {
    try { const m = JSON.parse(r.metadata || '{}'); return Number(m.channelId) === Number(channel.id); } catch { return false; }
  }).length;
  return load >= Math.max(1, Number(channel.concurrencyLimit) || 1);
}

/** A durable marker must precede any upstream POST to prevent resubmission after a crash. */
export function markBatchSubmitting(contentId: number | null): boolean {
  if (!contentId) return true;
  return sqlite.transaction(() => {
    const row = sqlite.prepare('SELECT id,user_id,status,metadata FROM contents WHERE id=?').get(contentId) as any;
    if (!row) return false;
    const meta = JSON.parse(row.metadata || '{}');
    if (!meta.batchItemId) return true;
    const i = batchStore.item(meta.batchItemId);
    if (!ownsContent(i, row, meta) || i.status !== 'running' || i.billing_state !== 'reserved'
      || !['processing', 'queued'].includes(row.status) || meta.batchSubmissionStarted || taskIds(contentId, meta).length) return false;
    meta.batchSubmissionStarted = new Date().toISOString();
    sqlite.prepare('UPDATE contents SET metadata=? WHERE id=?').run(JSON.stringify(meta), contentId);
    return true;
  }).immediate();
}

export function noteBatchQueryProblem(contentId: number, message: string) {
  sqlite.prepare(`UPDATE contents SET metadata=json_set(metadata,'$.progressText',?)
    WHERE id=? AND status IN ('processing','review') AND json_extract(metadata,'$.batchItemId') IS NOT NULL`).run(message, contentId);
}

async function dispatch(item: any) {
  try {
    const context = batchStore.context(item.id, item.attempts, item.user_id);
    const user = sqlite.prepare('SELECT id,role,org_id,is_active FROM users WHERE id=?').get(item.user_id) as any;
    if (!user?.is_active) { batchStore.rejectDispatch(item, '账号已停用'); return; }
    const token = jwt.sign({ userId: user.id, role: user.role, orgId: user.org_id }, env.JWT_SECRET, { expiresIn: '10m' });
    const origin = new URL(context.batch.public_origin);
    const response = await fetch(`http://127.0.0.1:${env.PORT}/api/video/generate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
        Host: origin.host, 'X-Forwarded-Proto': origin.protocol.slice(0, -1),
        'X-Video-Batch-Key': internalSecret, 'X-Video-Batch-Item': String(item.id), 'X-Video-Batch-Attempt': String(item.attempts) },
      // The handler reloads the authoritative body after checking the batch
      // credentials. Send only the model needed by the access middleware.
      body: JSON.stringify({ model: context.body.model }),
      signal: AbortSignal.timeout(BATCH_DISPATCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      const body: any = await response.json().catch(() => ({}));
      if (body.code === 'BATCH_CAPACITY') { batchStore.defer(item.id, item.attempts); return; }
      batchStore.rejectDispatch(item, body.error || `提交校验失败 (${response.status})`);
      return;
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('提交未返回任务流');
    const decoder = new TextDecoder(); let buffer = ''; let message = '提交未创建任务';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n'); buffer = lines.pop() || '';
        for (const line of lines) {
          if (!line.startsWith('data: ') || line.includes('[DONE]')) continue;
          let event: any; try { event = JSON.parse(line.slice(6)); } catch { continue; }
          if (event.type === 'error') message = event.message || message;
          if (event.contentId) return; // Content/queue state is durable; don't hold a connection for the whole generation.
        }
      }
      batchStore.rejectDispatch(item, message);
    } finally { await reader.cancel().catch(() => {}); }
  } catch (error: any) {
    // No content means no upstream POST was possible. Invalidating this claim also
    // prevents a late internal HTTP handler from attaching a record after refund.
    batchStore.rejectDispatch(item, error.message || '提交中断');
  }
}

function reconcile() {
  // The scan is only a list of candidates. Verify the exact attempt, linked
  // content and failure evidence again under the same write lock as settlement.
  const active = sqlite.prepare(`SELECT i.id,i.attempts,i.content_id,i.status,i.next_run,c.status AS content_status
    FROM video_batch_items i LEFT JOIN contents c ON c.id=i.content_id
    WHERE i.status IN ('dispatching','running','review') AND i.billing_state='reserved'`).all() as any[];
  const reconcileOne = sqlite.transaction((candidate: any) => {
    const i = batchStore.item(candidate.id);
    if (!i || i.attempts !== candidate.attempts || i.content_id !== candidate.content_id
      || i.status !== candidate.status || i.billing_state !== 'reserved') return;
    if (i.content_id == null) {
      if (i.next_run <= Date.now()) batchStore.rejectDispatch(i, '提交中断，未向上游创建任务');
      return;
    }
    const c = sqlite.prepare('SELECT * FROM contents WHERE id=?').get(i.content_id) as any;
    const meta = JSON.parse(c?.metadata || '{}');
    if (!ownsContent(i, c, meta)) { batchStore.fail(i.id, '生成记录不存在或与原尝试不一致，请联系管理员核实'); return; }
    if (interrupted.has(c.id) && ['processing', 'queued'].includes(c.status)) {
      if (i.next_run > Date.now() || Number(meta.videoSubmissionDeadline) > Date.now()) return;
      interrupted.delete(c.id);
      if (meta.zhiyingOrder || meta.videoId || meta.upstreamTaskId || meta.taskId || meta.task_id) return;
      // Old HM workers could overwrite the submission markers on a key swap.
      // Once the queue reported running there is no proof it was never sent.
      if (meta.queueStatus === 'running' || hasDispatchEvidence(c.id, meta, c.result_url)) {
        if (shouldAutoRefundUnconfirmedSubmission() && !c.result_url && !meta.hussIdempotencyKey && !meta.yinheReference) {
          const reason = '服务器重启时提交中断且未取得上游任务 ID，已自动失败并退款';
          recordBatchFailure(c.id, reason, true);
          batchStore.fail(i.id, reason, false, true, i);
        } else {
          recordBatchFailure(c.id, '服务器重启前的提交回执待核实，保留原预扣，请勿重复生成');
          batchStore.fail(i.id, '服务器重启前的提交回执待核实');
        }
      } else if (c.status !== 'queued' && i.status === 'running' && !c.result_url) {
        const reason = '服务器重启，任务尚未提交上游，已退款';
        recordBatchFailure(c.id, reason, true);
        batchStore.fail(i.id, reason, false, true, i);
      }
      return;
    }
    interrupted.delete(c.id);
    if (c.status === 'completed' && c.result_url) {
      batchStore.complete(i.id, c.id, c.result_url, () => {
        const receipt = JSON.parse(i.receipt);
        Object.assign(meta, { billingStatus: 'charged', billingBalanceSource: receipt.source, billingOrgId: receipt.orgId, batchSettled: true });
        sqlite.prepare('UPDATE contents SET cost=?,metadata=? WHERE id=?').run(i.unit_cost, JSON.stringify(meta), c.id);
      });
    } else if (c.status === 'failed') {
      const confirmed = canRetryAttempt(i);
      // A confirmed Zhiying rejection or terminal task ends this paid generation.
      // A SiYueTian router 404 cannot be fixed by paying for the same POST again.
      // Configured V6K routes can change between attempts. Settle the original
      // failure without creating another provider request on the edited route.
      const finishOriginal = Boolean(meta.actualChannel === 'muye' || meta.actualChannel === 'yinhe' || meta.zhiyingOrder
        || meta.routingRouteId?.startsWith(FUNAI_MODEL_ROUTE_PREFIX)
        || meta.siYueTianRejection?.kind === 'route_not_found' || v6kManualBinding(sqlite, c.model_id));
      batchStore.fail(i.id, meta.error || '上游生成失败', confirmed && !finishOriginal, confirmed && finishOriginal, i);
      const settled = batchStore.item(i.id);
      const refunded = settled.billing_state === 'refunded';
      if (refunded) logSiYueTianSettlement(sqlite, c.id);
      if (!refunded) {
        Object.assign(meta, { billingStatus: 'batch_reserved', queueRefunded: false, refundAmount: 0 });
        sqlite.prepare('UPDATE contents SET metadata=? WHERE id=?').run(JSON.stringify(meta), c.id);
      }
    } else if (c.status === 'review') {
      batchStore.fail(i.id, meta.error || '上游响应不确定');
    }
  });
  for (const candidate of active) {
    if (candidate.status === 'dispatching' && candidate.next_run > Date.now()) continue;
    if (['processing','queued'].includes(candidate.content_status) && !interrupted.has(candidate.content_id)) continue;
    if (candidate.status === 'review' && candidate.content_status === 'review') continue;
    reconcileOne.immediate(candidate);
  }
}

/** Existing admin recovery may retrieve a reserved batch result, but must not
 * charge it again or revive a previous attempt after a replacement was started. */
export function settleRecoveredBatch(contentId: number, resultUrl: string): boolean {
  return sqlite.transaction(() => settleCurrentBatch(contentId, resultUrl)).immediate();
}
function settleCurrentBatch(contentId: number, resultUrl: string): boolean {
  const c = sqlite.prepare('SELECT id,user_id,metadata FROM contents WHERE id=?').get(contentId) as any;
  const meta = JSON.parse(c?.metadata || '{}');
  if (!meta.batchItemId) return false;
  const item = batchStore.item(meta.batchItemId);
  if (!resultUrl || !ownsContent(item, c, meta) || !['running', 'review'].includes(item.status) || item.billing_state !== 'reserved') {
    throw new Error('该批量任务已结算或已替换，禁止从历史尝试再次补扣费用');
  }
  if ([meta.model,meta.requestedModel,meta.actualModel].some(isSnumomWanVideoModel) && meta.upstreamBillingUsage) {
    const actual = PricingService.quoteSnapshot(meta.pricingSnapshot,{resolution:meta.upstreamBillingUsage.resolution||meta.resolution,seconds:meta.upstreamBillingUsage.billableSeconds,count:1}).cost;
    if(Math.abs(actual-item.unit_cost)>0.000001)throw new Error('批量实际用量与预扣不同，需核对结算；未重复生成或扣退款');
  }
  batchStore.complete(item.id, contentId, resultUrl, () => {
    const receipt = JSON.parse(item.receipt);
    Object.assign(meta, { billingStatus: 'charged', batchSettled: true, progress: 100, completedAt: new Date().toISOString(),
      billingBalanceSource: receipt.source, billingOrgId: receipt.orgId });
    sqlite.prepare("UPDATE contents SET status='completed',result_url=?,cost=?,metadata=? WHERE id=?")
      .run(resultUrl, item.unit_cost, JSON.stringify(meta), contentId);
  });
  return true;
}

export function tickVideoBatches() {
  if (ticking) return;
  ticking = true;
  try {
    reconcile();
    // Bounded parallelism; the generation route also checks non-HM channel
    // capacity, while the existing HM queue enforces key/pool/user limits.
    const running = sqlite.prepare(`SELECT i.user_id,b.model FROM video_batch_items i JOIN video_batches b ON b.id=i.batch_id
      WHERE i.status IN ('dispatching','running','review')`).all() as any[];
    const pending = sqlite.prepare(`SELECT i.id,i.user_id,i.status,i.attempts,i.error,c.model_id AS previous_model,b.model
      FROM video_batch_items i JOIN video_batches b ON b.id=i.batch_id LEFT JOIN contents c ON c.id=i.content_id
      WHERE i.status IN ('queued','retry_wait') AND i.next_run<=? ORDER BY i.next_run,i.id`).all(Date.now()) as any[];
    for (const p of pending) {
      if (p.status === 'retry_wait' && (isDisabledModelDiagnostic(p.error) || v6kManualBinding(sqlite, p.previous_model || p.model))) {
        batchStore.finishScheduledRetry(p.id, p.attempts, p.error || '原任务失败，已停止自动重试');
        continue;
      }
      if (running.length >= maxActive) break;
      if (running.filter(r => r.user_id === p.user_id).length >= maxPerUser) continue;
      const claimed = batchStore.claim(p.id);
      if (claimed) { running.push(p); void dispatch(claimed); }
    }
  } catch (error) { console.error('[video-batch] scheduler:', error); }
  finally { ticking = false; }
}

export function startVideoBatchWorker() {
  if (started) return;
  started = true;
  const candidates = sqlite.prepare(`SELECT c.id FROM contents c JOIN video_batch_items i ON i.content_id=c.id
    WHERE i.billing_state='reserved' AND i.status='running' AND c.status IN ('processing','queued')`).all() as { id: number }[];
  for (const c of candidates) interrupted.add(c.id);
  tickVideoBatches();
  setInterval(tickVideoBatches, 5000).unref();
}
