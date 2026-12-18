import { publicGenerationError } from '../../shared/generationMessages.js';
import { createHash, randomUUID } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import type { AuthRequest } from './auth.js';
import { sqlite } from '../db/index.js';
import { createCanvasRequestStore } from '../services/canvasRequestStore.js';
let store: ReturnType<typeof createCanvasRequestStore> | undefined;
export const canvasRequestStore = () => store ??= createCanvasRequestStore(sqlite);
const claims = new WeakMap<Request, { owner: number; id: string; contentId?: number }>();
const website = new WeakSet<Request>();
export function markWebsiteGeneration(req: Request) { website.add(req); }
export function bindGenerationRequest(req: Request, contentId: number) {
  const claim = claims.get(req);
  if (claim) {
    canvasRequestStore().bind(claim.owner, claim.id, contentId);
    claim.contentId = contentId;
  }
}

// Old pages have no operation ID. Coalesce only immediately repeated full
// requests. New clients always distinguish intentional identical generations.
function legacyId(owner: number, fingerprint: string) {
  sqlite.exec('CREATE TABLE IF NOT EXISTS web_generation_bursts (owner INTEGER, fingerprint TEXT, request_id TEXT, created_at INTEGER, PRIMARY KEY(owner,fingerprint))');
  return sqlite.transaction(() => {
    const now = Date.now();
    sqlite.prepare('DELETE FROM web_generation_bursts WHERE created_at<?').run(now - 1200);
    const existing = sqlite.prepare('SELECT request_id FROM web_generation_bursts WHERE owner=? AND fingerprint=?').get(owner, fingerprint) as any;
    if (existing) return existing.request_id as string;
    const id = 'legacy:' + randomUUID();
    sqlite.prepare('INSERT INTO web_generation_bursts VALUES(?,?,?,?)').run(owner, fingerprint, id, now);
    return id;
  }).immediate();
}
export function canvasRequestMiddleware(req: AuthRequest, res: Response, next: NextFunction) {
  if (!/^\/generate\/?$/i.test(req.path)) return next();
  const canvas = req.body?.canvasRequestId;
  const key = canvas !== undefined ? canvas : req.get('X-Generation-Request-Id');
  if (key === undefined && (!website.has(req) || req.get('X-Video-Batch-Key'))) return next();
  if (key !== undefined && (typeof key !== 'string' || !/^[a-zA-Z0-9-]{16,100}$/.test(key))) { res.status(400).json({ error: '生成任务编号无效' }); return; }
  try {
    const fingerprint = createHash('sha256').update(req.baseUrl.toLowerCase() + JSON.stringify(req.body)).digest('hex');
    const id = canvas !== undefined ? canvas : key ? 'web:' + key : legacyId(req.userId!, fingerprint);
    const claim = canvasRequestStore().claim(req.userId!, id, fingerprint);
    if (claim.mismatch) { res.status(409).json({ error: '此任务编号已用于其他参数，请新建任务' }); return; }
    if (!claim.fresh) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-store');
      if (claim.request.contentId) res.write(`data: ${JSON.stringify({ type: 'content_id', contentId: claim.request.contentId })}\n\n`);
      res.end(`data: ${JSON.stringify({ type: claim.request.message && !claim.request.contentId ? 'error' : 'status', contentId: claim.request.contentId ?? undefined, background: !!claim.request.contentId, message: (claim.request.message ? publicGenerationError(claim.request.message) : '') || '已提交过此任务，正在恢复结果，请勿重复提交' })}\n\n`); return;
    }
    claims.set(req, { owner: req.userId!, id });
    res.on('finish', () => {
      if (res.statusCode >= 400) canvasRequestStore().record(req.userId!, id, { type: 'error', message: '任务请求未通过，请检查模型、额度及输入参数后重新创建任务。' });
    });
    next();
  } catch (error) { next(error); }
}
export function recordCanvasEvent(req: AuthRequest, event: Record<string, any>) {
  const claim = claims.get(req);
  if (claim?.contentId && event.type !== 'error' && (!event.contentId || event.contentId === claim.contentId)) return;
  const id = claim?.id ?? req.body?.canvasRequestId;
  if (id) canvasRequestStore().record(req.userId!, id, event);
}
