import express from 'express';
import { publicReferenceRoot } from '../services/publicReferenceService.js';
import { getR2FallbackUrl, verifiedFile } from '../services/r2StorageService.js';

/** Read-only public delivery; no directory listing, arbitrary paths or writes. */
export const publicReferences = () => {
  const router = express.Router();
  router.use((req, res, next) => {
    if (!['GET', 'HEAD'].includes(req.method)) { res.status(405).end(); return; }
    if (!/^\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.(png|jpg|gif|webp|avif|mp4|mov|webm|m4a|mp3|wav|ogg|aac)$/.test(req.path)) {
      res.status(404).end(); return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    next();
  });
  router.use(express.static(publicReferenceRoot(), { index: false, redirect: false, maxAge: '1d', immutable: true }));
  router.use(async (req, res) => {
    const key='reference-assets'+req.path;
    const remote=verifiedFile(key);
    if (remote) {
      try {
        const probe=await fetch(remote.public_url,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(3000)});
        if (probe.status===200 && Number(probe.headers.get('content-length'))===remote.size_bytes) {
          res.redirect(302,remote.public_url);
          return;
        }
      } catch { /* use the signed origin below */ }
      try {
        await (await import('../services/r2WorkingFiles.js')).ensureWorkingFile('/'+key);
        res.sendFile(req.path.slice(1),{root:publicReferenceRoot()});
      } catch { res.status(503).end(); }
      return;
    }
    const r2Url = getR2FallbackUrl(`reference-assets${req.path}`);
    if (r2Url) { res.redirect(302, r2Url); return; }
    res.status(404).end();
  });
  return router;
};
