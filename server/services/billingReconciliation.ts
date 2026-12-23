import { sqlite } from '../db/index.js';
import { ensureBillingReservations, reservationContentId } from './billingReservation.js';
import { BalanceService } from './balanceService.js';
import { TokenService } from './tokenService.js';
import { withFundContext } from '../db/fundLedger.js';

const fail = (status: number, message: string): never => { throw Object.assign(new Error(message), { status }); };
export function listBillingReservations(page = 1, state = 'pending') {
  ensureBillingReservations();
  // Flag abandoned reservations, never infer a refund from elapsed time alone.
  sqlite.prepare("UPDATE billing_reservations SET state='review' WHERE state='reserved' AND created_at < datetime('now','-24 hours')").run();
  page = Number.isSafeInteger(page) && page > 0 ? page : 1;
  const where = state === 'all' ? '1=1' : "r.state IN ('review','reserved')";
  const total = (sqlite.prepare(`SELECT count(*) AS n FROM billing_reservations r WHERE ${where}`).get() as { n: number }).n;
  const items = sqlite.prepare(`SELECT r.id,r.amount,r.actual,r.state,r.context,r.created_at,r.settled_at,
    a.note,a.admin_id,a.refunded FROM billing_reservations r LEFT JOIN billing_resolution_audit a ON a.reservation_id=r.id
    WHERE ${where} ORDER BY CASE r.state WHEN 'review' THEN 0 WHEN 'reserved' THEN 1 ELSE 2 END,r.created_at DESC LIMIT 30 OFFSET ?`).all((page - 1) * 30).map((r: any) => ({ ...r, context: JSON.parse(r.context) }));
  return { items, total, page, pageSize: 30 };
}

export function resolveBillingReservation(id: string, adminId: number, actual: number, note: string) {
  ensureBillingReservations();
  if (!Number.isFinite(actual) || actual < 0 || Math.abs(actual * 1e6 - Math.round(actual * 1e6)) > 0.0001) fail(400, '实收金额需为非负数，最多六位小数');
  if (typeof note !== 'string' || note.trim().length < 6 || note.length > 2000) fail(400, '请填写至少六字的上游核对依据');
  return sqlite.transaction(() => {
    const row = sqlite.prepare('SELECT * FROM billing_reservations WHERE id=?').get(id) as any;
    if (!row) fail(404, '账单不存在');
    if (!['reserved','review'].includes(row.state)) {
      const audit = sqlite.prepare('SELECT actual,note FROM billing_resolution_audit WHERE reservation_id=?').get(id) as any;
      if (audit?.actual === actual && audit?.note === note.trim()) return { id, state: row.state, alreadyResolved: true };
      fail(409, '该账单已结算，请刷新后核对');
    }
    if (row.state === 'reserved') fail(409, '任务仍在预扣中，不能覆盖运行中的结算');
    if (actual > row.amount) fail(400, '实收不能超过原预扣金额，超额费用不自动追加扣款');
    const context = JSON.parse(row.context), receipt = JSON.parse(row.receipt);
    let musicOrder=false;
    if (sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='music_jobs'").get()) {
      const contentId = reservationContentId(id, context);
      const music = contentId ? sqlite.prepare('SELECT lease,lease_until FROM music_jobs WHERE content_id=?').get(contentId) as {lease:string|null;lease_until:number}|undefined : undefined;
      if (music && music.lease && music.lease_until > Date.now()) fail(409, '音乐订单正在查询或保存，请等该步骤结束后核账');
      musicOrder=Boolean(music);
      if (music) sqlite.prepare("UPDATE music_jobs SET state='resolved' WHERE content_id=? AND state NOT IN ('completed','failed','cancelled')").run(contentId);
    }
    const difference = Math.max(0, Math.round((row.amount - actual) * 1e6) / 1e6);
    if (difference) {
      withFundContext(sqlite, { contentId: reservationContentId(id,context), actorId: adminId, kind: 'refund' }, () => {
      const source = context.tokenId ? receipt.balanceDeduction : receipt;
      const linked = context.tokenId && ['organization_balance','user_balance'].includes(receipt.target);
      if (!context.tokenId || linked) {
        if (!Number.isSafeInteger(context.userId) || !['org','user'].includes(source?.source)) fail(409, '原扣款来源不完整，无法安全退款');
        if (!sqlite.prepare('SELECT id FROM users WHERE id=?').get(context.userId)) fail(409, '原用户已删除，请人工核对');
        if(musicOrder&&source.source==='org'&&!sqlite.prepare('SELECT id FROM organizations WHERE id=?').get(source.orgId??null)) fail(409,'原扣款组织已删除，请人工核对');
        BalanceService.refundToSource(context.userId, difference, source.source, source.orgId, 'reconciliation_refund');
      }
      if (context.tokenId) {
        if (!sqlite.prepare('SELECT id FROM api_tokens WHERE id=?').get(context.tokenId)) fail(409, '原 API Key 已删除，请人工核对');
        if (!['api_token','organization_balance','user_balance'].includes(receipt.target)) fail(409, '无法识别原 API 扣款来源');
        TokenService.refundBalance(context.tokenId, difference);
      }
      });
    }
    const state = actual === 0 ? 'refunded' : 'settled';
    sqlite.prepare("UPDATE billing_reservations SET actual=?,state=?,settled_at=datetime('now') WHERE id=?").run(actual,state,id);
    sqlite.prepare('INSERT INTO billing_resolution_audit(reservation_id,admin_id,actual,refunded,note) VALUES(?,?,?,?,?)').run(id,adminId,actual,difference,note.trim());
    // Historical content displays must agree with the authoritative reservation ledger.
    if (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='contents'").get()) {
      if (state === 'refunded') {
        sqlite.prepare(`UPDATE contents
          SET cost=0,
              status=CASE WHEN status='review' AND (result_url IS NULL OR result_url='') THEN 'failed' ELSE status END,
              metadata=json_set(metadata,'$.billingStatus',?,'$.refundAmount',?,'$.requiresReview',json('false'),'$.reviewKind',null)
          WHERE json_valid(metadata) AND json_extract(metadata,'$.billingReservationId')=?`).run(state,difference,id);
      } else {
        sqlite.prepare(`UPDATE contents SET cost=?,metadata=json_set(metadata,'$.billingStatus',?,'$.refundAmount',?)
          WHERE json_valid(metadata) AND json_extract(metadata,'$.billingReservationId')=?`).run(actual,state,difference,id);
      }
    }
    return { id, state, refunded: difference };
  })();
}

function contentHasUpstreamReceiptOrResult(contentId: number | undefined, meta: Record<string, any>, resultUrl?: string | null): boolean {
  if (resultUrl) return true;
  if (meta.videoId || meta.upstreamTaskId || meta.taskId || meta.task_id || meta.mjAsyncImage || meta.upstreamResultUrl) return true;
  if (Array.isArray(meta.upstreamImageUrls) && meta.upstreamImageUrls.length > 0) return true;
  if (Array.isArray(meta.nativeImageBatch?.sourceUrls) && meta.nativeImageBatch.sourceUrls.length > 0) return true;
  if (Array.isArray(meta.imageJobs) && meta.imageJobs.some((j: any) => j?.taskId || j?.sourceUrl || j?.localUrl)) return true;
  if (Array.isArray(meta.pidoiImageJobs) && meta.pidoiImageJobs.some((j: any) => j?.taskId || j?.sourceUrl || j?.localUrl)) return true;
  if (contentId && sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='video_submission_receipts'").get()) {
    const receipt = sqlite.prepare('SELECT upstream_task_id FROM video_submission_receipts WHERE content_id=?').get(contentId) as any;
    if (receipt?.upstream_task_id) return true;
  }
  return false;
}

export function batchRefundMissingIdReservations(adminId: number) {
  ensureBillingReservations();
  const rows = sqlite.prepare("SELECT id,amount,context FROM billing_reservations WHERE state='review' ORDER BY created_at ASC").all() as Array<{
    id: string;
    amount: number;
    context: string;
  }>;
  const hasContents = Boolean(sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='contents'").get());
  let refundedCount = 0;
  let totalRefundedAmount = 0;
  let skippedWithIdCount = 0;
  const errors: string[] = [];

  for (const r of rows) {
    try {
      const ctx = JSON.parse(r.context || '{}');
      const contentId = reservationContentId(r.id, ctx);
      if (hasContents && contentId) {
        const content = sqlite.prepare('SELECT status,result_url,metadata FROM contents WHERE id=?').get(contentId) as any;
        if (content) {
          if (content.status === 'completed') {
            skippedWithIdCount++;
            continue;
          }
          const meta = JSON.parse(content.metadata || '{}');
          if (contentHasUpstreamReceiptOrResult(contentId, meta, content.result_url)) {
            skippedWithIdCount++;
            continue;
          }
        }
      }
      const res = resolveBillingReservation(r.id, adminId, 0, '管理员一键批量退回未取得上游任务ID的待核对账单');
      if (!('alreadyResolved' in res && res.alreadyResolved)) {
        refundedCount++;
        totalRefundedAmount = Math.round((totalRefundedAmount + (Number(res.refunded) || 0)) * 1e6) / 1e6;
      }
    } catch (err: any) {
      errors.push(`${r.id.slice(0, 8)}: ${err?.message || '处理失败'}`);
    }
  }

  return { refundedCount, totalRefundedAmount, skippedWithIdCount, errors };
}
