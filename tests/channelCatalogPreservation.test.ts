import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, sqlite } from '../server/db/index.js';
import { channels, contents, modelPricing, models, settings } from '../server/db/schema.js';
import { ChannelService } from '../server/services/channelService.js';
import { pruneChannelCatalogBindings } from '../server/services/channelCatalogBindings.js';
import { setChannelDetached } from '../server/services/channelModelLifecycle.js';
import { getModelSpecification, saveModelSpecification } from '../server/services/modelRoutingService.js';
import { listChannelModelConfigurations, saveChannelModelConfiguration } from '../server/services/channelModelConfigurationService.js';
import { parseHussUnifiedLimits } from '../server/services/hussModelConfiguration.js';
import { buildHussVideoRequest } from '../server/services/hussVideoAdapter.js';
import { switchHssSource } from '../server/services/hssSourceService.js';
import { HUSS_BB_A_MODEL, HUSS_BB_PUBLIC_MODEL, HUSS_HSS_B_MODEL, HUSS_HSS_MODEL } from '../shared/hussBbVideo.js';
import { hussUnifiedModels } from '../shared/hussUnifiedModels.js';
import { HUSS_MJ_MODEL } from '../shared/hussMidjourney.js';
import { MJ_MODEL_ID, MJ_UPSTREAM_MODEL } from '../shared/mj.js';
import { channelC } from './fixtures/hussChannelC.js';

vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());

beforeEach(() => {
  for (const table of [settings, contents, models, channels, modelPricing]) db.delete(table).run();
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => sqlite.close());

const providers = [
  { type: 'mj', modelId: MJ_MODEL_ID, upstream: MJ_UPSTREAM_MODEL, kind: 'image' },
  { type: 'funai', modelId: 'funai-veo-3.1', upstream: 'veo-3.1', kind: 'video' },
  { type: 'huss', modelId: HUSS_MJ_MODEL, upstream: HUSS_MJ_MODEL, kind: 'image' },
] as const;

function channel(type: string) {
  return db.insert(channels).values({
    name: type, type, baseUrl: 'https://catalog.invalid/v1', apiKey: 'fixture-secret', status: 0,
  }).returning().get().id;
}

function catalog(ids: string[], status = 200) {
  const request = vi.fn(async (url: string, init: RequestInit) => {
    expect(init.method ?? 'GET').toBe('GET');
    const headers = new Headers(init.headers);
    expect(headers.get('Authorization')).toBe('Bearer fixture-secret');
    if (url === 'https://catalog.invalid/v1/videos/models') {
      expect(headers.get('X-Huss-Video-API')).toBe('unified-v1');
      const a = hussUnifiedModels.find(model => model.id === HUSS_BB_A_MODEL)!;
      return Response.json({ contract: 'unified-v1', models: [channelC, {
        model: a.id, duration: a.duration, resolutions: a.resolutions, ratios: a.ratios,
        reference_limits: a.references, requirements: {}, reference_transport: 'public_https_url',
      }] });
    }
    expect(url).toBe('https://catalog.invalid/v1/models');
    if (status !== 200) return Response.json({ error: { message: 'catalog unavailable' } }, { status });
    return Response.json({ data: ids.map(id => ({ id })) });
  });
  vi.stubGlobal('fetch', request);
  return request;
}

function snapshot(channelId: number) {
  const row = ChannelService.getChannelRaw(channelId)!;
  const rows = db.select().from(models).orderBy(models.id).all();
  return {
    status: row.status, mapping: JSON.parse(row.modelMapping), supported: JSON.parse(row.supportedModels),
    rows, specs: rows.map(r => getModelSpecification(r.modelId)),
    prices: db.select().from(modelPricing).all(), history: db.select().from(contents).orderBy(contents.id).all(),
  };
}

it.each(providers)('$type sync keeps administrator settings and original orders, including when discovery fails', async ({ type, modelId, upstream, kind }) => {
  const id = channel(type);
  const fetcher = catalog([upstream, upstream]);
  expect(await ChannelService.syncModels(id)).toMatchObject({ count: 1, added: 1, models: [modelId] });
  expect(fetcher.mock.calls.filter(([url]) => url === 'https://catalog.invalid/v1/models')).toHaveLength(1);
  expect(snapshot(id)).toMatchObject({
    status: 0, mapping: { [modelId]: upstream }, supported: [modelId], prices: [],
    rows: [{ modelId, isActive: 0, capabilities: JSON.stringify([kind]) }],
    specs: [{ kind, routes: [{ channelId: id, executionModel: modelId, upstreamModel: upstream }] }],
  });

  db.update(models).set({ isActive: 1, displayName: '自定义名称' }).where(eq(models.modelId, modelId)).run();
  db.insert(modelPricing).values({ modelPattern: modelId, inputPrice: 3.75, extraParams: '{"discount":0.8}' }).run();
  const spec = getModelSpecification(modelId)!;
  spec.enabled = false;
  Object.assign(spec.routes[0], { enabled: false, cost: 0.55, costUnit: 'per_call', priority: 8 });
  if (type === 'funai') spec.routes[0].upstreamModel = 'veo-3.1-fast';
  if (type === 'mj') spec.limits.maxImages = 2;
  saveModelSpecification(spec);
  for (const status of ['completed', 'processing']) {
    db.insert(contents).values({ userId: 11, modelId, type: kind, status, cost: 3.75, inputText: '旧任务',
      metadata: JSON.stringify({ channelId: id, upstreamModel: upstream, upstreamTaskId: 'old-' + status }),
      resultUrl: status === 'completed' ? '/api/media/old-result' : null,
    }).run();
  }
  const configured = snapshot(id);
  expect(await ChannelService.syncModels(id)).toMatchObject({ count: 1, added: 0 });
  expect(snapshot(id)).toEqual(configured);

  catalog([], 503);
  await expect(ChannelService.syncModels(id)).rejects.toThrow(/503|catalog unavailable/);
  expect(snapshot(id)).toEqual(configured);

  // A valid empty authorization list can stop routing. Keep the product, its
  // mapping, saved route, and historical tasks intact for subsequent recovery.
  catalog([]);
  if (type === 'huss') await expect(ChannelService.syncModels(id)).rejects.toThrow(/授权|模型/);
  else expect(await ChannelService.syncModels(id)).toMatchObject({ count: 0, added: 0 });
  expect(snapshot(id)).toEqual(type === 'huss' ? configured : { ...configured, supported: [] });
  catalog([upstream]);
  expect(await ChannelService.syncModels(id)).toMatchObject({ added: 0 });
  expect(snapshot(id)).toEqual(configured);
});

it('preserves a FunAI channel mapping that agrees with an administrator-edited route', async () => {
  const id = channel('funai');
  catalog(['veo-3.1', 'veo-3.1-fast']);
  await ChannelService.syncModels(id);
  const modelId = 'funai-veo-3.1';
  const spec = getModelSpecification(modelId)!;
  spec.routes[0].upstreamModel = 'veo-3.1-fast';
  saveModelSpecification(spec);
  const mapping = { ...snapshot(id).mapping, [modelId]: 'veo-3.1-fast' };
  db.update(channels).set({ modelMapping: JSON.stringify(mapping) }).where(eq(channels.id, id)).run();
  await ChannelService.syncModels(id);
  expect(snapshot(id).mapping).toEqual(mapping);
  expect(pruneChannelCatalogBindings(sqlite, ChannelService.getChannelRaw(id)!)).toEqual([]);
  expect(snapshot(id).mapping).toEqual(mapping);
  expect(getModelSpecification(modelId)).toEqual(spec);
});

it('keeps HUSS image, channel A and a manually named unified channel C distinct after repeat discovery', async () => {
  const id = channel('huss');
  catalog([channelC.model]);
  const custom = 'studio-video-c';
  await saveChannelModelConfiguration(id, {
    modelId: custom, displayName: '自定义视频 C', kind: 'video', upstreamModel: channelC.model, routeEnabled: false,
    limits: { ...parseHussUnifiedLimits(channelC), maxImages: 5 },
  }, listChannelModelConfigurations(id).version);
  const saved = getModelSpecification(custom)!;
  expect(saved.routes).toMatchObject([{ upstreamModel: channelC.model, enabled: false, huss: { protocol: 'unified-v1' },
    limits: { minImages: 1, maxImages: 5, resolutions: ['480p','720p','1080p'] } }]);

  catalog([channelC.model, HUSS_MJ_MODEL, HUSS_BB_A_MODEL]);
  await ChannelService.syncModels(id);
  const synced = snapshot(id);
  expect(synced.mapping).toMatchObject({
    [HUSS_MJ_MODEL]: HUSS_MJ_MODEL, [custom]: channelC.model,
    [HUSS_BB_PUBLIC_MODEL]: HUSS_BB_A_MODEL, [HUSS_HSS_MODEL]: HUSS_BB_A_MODEL,
  });
  expect(synced.supported).toEqual(expect.arrayContaining([custom, HUSS_BB_PUBLIC_MODEL, HUSS_HSS_MODEL, HUSS_MJ_MODEL]));
  expect(getModelSpecification(HUSS_MJ_MODEL)).toMatchObject({ kind: 'image', limits: { resolutions: ['1K', '2K'] },
    routes: [{ upstreamModel: HUSS_MJ_MODEL }] });
  expect(getModelSpecification(HUSS_BB_PUBLIC_MODEL)).toMatchObject({ kind: 'video', limits: { duration: { min: 5 } },
    routes: [{ upstreamModel: HUSS_BB_A_MODEL }] });
  expect(getModelSpecification(custom)).toEqual(saved);
  expect(synced.rows.every(row => row.isActive === 0)).toBe(true);
  expect(await ChannelService.syncModels(id)).toMatchObject({ added: 0 });
  expect(snapshot(id)).toEqual(synced);

  // An explicit change to source B must survive discovery of both A and B.
  switchHssSource('B');
  const selected = getModelSpecification(HUSS_HSS_MODEL)!;
  catalog([HUSS_HSS_B_MODEL, HUSS_BB_A_MODEL, channelC.model, HUSS_MJ_MODEL]);
  await ChannelService.syncModels(id);
  expect(snapshot(id).mapping).toMatchObject({ [HUSS_HSS_MODEL]: HUSS_HSS_B_MODEL, [HUSS_BB_PUBLIC_MODEL]: HUSS_BB_A_MODEL });
  expect(getModelSpecification(HUSS_HSS_MODEL)).toEqual(selected);
  expect(getModelSpecification(custom)).toEqual(saved);
});

it('retains an admin remap of a catalog-origin HUSS route even when its route ID predates manual configuration', async () => {
  const id = channel('huss');
  catalog([HUSS_BB_A_MODEL]);
  await ChannelService.syncModels(id);
  const modelId = HUSS_BB_PUBLIC_MODEL;
  const oldId = getModelSpecification(modelId)!.routes[0].id;
  catalog([HUSS_BB_A_MODEL, channelC.model]);
  await saveChannelModelConfiguration(id, {
    modelId, displayName: '管理员配置 C', kind: 'video', upstreamModel: channelC.model, routeEnabled: false,
    limits: { ...parseHussUnifiedLimits(channelC), maxImages: 3 },
  }, listChannelModelConfigurations(id).version);
  const remapped = getModelSpecification(modelId)!;
  expect(remapped.routes).toMatchObject([{ id: oldId, upstreamModel: channelC.model, enabled: false, huss: { protocol: 'unified-v1' } }]);
  expect(pruneChannelCatalogBindings(sqlite, ChannelService.getChannelRaw(id)!)).toEqual([]);
  await ChannelService.syncModels(id);
  expect(snapshot(id).mapping[modelId]).toBe(channelC.model);
  expect(getModelSpecification(modelId)).toEqual(remapped);
});

it('discovers each authorized HUSS unified video with its own limits and sends the original upstream ID', async () => {
  const id = channel('huss');
  const unknown = 'not-a-video-contract';
  const fetcher = catalog([HUSS_MJ_MODEL,channelC.model,unknown,channelC.model]);
  const result = await ChannelService.syncModels(id);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(result.models).toEqual([HUSS_MJ_MODEL,channelC.model]);
  expect(result.warnings?.join(' ')).toContain('统一视频能力');
  expect(snapshot(id).mapping).toEqual({[HUSS_MJ_MODEL]:HUSS_MJ_MODEL,[channelC.model]:channelC.model});
  expect(getModelSpecification(HUSS_BB_PUBLIC_MODEL)).toBeUndefined();
  expect(getModelSpecification(unknown)).toBeUndefined();
  const route = getModelSpecification(channelC.model)!.routes[0];
  expect(route).toMatchObject({ huss:{protocol:'unified-v1'}, limits:parseHussUnifiedLimits(channelC) });
  const input = {model:route.upstreamModel,unifiedLimits:route.limits,seconds:30,ratio:'16:9',resolution:'1080p',
    prompt:'分镜',images:['https://media.example/reference.jpg'],audios:[],videos:[],publicBaseUrl:''};
  expect(buildHussVideoRequest(input)).toMatchObject({unified:true,request:{
    model:channelC.model, duration:30, reference_images:input.images }});
  expect(()=>buildHussVideoRequest({...input,images:[]})).toThrow('至少需要 1 张');
  const before = snapshot(id);
  await ChannelService.syncModels(id);
  expect(snapshot(id)).toEqual(before);
  expect(pruneChannelCatalogBindings(sqlite,ChannelService.getChannelRaw(id)!)).toEqual([]);
  expect(fetcher.mock.calls.every(([,init]) => !init.method || init.method==='GET')).toBe(true);
});

it('keeps old HUSS settings when a capability request fails and never imports an unverified shape', async () => {
  const id = channel('huss');
  catalog([channelC.model]);
  await ChannelService.syncModels(id);
  const before = snapshot(id);
  const fetcher = catalog([]);
  fetcher.mockImplementation(async url => url.endsWith('/videos/models')
    ? Response.json({error:{message:'unavailable'}},{status:503})
    : Response.json({data:[{id:channelC.model},{id:'new-unknown'}]}));
  const result = await ChannelService.syncModels(id);
  expect(result.warnings?.join(' ')).toContain('503');
  expect(snapshot(id)).toEqual(before);
  fetcher.mockImplementation(async () => Response.json({data:[{id:channelC.model},{model:'invalid'}]}));
  await expect(ChannelService.syncModels(id)).rejects.toThrow('格式无效');
  expect(snapshot(id)).toEqual(before);
});

it('rejects a response for a replaced API key before applying any catalog writes', async () => {
  const id = channel('mj');
  const before = snapshot(id);
  catalog([]).mockImplementationOnce(async () => {
    db.update(channels).set({ apiKey: 'new-key' }).where(eq(channels.id, id)).run();
    return Response.json({ data: [{ id: MJ_UPSTREAM_MODEL }] });
  });
  await expect(ChannelService.syncModels(id)).rejects.toMatchObject({ status: 409 });
  expect(snapshot(id)).toEqual(before);
  expect(ChannelService.getChannelRaw(id)?.apiKey).toBe('new-key');
});

it('observes an unlink while discovery is pending without blocking another channel for the same product', async () => {
  const first = channel('funai'), second = channel('funai');
  const modelId = 'funai-veo-3.1';
  catalog(['veo-3.1']).mockImplementationOnce(async () => {
    setChannelDetached(first, modelId, true);
    return Response.json({ data: [{ id: 'veo-3.1' }] });
  });
  await ChannelService.syncModels(first);
  expect(snapshot(first)).toMatchObject({ supported: [], mapping: {}, rows: [] });
  await ChannelService.syncModels(second);
  await ChannelService.syncModels(first);
  expect(snapshot(first).supported).toEqual([]);
  expect(snapshot(second).mapping).toEqual({ [modelId]: 'veo-3.1' });
  expect(getModelSpecification(modelId)?.routes.map(r => r.channelId)).toEqual([second]);
});

it('rolls back discovery when the database rejects a new route after catalog writes', async () => {
  const id = channel('funai');
  catalog(['veo-3.1']);
  await ChannelService.syncModels(id);
  const before = snapshot(id);
  catalog(['veo-3.1', 'gpt-image-2']);
  sqlite.exec(`CREATE TEMP TRIGGER block_spec BEFORE UPDATE ON settings
    WHEN NEW.key='model_specification_routes_v1' BEGIN SELECT RAISE(ABORT, 'fixture write failed'); END`);
  try {
    await expect(ChannelService.syncModels(id)).rejects.toThrow('fixture write failed');
    expect(snapshot(id)).toEqual(before);
  } finally {
    sqlite.exec('DROP TRIGGER block_spec');
  }
});
