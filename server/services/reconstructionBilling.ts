import { sqlite } from '../db/index.js';
import { ensureBillingReservations, reserveUserCharge } from './billingReservation.js';
import { PricingService } from './pricingService.js';
import { assertUserModelAccess } from './userModelAccessService.js';
import type { TextUsageMetrics } from './reconstructionTextAnalysisService.js';

export async function runWithTextModelBilling<T>(
  userId: number, modelId: string, operation: string,
  promptTokens: number, completionTokens: number,
  executor: (markSubmitted: () => void) => Promise<{ result: T; usage?: TextUsageMetrics }>,
  context: { taskId?: string; projectId?: string } = {},
): Promise<T> {
  if (!userId || !sqlite.prepare('SELECT 1 FROM users WHERE id=? AND is_active=1').get(userId)) {
    throw Object.assign(new Error('原项目账号不可用，未发送生成请求'), { status: 403 });
  }
  assertUserModelAccess(userId, modelId);
  const quote = PricingService.quote(modelId, { promptTokens, completionTokens, count: 1 }, true, userId);
  const snapshot = quote.pricingSnapshot;
  if (!snapshot || !['per_call', 'per_token'].includes(snapshot.billingType)) {
    throw Object.assign(new Error('文本模型尚未配置有效的按次或按量价格'), { status: 422 });
  }
  const reserve = () => reserveUserCharge(userId, quote.cost, operation, {
    ...context, modelId, billingType: quote.billingType, pricingSnapshot: snapshot,
  });
  const reserveForProject = (project: string) => {
    ensureBillingReservations();
    sqlite.exec('CREATE TABLE IF NOT EXISTS reconstruction_text_reservations(project_id TEXT PRIMARY KEY, reservation_id TEXT NOT NULL)');
    return sqlite.transaction(() => {
      const pending = sqlite.prepare("SELECT b.id FROM reconstruction_text_reservations p JOIN billing_reservations b ON b.id=p.reservation_id WHERE p.project_id=? AND b.state IN ('reserved','review')").get(project);
      if (pending) throw Object.assign(new Error('该项目已有文本任务正在处理或待核实，请先核对原订单'), { status: 409, taskStatus: 'needs_review' });
      const receipt = reserve();
      sqlite.prepare('INSERT OR REPLACE INTO reconstruction_text_reservations(project_id,reservation_id) VALUES(?,?)').run(project,receipt.id);
      return receipt;
    }).immediate();
  };
  const reservation = quote.cost <= 0 ? null : context.projectId ? reserveForProject(context.projectId) : reserve();
  let submitted = false;
  let outcome: Awaited<ReturnType<typeof executor>>;
  try {
    outcome = await executor(() => { submitted = true; });
  } catch (error: any) {
    const unknown = submitted && !error?.confirmedRejection;
    try {
      if (unknown) reservation?.review();
      else reservation?.cancel();
    } catch (ledgerError) {
      console.error('[reconstruction-billing] 预扣处理异常', reservation?.id, ledgerError);
      throw Object.assign(new Error('预扣处理异常，请核对订单。' + error.message), { taskStatus: 'needs_review' });
    }
    if (unknown) throw Object.assign(new Error(error.message || '分析提交后未收到有效回执'), {
      taskStatus: error.taskStatus === 'result_error' ? 'result_error' : 'needs_review',
    });
    throw error;
  }
  if (reservation) {
    const usage = outcome.usage;
    try {
      if (snapshot.billingType === 'per_call') reservation.settle(quote.cost);
      else if (usage && [usage.promptTokens, usage.completionTokens].every(n => Number.isSafeInteger(n) && n >= 0)) {
        reservation.settle(PricingService.quoteSnapshot(snapshot, usage).cost);
      } else reservation.review();
    } catch (error) {
      console.error('[reconstruction-billing] 结算异常', reservation.id, error);
      reservation.review();
    }
  }
  return outcome.result;
}
