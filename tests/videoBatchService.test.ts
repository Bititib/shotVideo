import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../server/db/index.js', async () => {
  const { default: Database } = await import('better-sqlite3');
  const sqlite = new Database(':memory:');
  sqlite.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY,role TEXT,org_id INTEGER,is_active INTEGER,balance REAL,username TEXT DEFAULT 'test');
    CREATE TABLE settings(id INTEGER PRIMARY KEY,key TEXT UNIQUE,value TEXT,label TEXT,updated_at TEXT);
    CREATE TABLE contents(id INTEGER PRIMARY KEY AUTOINCREMENT,model_id TEXT,user_id INTEGER,type TEXT DEFAULT 'video',status TEXT,cost REAL DEFAULT 0,result_url TEXT,metadata TEXT);`);
  return { sqlite };
});
vi.mock('../server/config/env.js', () => ({ env: { PORT: 9876, JWT_SECRET: 'isolated-test-secret' } }));
vi.mock('../server/services/balanceService.js', async () => {
  const { sqlite } = await import('../server/db/index.js');
  return { BalanceService: {
    deductWithSource: (id: number, amount: number) => {
      const result = sqlite.prepare('UPDATE users SET balance=balance-? WHERE id=? AND balance>=?').run(amount, id, amount);
      return result.changes ? { source: 'user', balance: 100 - amount } : null;
    },
    refundToSource: (id: number, amount: number) => { sqlite.prepare('UPDATE users SET balance=balance+? WHERE id=?').run(amount, id); },
  } };
});

import { sqlite } from '../server/db/index.js';
import { batchStore, batchContextForRequest, tickVideoBatches, recordBatchFailure, markBatchSubmitting, settleRecoveredBatch, startVideoBatchWorker, isBatchChannelAtCapacity } from '../server/services/videoBatchService';
import type { VideoBatchInput } from '../shared/videoBatch';
import { recordV6kDeliveryUnavailable } from '../server/services/v6kDeliveryState';
import { V6kVideoContentError } from '../server/services/v6kVideoContent';
import { persistVideoSubmissionReceipt } from '../server/services/videoSubmissionReceiptService';

const input: VideoBatchInput = { name: 'test', model: 'test-video', resolution: '720p', aspect_ratio: '9:16', video_length: 6,
  autoRetry: true, maxRetries: 2, creatives: [{ prompt: 'original user prompt', count: 1, reference_images: [] }] };
const balance = () => (sqlite.prepare('SELECT balance FROM users WHERE id=1').get() as any).balance;
function create() {
  const batchId = batchStore.create(1, crypto.randomUUID(), input, 1.5, 'https://public.example');
  return batchStore.detail(batchId, 1).items[0];
}
function running() {
  const i = create(); const c = batchStore.claim(i.id);
  batchStore.attach(i.id, c.attempts, 1, () => Number(sqlite.prepare('INSERT INTO contents(user_id,status,metadata) VALUES (1,?,?)')
    .run('processing', JSON.stringify({ batchItemId: i.id, batchId: 1 })).lastInsertRowid));
  return batchStore.item(i.id);
}
function saveAccepted(id: number) {
  sqlite.prepare(`UPDATE contents SET metadata=json_set(metadata,'$.videoSubmissionState','accepted','$.videoId','original-task') WHERE id=?`).run(id);
  persistVideoSubmissionReceipt({ contentId: id, upstreamTaskId: 'original-task', channelId: 1, channelApiKeyId: null, provider: 'test' });
}
beforeEach(() => {
  sqlite.exec('DELETE FROM video_batch_commands; DELETE FROM video_batch_attempts; DELETE FROM video_batch_items; DELETE FROM video_batches; DELETE FROM contents; DELETE FROM users; INSERT INTO users(id,role,org_id,is_active,balance) VALUES(1,\'user\',NULL,1,100)');
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected outbound request'); }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('batch worker and prepaid bridge (no real database/upstream)', () => {
  it('holds an accepted 410 delivery loss without automatic retries, refunds, or another reservation',()=>{
    const i=running(),r=sqlite.prepare('SELECT metadata FROM contents WHERE id=?').get(i.content_id) as any,m=JSON.parse(r.metadata);
    m.videoId='batch_original';m.videoSubmissionState='accepted';m.billingStatus='batch_reserved';sqlite.prepare('UPDATE contents SET metadata=? WHERE id=?').run(JSON.stringify(m),i.content_id);
    recordV6kDeliveryUnavailable(i.content_id,new V6kVideoContentError('成品获取失败 HTTP 410 task_not_found',410,'batch_original','task_not_found'));
    tickVideoBatches();tickVideoBatches();
    expect(batchStore.item(i.id)).toMatchObject({status:'review',billing_state:'reserved',retry_count:0});expect(balance()).toBe(98.5);expect(fetch).not.toHaveBeenCalled();
    expect(JSON.parse((sqlite.prepare('SELECT metadata FROM contents WHERE id=?').get(i.content_id) as any).metadata).videoId).toBe('batch_original');
    settleRecoveredBatch(i.content_id,'/uploads/restored.mp4');tickVideoBatches();expect(balance()).toBe(98.5);expect(batchStore.item(i.id).status).toBe('completed');
  });
  it('ignores public prepaid body flags and rejects a forged internal credential', () => {
    expect(batchContextForRequest({ headers: {}, userId: 1, body: { prepaid: true, batchItemId: 1 } } as any)).toBeNull();
    expect(() => batchContextForRequest({ headers: { 'x-video-batch-key': 'forged' }, userId: 1 } as any)).toThrow('凭证');
  });
  it('dispatches persisted input through an authenticated bridge, with one reservation', async () => {
    const i = create();
    vi.stubGlobal('fetch', vi.fn(async (url: string, options: any) => {
      expect(url).toBe('http://127.0.0.1:9876/api/video/generate');
      const headers = Object.fromEntries(Object.entries(options.headers).map(([k, v]) => [k.toLowerCase(), v]));
      const context = batchContextForRequest({ headers, userId: 1, body: { prompt: 'tampered' } } as any);
      expect(context.body.prompt).toBe('original user prompt');
      expect(options.headers.Host).toBe('public.example');
      batchStore.attach(i.id, context.item.attempts, 1, () => Number(sqlite.prepare('INSERT INTO contents(user_id,status,metadata) VALUES(1,?,?)')
        .run('processing', JSON.stringify({ batchItemId: i.id })).lastInsertRowid));
      return new Response(`data: ${JSON.stringify({ type: 'content_id', contentId: batchStore.item(i.id).content_id })}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
    }));
    tickVideoBatches();
    await vi.waitFor(() => expect(batchStore.item(i.id).status).toBe('running'));
    await new Promise(resolve => setTimeout(resolve, 0));
    tickVideoBatches(); expect(fetch).toHaveBeenCalledTimes(1); expect(balance()).toBe(98.5);
  });
  it('records success and cost atomically without another deduction', () => {
    const i = running();
    sqlite.prepare("UPDATE contents SET status='completed',result_url='/uploads/ok.mp4' WHERE id=?").run(i.content_id);
    tickVideoBatches(); tickVideoBatches();
    expect(batchStore.item(i.id).status).toBe('completed'); expect(balance()).toBe(98.5);
    expect(sqlite.prepare('SELECT cost FROM contents WHERE id=?').get(i.content_id)).toEqual({ cost: 1.5 });
  });
  it('does not charge/settle a completed response without a video URL', () => {
    const i = running(); sqlite.prepare("UPDATE contents SET status='completed' WHERE id=?").run(i.content_id);
    tickVideoBatches(); expect(batchStore.item(i.id).billing_state).toBe('reserved');
    expect(balance()).toBe(98.5); expect(fetch).not.toHaveBeenCalled();
  });
  it('retains prepayment and pauses automatic re-generation on unknown POST 502', () => {
    const i = running(); recordBatchFailure(i.content_id, 'HM Studio 提交失败 (502): Bad Gateway');
    tickVideoBatches(); tickVideoBatches();
    expect(batchStore.item(i.id)).toMatchObject({ status: 'review', billing_state: 'reserved' });
    expect(balance()).toBe(98.5); expect(fetch).not.toHaveBeenCalled();
  });
  it('refunds rejected invalid input instead of retrying it', () => {
    const i = running(); recordBatchFailure(i.content_id, 'HM Studio 提交失败 (400): 提示词超过5000字', true);
    tickVideoBatches(); tickVideoBatches();
    expect(batchStore.item(i.id)).toMatchObject({ status: 'failed', billing_state: 'refunded' });
    expect(balance()).toBe(100);
  });
  it('schedules only an explicitly confirmed generation failure', () => {
    const i = running(); recordBatchFailure(i.content_id, '渲染引擎繁忙', true); tickVideoBatches();
    expect(batchStore.item(i.id)).toMatchObject({ status: 'retry_wait', retry_count: 1 });
    expect(balance()).toBe(98.5); expect(fetch).not.toHaveBeenCalled();
  });
  it('stops a previously confirmed disabled-model retry before dispatch, without touching review items', () => {
    const message = '[通联 提交] HTTP 400 code=model_not_found；原因：模型不存在或未启用';
    const pending = running(), unknown = running();
    recordBatchFailure(unknown.content_id, message, false);
    recordBatchFailure(pending.content_id, message, true);
    sqlite.prepare("UPDATE video_batch_items SET status='retry_wait',error=?,next_run=0 WHERE id=?").run(message, pending.id);
    tickVideoBatches(); tickVideoBatches();
    expect(batchStore.item(pending.id)).toMatchObject({status: 'failed', billing_state: 'refunded', attempts: 1});
    expect(batchStore.item(unknown.id)).toMatchObject({status: 'review', billing_state: 'reserved'});
    expect(balance()).toBe(98.5);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('uses a durable, one-shot submission marker', () => {
    const i = running(); expect(markBatchSubmitting(i.content_id)).toBe(true);
    expect(markBatchSubmitting(i.content_id)).toBe(false);
  });
  it('settles recovered current result from original reservation, rejects obsolete attempts', () => {
    const i = running(); recordBatchFailure(i.content_id, 'result uncertain'); tickVideoBatches();
    expect(settleRecoveredBatch(i.content_id, '/uploads/recovered.mp4')).toBe(true);
    expect(balance()).toBe(98.5); expect(batchStore.item(i.id).billing_state).toBe('charged');
    expect(() => settleRecoveredBatch(i.content_id, '/uploads/recovered.mp4')).toThrow('已结算');
    recordBatchFailure(i.content_id, 'late failure', true); tickVideoBatches(); expect(balance()).toBe(98.5);
  });
  it('counts existing ordinary-video load against non-HM capacity', () => {
    sqlite.prepare('INSERT INTO contents(user_id,status,metadata) VALUES(1,?,?)').run('processing', JSON.stringify({ channelId: 77 }));
    expect(isBatchChannelAtCapacity({ id: 77, concurrencyLimit: 1 })).toBe(true);
    expect(isBatchChannelAtCapacity({ id: 77, concurrencyLimit: 2 })).toBe(false);
    expect(isBatchChannelAtCapacity({ id: 77, type: 'hmstudio', concurrencyLimit: 1 })).toBe(false);
  });
  it('does not convert quoted diagnostics into a confirmed failure or release an accepted job', () => {
    const i = running();
    saveAccepted(i.content_id);
    recordBatchFailure(i.content_id, '查询异常，原消息含 创建视频任务失败 (400)', false);
    tickVideoBatches();
    expect(() => batchStore.cancelItem(i.batch_id, i.id, 1)).toThrow();
    batchStore.cancelPending(i.batch_id, 1);
    expect(batchStore.item(i.id)).toMatchObject({ status: 'review', billing_state: 'reserved' });
    expect(balance()).toBe(98.5);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('will not reap a live dispatch or release it after a second worker attached and submitted', () => {
    vi.useFakeTimers();
    const item = create();
    const claim = batchStore.claim(item.id);
    tickVideoBatches();
    expect(batchStore.item(item.id).status).toBe('dispatching');
    const cid = batchStore.attach(item.id, claim.attempts, 1, () => Number(sqlite.prepare(
      "INSERT INTO contents(user_id,status,metadata) VALUES (1,'processing',?)"
    ).run(JSON.stringify({ batchItemId: item.id, batchAttempt: claim.attempts })).lastInsertRowid));
    expect(markBatchSubmitting(cid)).toBe(true);
    saveAccepted(cid);
    vi.setSystemTime(claim.next_run + 1);
    batchStore.rejectDispatch(claim, '迟到的内部连接错误');
    tickVideoBatches();
    expect(batchStore.item(item.id)).toMatchObject({ status: 'running', billing_state: 'reserved' });
    expect(balance()).toBe(98.5);
  });
  it('expires a truly abandoned dispatch once, rejecting late attachment', () => {
    vi.useFakeTimers();
    const item = create(), claim = batchStore.claim(item.id);
    vi.setSystemTime(claim.next_run + 1);
    tickVideoBatches(); tickVideoBatches();
    expect(() => batchStore.attach(item.id, claim.attempts, 1, () => 99)).toThrow();
    expect(batchStore.item(item.id).billing_state).toBe('refunded');
    expect(balance()).toBe(100);
  });
  it('ignores stale failure, capacity and dispatch callbacks after a later attempt starts', () => {
    const first = running();
    recordBatchFailure(first.content_id, '渲染引擎繁忙', true);
    tickVideoBatches();
    sqlite.prepare('UPDATE video_batch_items SET next_run=0 WHERE id=?').run(first.id);
    const next = batchStore.claim(first.id);
    batchStore.defer(first.id, first.attempts);
    batchStore.rejectDispatch(first, '旧连接中断');
    expect(batchStore.item(first.id)).toMatchObject({ status: 'dispatching', attempts: 2 });
    const cid = batchStore.attach(first.id, next.attempts, 1, () => Number(sqlite.prepare(
      "INSERT INTO contents(user_id,status,metadata) VALUES (1,'processing',?)"
    ).run(JSON.stringify({ batchItemId: first.id, batchAttempt: next.attempts })).lastInsertRowid));
    saveAccepted(cid);
    expect(markBatchSubmitting(first.content_id)).toBe(false);
    batchStore.fail(first.id, '过期失败', true, false, first);
    recordBatchFailure(first.content_id, '旧尝试再次失败', true);
    tickVideoBatches();
    batchStore.cancelPending(first.batch_id, 1);
    expect(batchStore.item(first.id)).toMatchObject({ status: 'running', billing_state: 'reserved', content_id: cid });
    expect(balance()).toBe(98.5);
  });
  it('holds a pending retry when a later receipt contradicts the initial rejection', () => {
    const i = running();
    recordBatchFailure(i.content_id, '渲染引擎繁忙', true);
    tickVideoBatches();
    expect(batchStore.item(i.id).status).toBe('retry_wait');
    saveAccepted(i.content_id);
    batchStore.cancelPending(i.batch_id, 1);
    expect(batchStore.item(i.id)).toMatchObject({ status: 'review', billing_state: 'reserved' });
    expect(balance()).toBe(98.5);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('preserves confirmed terminal failures of the original task as cancellable retries', () => {
    const i = running();
    saveAccepted(i.content_id);
    recordBatchFailure(i.content_id, '渲染引擎繁忙', true);
    tickVideoBatches();
    expect(batchStore.item(i.id).status).toBe('retry_wait');
    batchStore.cancelItem(i.batch_id, i.id, 1);
    batchStore.cancelPending(i.batch_id, 1);
    expect(balance()).toBe(100);
  });
  it('rechecks startup candidates after the lease, preserves receipts and only releases unsubmitted work', () => {
    vi.useFakeTimers();
    const i = running(), accepted = running(), receiptOnly = running(), unsubmitted = running(), oldHm = running();
    sqlite.prepare("UPDATE contents SET metadata=json_set(metadata,'$.queueStatus','running') WHERE id=?").run(oldHm.content_id);
    markBatchSubmitting(i.content_id);
    startVideoBatchWorker();
    expect(batchStore.item(i.id).status).toBe('running');
    expect(markBatchSubmitting(accepted.content_id)).toBe(true);
    saveAccepted(accepted.content_id);
    persistVideoSubmissionReceipt({ contentId: receiptOnly.content_id, upstreamTaskId: 'receipt', channelId: 1, channelApiKeyId: null, provider: 'test' });
    vi.setSystemTime(unsubmitted.next_run + 1);
    tickVideoBatches(); tickVideoBatches();
    expect(batchStore.item(i.id).status).toBe('review');
    expect(batchStore.item(accepted.id)).toMatchObject({ status: 'running', billing_state: 'reserved' });
    expect(batchStore.item(receiptOnly.id)).toMatchObject({ status: 'review', billing_state: 'reserved' });
    expect(batchStore.item(oldHm.id)).toMatchObject({ status: 'review', billing_state: 'reserved' });
    expect(batchStore.item(unsubmitted.id)).toMatchObject({ status: 'failed', billing_state: 'refunded' });
    expect(markBatchSubmitting(unsubmitted.content_id)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    expect(balance()).toBe(94);
    vi.clearAllTimers();
  });
});
