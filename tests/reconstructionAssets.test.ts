import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createStore } from '../server/reconstruction-demo/store.mjs';
import { uploadAssetReference } from '../server/reconstruction-demo/asset-reference.mjs';

const scene = { kind: 'scene', name: '早市', appearance: '石板街道，青色屋檐', shotIds: ['01'] };
let dir: string, id: string, db: any;
const seeded = (roles: any[] = []) => {
  const plan = {
    title: '清晨', characters: roles,
    shots: ['01', '02'].map(s => ({ id: s, characters: [], framePrompt: '全景', videoPrompt: '推进镜头' })),
  };
  db.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan), id);
};
const newRole = () => db.addCharacter(id, scene).plan.characters.at(-1).id;
const input = (taskId: string) => JSON.parse(db.sql.prepare('SELECT input FROM tasks WHERE id=?').get(taskId).input);
const status = (taskId: string, value: string) => db.sql.prepare('UPDATE tasks SET status=? WHERE id=?').run(value, taskId);

async function form(roleId?: string, color = 'pink', body = {}) {
  const filename = path.join(dir, randomUUID());
  const buffer = await sharp({ create: { width: 32, height: 24, channels: 3, background: color } }).png().toBuffer();
  await fs.writeFile(filename, buffer);
  return { params: { id, roleId }, body, file: { path: filename } };
}
async function upload(roleId: string, color = 'pink') {
  return uploadAssetReference(db, await form(roleId, color));
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-assets-'));
  db = createStore(dir);
  id = db.create('test', '', { userId: 72 });
  seeded();
});
afterEach(async () => {
  db.sql.close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe('project asset editing and references', () => {
  it('binds all four asset kinds without duplicating IDs; preserves old creation requests', () => {
    for (const kind of ['scene', 'person', 'prop', 'product']) {
      const state = db.addCharacter(id, { ...scene, kind, shotIds: ['01', '01'] });
      expect(state.plan.characters.at(-1).kind).toBe(kind);
    }
    const state = db.addCharacter(id, { name: '司机', appearance: '白衬衫', shots: ['02'] });
    expect(state.plan.characters.at(-1).kind).toBe('person');
    expect(state.plan.shots.map((s: any) => s.characters.length)).toEqual([4, 1]);
    const roleId = state.plan.characters[0].id;
    const next = db.updateCharacter(id, roleId, { ...scene, kind: 'prop', name: '布袋', shotIds: ['02'] });
    expect(next.plan.shots[0].characters).not.toContain(roleId);
    expect(next.plan.shots[1].characters).toContain(roleId);
    expect(next.plan.characters[0]).toMatchObject({ id: roleId, kind: 'prop', name: '布袋' });
    expect(db.removeCharacter(id, roleId).plan.shots[1].characters).not.toContain(roleId);
  });

  it('validates request fields, project ownership of IDs and the raised asset limit', () => {
    const roleId = newRole();
    for (const patch of [{ kind: 'unknown' }, { name: ' ' }, { appearance: 'a'.repeat(4801) },
      { shotIds: ['missing'] }, { shotIds: [1] }, { shotIds: undefined }]) {
      expect(() => db.updateCharacter(id, roleId, { ...scene, ...patch })).toThrow();
    }
    expect(() => db.updateCharacter(id, 'foreign', scene)).toThrow(/不存在/);
    expect(db.project(id).plan.shots[0].characters).toEqual([roleId]);
    seeded(Array.from({ length: 119 }, (_, i) => ({ id: 'p' + i, name: '行人' + i, appearance: '黑衣' })));
    expect(db.addCharacter(id, scene).plan.characters).toHaveLength(120);
    expect(() => db.addCharacter(id, scene)).toThrow(/120/);
    expect(() => db.attachUploadedSubject(id, { name: '商品' })).toThrow(/120/);
  });

  it('normalizes a single image, targets the path asset, selects it and makes retries idempotent', async () => {
    const roleId = newRole();
    const req = await form(roleId, 'green', { roleId: 'wrong', name: 'wrong' });
    const auth = vi.fn();
    const state = await uploadAssetReference(db, req, auth);
    expect(auth).toHaveBeenCalledWith(expect.objectContaining({ userId: 72 }), req);
    expect(state.plan.characters).toHaveLength(1);
    const ref = state.assets.role[roleId];
    expect(ref).toMatchObject({ status: 'completed', confirmed: true, cost: 0,
      input: { roleId, assetKind: 'scene', name: scene.name, uploaded: true } });
    expect(await sharp(path.join(dir, id, ref.id + '.png')).metadata()).toMatchObject({ width: 32, height: 24, format: 'png' });
    await expect(fs.stat(req.file.path)).rejects.toMatchObject({ code: 'ENOENT' });
    const again = await upload(roleId, 'green');
    expect(again.assets.role[roleId].id).toBe(ref.id);
    expect(again.versions.role[roleId]).toHaveLength(1);
    expect(await fs.readdir(path.join(dir, id))).toEqual([ref.id + '.png']);
    await upload(roleId, 'blue');
    const restored = await upload(roleId, 'green');
    expect(restored.versions.role[roleId]).toHaveLength(2);
    expect(restored.assets.role[roleId].id).toBe(ref.id);
    expect(db.prepare(id, 'frame', '01', { prompt: '全景' }).roles).toEqual([
      { slot: roleId, name: scene.name, kind: 'scene', appearance: scene.appearance, taskId: ref.id },
    ]);
  });

  it('retains the legacy uploaded product API and its binding semantics', async () => {
    const state = await uploadAssetReference(db, await form(undefined, 'blue', { name: '雨伞', shots: '["02"]' }));
    const role = state.plan.characters[0];
    expect(role).toMatchObject({ name: '雨伞', kind: 'product' });
    expect(state.plan.shots[1].characters).toEqual([role.id]);
    expect(state.assets.role[role.id]).toMatchObject({ confirmed: true, input: { uploaded: true, modelId: 'uploaded-subject' } });
  });

  it('cleans upload files and creates no tasks on denied access, invalid data, or an unknown role', async () => {
    const roleId = newRole();
    const denied = await form(roleId);
    await expect(uploadAssetReference(db, denied, () => { throw db.error('拒绝', 403); })).rejects.toMatchObject({ status: 403 });
    const invalid = await form(roleId);
    await fs.writeFile(invalid.file.path, '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
    await expect(uploadAssetReference(db, invalid)).rejects.toMatchObject({ status: 422 });
    const missing = await form('outside');
    await expect(uploadAssetReference(db, missing)).rejects.toMatchObject({ status: 404 });
    for (const req of [denied, invalid, missing]) await expect(fs.stat(req.file.path)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readdir(path.join(dir, id))).toHaveLength(0);
    expect(db.project(id).taskCount).toBe(0);
  });

  it('preserves historic versions, rejects stale uploads and only invalidates changed properties', async () => {
    const roleId = newRole();
    const first = (await upload(roleId)).assets.role[roleId];
    const version = db.referenceVersion(db.project(id), roleId);
    const second = await upload(roleId, 'blue');
    expect(second.versions.role[roleId].map((v: any) => v.confirmed)).toEqual([false, true]);
    expect(() => db.attachReference(id, roleId, { taskId: randomUUID(), version })).toThrow(/已更新/);
    db.confirm(id, 'role', roleId, first.id);
    const rebound = db.updateCharacter(id, roleId, { ...scene, shotIds: ['02'] });
    expect(rebound.assets.role[roleId]).toMatchObject({ id: first.id, confirmed: true });
    const edited = db.updateCharacter(id, roleId, { ...scene, appearance: '雨后青石板' });
    expect(edited.versions.role[roleId].every((v: any) => v.outdated && !v.confirmed)).toBe(true);
    expect(() => db.confirm(id, 'role', roleId, first.id)).toThrow(/旧图/);
    expect(() => db.prepare(id, 'frame', '01', { prompt: '全景' })).toThrow(/确认/);
    const replacement = (await upload(roleId)).assets.role[roleId];
    expect(replacement.id).not.toBe(first.id);
    expect(replacement.confirmed).toBe(true);
    expect(db.removeCharacter(id, roleId).assets.role[roleId]).toBeUndefined();
    expect(() => db.confirm(id, 'role', roleId, replacement.id)).toThrow();
  });

  it('passes only the selected uploaded version as the role generation reference; quoting does not mutate it', async () => {
    const roleId = newRole();
    const uploaded = (await upload(roleId)).assets.role[roleId];
    db.prepare(id, 'role', roleId, { prompt: '报价专用描述' });
    expect(db.project(id).assets.role[roleId].confirmed).toBe(true);
    expect(db.project(id).plan.characters[0].appearance).toBe(scene.appearance);
    const taskId = db.enqueue(id, 'role', roleId, { prompt: scene.appearance, requestKey: randomUUID(), referenceTask: 'foreign' });
    expect(input(taskId)).toMatchObject({ referenceTask: uploaded.id, assetKind: 'scene', name: scene.name });
    expect(db.project(id).versions.role[roleId].at(-1).input.referenceTask).toBe(uploaded.id);
    status(taskId, 'completed');
    db.confirm(id, 'role', roleId, taskId);
    const changed = db.enqueue(id, 'role', roleId, { prompt: '另一条街道', requestKey: randomUUID() });
    expect(input(changed).referenceTask).toBeUndefined();
    expect(input(changed).assetRevision).toBe(1);
    expect(db.project(id).versions.role[roleId][0].outdated).toBe(true);
  });

  it.each(['queued', 'running', 'needs_review', 'result_error'])('locks edits while role generation is %s', async current => {
    const roleId = newRole();
    await upload(roleId);
    const taskId = db.enqueue(id, 'role', roleId, { prompt: scene.appearance, requestKey: randomUUID() });
    status(taskId, current);
    expect(() => db.updateCharacter(id, roleId, scene)).toThrow(/生成|核实/);
    expect(() => db.removeCharacter(id, roleId)).toThrow(/生成|核实/);
    expect(() => db.setShotCharacters(id, '01', [])).toThrow(/生成|核实/);
    expect(() => db.prepare(id, 'frame', '01', { prompt: '全景' })).toThrow(/生成|核实/);
    await expect(upload(roleId, 'red')).rejects.toMatchObject({ status: 409 });
  });

  it('keeps earlier candidates after failure and invalidates only frames using a changed image or binding', async () => {
    const roleId = newRole();
    const first = (await upload(roleId)).assets.role[roleId];
    const selected = (await upload(roleId, 'yellow')).assets.role[roleId];
    const enqueue = () => db.enqueue(id, 'frame', '01', { prompt: '全景', requestKey: randomUUID() });
    const frameId = enqueue();
    expect(input(frameId).roles[0].taskId).toBe(selected.id);
    expect(() => db.updateCharacter(id, roleId, { ...scene, kind: 'prop' })).toThrow(/首帧/);
    expect(() => db.confirm(id, 'role', roleId, first.id)).toThrow(/首帧/);
    await expect(upload(roleId, 'blue')).rejects.toMatchObject({ status: 409 });
    status(frameId, 'completed');
    db.confirm(id, 'frame', '01', frameId);
    status(enqueue(), 'failed');
    expect(db.project(id).assets.frame['01'].id).toBe(frameId);
    expect(db.confirm(id, 'role', roleId, first.id).versions.frame['01'][0]).toMatchObject({outdated:true,confirmed:false});
    expect(db.confirm(id, 'role', roleId, selected.id).assets.frame['01'].confirmed).toBe(true);
    expect((await upload(roleId, 'blue')).versions.frame['01'][0].outdated).toBe(true);
    const result = db.updateCharacter(id, roleId, { ...scene, shotIds: ['02'] });
    expect(result.plan.shots.map((s: any) => s.characters)).toEqual([[], [roleId]]);
    expect(db.removeCharacter(id, roleId).plan.characters).toHaveLength(0);
  });
});
