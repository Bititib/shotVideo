import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { sqlite } from '../db/index.js';
import { ChannelService } from './channelService.js';
import { finalizeReservedContent } from './contentBillingService.js';
import { mingFeiImageContentUrl } from './mingFeiImageAdapter.js';
import { siYueTianImageContentUrl } from './siYueTianImageAdapter.js';
import { mediaOwnerContext } from './uploadAccess.js';
import { diagnosticJson, transportDiagnostic, upstreamDiagnostic } from './upstreamDiagnostic.js';
import { shouldAutoRefundUnconfirmedSubmission } from './submissionReviewPolicy.js';

export type WebImageSlot = {
  taskId?: string;
  pollPath?: string;
  sourceUrl?: string;
  localUrl?: string;
  rejected?: boolean;
  error?: string;
};
type Channel = { type: string; baseUrl: string; apiKey: string };
export const activeWebImages = new Set<number>();
export function webImageCredential(channel: Channel) {
  return createHash('sha256').update(JSON.stringify([channel.type, channel.baseUrl, channel.apiKey])).digest('hex');
}

// Request/trace IDs remain diagnostic evidence. Never poll them as generation IDs.
export function openAiImageReceipt(payload: any, response: Response): WebImageSlot {
  const data = Array.isArray(payload?.data) ? payload.data[0] : payload?.data;
  const id = payload?.task_id ?? payload?.taskId ?? data?.task_id ?? data?.taskId
    ?? response.headers.get('x-task-id') ?? payload?.id;
  const taskId = typeof id === 'number' || typeof id === 'string' ? String(id).trim() : '';
  const sourceUrl = typeof data?.url === 'string' ? data.url :
    typeof data?.b64_json === 'string' && data.b64_json ? 'data:image/png;base64,' + data.b64_json : '';
  if (taskId && !sourceUrl && response.ok && payload?.status === 'failed' &&
    (payload.error?.message || payload.fail_reason) && !payload.result?.image_url && !payload.result?.url)
    return { taskId, rejected: true };
  if (taskId || sourceUrl) return { taskId, sourceUrl };
  const error = payload?.error;
  const rejected = Boolean(error?.message && (
    [400, 401, 402, 403, 404, 413, 422, 429].includes(response.status)
    || ['invalid_request_error', 'authentication_error', 'permission_error'].includes(error.type)
    || ['invalid_api_key', 'insufficient_quota', 'content_policy_violation', 'model_not_found'].includes(error.code)
  ));
  return { rejected };
}

function order(id: number) {
  const row = sqlite.prepare("SELECT * FROM contents WHERE id=? AND type='image' AND status IN ('processing','review')").get(id) as any;
  if (!row) return;
  const meta = JSON.parse(row.metadata);
  const slots = meta.upstreamWebImages as WebImageSlot[];
  if (!Array.isArray(slots) || !slots.length || slots.length !== meta.count || meta.cancelledBeforeSubmission ||
    meta.managedSpecification || meta.tokenId != null || meta.batchItemId) return;
  const charge = sqlite.prepare('SELECT * FROM billing_reservations WHERE id=?').get(meta.billingReservationId) as any;
  const context = JSON.parse(charge?.context || '{}');
  if (!['reserved','review'].includes(charge?.state) || charge.amount !== meta.reservedCost ||
    context.contentId !== id || context.userId !== row.user_id || context.operation !== 'generate_image' || context.tokenId != null) return;
  return { row, meta, slots, charge };
}

export function finishWebImages(id: number, slots: WebImageSlot[], durationMs?: number, retry = false) {
  return sqlite.transaction(() => {
    const current = order(id);
    if (!current || slots.length !== current.slots.length) throw Object.assign(new Error('原图片预扣已结算或任务归属已变更'), { status: 409 });
    const { meta, charge } = current;
    const autoRefundMissingId = shouldAutoRefundUnconfirmedSubmission();
    const normalizedSlots = autoRefundMissingId
      ? slots.map(slot => (!slot.localUrl && !slot.sourceUrl && !slot.taskId ? { ...slot, rejected: true } : slot))
      : slots;
    const urls = normalizedSlots.map(s => s.localUrl).filter((url): url is string => Boolean(url));
    const pending = normalizedSlots.filter(slot => !slot.localUrl && !slot.rejected);
    const failedIndexes = normalizedSlots.flatMap((s, i) => s.rejected ? [i] : []);
    const imageErrors = Object.fromEntries(slots.flatMap((s, i) => s.error && !s.localUrl ? [[i, s.error]] : []));
    const reason = Object.values(imageErrors).join('；');
    const taskIds = slots.map(s => s.taskId).filter(Boolean);
    const patch = {
      imageUrls: urls, upstreamImageUrls: slots.map(s => s.sourceUrl).filter(Boolean),
      ...(taskIds.length ? { upstreamTaskIds: taskIds, upstreamTaskId: taskIds[0], taskId: taskIds[0] } : {}),
      progresses: slots.map(s => s.localUrl ? 100 : 0),
      imageErrors, failedIndexes, failureReason: reason || null,
      ...(durationMs != null ? { durationMs } : {}),
    };
    if (pending.length) {
      const attempt = retry ? Number(meta.upstreamImageAttempts || 0) + 1 : 0;
      const kind = pending.some(s => !s.sourceUrl && !s.taskId) ? 'submission' : pending.some(s => !s.sourceUrl) ? 'query' : 'local';
      const retryable = pending.some(s => s.sourceUrl || s.taskId) && attempt < 40;
      const message = reason || '图片生成结果尚未确认，已保留原预扣，请勿重复提交';
      const waiting = {
        ...patch, imageUrls: slots.map(s => s.localUrl || ''), upstreamWebImages: slots, upstreamImageAttempts: attempt,
        upstreamImageRetryAt: retryable ? Date.now() + Math.min(300_000, 30_000 * 2 ** attempt) : null,
        upstreamQueryError: message,
      };
      const saving = kind === 'local';
      if (retryable && kind !== 'submission' && charge.state === 'reserved') {
        const progressText = saving ? '图片已生成，正在保存原结果' : '正在核对原图片任务';
        sqlite.prepare("UPDATE contents SET status='processing', metadata=? WHERE id=?").run(JSON.stringify({
          ...meta, ...waiting, progressText, serverTracksImage: true, requiresReview: false, upstreamGenerated:saving,
        }), id);
        return { pending: true, urls, message: progressText, saving };
      }
      finalizeReservedContent(id, 'review', { ...waiting, reviewKind: kind, progressText: message });
      return { pending: true, urls, message, saving: false };
    }
    const now = new Date().toISOString();
    const success = urls.length > 0;
    const message = success ? '图片生成完成' : reason || '图片生成未成功';
    finalizeReservedContent(id, success ? 'completed' : 'failed', {
      ...patch, imageResultSlots: slots.flatMap((slot,index) => slot.localUrl ? [{
        localUrl:slot.localUrl, taskId:slot.taskId, pollPath:slot.pollPath,
        sourceIndex:slot.sourceUrl ? slots.slice(0,index).filter(s=>s.sourceUrl).length : undefined,
      }] : []), upstreamWebImages: undefined, upstreamImageRetryAt: undefined,
      progressText: message, ...(success ? { completedAt: now } : { failedAt: now }),
    }, urls[0], success ? urls.length / slots.length : 1);
    return { pending: false, urls, message };
  }).immediate();
}

export async function queryOriginal(channel: Channel, provider: string, slot: WebImageSlot) {
  const id = slot.taskId!;
  const base = channel.baseUrl.replace(/\/+$/, '');
  const path = provider === 'mingfei' ? '/v1/videos/' : '/v1/images/generations/';
  const url = new URL(slot.pollPath || base + path + encodeURIComponent(id), base + '/');
  if (url.origin !== new URL(base).origin) throw new Error('原图片查询地址不属于原渠道');
  const response = await fetch(url, {
    redirect: 'error', headers: { Authorization: 'Bearer ' + channel.apiKey }, signal: AbortSignal.timeout(30_000),
  });
  const body = await diagnosticJson(provider, '原图片任务查询', response, channel.apiKey);
  const returned = body?.task_id ?? body?.taskId ?? body?.id;
  if (returned != null && String(returned) !== id) throw new Error('上游返回的图片任务编号与原任务不一致');
  const error = () => upstreamDiagnostic(provider, '原图片任务查询 ' + id, body, channel.apiKey, response.status, response.headers.get('x-request-id') || undefined);
  if (!response.ok) throw new Error(error());
  const status = String(body?.status || '').toLowerCase();
  if (provider === 'mingfei' || provider === 'siyuetian') {
    if (status === 'failed') { slot.rejected = true; slot.error = error(); return; }
    if (provider === 'mingfei' && status === 'completed') slot.sourceUrl = mingFeiImageContentUrl(base, id);
    if (provider === 'siyuetian' && status === 'succeeded') slot.sourceUrl = siYueTianImageContentUrl(id);
  } else {
    const receipt = openAiImageReceipt(body, response);
    if (status === 'failed' && receipt.rejected && receipt.taskId === id) {
      slot.rejected = true;
      slot.error = error();
      return;
    }
    if (!status || ['succeeded','completed','success'].includes(status))
      slot.sourceUrl = receipt.sourceUrl || body?.result?.image_url || body?.result?.url;
  }
  if (!slot.sourceUrl) throw new Error(error());
}

/** Only GET the original receipt or localize its saved source. Never replay a paid request. */
export async function recoverWebImageResults(id: number) {
  if (activeWebImages.has(id)) throw Object.assign(new Error('原图片任务仍在处理'), { status: 409 });
  const current = order(id);
  if (!current) throw Object.assign(new Error('原图片预扣不存在或已结算'), { status: 409 });
  const { row, meta, slots } = current;
  const channel = ChannelService.getChannelRaw(meta.channelId);
  if (!channel || webImageCredential(channel) !== meta.upstreamImageCredential)
    throw Object.assign(new Error('图片原渠道或密钥已变更，暂不能核验原任务'), { status: 409 });
  activeWebImages.add(id);
  try {
    const { localizeGeneratedImage } = await import('../routes/imageGen.js');
    const origin = new URL(meta.publicBaseUrl);
    const req = { protocol: origin.protocol.slice(0, -1), get: () => origin.host } as unknown as Request;
    for (const [i, slot] of slots.entries()) {
      if (slot.localUrl || slot.rejected || (!slot.sourceUrl && !slot.taskId)) continue;
      try {
        if (!slot.sourceUrl) await queryOriginal(channel, meta.actualChannel, slot);
        else if (slot.taskId && meta.upstreamImageAttempts > 0) {
          // A signed link may have expired. A failed refresh cannot invalidate an observed result.
          const fresh: WebImageSlot = { taskId: slot.taskId, pollPath: slot.pollPath };
          try { await queryOriginal(channel, meta.actualChannel, fresh); }
          catch { /* keep trying the original source */ }
          if (fresh.sourceUrl) slot.sourceUrl = fresh.sourceUrl;
        }
        if (!slot.sourceUrl) continue;
        slot.localUrl = await mediaOwnerContext.run(row.user_id, () =>
          localizeGeneratedImage(slot.sourceUrl!, 'original_image_' + id + '_' + i, req, channel, { relative: true }));
      } catch (e) {
        slot.error = transportDiagnostic(meta.actualChannel, slot.sourceUrl ? '原图片保存' : '原图片查询', e, channel.apiKey);
      }
    }
    return finishWebImages(id, slots, undefined, true);
  } finally { activeWebImages.delete(id); }
}

let scanning = false;
export async function resumeWebImageResults() {
  if (scanning) return;
  scanning = true;
  try {
    const rows = sqlite.prepare(`SELECT id FROM contents
      WHERE type='image' AND status IN ('processing','review') AND json_valid(metadata)
      AND json_extract(metadata,'$.upstreamImageRetryAt') <= ? ORDER BY id`).all(Date.now()) as { id: number }[];
    for (const { id } of rows) {
      if (activeWebImages.has(id)) continue;
      try { await recoverWebImageResults(id); }
      catch (e: any) { console.warn('[image-recovery]', id, e.name); }
    }
  } catch (e: any) { console.error('[image-recovery] scan', e.name); }
  finally { scanning = false; }
}
