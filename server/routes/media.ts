import { completeDirect, directGrant, edgeEnabled, edgePreview, edgeReadUrl, edgeRecord, playbackKey, upstreamMediaReadUrl, verifiedDirectMedia } from '../services/r2Edge.js';
import { ensurePrivateFile } from '../services/r2PrivateFiles.js';
import { raw, Router } from 'express';
import jwt from 'jsonwebtoken';
import path from 'node:path';
import { sqlite } from '../db/index.js';
import { env } from '../config/env.js';
import { authMiddleware, type AuthRequest } from '../middleware/auth.js';
import { createPrivateMediaStore } from '../services/privateMediaStore.js';
import { prepareVideoForDelivery, videoDeliveryContentType } from '../services/videoCompatibilityService.js';
import { createMediaPreview } from '../services/mediaPreviewService.js';

const router=Router();
let store: ReturnType<typeof createPrivateMediaStore>;
export const privateMediaStore=()=>store??=createPrivateMediaStore(sqlite,path.resolve(process.env.MEDIA_STORAGE_DIR || 'data/private-media'));
export function mediaUser(req: AuthRequest): number | undefined {
  const bearer=req.headers.authorization?.replace(/^Bearer /,'');
  const cookie=req.headers.cookie?.split(';').map(v=>v.trim()).find(v=>v.startsWith('media_session='))?.slice(14);
  try {const decoded=jwt.verify(bearer||cookie||'',env.JWT_SECRET) as {userId:number};
    const user=sqlite.prepare('SELECT is_active FROM users WHERE id=?').get(decoded.userId) as any;
    return user?.is_active ? decoded.userId : undefined;
  } catch {return undefined;}
}
router.get('/direct/status',authMiddleware,(req:AuthRequest,res)=>{
  res.set('Cache-Control','private, no-store');
  const rawIds=req.query.ids ?? '';
  if (typeof rawIds!=='string' || rawIds.length>3699) return res.status(400).json({error:'素材编号列表无效'});
  const ids=rawIds ? rawIds.split(',') : [];
  if (ids.length>100 || ids.some(id=>!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)))
    return res.status(400).json({error:'请提供最多 100 个有效素材编号'});
  const enabled=edgeEnabled();
  const ownedIds:string[]=[], directIds:string[]=[];
  if (enabled) for (const id of new Set(ids)) {
    if (verifiedDirectMedia(id,req.userId!)) {
      directIds.push(id);
      ownedIds.push(id);
    } else if (!edgeRecord('media/'+id+'.bin') && privateMediaStore().get(id)?.user_id===req.userId) {
      // The public playback URL alone never authorizes importing an old file
      // into this account. A mismatched edge record also cannot be re-imported.
      ownedIds.push(id);
    }
  }
  res.json({enabled,directIds,ownedIds});
});
router.post('/direct',authMiddleware,(req:AuthRequest,res)=>{
  try {
    privateMediaStore();
    res.set('Cache-Control','no-store').json(directGrant(req.userId!,req.body));
  } catch(e) { res.status(400).json({error:(e as Error).message}); }
});
router.post('/direct/complete',authMiddleware,(req:AuthRequest,res)=>{
  try {
    privateMediaStore();
    res.status(201).json(completeDirect(req.userId!,req.body.receipt));
  } catch(e) { res.status(400).json({error:(e as Error).message}); }
});
router.post(['/','/image'],(_req,res,next)=>{
  if (edgeEnabled()) return res.status(409).json({error:'已启用 R2 直传，请刷新网页后上传'});
  next();
});
// Compressed canvas imports only. Never accept the raw 500 MiB original here.
router.post('/image', authMiddleware, raw({ type: 'image/jpeg', limit: '10mb', inflate: false }), (req: AuthRequest, res) => {
  if (!Buffer.isBuffer(req.body) || req.body.toString('hex', 0, 3) !== 'ffd8ff') {
    return res.status(415).json({ error: '画布图片格式无效' });
  }
  try {
    const media = privateMediaStore().put(req.userId!, req.body, 'image/jpeg', String(req.query.filename || 'image.jpg'));
    res.status(201).json({ url: '/api/media/' + media.id, bytes: media.bytes });
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});
router.post('/',authMiddleware,(req:AuthRequest,res,next)=>{
  try {
    const {dataUrl,filename}=req.body;
    if (typeof dataUrl!=='string'||dataUrl.length>57*1024*1024) {res.status(400).json({error:'素材超过上传限制'});return;}
    const match=/^data:([a-z0-9/+.-]+);base64,([a-zA-Z0-9+/\r\n]*={0,2})$/.exec(dataUrl);
    if(!match) {res.status(400).json({error:'素材格式无效'});return;}
    const media=privateMediaStore().put(req.userId!,Buffer.from(match[2],'base64'),match[1],String(filename||'素材'));
    res.status(201).json({id:media.id,url:`/api/media/${media.id}`,mime:media.mime,bytes:media.bytes});
  } catch(e) {res.status(400).json({error:(e as Error).message});}
});
router.post('/:id/link',authMiddleware,(req:AuthRequest,res)=>{
  const media=privateMediaStore().get(req.params.id);
  if(!media||media.user_id!==req.userId) {res.status(404).json({error:'素材不存在'});return;}
  const base=process.env.BACKEND_URL||`${req.protocol}://${req.get('host')}`;
  res.setHeader('Cache-Control','no-store');
  res.json({url:`${base.replace(/\/$/, '')}/api/media/${media.id}`,expiresIn:null});
});
// A video's playback copy can have a different codec and digest. Only its
// owner may select the original bytes as input for a new canvas request.
router.get('/:id/original',authMiddleware,async (req:AuthRequest,res)=>{
  res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});
  const media=privateMediaStore().get(req.params.id);
  if (!media || media.user_id!==req.userId || !media.mime.startsWith('video/'))
    return res.status(404).json({error:'参考视频不存在或无权访问'});
  try {
    const url=upstreamMediaReadUrl(media.id,req.userId,'video');
    if (url) return res.redirect(302,url);
    const file=await ensurePrivateFile(privateMediaStore().filePath(media));
    res.type(media.mime).sendFile(file,{cacheControl:false},error=>{
      if (!error) return;
      if (res.headersSent) return res.destroy();
      res.status(502).type('application/json').json({error:'无法读取参考视频原件'});
    });
  } catch {
    res.status(502).json({error:'参考视频原件暂不可用'});
  }
});
router.get('/:id',async (req:AuthRequest,res)=>{
  const media=privateMediaStore().get(req.params.id);
  if(!media) {res.status(404).json({error:'素材不存在'});return;}
  res.setHeader('Cache-Control','private, no-cache, must-revalidate');res.setHeader('Content-Type',media.mime);
  res.vary('Cookie'); res.vary('Authorization');
  res.setHeader('X-Content-Type-Options','nosniff');
  try {
    const key='media/'+media.id+'.bin';
    const remote=edgeRecord(key);
    if (remote) {
      const preview=req.query.preview;
      if (preview!==undefined && !(preview==='image' && media.mime.startsWith('image/') || preview==='poster' && media.mime.startsWith('video/')))
        return res.status(415).end();
      const url=edgeReadUrl(preview?edgePreview(remote.object_key,preview==='poster'):playbackKey(key))
        ?? (preview==='image'?edgeReadUrl(key):undefined);
      if (!url) return res.status(404).end();
      return res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}).redirect(302,url);
    }
    const source = await ensurePrivateFile(privateMediaStore().filePath(media));
    if (req.query.preview !== undefined) {
      const kind = req.query.preview;
      if (!(kind === 'image' && media.mime.startsWith('image/') || kind === 'poster' && media.mime.startsWith('video/'))) {
        res.setHeader('Cache-Control', 'no-store'); res.status(415).end(); return;
      }
      const preview = await createMediaPreview(source, kind as 'image' | 'poster');
      res.type(kind === 'image' ? 'image/webp' : 'image/jpeg');
      res.sendFile(preview, { cacheControl: false }); return;
    }
    const file = media.mime.startsWith('video/') ? await prepareVideoForDelivery(source) : source;
    if (media.mime.startsWith('video/')) res.type(videoDeliveryContentType(file));
    res.sendFile(file, { cacheControl: false });
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ error: '视频兼容版准备失败，请稍后重试' });
  }
});
export default router;
