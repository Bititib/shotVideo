import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

async function normalizeImage(file, store) {
  try {
    const image = sharp(file);
    const meta = await image.metadata();
    if (!['jpeg', 'png', 'webp'].includes(meta.format) || meta.pages > 1) throw new Error('invalid image');
    return await image.rotate()
      .resize(576, 720, { fit: 'contain', background: { r: 245, g: 242, b: 234, alpha: 1 } })
      .png().toBuffer();
  } catch {
    throw store.error('请上传单张有效的 JPG / PNG / WebP 参考图', 422);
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
