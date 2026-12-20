import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, sqlite } from '../server/db/index.js';
import { channels, contents, models, modelPricing, settings } from '../server/db/schema.js';
import { ChannelService } from '../server/services/channelService.js';
import { listChannelModelConfigurations as list, previewAuthorizedChannelModelRequest as preview,
  saveChannelModelConfiguration as save, removeChannelModelConfiguration as remove } from '../server/services/channelModelConfigurationService.js';
import { getModelSpecification, saveModelSpecification, specificationAvailable } from '../server/services/modelRoutingService.js';
import { pruneAllChannelCatalogBindings } from '../server/services/channelCatalogBindings.js';
import { migrateFunAiOmniFlash11 } from '../server/services/funAiOmniMigration.js';
import { defaultRoutingLimits } from '../shared/modelRouting.js';
import { funAiModelLimits } from '../shared/funAi.js';
import type { ChannelModelDraft } from '../shared/channelModelConfiguration.js';

vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
const photo: ChannelModelDraft = {
  modelId: 'photo-next', displayName: 'Photo Next', upstreamModel: 'vendor/photo.2', kind: 'image', funai: { protocol: 'images' },
  limits: { ...defaultRoutingLimits(), resolutions: ['1K', '2K', '4K'], ratios: ['1:1', '3:2'], maxImages: 4, qualities: ['high'] },
};
const movie: ChannelModelDraft = {
  modelId: 'movie-next', displayName: 'Movie Next', upstreamModel: 'future-video', kind: 'video', funai: { protocol: 'videos' },
  limits: { ...defaultRoutingLimits(), maxImages: 2, firstFrame: true, lastFrame: true, defaultSeconds: 9 },
};
let id: number;
beforeEach(() => {
  for (const table of [contents, settings, channels, models, modelPricing]) db.delete(table).run();
  id = ChannelService.createChannel({ type: 'funai', name: 'QQ-Fecher', apiKey: 'fixture-key', baseUrl: 'https://upstream.invalid' });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [{id:'veo-3.1'}, {id:'unverified-new-model'}] })));
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => sqlite.close());

it('previews the configured payloads locally, with distinct image paths and no paid requests', async () => {
  expect(await preview(id, photo, {images: 2, resolution: '4K'})).toMatchObject({
    path: '/v1/videos', body: { model: photo.upstreamModel, output_resolution: '4K', quality: 'high', n: 1,
      images: ['https://example.invalid/jpg-1.jpg', 'https://example.invalid/jpg-2.jpg'] },
  });
  const gemini = await preview(id, { ...photo, funai: { protocol: 'gemini' }, limits: { ...photo.limits, qualities: [] } }, {images:1});
  expect(gemini.path).toBe('/v1beta/models/vendor%2Fphoto.2:generateContent');
  expect(gemini.body).toMatchObject({contents: [{parts: [{text:expect.any(String)}, {inlineData: {mimeType:'image/jpeg'}}]}]});
  expect(gemini.body).not.toHaveProperty('images');
  expect(await preview(id, movie, { firstFrame:true, lastFrame:true })).toMatchObject({
    path:'/v1/videos', body: { model:movie.upstreamModel, seconds:9, images:['https://example.invalid/first.jpg','https://example.invalid/last.jpg'] },
  });
  await expect(preview(id, movie, {images:1,firstFrame:true})).rejects.toThrow('不能与普通参考图同时使用');
  await expect(preview(id, movie, {lastFrame:true})).rejects.toThrow('搭配首帧');
  expect(fetch).not.toHaveBeenCalled();
  expect(list(id).models).toEqual([]);
});

it('keeps manual routes and active pricing across edits, discovery, startup cleanup and explicit detach/re-add', async () => {
  const before = list(id);
  expect(before).toMatchObject({ funai:true, canSync:true, canAdd:true });
  await save(id, photo, before.version);
  await expect(save(id, movie, before.version)).rejects.toMatchObject({status:409});
  const saved = await save(id, movie, list(id).version);
  expect(saved.models.every(m => m.custom && !m.enabled && m.editable)).toBe(true);
  expect(db.select().from(modelPricing).all()).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
  db.update(models).set({isActive:1}).run();
  db.insert(modelPricing).values({modelPattern:photo.modelId, inputPrice:2.35, billingType:'per_call'}).run();
  const spec = getModelSpecification(photo.modelId)!;
  Object.assign(spec.routes[0], {costUnit:'per_call', cost:0.12});
  saveModelSpecification(spec);
  const edit = {...photo, originalModelId:photo.modelId, displayName:'Photo renamed', limits:{ ...photo.limits, maxImages:3 }};
  await save(id, edit, list(id).version);
  await expect(save(id, {...movie,upstreamModel:'wrong'}, list(id).version)).rejects.toMatchObject({status:409});
  await ChannelService.syncModels(id);
  pruneAllChannelCatalogBindings(sqlite);
  expect(list(id).models).toHaveLength(3);
  expect(list(id).models.find(m => m.modelId === 'funai-veo-3.1')).toMatchObject({editable:false, enabled:false});
  expect(getModelSpecification(photo.modelId)).toMatchObject({ limits:edit.limits, routes:[{id:spec.routes[0].id,cost:0.12,funai:photo.funai}] });
  expect(specificationAvailable(getModelSpecification(movie.modelId)!)).toBe(true);
  expect(specificationAvailable(getModelSpecification(photo.modelId)!)).toBe(true);
  await expect(save(id, {...movie,modelId:'veo-3.1',displayName:'New'}, list(id).version)).rejects.toMatchObject({status:409});
  const detached = remove(id, photo.modelId, 'detach', list(id).version);
  expect(detached.models.some(m=>m.modelId === photo.modelId)).toBe(false);
  await ChannelService.syncModels(id);
  expect(getModelSpecification(photo.modelId)?.routes).toEqual([]);
  const restored = await save(id, photo, list(id).version);
  expect(restored.models.find(m=>m.modelId === photo.modelId)).toMatchObject({enabled:false,editable:true});
  expect(db.select().from(modelPricing).get()?.inputPrice).toBe(2.35);
  db.update(channels).set({type:'openai'}).where(eq(channels.id,id)).run();
  expect(specificationAvailable(getModelSpecification(movie.modelId)!)).toBe(false);
});

it('does not create a second public ID when discovery follows a manual addition', async () => {
  await save(id, { ...movie, modelId: 'veo-3.1', displayName: 'veo-3.1' }, list(id).version);
  await ChannelService.syncModels(id);
  pruneAllChannelCatalogBindings(sqlite);
  expect(list(id).models).toMatchObject([{modelId: 'veo-3.1', upstreamModel: movie.upstreamModel, editable: true}]);
  expect(getModelSpecification('funai-veo-3.1')).toBeFalsy();
});

it('does not allow a legacy Omni upgrade to rewrite an explicit administrator mapping on first startup', async () => {
  const upstreamModel = 'gemini-omni-flash';
  await save(id, { ...movie, upstreamModel, limits:funAiModelLimits(upstreamModel) }, list(id).version);
  migrateFunAiOmniFlash11(sqlite);
  pruneAllChannelCatalogBindings(sqlite);
  expect(getModelSpecification(movie.modelId)?.routes[0].upstreamModel).toBe(upstreamModel);
  expect(list(id).models[0].upstreamModel).toBe(upstreamModel);
});

it.each([
  { ...movie, modelId:'funai-invalid' },
  { ...movie, kind:'text' },
  { ...movie, funai:undefined },
  { ...movie, funai:{protocol:'images'} },
  { ...movie, upstreamModel:'veo-3.1', limits:{...funAiModelLimits('veo-3.1'), duration:movie.limits.duration} },
  { ...movie, limits:{ ...movie.limits,maxVideos:1 } },
  { ...movie, limits:{ ...movie.limits,firstFrame:false } },
  { ...photo, upstreamModel:'nano-banana-pro' },
  { ...photo, limits:{...photo.limits,maxImages:17} },
  { ...photo, funai:{protocol:'gemini'} },
  { ...photo, limits:{...photo.limits,resolutions:['8K']} },
] as ChannelModelDraft[])('rejects incompatible $modelId / $upstreamModel settings for preview and save', async draft => {
  await expect(preview(id,draft)).rejects.toMatchObject({status:400});
  await expect(save(id,draft,list(id).version)).rejects.toMatchObject({status:400});
  expect(fetch).not.toHaveBeenCalled();
  expect(list(id).models).toHaveLength(0);
});
