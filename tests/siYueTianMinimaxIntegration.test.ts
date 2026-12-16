import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
vi.mock('../server/services/videoLocalizationService.js', () => ({ downloadAndLocalizeVideo: vi.fn(async () => '/uploads/h3.mp4') }));
import { eq } from 'drizzle-orm';
import { db, sqlite } from '../server/db/index.js';
import { channels, contents, models, modelPricing, settings, users } from '../server/db/schema.js';
import { ChannelService } from '../server/services/channelService.js';
import { ensureSiYueTianMinimaxModel } from '../server/services/siYueTianMinimaxCatalog.js';
import { getModelSpecification } from '../server/services/modelRoutingService.js';
import { handleSpecificationGeneration, resumeSpecificationTasks, finalizeFailedSpecificationTask } from '../server/services/specificationGenerationService.js';
import { downloadAndLocalizeVideo } from '../server/services/videoLocalizationService.js';
import { reserveUserCharge } from '../server/services/billingReservation.js';
import { SI_YUE_TIAN_MINIMAX_MODEL as MODEL, siYueTianMinimaxLimits } from '../shared/siYueTianMinimax.js';
import { canvasVideoReferenceLimits } from '../shared/canvasVideoReferences.js';
import * as referenceValidation from '../server/services/imageReferenceValidationService.js';
import { VideoRecoveryService } from '../server/services/videoRecoveryService.js';
import { validateBatchInput } from '../server/routes/videoBatches.js';
import { attachAdminSiYueTianTraces, noteSiYueTianReplay } from '../server/services/siYueTianSubmissionAudit.js';
import * as guard from '../server/services/videoSubmissionGuard.js';
import type { SiYueTianSubmissionTrace } from '../shared/siYueTianSubmissionTrace.js';
import { videoReviewKind } from '../shared/videoReview.js';
import { persistVideoSubmissionReceipt } from '../server/services/videoSubmissionReceiptService.js';
import { BalanceService } from '../server/services/balanceService.js';

let channelId: number;
const base = 'https://llm.chre3.com', taskId = 'task_minimax_original';
function response() {
  const res: any = { headersSent: false, writableEnded: false, destroyed: false };
  res.status = vi.fn(code => { res.statusCode = code; return res; }); res.json = vi.fn(body => { res.body = body; return res; });
  res.setHeader = vi.fn(); res.flushHeaders = vi.fn(() => { res.headersSent = true; }); res.write = vi.fn();
  res.end = vi.fn(() => { res.writableEnded = true; }); return res;
}
const request = (body: Record<string, unknown> = {}) => ({ userId: 1, headers: {}, protocol: 'https', get: () => 'app.example',
  body: { model: MODEL, prompt: '海边漫步', seconds: 15, aspect_ratio: '21:9', ...body } } as any);
const record = () => db.select().from(contents).all().at(-1)!;
const balance = () => db.select().from(users).all()[0].balance;
function enable() { db.update(models).set({ isActive: 1 }).where(eq(models.modelId, MODEL)).run(); }
function completed() {
  vi.stubGlobal('fetch', vi.fn(async (_url: any, init: any) => Response.json(init?.method === 'POST'
    ? { id: taskId, status: 'queued' } : { id: taskId, status: 'completed', progress: '100%' })));
}
beforeEach(() => {
  vi.clearAllMocks();
  if (sqlite.prepare("SELECT name FROM sqlite_master WHERE name='video_submission_receipts'").get()) sqlite.exec('DELETE FROM video_submission_receipts');
  db.delete(contents).run(); db.delete(settings).run(); db.delete(models).run(); db.delete(channels).run(); db.delete(modelPricing).run(); db.delete(users).run();
  db.insert(users).values({ id: 1, email: 'h3@test.invalid', username: 'test', passwordHash: 'test', balance: 100 }).run();
  channelId = ChannelService.createChannel({ name: '四月天', type: 'openai', baseUrl: base + '/v1/', apiKey: 'test-only-key',
    modelMapping: { [MODEL]: MODEL } });
  ensureSiYueTianMinimaxModel(sqlite);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });
afterAll(() => sqlite.close());

describe('四月天 MiniMax H3 integration', () => {
  it('registers 2 yuan/call disabled, preserves admin pricing, switches and removed associations on reboot', () => {
    expect(db.select().from(models).all()[0]).toMatchObject({ modelId: MODEL, isActive: 0, capabilities: '["video"]' });
    expect(db.select().from(modelPricing).all()[0]).toMatchObject({ modelPattern: MODEL, billingType: 'per_call', inputPrice: 2 });
    expect(getModelSpecification(MODEL)?.limits).toEqual(siYueTianMinimaxLimits());
    expect(canvasVideoReferenceLimits(MODEL)).toEqual({ images: 9, videos: 3, audios: 3 });
    db.update(modelPricing).set({ inputPrice: 3.5 }).run(); enable();
    db.update(channels).set({ supportedModels: '[]', status: 0 }).run();
    ensureSiYueTianMinimaxModel(sqlite);
    expect(db.select().from(modelPricing).all()[0].inputPrice).toBe(3.5);
    expect(db.select().from(models).all()[0].isActive).toBe(1);
    expect(ChannelService.getChannelRaw(channelId)).toMatchObject({ supportedModels: '[]', status: 0 });
  });
  it('syncs advertised IDs with video capability without resetting price or activation', async () => {
    enable(); db.update(modelPricing).set({ inputPrice: 4 }).run();
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [{ id: MODEL }] })));
    await ChannelService.syncModels(channelId);
    expect(db.select().from(models).all()[0]).toMatchObject({ modelId: MODEL, isActive: 1, capabilities: '["video"]' });
    expect(db.select().from(modelPricing).all()[0].inputPrice).toBe(4);
    expect(getModelSpecification(MODEL)?.routes).toHaveLength(1);
  });
  it('does not take over another provider product with the same ID', () => {
    db.update(models).set({ provider: 'unrelated' }).run();
    expect(() => ensureSiYueTianMinimaxModel(sqlite)).toThrow('已被其他产品占用');
  });
  it.each([{ seconds: 3 }, { seconds: 16 }, { seconds: 4.5 }, { seconds: 15, duration: 4 }, { resolution: '720p' }, { aspect_ratio: '2:3' },
    { reference_images: Array(10).fill('https://cdn.example/image.png') }, { video_urls: Array(4).fill('https://cdn.example/video.mp4') },
    { audio_urls: Array(4).fill('https://cdn.example/audio.mp3') },
    { first_frame: 'https://cdn.example/start.png', audio_urls: ['https://cdn.example/audio.mp3'] },
    { last_frame: 'https://cdn.example/end.png', reference_images: ['https://cdn.example/image.png'] },
  ])('rejects invalid inputs before saving/charging/sending: %j', async body => {
    enable(); const upstream = vi.fn(); vi.stubGlobal('fetch', upstream);
    const res = response(); await handleSpecificationGeneration(request(body), res, 'video');
    expect(res.statusCode).toBe(400); expect(upstream).not.toHaveBeenCalled();
    expect(db.select().from(contents).all()).toEqual([]); expect(balance()).toBe(100);
  });
  it('website submits once, persists ID before polling, localizes and charges exactly 2 yuan', async () => {
    enable();
    vi.stubGlobal('fetch', vi.fn(async (url: any, init: any) => {
      if (init?.method === 'POST') {
        expect(url).toBe(base + '/v1/videos');
        expect(JSON.parse(init.body)).toEqual({ model: MODEL, prompt: '海边漫步', duration: 15, aspect_ratio: '21:9' });
        return Response.json({ id: taskId, status: 'queued' });
      }
      expect(JSON.parse(record().metadata)).toMatchObject({ upstreamTaskId: taskId, channelId });
      expect(url).toBe(base + '/v1/videos/' + taskId);
      return Response.json({ id: taskId, status: 'completed', progress: '100%' });
    }));
    await handleSpecificationGeneration(request(), response(), 'video');
    expect(record()).toMatchObject({ status: 'completed', cost: 2, resultUrl: '/uploads/h3.mp4' });
    expect(balance()).toBe(98); expect(fetch).toHaveBeenCalledTimes(2);
    expect(downloadAndLocalizeVideo).toHaveBeenCalledWith(base + '/v1/videos/' + taskId + '/content', taskId, MODEL, channelId, null, expect.any(Function));
  });
  it('batch validation uses the registered model limits rather than legacy defaults', () => {
    const input = { model: MODEL, resolution: '2K', aspect_ratio: '21:9', video_length: 15, autoRetry: false, maxRetries: 0,
      creatives: [{ prompt: '测试', count: 1, reference_images: Array(9).fill('https://cdn.example/image.png'),
        reference_videos: Array(3).fill('https://cdn.example/video.mp4'), audio_urls: Array(3).fill('https://cdn.example/audio.mp3') }] };
    expect(validateBatchInput(input).creatives[0].reference_images).toHaveLength(9);
    expect(() => validateBatchInput({ ...input, creatives: [{ ...input.creatives[0], reference_images: Array(10).fill('https://cdn.example/image.png') }] })).toThrow();
  });
  const duplicate = { code: 'duplicate_failed_request', message: '相同任务之前已经失败过，请修改参数或参考素材后重试' };
  function adminTrace() {
    const row: {id:number;type:string;siYueTianTrace?:SiYueTianSubmissionTrace} = {id:record().id, type:'video'};
    attachAdminSiYueTianTraces(sqlite, [row]);
    return row.siYueTianTrace;
  }
  it('distinguishes two identical POSTs from reusing one local order and never logs the request body', async () => {
    enable();
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    const upstream = vi.fn(async () => {
      expect(adminTrace()?.stage).toBe('dispatch_started');
      return Response.json({ ...duplicate, detail:'untrusted body', request_id:'test-only-key' },
        {status:400, headers:{'x-request-id':'req-18899'}});
    });
    vi.stubGlobal('fetch', upstream);
    const ids = [];
    for (let i=0; i<2; i++) {
      await handleSpecificationGeneration(request({prompt:'private prompt'}), response(), 'video');
      ids.push(record().id);
      expect(adminTrace()).toMatchObject({stage:'rejected', endpoint:base+'/v1/videos', httpStatus:400,
        code:'duplicate_failed_request', requestId:'req-18899', elapsedMs:expect.any(Number)});
      expect(record().metadata).not.toContain('req-18899');
      expect(record().status).toBe('failed');
    }
    expect(new Set(ids).size).toBe(2);
    noteSiYueTianReplay(sqlite, record().id);
    expect(adminTrace()).toMatchObject({stage:'rejected',replayCount:1, lastReplayAt:expect.any(String)});
    expect(balance()).toBe(100);
    expect(upstream).toHaveBeenCalledTimes(2);
    const events = log.mock.calls.filter(([tag]) => tag === '[siyuetian-submit]');
    expect(events.map(([,data]) => JSON.parse(data).stage)).toEqual([
      'dispatch_started','rejected','billing','dispatch_started','rejected','billing','api_replay',
    ]);
    expect(JSON.parse(events[2][1]).state).toBe('refunded');
    expect(JSON.stringify(events)).not.toMatch(/test-only-key|private prompt|untrusted body|Authorization/);
  });
  it('keeps refunds operational even if the diagnostics table cannot be written', async () => {
    enable();
    sqlite.exec('DROP TABLE IF EXISTS siyuetian_video_trace; CREATE TABLE siyuetian_video_trace (unavailable INTEGER)');
    try {
      vi.stubGlobal('fetch',vi.fn(async () => Response.json(duplicate, {status:400})));
      await handleSpecificationGeneration(request(), response(), 'video');
      expect(record()).toMatchObject({status:'failed', cost:0});
      expect(balance()).toBe(100); expect(fetch).toHaveBeenCalledOnce();
    } finally { sqlite.exec('DROP TABLE siyuetian_video_trace'); }
  });
  it('shows local submission guard refusal without implying a request was made', async () => {
    enable(); vi.stubGlobal('fetch',vi.fn());
    vi.spyOn(guard,'claimVideoSubmission').mockImplementationOnce(() => { throw new Error('本地提交保护'); });
    await handleSpecificationGeneration(request(), response(), 'video');
    expect(fetch).not.toHaveBeenCalled();
    expect(adminTrace()).toMatchObject({stage:'local_block',localReason:'submission_guard'});
    expect(adminTrace()?.httpStatus).toBeUndefined();
  });
  it('redacts secret-bearing fields and separates non-JSON responses from disconnects', async () => {
    enable();
    vi.stubGlobal('fetch',vi.fn(async () => new Response('<html>private content</html>', {
      status:502,headers:{'x-request-id':'ref-test-only-key'}})));
    await handleSpecificationGeneration(request(),response(),'video');
    expect(adminTrace()).toMatchObject({stage:'response_unreadable',httpStatus:502});
    expect(JSON.stringify(adminTrace())).not.toMatch(/private content|test-only-key/);
    expect(balance()).toBe(98);
  });
  it.each(['404 page not found', '404 page not found\n'])('ends the observed plain-text POST router 404, retains diagnostics and refunds once: %j', async body => {
    enable();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, {status:404, headers:{'x-request-id':'req-router-404'}})));
    const res = response();
    await handleSpecificationGeneration(request(), res, 'video');
    const meta = JSON.parse(record().metadata);
    expect(record()).toMatchObject({status:'failed',cost:0});
    expect(meta).toMatchObject({requiresReview:false,reviewKind:null,billingStatus:'refunded',videoSubmissionState:'rejected',
      siYueTianRejection:{kind:'route_not_found',attempt:meta.videoSubmissionAttempt,httpStatus:404}});
    expect(meta.error).toContain('HTTP 404 request_id=req-router-404：404 page not found');
    expect(meta.error).not.toContain('待核实');
    expect(videoReviewKind(meta)).toBeNull();
    expect(adminTrace()).toMatchObject({stage:'rejected',httpStatus:404,requestId:'req-router-404'});
    expect(res.write.mock.calls.some(([text]:[string]) => text.includes('"type":"error"') && text.includes('404 page not found'))).toBe(true);
    finalizeFailedSpecificationTask(record().id, 'duplicate finalization');
    resumeSpecificationTasks(); resumeSpecificationTasks();
    expect(balance()).toBe(100); expect(fetch).toHaveBeenCalledOnce();
    expect(sqlite.prepare('SELECT state,actual FROM billing_reservations WHERE id=?').get(meta.billingReservationId))
      .toEqual({state:'refunded',actual:0});
  });
  it.each([
    [404,'<html>404 page not found</html>',{}], [404,'404 page not found; status=queued',{}],
    [200,'404 page not found',{}], [502,'404 page not found',{}], [404,'',{}],
    [404,'404 page not found',{'x-task-id':taskId}], [404,'404 page not found',{location:'/v1/videos/'+taskId}],
  ] as const)('does not infer rejection from ambiguous non-JSON response %#', async (status, body, headers) => {
    enable();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body,{status,headers})));
    await handleSpecificationGeneration(request(), response(), 'video');
    resumeSpecificationTasks(); resumeSpecificationTasks();
    expect(JSON.parse(record().metadata)).toMatchObject({requiresReview:true,billingStatus:'review',videoSubmissionState:'unknown'});
    expect(JSON.parse(record().metadata).siYueTianRejection).toBeUndefined();
    expect(balance()).toBe(98); expect(fetch).toHaveBeenCalledOnce();
  });
  it('does not refund an incomplete 404 body even when its received prefix matches the router message', async () => {
    enable();
    const broken = {status:404,headers:new Headers(),text:async () => {throw new Error('socket closed after 404 page not found');}};
    vi.stubGlobal('fetch', vi.fn(async () => broken));
    await handleSpecificationGeneration(request(), response(), 'video');
    expect(JSON.parse(record().metadata).requiresReview).toBe(true);
    expect(adminTrace()?.stage).toBe('transport_error');
    expect(balance()).toBe(98); expect(fetch).toHaveBeenCalledOnce();
  });
  it('persists and polls a JSON task receipt returned with HTTP 404', async () => {
    enable();
    vi.stubGlobal('fetch', vi.fn(async (_url:any,init:any) => init?.method === 'POST'
      ? Response.json({id:taskId,status:'queued'}, {status:404}) : Response.json({id:taskId,status:'completed'})));
    await handleSpecificationGeneration(request(), response(), 'video');
    expect(record()).toMatchObject({status:'completed',cost:2});
    expect(JSON.parse(record().metadata)).toMatchObject({upstreamTaskId:taskId,videoSubmissionState:'accepted'});
    expect(balance()).toBe(98); expect(fetch).toHaveBeenCalledTimes(2);
  });
  it.each(['none','attempt','receipt','ledger','refund_error'] as const)('recovers only this POST rejection against its original reservation after restart: %s', async conflict => {
    enable();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('404 page not found',{status:404})));
    const refund = vi.spyOn(BalanceService,'refundToSource').mockImplementationOnce(() => {throw new Error('simulated shutdown before refund');});
    await handleSpecificationGeneration(request(), response(), 'video');
    refund.mockRestore();
    const row = record(), meta = JSON.parse(row.metadata);
    expect(balance()).toBe(98);
    expect(meta.siYueTianRejection).toMatchObject({kind:'route_not_found',attempt:meta.videoSubmissionAttempt});
    // Simulate the durable rejection / unrefunded ledger left by a process exit.
    Object.assign(meta,{requiresReview:false,reviewKind:null,refundPending:false,billingStatus:'reserved'});
    if (conflict === 'attempt') meta.videoSubmissionAttempt = 'a-different-post';
    if (conflict === 'receipt') persistVideoSubmissionReceipt({contentId:row.id,upstreamTaskId:taskId,channelId,channelApiKeyId:null,provider:'openai'});
    if (conflict === 'ledger') sqlite.prepare('UPDATE billing_reservations SET amount=3 WHERE id=?').run(meta.billingReservationId);
    sqlite.prepare("UPDATE contents SET status='processing',metadata=? WHERE id=?").run(JSON.stringify(meta),row.id);
    if (conflict === 'refund_error') vi.spyOn(BalanceService,'refundToSource').mockImplementation(() => {throw new Error('refund unavailable');});
    resumeSpecificationTasks(); resumeSpecificationTasks();
    if (conflict === 'none') {
      expect(record()).toMatchObject({status:'failed',cost:0}); expect(balance()).toBe(100);
      expect(JSON.parse(record().metadata)).toMatchObject({requiresReview:false,billingStatus:'refunded'});
    } else {
      expect(JSON.parse(record().metadata).requiresReview).toBe(true); expect(balance()).toBe(98);
      expect(record().status).not.toBe('failed');
      if (['ledger','refund_error'].includes(conflict)) expect(JSON.parse(record().metadata).reviewKind).toBe('settlement');
    }
    expect(fetch).toHaveBeenCalledOnce();
  });
  it.each([duplicate, { error_code: duplicate.code, error_message: duplicate.message },
    { error: duplicate, data: {} }, { error: duplicate }])('refunds a refused duplicate submission exactly once %#', async body => {
    enable();
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(body, { status: 400 })));
    await handleSpecificationGeneration(request(), response(), 'video');
    expect(record()).toMatchObject({ status: 'failed', cost: 0 });
    const meta = JSON.parse(record().metadata);
    expect(meta).toMatchObject({requiresReview: false, billingStatus: 'refunded', videoSubmissionState: 'rejected'});
    expect(meta.error).toContain('HTTP 400 code=duplicate_failed_request');
    expect(meta.error).toContain(duplicate.message);
    expect(meta.error).not.toContain('待核实');
    resumeSpecificationTasks(); resumeSpecificationTasks();
    expect(fetch).toHaveBeenCalledOnce();
    expect(balance()).toBe(100);
    expect(sqlite.prepare('SELECT state,actual FROM billing_reservations WHERE id=?').get(meta.billingReservationId))
      .toEqual({state: 'refunded', actual: 0});
  });
  it.each([
    [400, {error: duplicate, status: 'queued'}],
    [400, {...duplicate, data: {task_id: 'opaque-id'}}],
    [400, {error: duplicate, submission_uncertain: true}],
    [400, {...duplicate, code: 'unknown_code'}],
    [502, duplicate],
  ] as const)('retains conflicting or ambiguous submission %# without retry', async (status, body) => {
    enable();
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(body, {status})));
    await handleSpecificationGeneration(request(), response(), 'video');
    resumeSpecificationTasks();
    expect(JSON.parse(record().metadata).requiresReview).toBe(true);
    expect(balance()).toBe(98); expect(fetch).toHaveBeenCalledOnce();
  });
  it('polls the original task if a duplicate error also carries a valid receipt', async () => {
    enable();
    vi.stubGlobal('fetch', vi.fn(async (_url: any, init: any) => init.method === 'POST'
      ? Response.json({error: duplicate, task_id: taskId}, {status: 400})
      : Response.json({id: taskId, status: 'completed'})));
    await handleSpecificationGeneration(request(), response(), 'video');
    expect(JSON.parse(record().metadata).videoId).toBe(taskId);
    expect(record().status).toBe('completed');
    expect(balance()).toBe(98); expect(fetch).toHaveBeenCalledTimes(2);
  });
  it.each([200, 400, 451])('ends an explicit error envelope (HTTP %s) and keeps its cause', async httpStatus => {
    enable(); vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { code: 'rejected_input', message: '输入被拒绝' } }, { status: httpStatus })));
    await handleSpecificationGeneration(request(), response(), 'video');
    expect(record()).toMatchObject({ status: 'failed', cost: 0 });
    expect(JSON.parse(record().metadata).error).toContain('rejected_input');
    expect(balance()).toBe(100); expect(fetch).toHaveBeenCalledOnce();
  });
  it('API service returns a local asynchronous handle while the same executor completes', async () => {
    enable(); completed(); const res = response();
    const token = { id: 1, userId: 1, allowedModels: [] };
    await handleSpecificationGeneration(request(), res, 'video', { token, reserve: amount => reserveUserCharge(1, amount, 'api_test') });
    expect(res.body).toMatchObject({ model: MODEL, status: 'processing', phase: 'submitting', id: expect.stringMatching(/^task_\d+$/) });
    await vi.waitFor(() => expect(record().status).toBe('completed'));
    expect(record().cost).toBe(2); expect(balance()).toBe(98);
  });
  it.each(['references', 'frames'])('forwards all %s with image-ratio semantics', async mode => {
    enable(); completed();
    vi.spyOn(referenceValidation, 'validateAndNormalizeImageReferences').mockImplementation(async images => images);
    const images = Array.from({ length: 9 }, (_, i) => `https://cdn.example/${i}.png`);
    const videos = Array.from({ length: 3 }, (_, i) => `https://cdn.example/${i}.mp4`);
    const audios = Array.from({ length: 3 }, (_, i) => `https://cdn.example/${i}.mp3`);
    const body = mode === 'references' ? { reference_images: images, video_urls: videos, audio_urls: audios }
      : { first_frame: images[0], last_frame: images[1] };
    await handleSpecificationGeneration(request(body), response(), 'video');
    expect(record()?.status).toBe('completed');
    const payload = JSON.parse((vi.mocked(fetch).mock.calls[0][1] as any).body);
    expect(payload.aspect_ratio).toBeUndefined();
    expect(payload).toEqual(mode === 'references'
      ? { model: MODEL, prompt: '海边漫步', duration: 15, image_refs: images, video_refs: videos, audio_refs: audios }
      : { model: MODEL, prompt: '海边漫步', duration: 15, first_frame: images[0], last_frame: images[1] });
  });
  it.each([false, true])('ends immediate terminal failure with ID=%s and refunds once', async withId => {
    enable(); vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...(withId ? { id: taskId } : {}),
      status: 'failed', error: { code: 'invalid_request', message: '素材格式错误' } })));
    await handleSpecificationGeneration(request(), response(), 'video');
    expect(record()).toMatchObject({ status: 'failed', cost: 0 });
    expect(JSON.parse(record().metadata)).toMatchObject({ billingStatus: 'refunded', error: expect.stringContaining('素材格式错误') });
    if (withId) expect(JSON.parse(record().metadata).upstreamTaskId).toBe(taskId);
    resumeSpecificationTasks(); resumeSpecificationTasks();
    expect(balance()).toBe(100); expect(fetch).toHaveBeenCalledOnce();
  });
  it('recovers a task ID returned alongside 502 instead of resubmitting or refunding', async () => {
    enable(); vi.stubGlobal('fetch', vi.fn(async (_url: any, init: any) => init?.method === 'POST'
      ? Response.json({ id: taskId, status: 'queued' }, { status: 502 }) : Response.json({ id: taskId, status: 'completed' })));
    await handleSpecificationGeneration(request(), response(), 'video');
    expect(record().status).toBe('completed'); expect(balance()).toBe(98); expect(fetch).toHaveBeenCalledTimes(2);
  });
  it.each(['missing_id', 'disconnect'])('does not repeat an uncertain submission: %s', async mode => {
    enable(); vi.stubGlobal('fetch', vi.fn(async () => {
      if (mode === 'disconnect') throw new TypeError('fetch failed');
      return Response.json({ status: 'queued' });
    }));
    await handleSpecificationGeneration(request(), response(), 'video');
    expect(adminTrace()?.stage).toBe(mode === 'disconnect' ? 'transport_error' : 'response_uncertain');
    expect(JSON.parse(record().metadata).requiresReview).toBe(true);
    resumeSpecificationTasks(); resumeSpecificationTasks();
    expect(fetch).toHaveBeenCalledOnce(); expect(balance()).toBe(98);
  });
  it('temporary query 404 retains the original task and charge, then completes', async () => {
    enable(); vi.useFakeTimers(); let reads = 0;
    vi.stubGlobal('fetch', vi.fn(async (_url: any, init: any) => init?.method === 'POST'
      ? Response.json({ id: taskId }) : ++reads === 1 ? new Response('404 page not found', { status: 404 })
        : Response.json({ id: taskId, status: 'completed' })));
    const pending = handleSpecificationGeneration(request(), response(), 'video');
    await vi.advanceTimersByTimeAsync(100);
    expect(record().status).toBe('processing'); expect(balance()).toBe(98);
    await vi.advanceTimersByTimeAsync(12_100); await pending;
    expect(record().status).toBe('completed'); expect(fetch).toHaveBeenCalledTimes(3);
  });
  it('a confirmed failed query ends the original task and refunds once', async () => {
    enable(); vi.stubGlobal('fetch', vi.fn(async (_url: any, init: any) => Response.json(init?.method === 'POST'
      ? { taskId, status: 'queued' } : { id: taskId, status: 'failed', error: { code: 'generation_failed', message: '生成失败原因' } })));
    await handleSpecificationGeneration(request(), response(), 'video');
    expect(record()).toMatchObject({ status: 'failed', cost: 0 });
    expect(JSON.parse(record().metadata).error).toContain('generation_failed');
    resumeSpecificationTasks(); resumeSpecificationTasks(); expect(balance()).toBe(100); expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('resumes the original task after a polling window instead of placing it in permanent review', async () => {
    enable(); vi.useFakeTimers(); let reads = 0;
    vi.stubGlobal('fetch', vi.fn(async (_url: any, init: any) => {
      if (init?.method === 'POST') return Response.json({ id: taskId });
      if (++reads === 1) {
        vi.setSystemTime(Date.now() + 2 * 60 * 60_000);
        return Response.json({ id: taskId, status: 'in_progress', progress: '90%' });
      }
      return Response.json({ id: taskId, status: 'completed' });
    }));
    const pending = handleSpecificationGeneration(request(), response(), 'video');
    await vi.advanceTimersByTimeAsync(8_100); await pending;
    expect(record().status).toBe('processing'); expect(JSON.parse(record().metadata).requiresReview).not.toBe(true);
    resumeSpecificationTasks(); expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_100); resumeSpecificationTasks();
    await vi.advanceTimersByTimeAsync(100);
    expect(record().status).toBe('completed'); expect(fetch).toHaveBeenCalledTimes(3); expect(balance()).toBe(98);
  });
  it('retries saving the original completed result without querying or generating again', async () => {
    enable(); vi.useFakeTimers();
    vi.mocked(downloadAndLocalizeVideo).mockRejectedValueOnce(new Error('temporary storage error'));
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: taskId, status: 'completed' })));
    const pending = handleSpecificationGeneration(request(), response(), 'video');
    await vi.advanceTimersByTimeAsync(100); expect(record().status).toBe('processing');
    await vi.advanceTimersByTimeAsync(8_100); await pending;
    expect(record().status).toBe('completed'); expect(fetch).toHaveBeenCalledOnce(); expect(balance()).toBe(98);
  });
  it('restart recovery only queries the persisted original task', async () => {
    const id = Number(db.insert(contents).values({ userId: 1, type: 'video', modelId: MODEL, title: '恢复', status: 'processing', cost: 2,
      metadata: JSON.stringify({ managedSpecification: true, channelId, videoId: taskId, upstreamTaskId: taskId, actualModel: MODEL, requestedModel: MODEL, reservedCost: 2, count: 1 }) }).run().lastInsertRowid);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: taskId, status: 'completed' })));
    resumeSpecificationTasks(); resumeSpecificationTasks();
    await vi.waitFor(() => expect(db.select().from(contents).where(eq(contents.id, id)).get()?.status).toBe('completed'));
    expect(fetch).toHaveBeenCalledOnce(); expect(vi.mocked(fetch).mock.calls[0][1]?.method).not.toBe('POST');
    expect(balance()).toBe(100);
  });
  it('administrator inspection uses the same succeeded normalization and content endpoint', async () => {
    const id = Number(db.insert(contents).values({ userId: 1, type: 'video', modelId: MODEL, title: '检查', status: 'processing',
      metadata: JSON.stringify({ managedSpecification: true, channelId, videoId: taskId, actualModel: MODEL }) }).run().lastInsertRowid);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: taskId, status: 'succeeded', progress: '100%' })));
    expect(await VideoRecoveryService.inspect(id)).toMatchObject({ status: 'completed', upstreamResultUrl: base + '/v1/videos/' + taskId + '/content' });
    expect(balance()).toBe(100); expect(fetch).toHaveBeenCalledOnce();
  });
});
