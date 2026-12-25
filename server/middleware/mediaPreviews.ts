import fs from 'node:fs';
import path from 'node:path';
import type { RequestHandler } from 'express';
import { getConfirmedR2ObjectUrl } from '../services/r2StorageService.js';
import { preserveUploadPreview, archivedPreviewPath, createMediaPreview, resolvePreviewSource } from '../services/mediaPreviewService.js';

/** Mounted after protectUploads, before video conversion and original-file serving. */
export const mediaPreviews = (root: string, cacheRoot?: string): RequestHandler => async (req, res, next) => {
  if (!['GET', 'HEAD'].includes(req.method) || req.query.preview === undefined) return next();
  const kind = req.query.preview;
  if (kind !== 'image' && kind !== 'poster') {
    res.setHeader('Cache-Control', 'no-store'); res.status(400).end(); return;
  }
  try {
    if (root===path.resolve('data/uploads')) {
      const key = 'uploads'+decodeURIComponent(req.path);
      const archive = archivedPreviewPath(key,kind,cacheRoot);
      const {previewKey,verifiedFile} = await import('../services/r2StorageService.js');
      const remote = previewKey(archive);
      const {edgeRecord}=await import('../services/r2Edge.js');
      const original=edgeRecord(key);
      if (original && !edgeRecord(remote)) {
        if (kind==='image' && original.mime.startsWith('image/') &&
            await (await import('../services/r2Delivery.js')).redirectMedia(req,res,key)) return;
        if (kind!=='image') {
          res.setHeader('Cache-Control','no-store');
          res.status(404).end();
          return;
        }
      }
      if (verifiedFile(remote)) {
        if (await (await import('../services/r2Delivery.js')).redirectMedia(req,res,remote)) return;
        const {restorePreview}=await import('../services/r2WorkingFiles.js');
        if (await restorePreview(remote,res,kind)) return;
      }
    }
    const source = await resolvePreviewSource(root, req.path);
    const allowed = kind === 'image' ? /\.(png|jpe?g|webp|gif|avif|tiff?)$/i : /\.(mp4|webm|mov|mkv|m4v)$/i;
    if (!allowed.test(source)) { res.setHeader('Cache-Control', 'no-store'); res.status(415).end(); return; }
    const preview = await createMediaPreview(source, kind, cacheRoot);
    res.type(kind === 'image' ? 'image/webp' : 'image/jpeg');
    res.sendFile(preview, { cacheControl: false }, error => {
      if (error && !res.headersSent) { res.setHeader('Cache-Control', 'no-store'); res.status(404).end(); }
    });
  } catch (error: any) {
    if (error.code === 'ENOENT') {
      const key = 'uploads' + decodeURIComponent(req.path);
      if (kind==='image' && root===path.resolve('data/uploads')) {
        const {withImageFile,imageResource}=await import('../services/historyImageRestore.js');
        if (!imageResource('/'+key)) {res.status(404).end();return;}
        const archived=archivedPreviewPath(key,kind,cacheRoot);
        try {
          if (!fs.existsSync(archived)) {
            await withImageFile('/'+key,async file=>{ await preserveUploadPreview(file,key,cacheRoot); });
          }
          res.type('image/webp').sendFile(archived,{cacheControl:false},err=>{if(err&&!res.headersSent) res.status(404).end();});
        } catch {res.status(404).end();}
        return;
      }
      if (getConfirmedR2ObjectUrl(key)) {
        res.type(kind === 'image' ? 'image/webp' : 'image/jpeg');
        res.sendFile(archivedPreviewPath(key, kind, cacheRoot), { cacheControl: false }, e => {
          if (e && !res.headersSent) res.status(404).end();
        });
        return;
      }
    }
    res.setHeader('Cache-Control', 'no-store');
    res.status(error.status === 503 ? 503 : 404).end();
  }
};
