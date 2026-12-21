import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
// This test repeatedly runs startup migrations and must never open the local app.db.
vi.mock('../server/db/index.js', async () => {
  const { default: Database } = await import('better-sqlite3');
  const { drizzle } = await import('drizzle-orm/better-sqlite3');
  const sqlite = new Database(':memory:');
  return { sqlite, db: drizzle(sqlite) };
});
vi.mock('../server/config/env.js', () => ({
  env: {
    NODE_ENV: 'test', GEMINI_API_KEY: '', GEMINI_API_BASE_URL: 'https://google.invalid',
    HM_STUDIO_API_KEY: '', WX_HAIDIYUE_API_KEY: '', MINGFEI_API_KEY: '',
    NEWTOKEN_BASE_URL: 'https://newtoken.club', NEWTOKEN_API_KEY: '',
    SNUMOM_BASE_URL: 'https://snumom.com', SNUMOM_API_KEY: '',
    ADMIN_EMAIL: 'url-persistence@test.invalid', ADMIN_PASSWORD: 'test-only-password',
  }, getApiKeys: () => [],
}));
import { db, sqlite } from '../server/db/index';
import { configureVideoBinding } from './helpers/configuredVideo.js';
import { V6K_SEEDANCE_20_MODEL } from '../shared/v6kSeedance2.js';
import { V6K_KK25_MODEL } from '../shared/zonghengVideo.js';
import { PricingService } from '../server/services/pricingService';
import { channels, models, modelPricing } from '../server/db/schema';
import { initDatabase } from '../server/db/seed';
import { ChannelService } from '../server/services/channelService';
import { AdminService } from '../server/services/adminService';

const fixtures = [
  { name: 'HM Studio 渠道', type: 'hmstudio' },
  { name: 'snumom 视频渠道', type: 'snumom' },
  { name: 'wx-海底月渠道', type: 'wx-haidiyue' },
  { name: 'LongXia 视频渠道', type: 'longxia' },
  { name: 'MingFei 图片渠道', type: 'mingfei' },
  { name: 'NewToken 渠道', type: 'openai' },
  { name: '4月天 渠道', type: 'openai' },
  { name: 'Pidoi 图片渠道', type: 'openai' },
  { name: 'MJNewAPI 渠道', type: 'openai' },
  { name: 'AI开放平台 (julun.cc) 渠道', type: 'openai' },
  { name: '纵横自定义渠道', type: 'zongheng' },
];
const defaults = [
  { type: 'hmstudio', url: 'https://dnyovzpgyokm.sealosbja.site' },
  { type: 'snumom', url: 'https://snumom.com' },
  { type: 'wx-haidiyue', url: 'https://ap.968968968.xyz/v1' },
];
const originalDefaults = new Map<string, string>();
const network = vi.fn(async () => { throw Error('External calls disabled in test'); });
const byName = (name: string) => db.select().from(channels).all().find(row => row.name === name)!;

beforeAll(async () => {
  vi.stubGlobal('fetch', network);
  for (const key of ['SI_YUE_TIAN_API_KEY', 'PIDOI_IMAGE_API_KEY', 'MJNEWAPI_API_KEY', 'JULUN_API_KEY']) vi.stubEnv(key, '');
  await initDatabase();
  for (const { type } of defaults) originalDefaults.set(type, db.select().from(channels).all().find(row => row.type === type)!.baseUrl);
  ChannelService.createChannel({ name: '纵横自定义渠道', type: 'zongheng',
    baseUrl: 'https://zongheng.invalid', apiKey: 'test-only-key' });
});
afterAll(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('administrator channel URLs survive startup', () => {
  it('keeps NSFW administrator activation, price, mappings and balances across startup',async()=>{
    const id='wan3.0-video-nsfw', channel=db.select().from(channels).where(eq(channels.type,'snumom')).get()!;
    const {users}=await import('../server/db/schema');
    const balances=JSON.stringify(db.select({id:users.id,balance:users.balance}).from(users).all());
    db.update(models).set({isActive:1,displayName:'operator NSFW'}).where(eq(models.modelId,id)).run();
    db.insert(modelPricing).values({modelPattern:id,billingType:'per_second',inputPrice:0.43,outputPrice:0,extraParams:JSON.stringify({'480p':0.41,'720p':0.43,'1080p':0.87})}).run();
    db.update(channels).set({supportedModels:JSON.stringify(['operator-model',id]),modelMapping:JSON.stringify({[id]:'operator-upstream', 'operator-model':'operator-original'})}).where(eq(channels.id,channel.id)).run();
    db.insert(models).values({modelId:'operator-model',displayName:'Operator',provider:'snumom',capabilities:'["video"]',isActive:0}).run();
    configureVideoBinding(channel.id, 'snumom', 'operator-model', 'operator-original');
    const price=JSON.stringify(db.select().from(modelPricing).where(eq(modelPricing.modelPattern,id)).get());
    await initDatabase();await initDatabase();
    expect(db.select().from(models).where(eq(models.modelId,id)).get()).toMatchObject({isActive:1,displayName:'operator NSFW'});
    expect(JSON.stringify(db.select().from(modelPricing).where(eq(modelPricing.modelPattern,id)).get())).toBe(price);
    expect(JSON.stringify(db.select({id:users.id,balance:users.balance}).from(users).all())).toBe(balances);
    const after=db.select().from(channels).where(eq(channels.id,channel.id)).get()!;
    expect(JSON.parse(after.supportedModels)).toContain('operator-model');
    expect(JSON.parse(after.modelMapping)).toMatchObject({[id]:id,'operator-model':'operator-original'});
    // A mismatched built-in ID is archived. Only the administrator's valid route survives.
    const archive = sqlite.prepare('SELECT value FROM settings WHERE key=?').get('removed_catalog_bindings_' + channel.id) as {value:string};
    expect(JSON.parse(archive.value)).toContainEqual(expect.objectContaining({ modelMapping: expect.objectContaining({[id]:'operator-upstream'}) }));
  });
  it('still initializes default addresses on a fresh database', () => {
    for (const { type, url } of defaults) expect(originalDefaults.get(type)).toBe(url);
  });
  it.each(fixtures)('keeps the saved $name URL and original channel identity across two startups', async ({ name }) => {
    const channel = byName(name);
    const replacement = 'https://replacement-' + channel.id + '.invalid/custom/v1';
    ChannelService.updateChannel(channel.id, { baseUrl: replacement });
    const savedUrl = db.select().from(channels).where(eq(channels.id, channel.id)).get()!.baseUrl;
    expect(new URL(savedUrl).origin).toBe(new URL(replacement).origin);
    const count = db.select().from(channels).all().length;
    for (let restart = 0; restart < 2; restart++) {
      await initDatabase();
      expect(db.select().from(channels).where(eq(channels.id, channel.id)).get()?.baseUrl).toBe(savedUrl);
      expect(db.select().from(channels).all()).toHaveLength(count);
      expect(db.select().from(channels).all().filter(row => row.name === name)).toHaveLength(1);
    }
  });
  it.each(defaults)('fills an empty $type address without affecting other configured addresses', async ({ type, url }) => {
    const channel = db.select().from(channels).all().find(row => row.type === type)!;
    const zongheng = byName('纵横自定义渠道');
    db.update(channels).set({ baseUrl: '' }).where(eq(channels.id, channel.id)).run();
    await initDatabase();
    expect(db.select().from(channels).where(eq(channels.id, channel.id)).get()?.baseUrl).toBe(url);
    expect(byName('纵横自定义渠道').baseUrl).toBe(zongheng.baseUrl);
  });
  it('preserves the HM endpoint when an administrator creates and edits a model', () => {
    const channel = byName('HM Studio 渠道');
    const baseUrl = 'https://hm-replacement.invalid/proxy/v1';
    ChannelService.updateChannel(channel.id, { baseUrl });
    AdminService.createModel({ provider: 'hmstudio', modelId: 'hm-url-regression',
      displayName: 'HM URL regression', capabilities: ['video'] });
    expect(byName('HM Studio 渠道').baseUrl).toBe(baseUrl);
    const model = db.select().from(models).where(eq(models.modelId, 'hm-url-regression')).get()!;
    AdminService.updateModel(model.id, { displayName: 'Renamed HM URL regression' });
    expect(byName('HM Studio 渠道').baseUrl).toBe(baseUrl);
    expect(byName('HM Studio 渠道').id).toBe(channel.id);
  });

  it.each(['ZH-MMseadanco2.5-PRO', 'ZH-sedanco2.0-300秒必出'])('does not restore retired %s or its price', modelId => {
    expect(db.select().from(models).where(eq(models.modelId, modelId)).get()).toBeUndefined();
    expect(db.select().from(modelPricing).where(eq(modelPricing.modelPattern, modelId)).get()).toBeUndefined();
  });

  // Exercise the same upgrade contract on the two currently sold V6K products.
  it.each([
    { modelId: V6K_KK25_MODEL, defaults: 6.5, revised: 7, durations: [5, 15, 30] },
    { modelId: V6K_SEEDANCE_20_MODEL, defaults: 4, revised: 6, durations: [5, 10, 15] },
  ])('fills a missing per-call price for $modelId and preserves later administrator edits', async ({modelId, defaults, revised, durations}) => {
    const where = eq(modelPricing.modelPattern, modelId);
    const original = db.select().from(models).where(eq(models.modelId, modelId)).get()!;
    expect(original.provider).toBe('zongheng-v6k');
    db.update(models).set({ displayName: '自定义名称', isActive: 0 }).where(eq(models.id, original.id)).run();
    db.delete(modelPricing).where(where).run();
    await initDatabase();
    const prices = () => db.select().from(modelPricing).where(where).all();
    expect(prices()).toMatchObject([{ billingType: 'per_call', inputPrice: defaults, outputPrice: 0, extraParams: '{}' }]);
    for (const seconds of durations) expect(PricingService.quote(modelId, {resolution: '720p', seconds}, false).cost).toBe(defaults);
    const edits = { inputPrice: revised, extraParams: JSON.stringify({category: 'video', '720p': revised}) };
    db.update(modelPricing).set(edits).where(where).run();
    await initDatabase();
    expect(prices()).toMatchObject([edits]);
    for (const seconds of durations) expect(PricingService.quote(modelId, {resolution: '720p', seconds}, false).cost).toBe(revised);
    expect(db.select().from(models).where(eq(models.modelId, modelId)).get()).toMatchObject({id: original.id, displayName: '自定义名称', isActive: 0});
  });

  it('does not contact any upstream service during startup regression checks', () => {
    expect(network).not.toHaveBeenCalled();
  });
});
