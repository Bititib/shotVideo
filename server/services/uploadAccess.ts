import { AsyncLocalStorage } from 'node:async_hooks';
import type Database from 'better-sqlite3';
let sqlite: Database.Database | undefined;
const MAX_ACCESS_CACHE = 4000;
const ownsNegativeCache = new Map<string, number>();
const publicVideoNegativeCache = new Map<string, number>();
const reviewScanCache = new Map<string, { allowed: boolean; expires: number }>();

function setBounded<K, V>(map: Map<K, V>, key: K, value: V) {
  if (map.size >= MAX_ACCESS_CACHE && !map.has(key)) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function candidateResultUrls(resource: string): string[] {
  const urls = [resource, '/api' + resource];
  const rawBase = process.env.BACKEND_URL;
  if (rawBase) {
    try {
      const origin = new URL(rawBase).origin;
      urls.push(origin + resource, origin + '/api' + resource);
    } catch { /* ignore invalid BACKEND_URL */ }
  }
  return urls;
}

function embeddedImageRecordId(resource: string): number | null {
  const basename = resource.split('/').pop() || '';
  const match = basename.match(/^(?:web|spec)_image_(\d+)_/);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

const NON_VIDEO_MEDIA_EXT = /\.(?:png|jpe?g|webp|gif|avif|tiff?|mp3|wav|ogg|flac|m4a)$/i;

export function configureUploadAccess(database: Database.Database) {
  sqlite = database;
  ownsNegativeCache.clear();
  publicVideoNegativeCache.clear();
  reviewScanCache.clear();
}
import { publishReferenceUrl } from './publicReferenceService.js';

export const mediaOwnerContext = new AsyncLocalStorage<number>();
export function uploadPath(source: string): string | null {
  try {
    const u=new URL(source,'http://local.invalid');
    if (/^https?:/.test(source)&&process.env.BACKEND_URL&&u.origin!==new URL(process.env.BACKEND_URL).origin) return null;
    const pathname=decodeURIComponent(u.pathname).replace(/^\/api\/uploads\//,'/uploads/');
    if (!pathname.startsWith('/uploads/')||pathname.includes('\\')||pathname.includes('\0')||pathname.split('/').some(p=>p==='..'||p==='.')) return null;
    return pathname;
  } catch {return null;}
}
function ensure() {sqlite.exec('CREATE TABLE IF NOT EXISTS upload_owners (path TEXT NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY(path,user_id))');}
export function registerUpload(source: string, owner=mediaOwnerContext.getStore()) {
  const resource=uploadPath(source);
  if(resource&&owner&&sqlite) {
    ensure();
    sqlite.prepare('INSERT OR IGNORE INTO upload_owners(path,user_id) VALUES(?,?)').run(resource,owner);
    ownsNegativeCache.delete(`${owner}:${resource}`);
  }
  return source;
}
/** Only use on a freshly written file or an already-authorized reference. */
export function issueUploadUrl(source: string, base?: string, _seconds=3600) {
  const resource=uploadPath(/^https?:/.test(source) ? new URL(source).pathname : source);if(!resource)return source;
  registerUpload(resource);
  const origin=base||(/^https?:/.test(source)?new URL(source).origin:process.env.BACKEND_URL||'');
  return publishReferenceUrl(resource, origin);
}

function rowMatchesOwnedResource(row: { result_url?: string | null; metadata?: string | null }, resource: string): boolean {
  let meta: any = {};
  try { meta = JSON.parse(row.metadata || '{}'); } catch {}
  return [row.result_url, ...(Array.isArray(meta.imageUrls) ? meta.imageUrls : [])]
    .some(src => typeof src === 'string' && uploadPath(src) === resource);
}

export function ownsUpload(owner: number, source: string): boolean {
  const resource=uploadPath(source);if(!resource||!sqlite)return false;
  ensure();
  if(sqlite.prepare('SELECT 1 FROM upload_owners WHERE path=? AND user_id=?').get(resource,owner))return true;
  // Backward compatibility: only generated result fields establish ownership.
  // User-editable canvas documents and submitted reference fields cannot grant it.
  if(!sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='contents'").get())return false;

  // Fast path 1: indexed exact match on result_url.
  const candidates = candidateResultUrls(resource);
  const placeholders = candidates.map(() => '?').join(',');
  if (sqlite.prepare(`SELECT 1 FROM contents WHERE user_id=? AND result_url IN (${placeholders}) LIMIT 1`).get(owner, ...candidates)) {
    registerUpload(source, owner);
    return true;
  }

  // Fast path 2: primary-key lookup when filename encodes the content ID.
  const embeddedId = embeddedImageRecordId(resource);
  if (embeddedId) {
    const row = sqlite.prepare('SELECT result_url,metadata FROM contents WHERE id=? AND user_id=?').get(embeddedId, owner) as any;
    if (row && rowMatchesOwnedResource(row, resource)) {
      registerUpload(source, owner);
      return true;
    }
  }

  const negKey = `${owner}:${resource}`;
  const negExpires = ownsNegativeCache.get(negKey);
  if (negExpires && negExpires > Date.now()) return false;

  const basename = resource.split('/').pop();
  const records=sqlite.prepare('SELECT result_url,metadata FROM contents WHERE user_id=? AND (result_url LIKE ? OR metadata LIKE ?)').all(owner,`%${basename}%`,`%${basename}%`) as any[];
  const found=records.some(row => rowMatchesOwnedResource(row, resource));
  if(found) {
    registerUpload(source,owner);
  } else {
    setBounded(ownsNegativeCache, negKey, Date.now() + 30_000);
  }
  return found;
}

export function ownsResultUrl(owner: number, source: string): boolean {
  if(uploadPath(source))return ownsUpload(owner,source);
  if(!sqlite||!/^https?:\/\//.test(source))return false;
  return !!sqlite.prepare('SELECT 1 FROM contents WHERE user_id=? AND result_url=? LIMIT 1').get(owner,source);
}

/** Only completed video result fields are public. Reference metadata, uploaded
 * materials, images and in-progress/failed tasks must never grant public access. */
export function isPublicVideoResult(source: string): boolean {
  if (!sqlite || !source) return false;
  const resource = uploadPath(source);
  if (!resource) {
    if (!/^https?:\/\//.test(source)) return false;
    return !!sqlite.prepare("SELECT 1 FROM contents WHERE type='video' AND status='completed' AND result_url=? LIMIT 1").get(source);
  }
  const candidates = candidateResultUrls(resource);
  const placeholders = candidates.map(() => '?').join(',');
  if (sqlite.prepare(`SELECT 1 FROM contents WHERE type='video' AND status='completed' AND result_url IN (${placeholders}) LIMIT 1`).get(...candidates)) {
    return true;
  }
  // Skip slow LIKE scan for known image/audio files.
  if (NON_VIDEO_MEDIA_EXT.test(resource)) return false;

  const negExpires = publicVideoNegativeCache.get(resource);
  if (negExpires && negExpires > Date.now()) return false;

  const basename = resource.split('/').pop();
  if (!basename) return false;
  const matched = (sqlite.prepare("SELECT result_url FROM contents WHERE type='video' AND status='completed' AND result_url LIKE ?")
    .all(`%${basename}%`) as { result_url: string }[])
    .some(row => uploadPath(row.result_url) === resource);
  if (!matched) {
    setBounded(publicVideoNegativeCache, resource, Date.now() + 30_000);
  }
  return matched;
}

function rowMatchesReviewResource(row: { result_url?: string | null; metadata?: string | null }, resource: string): boolean {
  let meta: any = {};
  try { meta = JSON.parse(row.metadata || '{}'); } catch {}
  const referenceFields = ['reference_images', 'image_urls', 'images', 'image_refs', 'referenceImages', 'reference_image', 'image_url',
    'reference_videos', 'video_urls', 'videos', 'video_refs', 'referenceVideos', 'reference_video', 'video_url',
    'audio_urls', 'reference_audios', 'audios', 'audio_refs', 'referenceAudios', 'audio_url', 'reference_audio',
    'first_frame', 'first_frame_url', 'firstFrame', 'last_frame', 'last_frame_url', 'lastFrame', 'end_frame_url'];
  const references = referenceFields.flatMap(key => Array.isArray(meta[key]) ? meta[key] : [meta[key]]);
  return [row.result_url, ...(Array.isArray(meta.imageUrls) ? meta.imageUrls : []), ...references]
    .some(src => typeof src === 'string' && uploadPath(src) === resource);
}

/** Admin review is limited to recorded results and local task references. */
export function canReviewResultUrl(viewer: number, source: string): boolean {
  if (!sqlite) return false;
  const account = sqlite.prepare('SELECT role,is_active FROM users WHERE id=?').get(viewer) as any;
  if (!account?.is_active || !['admin', 'super_admin'].includes(account.role)) return false;
  const resource = uploadPath(source);
  if (!resource) {
    return /^https?:\/\//.test(source)
      && !!sqlite.prepare('SELECT 1 FROM contents WHERE result_url=? LIMIT 1').get(source);
  }

  // Fast path 1: indexed exact match on result_url.
  const candidates = candidateResultUrls(resource);
  const placeholders = candidates.map(() => '?').join(',');
  if (sqlite.prepare(`SELECT 1 FROM contents WHERE result_url IN (${placeholders}) LIMIT 1`).get(...candidates)) {
    return true;
  }

  // Fast path 2: primary-key lookup when filename encodes the content ID.
  const embeddedId = embeddedImageRecordId(resource);
  if (embeddedId) {
    const row = sqlite.prepare('SELECT result_url,metadata FROM contents WHERE id=?').get(embeddedId) as any;
    if (row && rowMatchesReviewResource(row, resource)) return true;
  }

  const cached = reviewScanCache.get(resource);
  if (cached && cached.expires > Date.now()) return cached.allowed;

  const basename = resource.split('/').pop();
  const records = sqlite.prepare('SELECT result_url,metadata FROM contents WHERE result_url LIKE ? OR metadata LIKE ?')
    .all(`%${basename}%`, `%${basename}%`) as any[];
  const allowed = records.some(row => rowMatchesReviewResource(row, resource));
  setBounded(reviewScanCache, resource, {
    allowed,
    expires: Date.now() + (allowed ? 5 * 60_000 : 60_000),
  });
  return allowed;
}
