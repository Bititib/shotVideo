import { zhiyingCatalogProfile } from '../server/services/zhiyingCatalogProfile.js';
import { validateZhiyingVideoInput } from '../shared/zhiyingVideo.js';
import { configuredZhiyingProfile } from '../server/services/zhiyingModelRegistry.js';
import { renameZhiyingModel } from '../server/services/zhiyingModelConfigurationService.js';
import { resolveApiModelId } from '../server/services/publicModelNameService.js';
import { decemberRows } from './helpers/zhiyingDecemberModels.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sqlite } from '../server/db/index.js';
import { ChannelService } from '../server/services/channelService.js';
import { getModelSpecification, selectModelRoutes } from '../server/services/modelRoutingService.js';
import { listZhiyingCatalogOptions, listZhiyingModelConfigurations, previewZhiyingModelRequest, saveZhiyingModelConfiguration } from '../server/services/zhiyingModelConfigurationService.js';
import { getEnabledPublicModels } from '../server/services/modelCatalogService.js';
import { zhiyingBindings } from '../server/services/zhiyingModelBindings.js';
import { manualCatalogRow, manualDraft, manualId, manualUpstream, installManualZhiying } from './helpers/zhiyingManualModel.js';
import { documentedZhiyingRows } from './helpers/zhiyingDocumentedModels.js';
import { novemberZhiyingRows } from './helpers/zhiyingNovemberModels.js';
vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());

let channelId: number, catalog: any, wire: ReturnType<typeof vi.fn>;
beforeEach(() => {
  sqlite.exec('SAVEPOINT manual_zhiying');
  channelId = ChannelService.createChannel({ name: '智赢', type: 'zhiying', baseUrl: 'https://zhiyingai.xyz', apiKey: 'test-secret' });
  catalog = { data: [structuredClone(manualCatalogRow)] };
  wire = vi.fn(async () => Response.json(catalog)); vi.stubGlobal('fetch', wire);
});
afterEach(() => { vi.unstubAllGlobals(); sqlite.exec('ROLLBACK TO manual_zhiying; RELEASE manual_zhiying'); });
const input = { images: 0, videos: 0, audios: 0, outputs: 1, seconds: 5, resolution: '720p', ratio: '16:9', firstFrame: false, lastFrame: false };

it.each(novemberZhiyingRows)('registers and syncs $id with its exact resolution and full ratio list', async row => {
  catalog = { data: [row] };
  const option = (await listZhiyingCatalogOptions(channelId)).options[0];
  expect(option.reason).toBeUndefined();
  const profile = option.profile!;
  expect(profile.limits.resolutions).toEqual(Object.keys(row.resolutions));
  expect(profile.limits.ratios).toEqual(expect.arrayContaining(row.aspect_ratios));
  expect(profile.limits.ratios[0]).toBe('16:9');
  expect(profile.videoDurationTotal).toBe(false);
  const draft = { modelId: 'Lx-NewVideo', upstreamModel: row.id, limits: profile.limits, enabled: true, routeEnabled: true };
  await saveZhiyingModelConfiguration(channelId, draft, null);
  expect(zhiyingBindings(sqlite)[0]).toMatchObject({ upstreamModel: row.id, profile });
  expect(sqlite.prepare('SELECT display_name,is_active FROM models WHERE model_id=?').get(draft.modelId)).toEqual({ display_name: draft.modelId, is_active: 0 });
  expect((await ChannelService.syncModels(channelId)).models).toContain(draft.modelId);
  expect(JSON.parse(ChannelService.getChannelRaw(channelId)!.modelMapping)[draft.modelId]).toBe(row.id);
  if (row.id === 'minimax-h3-line1') {
    catalog.data = [{ ...row, reference_video_total_max_seconds: 10 }];
    expect((await ChannelService.syncModels(channelId)).models).not.toContain(draft.modelId);
    expect(zhiyingBindings(sqlite)[0].profile.videoDurationTotalMax).toBe(15);
  }
});

it('does not accept undocumented resolution/ratio tokens or conflicting endpoints', async () => {
  for (const row of novemberZhiyingRows) {
    for (const change of [{ create_endpoint: '/v2/jobs' }, { aspect_ratios: ['cinema'] }, { resolutions: { ultra: { durations: [10] } } }]) {
      catalog = { data: [{ ...row, ...change }] };
      expect((await listZhiyingCatalogOptions(channelId)).options[0].profile).toBeUndefined();
    }
  }
  catalog = { data: [{ ...novemberZhiyingRows[1], id: 'unknown-video' }] };
  expect((await listZhiyingCatalogOptions(channelId)).options[0].profile?.limits.ratios).toContain('adaptive');
});

it.each(documentedZhiyingRows)('registers documented $id without an endpoint field, preserving its own limits and upstream mapping', async row => {
  catalog = { data: [{ ...row, create_endpoint: undefined }] };
  const result = await listZhiyingCatalogOptions(channelId);
  expect(result.options[0].reason).toBeUndefined();
  const profile = result.options[0].profile!;
  const draft = { modelId: 'Lx-Test', upstreamModel: row.id, limits: profile.limits, enabled: true, routeEnabled: true };
  expect(profile.limits.maxImages).toBe(row.reference_limits.images);
  expect(profile.limits.maxVideos).toBe(row.reference_limits.videos);
  expect(profile.limits.maxAudios).toBe(row.reference_limits.audios);
  expect(profile.limits.defaultSeconds).toBe(row.default_duration);
  expect(profile.limits.resolutions).toEqual(expect.arrayContaining(Object.keys(row.resolutions)));
  expect(await previewZhiyingModelRequest(channelId, draft)).toMatchObject({ path: '/v1/generations', body: { model: row.id, duration: row.default_duration } });
  await saveZhiyingModelConfiguration(channelId, draft, null);
  expect(zhiyingBindings(sqlite)[0]).toMatchObject({ upstreamModel: row.id, profile });
  expect(sqlite.prepare('SELECT display_name,is_active FROM models WHERE model_id=?').get(draft.modelId)).toEqual({ display_name: draft.modelId, is_active: 0 });
  expect((await ChannelService.syncModels(channelId)).models).toContain(draft.modelId);
  expect(JSON.parse(ChannelService.getChannelRaw(channelId)!.modelMapping)[draft.modelId]).toBe(row.id);
});

it('does not use known-model exceptions to override a different explicit endpoint or authorize an unknown ID', async () => {
  const rows = [...documentedZhiyingRows, { ...manualCatalogRow, id: 'seedance-2.5-official' }, manualCatalogRow];
  catalog = { data: rows.map(row => ({ ...row, create_endpoint: '/v2/jobs' })) };
  expect((await listZhiyingCatalogOptions(channelId)).options.every(row => !row.profile && row.reason?.includes('协议'))).toBe(true);
  catalog = { data: [{ ...documentedZhiyingRows[0], id: 'unknown-dedicated', create_endpoint: undefined }] };
  expect((await listZhiyingCatalogOptions(channelId)).options[0].profile).toBeUndefined();
});

it('accepts zero byte limits only for unsupported media and rejects unuploadable file protocols', async () => {
  const row = documentedZhiyingRows.find(row => row.id === 'seedance-2.5-discount')!;
  for (const change of [
    { reference_file_max_bytes: { image: 0, video: 0, audio: 0 } },
    { reference_limits: { images: 9, videos: 1, audios: 0 } },
    { reference_file_max_bytes: { image: 31457280, video: -1, audio: 0 } },
    { reference_input_types: ['https_url'] },
    { reference_image_input_types: ['https_url'] },
    { reference_limits_bytes: { file_id: 0 } },
  ]) {
    catalog = { data: [{ ...row, ...change }] };
    expect((await listZhiyingCatalogOptions(channelId)).options[0].profile).toBeUndefined();
  }
});

it('filters unrelated images and unopened products from a mixed catalog without warning or changing configured routes', async () => {
  await installManualZhiying(channelId);
  const before = listZhiyingModelConfigurations(channelId);
  catalog = { data: [manualCatalogRow, { id: 'gpt-image-2-line1', media_type: 'image', status: 'available' }],
    unavailable: [{ id: 'minimax-h3' }, { id: 'seedance-2.0' }] };
  const result = await listZhiyingCatalogOptions(channelId);
  expect(result.options.map(row => row.id)).toEqual([manualUpstream]);
  expect(result.options[0].profile).toBeDefined();
  expect(result.warnings).toEqual([]);
  const sync = await ChannelService.syncModels(channelId);
  expect(sync.models).toContain(manualId);
  expect(sync.warnings ?? []).toEqual([]);
  expect(listZhiyingModelConfigurations(channelId)[0].limits).toEqual(before[0].limits);
  expect(wire.mock.calls.every(([, init]: any) => !init.method || init.method === 'GET')).toBe(true);
});

it.each([
  { data: [{ ...manualCatalogRow, media_type: 'image' }], unavailable: [] },
  { data: [manualCatalogRow], unavailable: [{ id: manualUpstream }] },
  { data: [], unavailable: [{ id: manualUpstream }] },
])('retains actionable diagnostics for a configured model even when it changes type or availability %#', async value => {
  await installManualZhiying(channelId);
  catalog = value;
  const result = await listZhiyingCatalogOptions(channelId);
  expect(result.options).toEqual([]);
  expect(result.warnings).toHaveLength(1);
  expect(result.warnings[0]).toContain(manualUpstream);
  const sync = await ChannelService.syncModels(channelId);
  expect(sync.models).not.toContain(manualId);
  expect(sync.warnings?.join(' ')).toContain(manualUpstream);
  expect(zhiyingBindings(sqlite)[0].upstreamModel).toBe(manualUpstream);
  await expect(saveZhiyingModelConfiguration(channelId, { ...manualDraft(), modelId: 'Lx-Unavailable' }, null)).rejects.toThrow();
});

it('previews without generating, saves the public name and real mapping disabled, then preserves pricing and switches on sync', async () => {
  expect(await previewZhiyingModelRequest(channelId, manualDraft())).toMatchObject({ path: '/v1/generations', body: { model: manualUpstream, duration: 5 } });
  const saved = await installManualZhiying(channelId);
  expect(saved).toMatchObject({ modelId: manualId, upstreamModel: manualUpstream, editable: true });
  expect(sqlite.prepare('SELECT display_name,is_active FROM models WHERE model_id=?').get(manualId)).toEqual({ display_name: manualId, is_active: 0 });
  expect(getEnabledPublicModels('video')).toEqual([]);
  sqlite.prepare('UPDATE models SET is_active=1 WHERE model_id=?').run(manualId);
  expect(getEnabledPublicModels('video')).toEqual([]);
  sqlite.prepare("INSERT INTO model_pricing(model_pattern,billing_type,input_price) VALUES(?,'per_call',2)").run(manualId);
  expect(getEnabledPublicModels('video')[0]).toMatchObject({ modelId: manualId, displayName: manualId });
  expect(selectModelRoutes(getModelSpecification(manualId)!, input)[0].route).toMatchObject({ executionModel: manualId, upstreamModel: manualUpstream });
  await saveZhiyingModelConfiguration(channelId, { ...manualDraft(), routeEnabled: false }, listZhiyingModelConfigurations(channelId)[0].version);
  await ChannelService.syncModels(channelId);
  expect(getModelSpecification(manualId)?.routes[0].enabled).toBe(false);
  expect(JSON.parse(ChannelService.getChannelRaw(channelId)!.modelMapping)[manualId]).toBe(manualUpstream);
  expect(sqlite.prepare('SELECT input_price FROM model_pricing WHERE model_pattern=?').get(manualId)).toEqual({ input_price: 2 });
  expect(sqlite.prepare('SELECT is_active FROM models WHERE model_id=?').get(manualId)).toEqual({ is_active: 1 });
  for (const [url, init] of wire.mock.calls as any[]) { expect(url).toBe('https://zhiyingai.xyz/v1/models'); expect(init.method || 'GET').toBe('GET'); }
});
it('keeps public names through a later upstream change and reserves all aliases for the same product', async () => {
  const original = await installManualZhiying(channelId);
  const oldBinding = zhiyingBindings(sqlite);
  const next = 'Lx-Seedance2.6-HD';
  const before = ChannelService.getChannelRaw(channelId);
  wire.mockClear();
  const renamed = renameZhiyingModel(channelId, manualId, next, original.version);
  expect(renamed).toMatchObject({ publicName: next, modelId: manualId, upstreamModel: manualUpstream });
  expect(wire).not.toHaveBeenCalled();
  expect(zhiyingBindings(sqlite)).toEqual(oldBinding);
  expect(ChannelService.getChannelRaw(channelId)).toEqual(before);
  expect(ChannelService.getChannels().find(row => row.id === channelId)?.zhiyingPublicNames?.[manualId]).toBe(next);
  await expect(saveZhiyingModelConfiguration(channelId, manualDraft(), original.version)).rejects.toThrow(/变化/);
  const upstreamModel = 'replacement-line';
  catalog = { data: [{ ...manualCatalogRow, id: upstreamModel }, manualCatalogRow] };
  const switched = await saveZhiyingModelConfiguration(channelId, { ...manualDraft(), upstreamModel }, renamed.version);
  expect(switched.publicName).toBe(next);
  expect((await ChannelService.syncModels(channelId)).models).toContain(manualId);
  const current = listZhiyingModelConfigurations(channelId)[0];
  expect(current).toMatchObject({ publicName: next, modelId: manualId, upstreamModel });
  renameZhiyingModel(channelId, manualId, 'Lx-Last', current.version);
  const other = await saveZhiyingModelConfiguration(channelId, { ...manualDraft(), modelId: 'Lx-Other' }, null);
  expect(() => renameZhiyingModel(channelId, other.modelId, next, other.version)).toThrow(/别名/);
  const latest = listZhiyingModelConfigurations(channelId).find(row => row.modelId === manualId)!;
  const restored = renameZhiyingModel(channelId, manualId, manualId, latest.version);
  expect(restored.publicName).toBe(manualId);
  for (const name of [next, 'Lx-Last', manualId]) expect(resolveApiModelId(name)).toBe(manualId);
});

it('refuses invalid names, conflicting prices and an unrelated channel without changing the original configuration', async () => {
  const saved = await installManualZhiying(channelId);
  const other = ChannelService.createChannel({ name: '备用', type: 'zhiying', baseUrl: 'https://zhiyingai.org', apiKey: 'other' });
  sqlite.prepare("INSERT INTO model_pricing(model_pattern,billing_type,input_price) VALUES('Lx-HasPrice','per_call',9)").run();
  wire.mockClear();
  for (const name of ['Lx-', 'Lx-中文', 'Other', 'Lx-A/B', 'Lx-HasPrice', 'Lx-Seedance2.5-1'])
    expect(() => renameZhiyingModel(channelId, manualId, name, saved.version)).toThrow();
  expect(() => renameZhiyingModel(other, manualId, 'Lx-Other', saved.version)).toThrow();
  expect(listZhiyingModelConfigurations(channelId)).toEqual([saved]);
  expect(wire).not.toHaveBeenCalled();
});

it('allows a shared built-in name to change while leaving all routes read-only and intact', async () => {
  const other = ChannelService.createChannel({ name: '备用', type: 'zhiying', baseUrl: 'https://zhiyingai.org', apiKey: 'other' });
  const id = 'sd-2.5-fullblood';
  catalog = { data: [{ id, media_type: 'video', status: 'available' }] };
  for (const channel of [channelId, other]) await ChannelService.syncModels(channel);
  const [original] = listZhiyingModelConfigurations(channelId);
  expect(original).toMatchObject({ canRename: true, editable: false });
  const spec = getModelSpecification(id);
  expect(spec?.routes).toHaveLength(2);
  renameZhiyingModel(channelId, id, 'Lx-Shared', original.version);
  expect(listZhiyingModelConfigurations(other)[0]).toMatchObject({ publicName: 'Lx-Shared', editable: false });
  expect(getModelSpecification(id)).toEqual(spec);
  expect(resolveApiModelId('Lx-Seedance2.5-1')).toBe(id);
});

it('withdraws unavailable models without deleting their approved mapping, then restores new routing on recovery', async () => {
  await installManualZhiying(channelId);
  catalog = { data: [], unavailable: [{ id: manualUpstream }] };
  expect((await ChannelService.syncModels(channelId)).models).not.toContain(manualId);
  expect(zhiyingBindings(sqlite)[0].upstreamModel).toBe(manualUpstream);
  expect(getModelSpecification(manualId)?.routes[0].upstreamModel).toBe(manualUpstream);
  catalog = { data: [manualCatalogRow] };
  expect((await ChannelService.syncModels(channelId)).models).toContain(manualId);
  expect(listZhiyingModelConfigurations(channelId)[0].upstreamModel).toBe(manualUpstream);
});
it('requires review after upstream limits shrink, without rewriting saved limits or pricing', async () => {
  await installManualZhiying(channelId);
  catalog.data[0].reference_limits.videos = 3;
  const result = await ChannelService.syncModels(channelId);
  expect(result.models).not.toContain(manualId); expect(result.warnings?.join(' ')).toContain('参数已变化');
  expect(getModelSpecification(manualId)?.limits.maxVideos).toBe(30);
});
it.each([
  { data: [] }, { data: [{ ...manualCatalogRow, status: 'unavailable' }] },
  { data: [{ ...manualCatalogRow, media_type: 'image' }] }, { data: [manualCatalogRow], unavailable: [{ id: manualUpstream }] },
  { data: [manualCatalogRow, manualCatalogRow] },
])('never registers unconfirmed or ambiguous authorization %#', async value => {
  catalog = value;
  await expect(installManualZhiying(channelId)).rejects.toThrow();
  expect(getModelSpecification(manualId)).toBeUndefined(); expect(zhiyingBindings(sqlite)).toEqual([]);
});
it('rejects unknown transports and persists per-resolution durations without inventing combinations', async () => {
  catalog = { data: [{ ...manualCatalogRow, id: 'future-video', create_endpoint: '/v2/jobs' },
    { ...manualCatalogRow, id: 'unequal-durations', resolutions: { '720p': { durations: [5, 11] }, '2K': { durations: [10] } } }] };
  const result = await listZhiyingCatalogOptions(channelId);
  expect(result.options).toHaveLength(2);
  expect(result.options[0].profile).toBeUndefined();
  const limits = result.options[1].profile!.limits;
  expect(limits.duration.values).toEqual([5, 10, 11]);
  const draft = { ...manualDraft(), upstreamModel: 'unequal-durations', limits };
  await expect(saveZhiyingModelConfiguration(channelId, { ...draft, limits: { ...limits, defaultSeconds: 10 } }, null))
    .rejects.toThrow(/匹配第一项/);
  await saveZhiyingModelConfiguration(channelId, draft, null);
  const profile = configuredZhiyingProfile(manualId)!;
  expect(validateZhiyingVideoInput(manualId, 'test', { ...input, resolution: '2k', seconds: 10 }, profile)).toEqual([]);
  expect(validateZhiyingVideoInput(manualId, 'test', { ...input, seconds: 10 }, profile)).toEqual(['720p 不支持 10 秒视频']);
  expect((await ChannelService.syncModels(channelId)).models).toContain(manualId);
  catalog.data[1].resolutions = { '720p': { durations: [5] }, '2K': { durations: [10, 11] } };
  expect((await ChannelService.syncModels(channelId)).models).not.toContain(manualId);
});

it('uses updated catalog limits even for an old model family and only changes the snapshot after a valid save', async () => {
  const row = documentedZhiyingRows.find(row => row.id === 'seedance-2.0-fast-discount')!;
  catalog = { data: [{ ...row, prompt_max: 45000, aspect_ratios: ['auto', 'adaptive', '16:9', '32:9'],
    reference_limits: { images: 15, videos: 2, audios: 1, total: 16 }, reference_file_max_bytes: 33554432,
    resolutions: { '720p': { durations: [5, 15, 24] }, '2k': { durations: [5, 15, 24] } }, default_duration: 15 }] };
  const option = (await listZhiyingCatalogOptions(channelId)).options[0];
  const draft = { ...manualDraft(), upstreamModel: row.id, limits: option.profile!.limits };
  const saved = await saveZhiyingModelConfiguration(channelId, draft, null);
  expect(configuredZhiyingProfile(manualId)).toMatchObject({ promptMax: 45000, limits: { maxImages: 15, maxReferences: 16 } });
  catalog.data[0].prompt_max = 1500;
  wire.mockClear();
  expect(listZhiyingModelConfigurations(channelId)[0].promptMax).toBe(45000);
  expect(wire).not.toHaveBeenCalled();
  await expect(saveZhiyingModelConfiguration(channelId, { ...draft, promptMax: 45000 }, saved.version)).rejects.toThrow(/提示词/);
  expect(configuredZhiyingProfile(manualId)?.promptMax).toBe(45000);
  await saveZhiyingModelConfiguration(channelId, draft, saved.version);
  expect(configuredZhiyingProfile(manualId)?.promptMax).toBe(1500);
  expect(wire.mock.calls.every(([, init]) => init.cache === 'no-store')).toBe(true);
});

it('validates the reported mixed prompt budget independently from a narrower local cap', async () => {
  catalog = { data: [{ ...manualCatalogRow, prompt_max: 20, prompt_max_non_ascii: 10 }] };
  await saveZhiyingModelConfiguration(channelId, { ...manualDraft(), promptMax: 15 }, null);
  const saved = configuredZhiyingProfile(manualId)!;
  expect(validateZhiyingVideoInput(manualId, 'a'.repeat(10) + '文'.repeat(5), input, saved)).toEqual([]);
  expect(validateZhiyingVideoInput(manualId, 'a'.repeat(9) + '文'.repeat(6), input, saved).join()).toContain('混排');
  expect(validateZhiyingVideoInput(manualId, 'a'.repeat(16), input, saved).join()).toContain('15');
});
it('rejects exceeding provider limits, naming conflicts and stale saves atomically', async () => {
  const draft = manualDraft();
  await expect(saveZhiyingModelConfiguration(channelId, { ...draft, limits: { ...draft.limits, maxVideos: 31 } }, null)).rejects.toThrow(/上游/);
  await expect(saveZhiyingModelConfiguration(channelId, { ...draft, modelId: '中文' }, null)).rejects.toThrow(/Lx-/);
  sqlite.prepare("INSERT INTO models(provider,model_id,display_name,capabilities) VALUES('other','other',?,'[\"video\"]')").run(manualId);
  await expect(installManualZhiying(channelId)).rejects.toThrow(/占用|其他模型/);
  expect(zhiyingBindings(sqlite)).toEqual([]);
  sqlite.prepare("DELETE FROM models WHERE model_id='other'").run();
  const saved = await installManualZhiying(channelId);
  await saveZhiyingModelConfiguration(channelId, { ...draft, enabled: false }, saved.version);
  await expect(saveZhiyingModelConfiguration(channelId, draft, saved.version)).rejects.toThrow(/变化/);
  expect(getModelSpecification(manualId)?.enabled).toBe(false);
});
it('rejects a credential change during authorization without writing models or mappings', async () => {
  wire.mockImplementationOnce(async () => { sqlite.prepare('UPDATE channels SET api_key=? WHERE id=?').run('changed-secret', channelId); return Response.json(catalog); });
  await expect(installManualZhiying(channelId)).rejects.toThrow(/变化/);
  expect(zhiyingBindings(sqlite)).toEqual([]); expect(getModelSpecification(manualId)).toBeUndefined();
});

it('preserves a manual draft validation failure without creating a model or overwriting existing configuration when DNS is down', async () => {
  await installManualZhiying(channelId);
  const original = listZhiyingModelConfigurations(channelId)[0];
  const before = ChannelService.getChannelRaw(channelId)!;
  wire.mockRejectedValue(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND zhiyingai.xyz' } }));
  await expect(saveZhiyingModelConfiguration(channelId, { ...manualDraft(), modelId: 'Lx-Manual' }, null)).rejects.toThrow(/ENOTFOUND/);
  await expect(saveZhiyingModelConfiguration(channelId, { ...manualDraft(), upstreamModel: 'manual-upstream' }, original.version)).rejects.toThrow(/ENOTFOUND/);
  expect(listZhiyingModelConfigurations(channelId)).toEqual([original]);
  expect(ChannelService.getChannelRaw(channelId)!.modelMapping).toBe(before.modelMapping);
  expect(sqlite.prepare('SELECT model_id FROM models WHERE model_id=?').get('Lx-Manual')).toBeUndefined();
});

it.each(decemberRows)('previews and revalidates $id against the actual catalog without a paid request', async row => {
  catalog = {data:[row]};
  const profile = (await listZhiyingCatalogOptions(channelId)).options[0].profile!;
  const draft = {...manualDraft(), upstreamModel:row.id, limits:profile.limits};
  expect(await previewZhiyingModelRequest(channelId,draft)).toMatchObject({path:row.create_endpoint,queryPath:row.status_endpoint});
  const saved = await saveZhiyingModelConfiguration(channelId,draft,null);
  expect(saved.expectedPath).toBe(row.create_endpoint);
  expect((await ChannelService.syncModels(channelId)).models).toContain(draft.modelId);
  expect(wire.mock.calls.every(([url])=>url.endsWith('/v1/models'))).toBe(true);
});

it('allows a local prompt cap only within a fresh authorized protocol and pauses a changed route',async()=>{
  const row = decemberRows.find(r=>r.id==='muse')!;
  catalog={data:[row]};
  const profile=zhiyingCatalogProfile(row);
  expect(profile.localPromptLimit).toBe(true);
  const draft={...manualDraft(),upstreamModel:row.id,limits:profile.limits,promptMax:35000,expectedPath:'/v1/generations'};
  const saved=await saveZhiyingModelConfiguration(channelId,draft,null);
  expect(saved.promptMax).toBe(35000);
  expect((await ChannelService.syncModels(channelId)).models).toContain(draft.modelId);
  catalog={data:[{...row,prompt_max:100}]};
  await expect(previewZhiyingModelRequest(channelId,draft)).rejects.toThrow(/上游/);
  catalog={data:[{...row,create_endpoint:'/v1/new-line/generations',status_endpoint:'/v1/new-line/generations/{task_id}'}]};
  await expect(previewZhiyingModelRequest(channelId,draft)).rejects.toThrow(/接口已变更/);
  expect((await ChannelService.syncModels(channelId)).models).not.toContain(draft.modelId);
  expect(zhiyingBindings(sqlite)[0].profile.transport?.createPath).toBe('/v1/generations');
});

it('supports compatible future paths while rejecting mixed, absolute and incomplete endpoints',async()=>{
  const row={...decemberRows[0],id:'future',create_endpoint:'/v1/future/generations',status_endpoint:'/v1/future/generations/{task_id}',content_endpoint:undefined};
  catalog={data:[row]};
  expect((await listZhiyingCatalogOptions(channelId)).options[0].profile?.transport?.createPath).toBe(row.create_endpoint);
  for(const change of [{create_endpoint:'https://example.invalid/generations'},{status_endpoint:undefined},{content_endpoint:'/v1/other/generations/{task_id}/content'},{create_endpoint:'/v1/../generations'},{prompt_max:0}]) {
    catalog={data:[{...row,...change}]};
    expect((await listZhiyingCatalogOptions(channelId)).options[0].profile).toBeUndefined();
  }
});

it('can supply missing optional defaults from provider choices but cannot expand the permitted values',async()=>{
  const row={...decemberRows[0],default_duration:undefined,default_resolution:undefined};
  catalog={data:[row]};
  const profile=zhiyingCatalogProfile(row);
  expect(profile.localDefaults).toEqual(['默认时长','默认清晰度']);
  const draft={...manualDraft(),upstreamModel:row.id,limits:{...profile.limits,defaultSeconds:15,resolutions:['4k','720p']}};
  expect((await previewZhiyingModelRequest(channelId,draft)).body).toMatchObject({duration:15,resolution:'4k'});
  await expect(previewZhiyingModelRequest(channelId,{...draft,limits:{...draft.limits,defaultSeconds:999}})).rejects.toThrow(/默认时长/);
});

it('detaches, rebinds and explicitly recreates a custom Zhiying model',async()=>{
  const {checkPanelRemoval}=await import('./helpers/checkPanelRemoval.js');
  const add=()=>installManualZhiying(channelId);
  await add();
  await checkPanelRemoval(channelId,manualId,()=>listZhiyingModelConfigurations(channelId),add);
});
