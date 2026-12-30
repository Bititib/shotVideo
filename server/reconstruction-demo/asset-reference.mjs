import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

// Match the video preflight so a locked reference can be sent as stored.
export const MAX_REFERENCE_PIXELS = 40_000_000;

async function normalizeImage(file, store) {
  try {
    const image = sharp(file, {limitInputPixels: MAX_REFERENCE_PIXELS});
    const meta = await image.metadata();
    if (!['jpeg', 'png', 'webp'].includes(meta.format) || meta.pages > 1) throw new Error('invalid image');
    // Strip private metadata and apply EXIF orientation. Keep all image pixels
    // and transparency; the adapter decides any model-specific input sizing.
    return await image.rotate().png().toBuffer();
  } catch (error) {
    if (/pixel limit/i.test(error.message)) throw store.error('参考图超过 4000 万像素，请选择分辨率更低的图片', 422);
    throw store.error('请上传单张有效的 JPG / PNG / WebP 参考图', 422);
  }
}

// Validate the selected uploads before the first billable analysis call.
// Only the sanitized PNG and its normal asset record enter production.
export async function decodeReplacementImages(store, director) {
  const pngs = new Map();
  for (const {tag} of director?.replacements || []) {
    if (!tag) continue;
    const image = director.images.find(image => image.tag === tag);
    const bytes = Buffer.from(image.dataUrl.slice('data:image/jpeg;base64,'.length), 'base64');
    pngs.set(tag, await normalizeImage(bytes,store));
  }
  return pngs;
}

// Publish files before exposing their DB references. Roll back all files
// if any write or attachment fails, including the last one in a batch.
export async function publishReplacementImages(store, id, pngs, tagged, commit) {
  const files = [], uploads = [];
  try {
    for (const [tag,png] of pngs) {
      const roleId = tagged.get(tag);
      if (!roleId) throw store.error('找不到替换参考图对应的资产',422);
      const taskId = crypto.randomUUID();
      const target = path.join(store.root,id,taskId+'.png');
      const file = await fs.open(target,'wx');
      files.push(target);
      try { await file.writeFile(png); } finally { await file.close(); }
      uploads.push({roleId,taskId,imageHash:crypto.createHash('sha256').update(png).digest('hex')});
    }
    store.sql.transaction(() => {
      commit();
      for (const {roleId,taskId,imageHash} of uploads) {
        const version = store.referenceVersion(store.project(id),roleId);
        const recorded = store.attachReference(id,roleId,{taskId,imageHash,version});
        if (recorded.taskId !== taskId) throw store.error('该参考图已关联，请刷新项目',409);
      }
    }).immediate();
    files.length = 0;
  } finally {
    await Promise.all(files.map(file => fs.rm(file,{force:true})));
  }
}

// The legacy product endpoint creates a new asset. An explicit roleId always
// targets that existing project asset, regardless of multipart text fields.
export async function uploadAssetReference(store, req, authorize) {
  if (!req.file) throw store.error('请上传参考图（JPG / PNG / WebP）', 422);
  try {
    const { id, roleId } = req.params;
    const state = store.project(id);
    authorize?.(state, req);
    const version = roleId ? store.referenceVersion(state, roleId) : undefined;
    let shots = [];
    if (!roleId && typeof req.body?.shots === 'string' && req.body.shots.trim()) {
      try { shots = JSON.parse(req.body.shots); }
      catch { throw store.error('镜头列表格式无效', 422); }
    }
    const png = await normalizeImage(req.file.path, store);
    const taskId = crypto.randomUUID();
    const imageHash = crypto.createHash('sha256').update(png).digest('hex');
    const target = path.join(store.root, state.id, taskId + '.png');
    // Publish only after the complete image exists. A failed transaction
    // or duplicate request must not leave an unreferenced media file.
    const file = await fs.open(target, 'wx');
    let keep = false;
    try {
      try { await file.writeFile(png); } finally { await file.close(); }
      const result = roleId
        ? store.attachReference(id, roleId, { taskId, imageHash, version })
        : store.attachUploadedSubject(id, { name: req.body?.name, appearance: req.body?.appearance, shots }, { taskId, imageHash });
      keep = result.taskId === taskId;
      return result.project;
    } finally {
      if (!keep) await fs.rm(target, { force: true });
    }
  } finally {
    await fs.rm(req.file.path, { force: true });
  }
}
