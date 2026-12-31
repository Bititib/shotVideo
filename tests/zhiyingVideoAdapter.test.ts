import { decemberRows, full26Row, primeRow } from './helpers/zhiyingDecemberModels.js';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createZhiyingVideo, fetchZhiyingVideoContent, pollZhiyingVideo, prepareZhiyingVideo } from '../server/services/zhiyingVideoAdapter.js';
import { downloadPublicMedia } from '../server/services/publicImageDownload.js';
import { probeVideoBufferDuration, probeAudioBufferDuration } from '../server/services/videoDurationProbe.js';
import type { ZhiyingModelProfile } from '../shared/zhiyingModelConfiguration.js';
import { defaultRoutingLimits } from '../shared/modelRouting.js';
import { signedMediaUrl } from '../server/services/mediaSignature.js';
import { documentedZhiyingRows } from './helpers/zhiyingDocumentedModels.js';
import { novemberZhiyingRows } from './helpers/zhiyingNovemberModels.js';
import { zhiyingCatalogProfile } from '../server/services/zhiyingCatalogProfile.js';

vi.mock('../server/services/publicImageDownload.js', () => ({ downloadPublicMedia: vi.fn() }));
vi.mock('../server/services/videoDurationProbe.js', () => ({ probeVideoBufferDuration: vi.fn(), probeAudioBufferDuration: vi.fn() }));
const channel = { baseUrl: 'https://zhiyingai.xyz/v1', apiKey: 'example-private-channel-key', type: 'zhiying' };
const createData = { model: 'sd-2.5-fullblood-line2' as const, prompt: '海浪', duration: 30, resolution: '720p', aspect_ratio: '16:9' };
const id = 'video_original_123', key = 'request-original-123';
const request = vi.fn<typeof fetch>();
const json = (raw: unknown, status = 200) => Response.json(raw, { status });
const create = () => createZhiyingVideo(channel, createData, key);
const cdn = 'https://cdn.example.test/asset.mp4?signature=x&expires=17';
const img = Buffer.from([137,80,78,71,13,10,26,10,0]);
const video = Buffer.from([0,0,0,24,102,116,121,112,105,115,111,109]);
const inline = (mime: string, buf: Buffer) => 'data:' + mime + ';base64,' + buf.toString('base64');

beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal('fetch', request); });
afterEach(() => vi.unstubAllGlobals());

it('validates Prime adaptive and uploaded bytes using the saved catalog, before creation', async () => {
  const profile = zhiyingCatalogProfile(primeRow);
  expect(profile.fileMaxBytes).toEqual({ image: 29999999, video: 33554432, audio: 15000000 });
  expect(profile.imagesTotalBytes).toBe(52428800);
  const data = { model: primeRow.id, prompt: 'a calm ocean' };
  await expect(prepareZhiyingVideo(channel, { ...data, input: { ratio: 'adaptive' } }, { profile })).rejects.toThrow(/参考视频/);
  expect(request).not.toHaveBeenCalled();
  request.mockImplementation(async () => json({ id: 'file_abcdefghijklmnop' }, 201));
  vi.mocked(probeVideoBufferDuration).mockResolvedValue(2);
  expect(await prepareZhiyingVideo(channel, { ...data, input: { ratio: 'adaptive', videos: [inline('video/mp4', video)] } },
    { profile })).toMatchObject({ aspect_ratio: 'adaptive', duration: 45, reference_videos: ['file_abcdefghijklmnop'] });
  const small = zhiyingCatalogProfile({ ...primeRow, reference_limits_bytes: { ...primeRow.reference_limits_bytes, images_total: img.length } });
  await expect(prepareZhiyingVideo(channel, { ...data, input: { images: Array(2).fill(inline('image/png', img)) } },
    { profile: small })).rejects.toThrow(/图片合计大小/);
  expect(request.mock.calls.every(([url]) => String(url).endsWith('/v1/files'))).toBe(true);
});

it('honors structured media limits for new IDs and never infers extra wire fields from video support', async () => {
  const row = { ...primeRow, id: 'muse', create_endpoint: '/v1/generations', status_endpoint: '/v1/generations/{task_id}',
    content_endpoint: undefined, reference_video_duration_min: 3, reference_video_duration_max: 5,
    reference_video_duration_total_max: 7, reference_audio_total_max_seconds: 19 };
  const profile = zhiyingCatalogProfile(row);
  expect(profile.audioDurationTotalMax).toBe(19);
  const prepare = (count: number) => prepareZhiyingVideo(channel, { model: row.id, prompt: 'sea',
    input: { videos: Array(count).fill(inline('video/mp4', video)) } }, { profile });
  request.mockImplementation(async () => json({ id: 'file_abcdefghijklmnop' }, 201));
  vi.mocked(probeVideoBufferDuration).mockResolvedValueOnce(2).mockResolvedValueOnce(6).mockResolvedValue(4);
  await expect(prepare(1)).rejects.toThrow(/少于 3 秒/);
  await expect(prepare(1)).rejects.toThrow(/超过 5 秒/);
  await expect(prepare(2)).rejects.toThrow(/超过 7 秒/);
  expect(await prepare(1)).not.toHaveProperty('reference_video_duration_total');
});

it('fits website images to the live catalog before /files and keeps the same ordered file IDs', async () => {
  const profile = zhiyingCatalogProfile(full26Row);
  profile.fileMaxBytes.image = 16_384;
  profile.imageFormats = ['webp'];
  profile.totalBytes = 24_576;
  const images = await Promise.all([256, 128].map(async width => inline('image/png',
    await sharp(randomBytes(width * 180 * 3), { raw: { width, height: 180, channels: 3 } }).png().toBuffer())));
  const data = { model: full26Row.id, prompt: '海浪', input: { images } };
  await expect(prepareZhiyingVideo(channel, data, { profile })).rejects.toThrow(/超过大小限制/);
  expect(request).not.toHaveBeenCalled();
  const files: File[] = [];
  request.mockImplementation(async (url, init) => {
    expect(url).toBe('https://zhiyingai.xyz/v1/files');
    files.push((init!.body as FormData).get('file') as File);
    return json({ id: 'file_abcdefghijklmnop' + files.length }, 201);
  });
  const payload = await prepareZhiyingVideo(channel, data, { profile, website: true });
  expect(payload.reference_images).toEqual(['file_abcdefghijklmnop1', 'file_abcdefghijklmnop2']);
  expect(files[0].size + files[1].size).toBeLessThanOrEqual(24576);
  for (const [i, file] of files.entries()) {
    expect(file.size).toBeLessThanOrEqual(16384);
    expect(file.type).toBe('image/webp');
    const meta = await sharp(Buffer.from(await file.arrayBuffer())).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width! > meta.height!).toBe(i === 0);
  }
});

it('uses the 2.6 full file limits, 12 references, native task receipt and original status path', async () => {
  const profile = zhiyingCatalogProfile(full26Row);
  expect(profile.fileMaxBytes).toEqual({image:29999999,video:33554432,audio:15000000});
  expect(profile.limits.maxReferences).toBe(30);
  const model=full26Row.id, task_id='video_sd26f1_abcdefghijklmnopqrstuvwx';
  const images=Array.from({length:10},(_,i)=>inline('image/png',Buffer.concat([img,Buffer.from([i])])));
  const input={images,videos:[inline('video/mp4',video)],audios:[inline('audio/mpeg',Buffer.from('ID3audio'))]};
  vi.mocked(probeVideoBufferDuration).mockResolvedValue(30);
  vi.mocked(probeAudioBufferDuration).mockResolvedValue(30);
  let seq=0;
  request.mockImplementation(async()=>json({id:'file_abcdefghijklmnop'+ ++seq},201));
  const payload=await prepareZhiyingVideo(channel,{model,prompt:'sea',input},{profile});
  expect(payload).toMatchObject({model,resolution:'720p',duration:30,aspect_ratio:'16:9'});
  expect(payload.reference_images).toHaveLength(10);
  expect(payload.reference_videos).toEqual(['file_abcdefghijklmnop11']);
  expect(payload.reference_audios).toEqual(['file_abcdefghijklmnop12']);
  expect(payload).not.toHaveProperty('reference_video_duration_total');
  request.mockResolvedValueOnce(json({task_id,status:'queued'},202));
  const task=await createZhiyingVideo(channel,payload,key,model,profile.transport);
  expect(task.taskId).toBe(task_id);
  expect(request.mock.calls.at(-1)![0]).toBe('https://zhiyingai.xyz'+full26Row.create_endpoint);
  request.mockResolvedValueOnce(json({id:task_id,task_id,status:'succeeded',result_url:cdn}));
  expect(await pollZhiyingVideo(channel,task.taskId,model,profile.transport)).toMatchObject({status:'completed',resultUrl:cdn});
  expect(request.mock.calls.at(-1)![0]).toBe('https://zhiyingai.xyz'+full26Row.create_endpoint+'/'+task_id);
  request.mockResolvedValueOnce(json({id:'another',task_id,status:'queued'},202));
  await expect(createZhiyingVideo(channel,payload,key,model,profile.transport)).rejects.toMatchObject({uncertain:true});
  vi.mocked(probeVideoBufferDuration).mockResolvedValue(1.99);
  await expect(prepareZhiyingVideo(channel,{model,prompt:'sea',input:{videos:input.videos}},{profile})).rejects.toThrow('少于 2 秒');
});

it.each(novemberZhiyingRows)('uploads and submits $id without unsupported optional fields', async row => {
  const profile = zhiyingCatalogProfile(row);
  vi.mocked(probeVideoBufferDuration).mockResolvedValue(15);
  request.mockImplementation(async () => json({ id: 'file_abcdefghijklmnop' }, 201));
  const payload = await prepareZhiyingVideo(channel, { model: row.id, prompt: 'sea', input: {
    resolution: row.default_resolution, ratio: row.id.startsWith('fast-') ? 'adaptive' : '16:9',
    images: [inline('image/png', img)], videos: [inline('video/mp4', video)], audios: [inline('audio/mpeg', Buffer.from('ID3voice'))],
  } }, { profile });
  expect(payload).toEqual({ model: row.id, prompt: 'sea', duration: row.default_duration,
    resolution: row.default_resolution, aspect_ratio: row.id.startsWith('fast-') ? 'adaptive' : '16:9',
    reference_images: ['file_abcdefghijklmnop'], reference_videos: ['file_abcdefghijklmnop'], reference_audios: ['file_abcdefghijklmnop'] });
  request.mockResolvedValueOnce(json({ id, model: row.id, object: 'video', status: 'queued' }, 202));
  expect(await createZhiyingVideo(channel, payload, key, row.id)).toMatchObject({ taskId: id });
  expect(JSON.parse(String(request.mock.calls.at(-1)![1]!.body))).toEqual(payload);
  request.mockResolvedValueOnce(json({ id, model: row.id, object: 'video', status: 'succeeded', result_url: cdn }));
  expect(await pollZhiyingVideo(channel, id, row.id)).toMatchObject({ status: 'completed', resultUrl: cdn });
});

it.each([[1], [16], [8, 8], [NaN]].map(seconds => ({ seconds })))('rejects invalid H3 reference durations $seconds before creating a generation', async ({ seconds }) => {
  const profile = zhiyingCatalogProfile(novemberZhiyingRows[0]);
  for (const value of seconds) vi.mocked(probeVideoBufferDuration).mockResolvedValueOnce(value);
  request.mockImplementation(async () => json({ id: 'file_abcdefghijklmnop' }, 201));
  await expect(prepareZhiyingVideo(channel, { model: 'minimax-h3-line1', prompt: 'sea',
    input: { videos: seconds.map(() => inline('video/mp4', video)) } }, { profile })).rejects.toMatchObject({ confirmedFailure: true });
  expect(request.mock.calls.every(([url]) => String(url).endsWith('/v1/files'))).toBe(true);
});

it.each(documentedZhiyingRows)('submits documented $id with its own uploaded references and supported fields', async row => {
  const profile = zhiyingCatalogProfile({ ...row, create_endpoint: undefined });
  const dedicated = row.id === 'seedance-2.5-dedicated-line1';
  request.mockImplementation(async () => json({ id: 'file_abcdefghijklmnop' }, 201));
  vi.mocked(probeVideoBufferDuration).mockResolvedValueOnce(2.5);
  const payload = await prepareZhiyingVideo(channel, { model: row.id, prompt: 'sea',
    input: { images: [inline('image/png', img)], ...(dedicated ? { videos: [inline('video/mp4', video)], resolution: '480p' } : {}) } }, { profile });
  expect(payload).toMatchObject({ model: row.id, duration: row.default_duration,
    resolution: dedicated ? '480p' : '720p', reference_images: ['file_abcdefghijklmnop'] });
  if (dedicated) expect(payload.reference_video_duration_total).toBe(2.5);
  else {
    expect(payload.reference_videos).toBeUndefined(); expect(payload.reference_audios).toBeUndefined();
    expect(payload.reference_video_duration_total).toBeUndefined();
    expect(profile.fileMaxBytes).toEqual({ image: 31457280, video: 0, audio: 0 });
    const count = request.mock.calls.length;
    await expect(prepareZhiyingVideo(channel, { model: row.id, prompt: 'sea', input: { videos: [inline('video/mp4', video)] } }, { profile })).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(count);
  }
  request.mockResolvedValueOnce(json({ id, model: row.id, object: 'video', status: 'queued' }, 202));
  expect(await createZhiyingVideo(channel, payload, key, row.id)).toMatchObject({ taskId: id });
  request.mockResolvedValueOnce(json({ id, model: row.id, object: 'video', status: 'succeeded', result_url: cdn }));
  expect(await pollZhiyingVideo(channel, id, row.id)).toMatchObject({ status: 'completed', resultUrl: cdn });
});

it.each([
  ['https://zhiyingai.org', 'sd-2.5-fullblood'],
  ['https://zhiyingai.org/v1/', 'sd-2.5-fullblood-line2'],
])('uses the configured new host throughout upload, create, query and download: %s %s', async (baseUrl, model) => {
  const migrated = { ...channel, baseUrl };
  request.mockResolvedValueOnce(json({ id: 'file_abcdefghijklmnop' }, 201));
  const payload = await prepareZhiyingVideo(migrated, { model, prompt: '海浪', input: { images: [inline('image/png', img)] } });
  request.mockResolvedValueOnce(json({ id, model, status: 'queued', object: 'video' }, 202));
  expect(await createZhiyingVideo(migrated, payload, key)).toMatchObject({ taskId: id });
  const result = '/v1/generations/' + id + '/content?token=a%2Fb';
  request.mockResolvedValueOnce(json({ id, model, status: 'succeeded', result_url: result }));
  const task = await pollZhiyingVideo(migrated, id, model);
  expect(task.resultUrl).toBe('https://zhiyingai.org' + result);
  vi.mocked(downloadPublicMedia).mockResolvedValueOnce(video);
  expect(await fetchZhiyingVideoContent(migrated, id, task.resultUrl, model)).toEqual(video);
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    'https://zhiyingai.org/v1/files', 'https://zhiyingai.org/v1/generations', 'https://zhiyingai.org/v1/generations/' + id,
  ]);
  for (const [, init] of request.mock.calls) {
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer ' + channel.apiKey);
    expect(init?.redirect).toBe('error');
  }
  expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toMatchObject({ model, reference_images: ['file_abcdefghijklmnop'] });
  expect(new Headers(request.mock.calls[1][1]?.headers).get('Idempotency-Key')).toBe(key);
  expect(vi.mocked(downloadPublicMedia).mock.calls[0][0]).toBe(task.resultUrl);
  expect(JSON.stringify(vi.mocked(downloadPublicMedia).mock.calls)).not.toContain(channel.apiKey);
});

it('keeps same key and exactly the same JSON for an idempotent replay', async () => {
  request.mockImplementation(async () => json({ id, status:'queued', object:'video', cost_points:498 }, 202));
  await expect(create()).resolves.toMatchObject({taskId:id, status:'pending', upstreamStatus:'queued', costPoints:498});
  await create();
  for (const [url, init] of request.mock.calls) {
    expect(url).toBe('https://zhiyingai.xyz/v1/generations');
    expect(init?.redirect).toBe('error');
    expect(new Headers(init?.headers).get('Idempotency-Key')).toBe(key);
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer ' + channel.apiKey);
    expect(JSON.parse(String(init?.body))).toEqual(createData);
  }
});
it('sends only the two configured models to the configured official host', async () => {
  await expect(createZhiyingVideo(channel, {...createData, model:'wan3.0' as any}, key)).rejects.toMatchObject({confirmedFailure:true});
  await expect(createZhiyingVideo(channel, {...createData, model:'SD-特价' as any}, key)).rejects.toMatchObject({confirmedFailure:true});
  await expect(createZhiyingVideo(channel, createData, 'short')).rejects.toMatchObject({confirmedFailure:true});
  await expect(createZhiyingVideo({...channel,baseUrl:'https://example.test'},createData,key)).rejects.toThrow('渠道地址');
  expect(request).not.toHaveBeenCalled();
});

it('uses the configured contract for a new upstream model and measures original audio/video bytes against its combined limit', async () => {
  const profile: ZhiyingModelProfile = { limits: { ...defaultRoutingLimits(), defaultSeconds: 5, maxImages: 30, maxVideos: 30, maxAudios: 30, maxReferences: 30 },
    promptMax: 20000, videoDurationTotal: false, avDurationMax: 30, referenceMode: true, directProcessing: true,
    fileMaxBytes: { image: 33554432, video: 33554432, audio: 33554432 } };
  const audio = Buffer.from('ID3voice');
  vi.mocked(probeVideoBufferDuration).mockResolvedValue(12);
  vi.mocked(probeAudioBufferDuration).mockResolvedValue(18);
  request.mockImplementation(async () => json({ id: 'file_abcdefghijklmnop' }, 201));
  const input = { videos: [inline('video/mp4', video)], audios: [inline('audio/mpeg', audio)] };
  const payload = await prepareZhiyingVideo(channel, { model: 'sd-2.5-fullblood-line3', prompt: 'sea', input }, { profile });
  expect(payload).toMatchObject({ model: 'sd-2.5-fullblood-line3', duration: 5 });
  expect(payload.reference_video_duration_total).toBeUndefined();
  expect(probeVideoBufferDuration).toHaveBeenCalledWith(video); expect(probeAudioBufferDuration).toHaveBeenCalledWith(audio);
  vi.mocked(probeAudioBufferDuration).mockResolvedValue(19);
  await expect(prepareZhiyingVideo(channel, { model: payload.model, prompt: 'sea', input }, { profile })).rejects.toMatchObject({ confirmedFailure: true, message: expect.stringContaining('30 秒') });
  expect(request.mock.calls.every(([url]) => String(url).endsWith('/v1/files'))).toBe(true);
  request.mockResolvedValueOnce(json({ id, status: 'queued', model: payload.model, object: 'video' }, 202));
  expect(await createZhiyingVideo(channel, payload, key, payload.model)).toMatchObject({ taskId: id, status: 'pending' });
  request.mockResolvedValueOnce(json({ id, status: 'succeeded', model: 'another-model', object: 'video' }));
  await expect(pollZhiyingVideo(channel, id, payload.model)).rejects.toMatchObject({ confirmedFailure: false });
});
it.each(['review','processing','queued','created','brand_new_state'])('preserves the receipt when state=%s', async status => {
  request.mockResolvedValueOnce(json({id, status}, 202));
  const task = await create();
  expect(task.taskId).toBe(id);
  expect(task.upstreamStatus).toBe(status);
  expect(['pending','processing']).toContain(task.status);
});
it('keeps terminal evidence and sanitizes errors including key, link and cookie', async () => {
  const body = { id, status:'failed', refunded:false, charged_points:498, refunded_points:0,
    error:{code:'invalid_reference',type:'validation',message:'素材错误 '+cdn+' '+channel.apiKey+' Cookie: exposed', request_id:'req_123'} };
  request.mockResolvedValueOnce(json(body,202));
  const task = await create();
  expect(task).toMatchObject({taskId:id,status:'failed',upstreamStatus:'failed',refunded:false,chargedPoints:498,refundedPoints:0});
  for (const text of ['素材错误','invalid_reference','req_123','202']) expect(task.error).toContain(text);
  for (const text of [cdn, channel.apiKey, 'exposed']) expect(task.error).not.toContain(text);
});
it('keeps query failures separate from explicit task failure and from submission rejection', async () => {
  const denial = { error:{code:'insufficient_points',message:'积分不足',request_id:'rid_77'} };
  request.mockResolvedValueOnce(json(denial,402));
  await expect(create()).rejects.toMatchObject({confirmedFailure:true,status:402,code:'insufficient_points',requestId:'rid_77'});
  request.mockResolvedValueOnce(json(denial,402));
  await expect(pollZhiyingVideo(channel,id)).rejects.toMatchObject({confirmedFailure:false,status:402});
  request.mockResolvedValueOnce(json({id,status:'failed',...denial}));
  await expect(pollZhiyingVideo(channel,id)).resolves.toMatchObject({status:'failed',error:expect.stringContaining('积分不足')});
  request.mockResolvedValueOnce(json({id,status:'canceled'}));
  await expect(pollZhiyingVideo(channel,id)).resolves.toMatchObject({status:'failed',upstreamStatus:'canceled'});
});
it('retains the reservation on conflict, ambiguous response, gateway HTML, or disconnected submit', async () => {
  for (const response of [json({error:{code:'conflict',message:'不同参数'}},409),json({error:{code:'internal_error',message:'超时'}},500),
    json({error:{code:'unknown',message:'未返回任务'}},200),json({},202),new Response('<html>gateway</html>',{status:400})]) {
    request.mockResolvedValueOnce(response);
    await expect(create()).rejects.toMatchObject({confirmedFailure:false});
  }
  request.mockRejectedValueOnce(new TypeError('fetch failed'));
  await expect(create()).rejects.toMatchObject({confirmedFailure:false});
});
it('retains Retry-After and rejects wrong identities and model in queries', async () => {
  request.mockResolvedValueOnce(Response.json({error:{code:'busy',message:'忙'}}, {status:429,headers:{'Retry-After':'15'}}));
  await expect(pollZhiyingVideo(channel,id)).rejects.toMatchObject({status:429,retryAfterMs:15_000,confirmedFailure:false});
  for (const row of [{id:'video_wrong',status:'failed'},{id,status:'failed',model:'sd-2.5-fullblood'},{id,status:'failed',object:'image'}]) {
    request.mockResolvedValueOnce(json(row));
    await expect(pollZhiyingVideo(channel,id,'sd-2.5-fullblood-line2')).rejects.toMatchObject({confirmedFailure:false});
  }
});
it('preserves returned signed URLs and does not invent one when absent', async () => {
  request.mockResolvedValueOnce(json({id,status:'succeeded',result_url:cdn}));
  expect((await pollZhiyingVideo(channel,id)).resultUrl).toBe(cdn);
  request.mockResolvedValueOnce(json({id,status:'succeeded',result_url:'/v1/generations/'+id+'/content?token=a%2Fb'}));
  expect((await pollZhiyingVideo(channel,id)).resultUrl).toBe('https://zhiyingai.xyz/v1/generations/'+id+'/content?token=a%2Fb');
  for (const url of [undefined,'/uploads/private.mp4','file:///tmp/file','https://user:secret@evil.test/a']) {
    request.mockResolvedValueOnce(json({id,status:'succeeded',result_url:url}));
    const task = await pollZhiyingVideo(channel,id);
    expect(task.status).toBe('completed');
    expect(task.resultUrl).toBeUndefined();
  }
});
it('refreshes an expired signed file by querying precisely the original task without authorizing the CDN', async () => {
  const fresh = cdn + '&new=1';
  vi.mocked(downloadPublicMedia).mockRejectedValueOnce(Object.assign(new Error('expired'), {httpStatus:403})).mockResolvedValueOnce(video);
  request.mockResolvedValueOnce(json({id,object:'video',status:'succeeded',result_url:fresh}));
  expect(await fetchZhiyingVideoContent(channel,id,cdn)).toEqual(video);
  expect(request.mock.calls.map(([url]) => url)).toEqual(['https://zhiyingai.xyz/v1/generations/'+id]);
  expect(vi.mocked(downloadPublicMedia).mock.calls.map(([url]) => url)).toEqual([cdn,fresh]);
  expect(JSON.stringify(vi.mocked(downloadPublicMedia).mock.calls)).not.toContain(channel.apiKey);
});
it('uploads sequentially, preserves order, detects video seconds from exact uploaded bytes on line1', async () => {
  const files: Array<{type:string;bytes:Buffer}> = [];
  request.mockImplementation(async (url, init) => {
    expect(url).toBe('https://zhiyingai.xyz/v1/files');
    expect(new Headers(init?.headers).has('Content-Type')).toBe(false);
    const file = (init?.body as FormData).get('file') as Blob;
    files.push({ type:file.type, bytes:Buffer.from(await file.arrayBuffer()) });
    return json({id:'file_'+files.length},201);
  });
  vi.mocked(downloadPublicMedia).mockResolvedValueOnce(img);
  vi.mocked(probeVideoBufferDuration).mockResolvedValueOnce(1.234);
  const image2 = Buffer.concat([img, Buffer.from([5])]);
  const audio = Buffer.from('ID3test');
  const prompt = '@参考图片2 与@参考图片1，@参考视频1，@参考音频1';
  const payload = await prepareZhiyingVideo(channel, {model:'sd-2.5-fullblood',prompt,input:{
    images:['https://assets.example/x.png',inline('image/png',image2)],videos:[inline('video/mp4',video)],
    audios:[inline('audio/mpeg',audio)]}});
  expect(payload).toMatchObject({model:'sd-2.5-fullblood', duration:30, resolution:'720p', aspect_ratio:'16:9',
    reference_images:['file_1','file_2'],reference_videos:['file_3'],reference_audios:['file_4'],reference_video_duration_total:1.234});
  expect(files.map(x => x.bytes)).toEqual([img,image2,video,audio]);
  expect(payload.prompt).toBe('@Image2 与@Image1，@Video1，@Audio1');
  request.mockResolvedValueOnce(json({id, status:'queued'},202));
  await createZhiyingVideo(channel, payload, key);
  expect(JSON.parse(String(request.mock.calls.at(-1)?.[1]?.body))).toMatchObject({prompt:'@Image2 与@Image1，@Video1，@Audio1',
    reference_images:['file_1','file_2'],reference_videos:['file_3'],reference_audios:['file_4']});
  expect(probeVideoBufferDuration).toHaveBeenCalledWith(video);
  await expect(prepareZhiyingVideo(channel,{model:'sd-2.5-fullblood-line2',prompt:'test',input:{videos:[inline('video/mp4',video)]}})).resolves.not.toHaveProperty('reference_video_duration_total');
  expect(probeVideoBufferDuration).toHaveBeenCalledTimes(1);
});
it('rejects unauthorized local files, user-supplied upstream file IDs and wrong media before generation', async () => {
  for (const source of ['/uploads/private.png','file_owned_by_another_user',inline('image/png',video)]) {
    await expect(prepareZhiyingVideo(channel,{model:'sd-2.5-fullblood-line2',prompt:'test',input:{images:[source]}},{userId:12})).rejects.toMatchObject({confirmedFailure:true});
  }
  await expect(prepareZhiyingVideo(channel,{model:'sd-2.5-fullblood-line2',prompt:'test',input:{videos:Array(11).fill(inline('video/mp4',video))}})).rejects.toThrow('视频最多');
  expect(request).not.toHaveBeenCalled(); expect(downloadPublicMedia).not.toHaveBeenCalled();
});
it('requires upload acceptance and does not forward an ambiguous returned document or ID', async () => {
  for (const response of [json({id:'file_a'},200),json({ticket:'tmp'},201),json({id:'file_a',file_id:'file_b'},201),json({id:'file_a',error:{code:'failed',message:'未验收'}},201)]) {
    request.mockResolvedValueOnce(response);
    await expect(prepareZhiyingVideo(channel,{model:'sd-2.5-fullblood-line2',prompt:'test',input:{images:[inline('image/png',img)]}})).rejects.toMatchObject({confirmedFailure:true});
  }
  expect(request.mock.calls.every(([url]) => url === 'https://zhiyingai.xyz/v1/files')).toBe(true);
});

it('recognizes the documented authentication error and treats a competing task as an original receipt', async () => {
  const denied = { error: {code:'invalid_api_key',message:'API Key无效或已撤销。',type:'invalid_request_error',request_id:'req_auth'} };
  request.mockResolvedValueOnce(json(denied,401));
  await expect(create()).rejects.toMatchObject({status:401,code:'invalid_api_key',confirmedFailure:true});
  request.mockResolvedValueOnce(json({id,object:'video',status:'processing',...denied},500));
  await expect(create()).resolves.toMatchObject({taskId:id,status:'pending'});
  request.mockResolvedValueOnce(json({id,object:'video',status:'processing',...denied},409));
  await expect(create()).rejects.toMatchObject({status:409,confirmedFailure:false});
});
it.each([{file_id:'file_valid'},{id:'file_valid',file_id:'file_valid'}])('uses a single unambiguous file identity', async envelope => {
  request.mockResolvedValueOnce(json(envelope,201));
  await expect(prepareZhiyingVideo(channel,{model:'sd-2.5-fullblood-line2',prompt:'test',input:{images:[inline('image/png',img)]}})).resolves.toMatchObject({reference_images:['file_valid']});
});

it('reads a signed local upload without publishing it or treating another host as a local file', async () => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'zhiying-owned-media-'));
  const local = '/uploads/owned.png';
  const base = 'https://app.example.test';
  await fs.mkdir(path.join(work,'data','uploads'), {recursive:true});
  await fs.writeFile(path.join(work,'data','uploads','owned.png'),img);
  const oldCwd = vi.spyOn(process,'cwd').mockReturnValue(work);
  vi.stubEnv('BACKEND_URL', base);
  try {
    const signed = signedMediaUrl(local,base);
    const prepare = (url: string) => prepareZhiyingVideo(channel,{model:'sd-2.5-fullblood-line2',prompt:'test',publicBaseUrl:base,input:{images:[url]}},{userId:42});
    await expect(prepare(local)).rejects.toThrow('无权');
    request.mockResolvedValueOnce(json({id:'file_correct'},201));
    expect((await prepare(signed)).reference_images).toEqual(['file_correct']);
    expect(downloadPublicMedia).not.toHaveBeenCalled();
    vi.mocked(downloadPublicMedia).mockRejectedValueOnce(new Error('公网不可访问'));
    await expect(prepare(signed.replace(base,'https://other.example.test'))).rejects.toThrow('公网不可访问');
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    oldCwd.mockRestore(); vi.unstubAllEnvs();
    await fs.rm(work,{recursive:true,force:true});
  }
});

it.each(decemberRows)('queries the saved $id path and refreshes signed URLs on that path only', async row=>{
  const {transport} = zhiyingCatalogProfile(row);
  const task = {id,object:'video',model:row.id,status:'succeeded',result_url:cdn};
  request.mockResolvedValueOnce(json(task)).mockResolvedValueOnce(json({...task,result_url:cdn+'&renewed=1'}));
  expect((await pollZhiyingVideo(channel,id,row.id,transport)).resultUrl).toBe(cdn);
  vi.mocked(downloadPublicMedia).mockRejectedValueOnce(Object.assign(new Error('expired'),{httpStatus:403})).mockResolvedValueOnce(video);
  expect(await fetchZhiyingVideoContent(channel,id,cdn,row.id,transport)).toEqual(video);
  const path='https://zhiyingai.xyz'+row.status_endpoint.replace('{task_id}',id);
  expect(request.mock.calls.map(([url])=>url)).toEqual([path,path]);
});
it('waits for delayed delivery then downloads via the exact authenticated 307 endpoint without sending the key to the CDN',async()=>{
  const row=decemberRows.find(r=>r.id==='happywan-special')!;
  const {transport}=zhiyingCatalogProfile(row);
  const task={id,model:row.id,object:'video',status:'succeeded'};
  request.mockResolvedValueOnce(json({...task,delivery_status:'delayed'})).mockResolvedValueOnce(json(task))
    .mockResolvedValueOnce(new Response(null,{status:307,headers:{location:cdn}}));
  expect((await pollZhiyingVideo(channel,id,row.id,transport)).resultUrl).toBeUndefined();
  const done=await pollZhiyingVideo(channel,id,row.id,transport);
  vi.mocked(downloadPublicMedia).mockResolvedValueOnce(video);
  expect(await fetchZhiyingVideoContent(channel,id,done.resultUrl,row.id,transport)).toEqual(video);
  expect(request.mock.calls[2][0]).toBe('https://zhiyingai.xyz/v1/happywan-special/generations/'+id+'/content');
  expect(request.mock.calls[2][1]).toMatchObject({redirect:'manual',headers:{Authorization:'Bearer '+channel.apiKey}});
  expect(JSON.stringify(vi.mocked(downloadPublicMedia).mock.calls)).not.toContain(channel.apiKey);
});
it('checks prompt minimum, uniqueness, aggregate bytes and video duration without adding unsupported fields', async()=>{
  const prepare = (model:string,input:any,prompt='A calm ocean at sunrise.',overrides={})=>prepareZhiyingVideo(channel,{model,prompt,input},
    {profile:{...zhiyingCatalogProfile(decemberRows.find(r=>r.id===model)),...overrides}});
  const file=inline('image/png',img);
  await expect(prepare('happywan-rush',{},'short')).rejects.toThrow(/至少 10/);
  await expect(prepare('happywan-rush',{images:[file,file]})).rejects.toThrow(/不能重复/);
  await expect(prepare('muse',{images:[file]},undefined,{totalBytes:5})).rejects.toThrow(/合计大小/);
  const clips={videos:[inline('video/mp4',video)]};
  vi.mocked(probeVideoBufferDuration).mockResolvedValueOnce(31).mockResolvedValueOnce(30);
  await expect(prepare('sd-2.5-fullblood-line1',clips)).rejects.toThrow(/30 秒/);
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(json({id:'file_valid_abcdefghijklmnop'},201));
  const payload=await prepare('sd-2.5-fullblood-line1',clips);
  expect(payload.reference_videos).toHaveLength(1);
  expect(payload).not.toHaveProperty('reference_video_duration_total');
});

it('requires dedicated refusal evidence and never releases a conflicting, possibly accepted task',async()=>{
  const row=decemberRows[0];
  const snapshot=zhiyingCatalogProfile(row).transport;
  const send=()=>createZhiyingVideo(channel,{...createData,model:row.id},key,row.id,snapshot);
  const denied={error:{code:'fixture_unavailable',message:'通道暂不可用'}};
  request.mockResolvedValueOnce(json(denied,503)).mockResolvedValueOnce(json({...denied,task_id:id},503))
    .mockResolvedValueOnce(json({error:{code:'gateway',message:'busy'}},503));
  await expect(send()).rejects.toMatchObject({confirmedFailure:true});
  await expect(send()).rejects.toMatchObject({confirmedFailure:false});
  await expect(send()).rejects.toMatchObject({confirmedFailure:false});
});
it.each(['', '?sig=a%2Fb'])('accepts Rush content from unified polling and protects credentials %s', async suffix => {
  const model = 'happywan-rush', taskId = 'video_happywanrush_' + 'a'.repeat(24);
  const path = '/v1/happywan-rush/generations/' + taskId + '/content';
  const transport = zhiyingCatalogProfile(decemberRows.find(r=>r.id===model)!).transport!;
  const url = 'https://zhiyingai.xyz' + path + suffix;
  request.mockResolvedValueOnce(json({id:taskId,model,status:'succeeded',result_url:suffix ? url : path}));
  const task = await pollZhiyingVideo(channel,taskId,model,transport);
  expect(task.resultUrl).toBe(url);
  if (!suffix) request.mockResolvedValueOnce(new Response(null,{status:307,headers:{Location:cdn}}));
  vi.mocked(downloadPublicMedia).mockResolvedValueOnce(video);
  expect(await fetchZhiyingVideoContent(channel,taskId,task.resultUrl,model,transport)).toEqual(video);
  expect(request).toHaveBeenCalledTimes(suffix ? 1 : 2);
  if (!suffix) expect(request).toHaveBeenLastCalledWith(url,expect.objectContaining({redirect:'manual',headers:{Authorization:'Bearer '+channel.apiKey}}));
  expect(vi.mocked(downloadPublicMedia).mock.calls[0][0]).toBe(suffix ? url : cdn);
  for (const invalid of [path.replace(taskId,taskId+'b'),path.replace('rush','special')]) {
    request.mockResolvedValueOnce(json({id:taskId,model,status:'succeeded',result_url:invalid}));
    expect((await pollZhiyingVideo(channel,taskId,model,transport)).resultUrl).toBeUndefined();
  }
  await expect(fetchZhiyingVideoContent(channel,taskId,path,'happywan-special',transport)).rejects.toThrow('结果链接格式无效');
});
it('refreshes a dedicated 404 via the saved route without re-creating the task', async () => {
  const model = 'happywan-special';
  const transport = zhiyingCatalogProfile(decemberRows.find(r => r.id === model)!).transport!;
  const query = 'https://zhiyingai.xyz/v1/happywan-special/generations/' + id;
  request.mockResolvedValueOnce(new Response(null,{status:404}))
    .mockResolvedValueOnce(json({id,model,status:'succeeded',result_url:cdn}));
  vi.mocked(downloadPublicMedia).mockResolvedValueOnce(video);
  expect(await fetchZhiyingVideoContent(channel,id,query+'/content',model,transport)).toEqual(video);
  expect(request.mock.calls.map(([url,init])=>[url,init?.method || 'GET'])).toEqual([[query+'/content','GET'],[query,'GET']]);
  expect(vi.mocked(downloadPublicMedia).mock.calls[0][0]).toBe(cdn);
});
