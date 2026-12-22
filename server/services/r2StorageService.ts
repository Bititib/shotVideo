import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { sqlite } from '../db/index.js';

export interface R2StorageConfig {
  enabled: boolean;
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  publicBaseUrl: string;
  keyPrefix: string;
  storeReferences: boolean;
  storeUploads: boolean;
  updatedAt?: string;
}

export interface R2StoragePublicConfig {
  enabled: boolean;
  configured: boolean;
  activeSource: 'db' | 'env' | 'none';
  accountId: string;
  accessKeyId: string;
  hasSecretAccessKey: boolean;
  secretAccessKeyMasked: string;
  bucket: string;
  publicBaseUrl: string;
  keyPrefix: string;
  storeReferences: boolean;
  storeUploads: boolean;
  updatedAt: string | null;
}

export interface R2ConnectionTestResult {
  ok: boolean;
  bucketOk: boolean;
  uploadOk: boolean;
  publicUrlOk: boolean | null;
  latencyMs: number;
  message: string;
  publicTestUrl?: string;
}

interface R2ConfigRow {
  id: number;
  enabled: number;
  account_id: string;
  access_key_id: string;
  secret_access_key: string;
  bucket: string;
  public_base_url: string;
  key_prefix: string;
  store_references: number;
  store_uploads: number;
  updated_at: string;
}

let cachedConfig: { config: R2StorageConfig; source: 'db' | 'env' | 'none' } | null = null;

export function ensureR2StorageTable(db: Database.Database = sqlite) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS r2_storage_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      enabled INTEGER NOT NULL DEFAULT 0,
      account_id TEXT NOT NULL DEFAULT '',
      access_key_id TEXT NOT NULL DEFAULT '',
      secret_access_key TEXT NOT NULL DEFAULT '',
      bucket TEXT NOT NULL DEFAULT '',
      public_base_url TEXT NOT NULL DEFAULT '',
      key_prefix TEXT NOT NULL DEFAULT '',
      store_references INTEGER NOT NULL DEFAULT 1,
      store_uploads INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

export function invalidateR2ConfigCache() {
  cachedConfig = null;
}

export function maskSecret(value: string): string {
  const trimmed = String(value || '').trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '****';
  return `${trimmed.slice(0, 3)}****${trimmed.slice(-4)}`;
}

export function normalizePublicBaseUrl(raw: string): string {
  return String(raw || '').trim().replace(/\/+$/, '');
}

export function normalizeKeyPrefix(raw: string): string {
  return String(raw || '').trim().replace(/^\/+/, '').replace(/\/+$/, '');
}

export function buildR2ObjectKey(relativePath: string, keyPrefix = ''): string {
  const cleanRel = String(relativePath || '').replace(/^\/+/, '');
  const cleanPrefix = normalizeKeyPrefix(keyPrefix);
  return cleanPrefix ? `${cleanPrefix}/${cleanRel}` : cleanRel;
}

export function buildR2PublicUrl(publicBaseUrl: string, objectKey: string): string {
  const base = normalizePublicBaseUrl(publicBaseUrl);
  const cleanKey = String(objectKey || '').replace(/^\/+/, '');
  return `${base}/${cleanKey}`;
}

function encodeS3Path(objectKey: string): string {
  return objectKey
    .split('/')
    .map((segment) => encodeURIComponent(segment).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join('/');
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

export interface SignedR2Request {
  url: string;
  headers: Record<string, string>;
}

/**
 * Pure Node.js AWS Signature V4 signer for Cloudflare R2 S3-compatible API.
 */
export function signR2Request(params: {
  method: 'HEAD' | 'GET' | 'PUT' | 'DELETE';
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  objectKey?: string;
  body?: Buffer | string;
  contentType?: string;
  cacheControl?: string;
  now?: Date;
}): SignedR2Request {
  const now = params.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = 'auto';
  const service = 's3';
  const host = `${params.accountId}.r2.cloudflarestorage.com`;
  const encodedBucket = encodeURIComponent(params.bucket);
  const canonicalUri = params.objectKey
    ? `/${encodedBucket}/${encodeS3Path(params.objectKey)}`
    : `/${encodedBucket}`;

  const payloadHash = params.body !== undefined ? sha256Hex(params.body) : sha256Hex('');

  const headerEntries: Array<[string, string]> = [
    ['host', host],
    ['x-amz-content-sha256', payloadHash],
    ['x-amz-date', amzDate],
  ];
  if (params.contentType) headerEntries.push(['content-type', params.contentType]);
  if (params.cacheControl) headerEntries.push(['cache-control', params.cacheControl]);
  headerEntries.sort((a, b) => a[0].localeCompare(b[0]));

  const canonicalHeaders = headerEntries.map(([k, v]) => `${k}:${v.trim()}\n`).join('');
  const signedHeaders = headerEntries.map(([k]) => k).join(';');
  const canonicalRequest = [
    params.method,
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const headers: Record<string, string> = {
    Authorization: `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (params.contentType) headers['Content-Type'] = params.contentType;
  if (params.cacheControl) headers['Cache-Control'] = params.cacheControl;

  return {
    url: `https://${host}${canonicalUri}`,
    headers,
  };
}

function loadEnvConfig(): R2StorageConfig | null {
  const accountId = (process.env.R2_ACCOUNT_ID || '').trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || '').trim();
  const bucket = (process.env.R2_BUCKET || '').trim();
  const publicBaseUrl = normalizePublicBaseUrl(process.env.R2_PUBLIC_BASE_URL || '');
  if (!accountId && !accessKeyId && !bucket && !publicBaseUrl) return null;
  return {
    enabled: process.env.R2_ENABLED === 'true',
    accountId,
    accessKeyId,
    secretAccessKey,
    bucket,
    publicBaseUrl,
    keyPrefix: normalizeKeyPrefix(process.env.R2_PREFIX || ''),
    storeReferences: process.env.R2_STORE_REFERENCES !== 'false',
    storeUploads: process.env.R2_STORE_UPLOADS !== 'false',
  };
}

export function isR2Configured(cfg: R2StorageConfig): boolean {
  return Boolean(
    cfg.accountId.trim()
      && cfg.accessKeyId.trim()
      && cfg.secretAccessKey.trim()
      && cfg.bucket.trim()
      && cfg.publicBaseUrl.trim(),
  );
}

export function getR2ConfigWithSource(): { config: R2StorageConfig; source: 'db' | 'env' | 'none' } {
  if (cachedConfig) return cachedConfig;
  try {
    ensureR2StorageTable(sqlite);
    const row = sqlite.prepare('SELECT * FROM r2_storage_config WHERE id = 1').get() as R2ConfigRow | undefined;
    if (row) {
      cachedConfig = {
        source: 'db',
        config: {
          enabled: Boolean(row.enabled),
          accountId: row.account_id || '',
          accessKeyId: row.access_key_id || '',
          secretAccessKey: row.secret_access_key || '',
          bucket: row.bucket || '',
          publicBaseUrl: normalizePublicBaseUrl(row.public_base_url || ''),
          keyPrefix: normalizeKeyPrefix(row.key_prefix || ''),
          storeReferences: Boolean(row.store_references),
          storeUploads: Boolean(row.store_uploads),
          updatedAt: row.updated_at,
        },
      };
      return cachedConfig;
    }
  } catch {
    // Fall through to env config if DB unavailable
  }

  const envCfg = loadEnvConfig();
  if (envCfg) {
    cachedConfig = { source: 'env', config: envCfg };
    return cachedConfig;
  }

  cachedConfig = {
    source: 'none',
    config: {
      enabled: false,
      accountId: '',
      accessKeyId: '',
      secretAccessKey: '',
      bucket: '',
      publicBaseUrl: '',
      keyPrefix: '',
      storeReferences: true,
      storeUploads: true,
    },
  };
  return cachedConfig;
}

export function getR2Config(): R2StorageConfig {
  return getR2ConfigWithSource().config;
}

export function isR2ActiveForReferences(): boolean {
  const cfg = getR2Config();
  return cfg.enabled && cfg.storeReferences && isR2Configured(cfg);
}

export function isR2ActiveForUploads(): boolean {
  const cfg = getR2Config();
  return cfg.enabled && cfg.storeUploads && isR2Configured(cfg);
}

export function getR2PublicConfig(): R2StoragePublicConfig {
  const { config, source } = getR2ConfigWithSource();
  return {
    enabled: config.enabled,
    configured: isR2Configured(config),
    activeSource: source,
    accountId: config.accountId,
    accessKeyId: config.accessKeyId,
    hasSecretAccessKey: Boolean(config.secretAccessKey),
    secretAccessKeyMasked: maskSecret(config.secretAccessKey),
    bucket: config.bucket,
    publicBaseUrl: config.publicBaseUrl,
    keyPrefix: config.keyPrefix,
    storeReferences: config.storeReferences,
    storeUploads: config.storeUploads,
    updatedAt: config.updatedAt || null,
  };
}

export interface UpdateR2ConfigInput {
  enabled?: boolean;
  accountId?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  bucket?: string;
  publicBaseUrl?: string;
  keyPrefix?: string;
  storeReferences?: boolean;
  storeUploads?: boolean;
}

export function validateR2ConfigInput(cfg: R2StorageConfig): string | null {
  if (cfg.accountId && !/^[a-zA-Z0-9_-]{8,128}$/.test(cfg.accountId)) {
    return 'Account ID 格式无效，请填写 Cloudflare 账号 ID';
  }
  if (cfg.bucket && !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(cfg.bucket)) {
    return 'Bucket 名称格式无效（仅支持小写字母、数字、连字符和点，长度 3-63）';
  }
  if (cfg.publicBaseUrl) {
    try {
      const parsed = new URL(cfg.publicBaseUrl);
      if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
        return '公开访问域名必须是有效的 HTTPS 地址';
      }
    } catch {
      return '公开访问域名格式无效，例如 https://media.yourdomain.com';
    }
  }
  if (cfg.enabled && !isR2Configured(cfg)) {
    return '启用 R2 前请完整填写 Account ID、Bucket、Access Key ID、Secret Access Key 和公开访问域名';
  }
  return null;
}

export function saveR2Config(input: UpdateR2ConfigInput): R2StoragePublicConfig {
  ensureR2StorageTable(sqlite);
  const current = getR2Config();
  const next: R2StorageConfig = {
    enabled: input.enabled !== undefined ? Boolean(input.enabled) : current.enabled,
    accountId: input.accountId !== undefined ? String(input.accountId).trim() : current.accountId,
    accessKeyId: input.accessKeyId !== undefined ? String(input.accessKeyId).trim() : current.accessKeyId,
    secretAccessKey:
      typeof input.secretAccessKey === 'string' && input.secretAccessKey.trim()
        ? input.secretAccessKey.trim()
        : current.secretAccessKey,
    bucket: input.bucket !== undefined ? String(input.bucket).trim() : current.bucket,
    publicBaseUrl:
      input.publicBaseUrl !== undefined ? normalizePublicBaseUrl(input.publicBaseUrl) : current.publicBaseUrl,
    keyPrefix: input.keyPrefix !== undefined ? normalizeKeyPrefix(input.keyPrefix) : current.keyPrefix,
    storeReferences:
      input.storeReferences !== undefined ? Boolean(input.storeReferences) : current.storeReferences,
    storeUploads: input.storeUploads !== undefined ? Boolean(input.storeUploads) : current.storeUploads,
  };

  const validationError = validateR2ConfigInput(next);
  if (validationError) {
    throw Object.assign(new Error(validationError), { status: 400 });
  }

  sqlite
    .prepare(
      `INSERT INTO r2_storage_config (
        id, enabled, account_id, access_key_id, secret_access_key, bucket,
        public_base_url, key_prefix, store_references, store_uploads, updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(id) DO UPDATE SET
        enabled = excluded.enabled,
        account_id = excluded.account_id,
        access_key_id = excluded.access_key_id,
        secret_access_key = excluded.secret_access_key,
        bucket = excluded.bucket,
        public_base_url = excluded.public_base_url,
        key_prefix = excluded.key_prefix,
        store_references = excluded.store_references,
        store_uploads = excluded.store_uploads,
        updated_at = datetime('now')`,
    )
    .run(
      next.enabled ? 1 : 0,
      next.accountId,
      next.accessKeyId,
      next.secretAccessKey,
      next.bucket,
      next.publicBaseUrl,
      next.keyPrefix,
      next.storeReferences ? 1 : 0,
      next.storeUploads ? 1 : 0,
    );

  invalidateR2ConfigCache();
  return getR2PublicConfig();
}

export async function uploadBufferToR2(
  buffer: Buffer,
  relativePath: string,
  contentType: string,
  options: { cacheControl?: string; configOverride?: R2StorageConfig; timeoutMs?: number } = {},
): Promise<string> {
  const cfg = options.configOverride ?? getR2Config();
  if (!isR2Configured(cfg)) {
    throw new Error('R2 存储尚未完成配置');
  }
  const objectKey = buildR2ObjectKey(relativePath, cfg.keyPrefix);
  const signed = signR2Request({
    method: 'PUT',
    accountId: cfg.accountId,
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    bucket: cfg.bucket,
    objectKey,
    body: buffer,
    contentType: contentType || 'application/octet-stream',
    cacheControl: options.cacheControl || 'public, max-age=31536000, immutable',
  });

  const res = await fetch(signed.url, {
    method: 'PUT',
    headers: signed.headers,
    body: new Uint8Array(buffer),
    signal: AbortSignal.timeout(options.timeoutMs ?? 60_000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`R2 上传失败 (HTTP ${res.status})${errText ? `: ${errText.slice(0, 180)}` : ''}`);
  }
  return buildR2PublicUrl(cfg.publicBaseUrl, objectKey);
}

export async function deleteObjectFromR2(
  relativePath: string,
  configOverride?: R2StorageConfig,
): Promise<void> {
  const cfg = configOverride ?? getR2Config();
  if (!isR2Configured(cfg)) return;
  const objectKey = buildR2ObjectKey(relativePath, cfg.keyPrefix);
  const signed = signR2Request({
    method: 'DELETE',
    accountId: cfg.accountId,
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    bucket: cfg.bucket,
    objectKey,
  });
  await fetch(signed.url, {
    method: 'DELETE',
    headers: signed.headers,
    signal: AbortSignal.timeout(15_000),
  }).catch(() => {});
}

export function mirrorFileToR2InBackground(localPath: string, relativePath: string, contentType: string): void {
  if (!isR2ActiveForUploads()) return;
  void fs
    .readFile(localPath)
    .then((buf) => uploadBufferToR2(buf, relativePath, contentType))
    .catch((err) => {
      console.warn(`[r2] 后台同步失败 (${relativePath}):`, err instanceof Error ? err.message : err);
    });
}

export function getR2FallbackUrl(relativePath: string): string | null {
  const cfg = getR2Config();
  if (!cfg.enabled || !isR2Configured(cfg)) return null;
  const key = buildR2ObjectKey(relativePath, cfg.keyPrefix);
  return buildR2PublicUrl(cfg.publicBaseUrl, key);
}

export async function testR2Connection(override?: UpdateR2ConfigInput): Promise<R2ConnectionTestResult> {
  const started = Date.now();
  const current = getR2Config();
  const cfg: R2StorageConfig = {
    ...current,
    ...(override?.accountId !== undefined ? { accountId: String(override.accountId).trim() } : {}),
    ...(override?.accessKeyId !== undefined ? { accessKeyId: String(override.accessKeyId).trim() } : {}),
    ...(typeof override?.secretAccessKey === 'string' && override.secretAccessKey.trim()
      ? { secretAccessKey: override.secretAccessKey.trim() }
      : {}),
    ...(override?.bucket !== undefined ? { bucket: String(override.bucket).trim() } : {}),
    ...(override?.publicBaseUrl !== undefined
      ? { publicBaseUrl: normalizePublicBaseUrl(override.publicBaseUrl) }
      : {}),
    ...(override?.keyPrefix !== undefined ? { keyPrefix: normalizeKeyPrefix(override.keyPrefix) } : {}),
    enabled: true,
  };

  const validationError = validateR2ConfigInput(cfg);
  if (validationError) {
    return { ok: false, bucketOk: false, uploadOk: false, publicUrlOk: null, latencyMs: Date.now() - started, message: validationError };
  }

  let bucketOk = false;
  let uploadOk = false;
  let publicUrlOk: boolean | null = null;
  const probeRelPath = `_healthcheck/r2-probe-${Date.now()}.txt`;
  const probeBody = Buffer.from(`r2-ok-${Date.now()}`, 'utf8');

  try {
    const headReq = signR2Request({
      method: 'HEAD',
      accountId: cfg.accountId,
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
      bucket: cfg.bucket,
    });
    const headRes = await fetch(headReq.url, {
      method: 'HEAD',
      headers: headReq.headers,
      signal: AbortSignal.timeout(15_000),
    });
    if (!headRes.ok) {
      return {
        ok: false,
        bucketOk: false,
        uploadOk: false,
        publicUrlOk: null,
        latencyMs: Date.now() - started,
        message: `Bucket 校验失败 (HTTP ${headRes.status})，请检查 Account ID、Bucket 名称与 API Token 权限`,
      };
    }
    bucketOk = true;

    const publicTestUrl = await uploadBufferToR2(probeBody, probeRelPath, 'text/plain; charset=utf-8', {
      cacheControl: 'no-store',
      configOverride: cfg,
      timeoutMs: 15_000,
    });
    uploadOk = true;

    try {
      const pubRes = await fetch(publicTestUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(15_000),
      });
      publicUrlOk = pubRes.ok;
      if (!pubRes.ok) {
        await deleteObjectFromR2(probeRelPath, cfg);
        return {
          ok: false,
          bucketOk,
          uploadOk,
          publicUrlOk: false,
          latencyMs: Date.now() - started,
          publicTestUrl,
          message: `R2 写入成功，但公开域名访问返回 HTTP ${pubRes.status}，请检查 R2 公共访问或自定义域名绑定`,
        };
      }
    } catch (pubErr: any) {
      await deleteObjectFromR2(probeRelPath, cfg);
      return {
        ok: false,
        bucketOk,
        uploadOk,
        publicUrlOk: false,
        latencyMs: Date.now() - started,
        publicTestUrl,
        message: `R2 写入成功，但公开域名无法连通：${pubErr?.message || '网络超时'}`,
      };
    }

    await deleteObjectFromR2(probeRelPath, cfg);
    return {
      ok: true,
      bucketOk,
      uploadOk,
      publicUrlOk: true,
      latencyMs: Date.now() - started,
      publicTestUrl,
      message: 'R2 存储连接、写入与公开域名访问全部验证通过',
    };
  } catch (err: any) {
    return {
      ok: false,
      bucketOk,
      uploadOk,
      publicUrlOk,
      latencyMs: Date.now() - started,
      message: err?.message || 'R2 连接测试失败',
    };
  }
}

const BACKFILL_MIME_BY_EXT: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.aac': 'audio/aac',
};

export interface LocalUploadsSummary {
  fileCount: number;
  totalBytes: number;
}

export interface R2BackfillJobStatus {
  status: 'idle' | 'running' | 'completed' | 'stopped' | 'failed';
  deleteLocalAfterUpload: boolean;
  minAgeHours: number;
  total: number;
  scanned: number;
  uploaded: number;
  skipped: number;
  deletedLocal: number;
  failed: number;
  bytesUploaded: number;
  bytesFreed: number;
  startedAt: string | null;
  finishedAt: string | null;
  lastError: string | null;
}

let backfillJob: R2BackfillJobStatus = {
  status: 'idle',
  deleteLocalAfterUpload: false,
  minAgeHours: 24,
  total: 0,
  scanned: 0,
  uploaded: 0,
  skipped: 0,
  deletedLocal: 0,
  failed: 0,
  bytesUploaded: 0,
  bytesFreed: 0,
  startedAt: null,
  finishedAt: null,
  lastError: null,
};
let backfillStopRequested = false;

async function collectUploadFiles(rootDir: string): Promise<Array<{ fullPath: string; relPath: string; size: number; mtimeMs: number }>> {
  const results: Array<{ fullPath: string; relPath: string; size: number; mtimeMs: number }> = [];
  const walk = async (dir: string) => {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.endsWith('.part') || entry.name.endsWith('.tmp')) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!BACKFILL_MIME_BY_EXT[ext]) continue;
        try {
          const stat = await fs.stat(fullPath);
          if (stat.size <= 0) continue;
          const rel = path.relative(rootDir, fullPath).split(path.sep).join('/');
          results.push({ fullPath, relPath: `uploads/${rel}`, size: stat.size, mtimeMs: stat.mtimeMs });
        } catch {
          // Skip files that disappeared mid-scan
        }
      }
    }
  };
  await walk(rootDir);
  return results;
}

export async function getLocalUploadsSummary(uploadsDir = path.resolve(process.cwd(), 'data/uploads')): Promise<LocalUploadsSummary> {
  const files = await collectUploadFiles(uploadsDir);
  return {
    fileCount: files.length,
    totalBytes: files.reduce((sum, f) => sum + f.size, 0),
  };
}

export async function objectExistsInR2(
  relativePath: string,
  configOverride?: R2StorageConfig,
): Promise<boolean> {
  const cfg = configOverride ?? getR2Config();
  if (!isR2Configured(cfg)) return false;
  const objectKey = buildR2ObjectKey(relativePath, cfg.keyPrefix);
  const signed = signR2Request({
    method: 'HEAD',
    accountId: cfg.accountId,
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    bucket: cfg.bucket,
    objectKey,
  });
  const res = await fetch(signed.url, {
    method: 'HEAD',
    headers: signed.headers,
    signal: AbortSignal.timeout(15_000),
  });
  return res.ok;
}

export function getR2BackfillStatus(): R2BackfillJobStatus {
  return { ...backfillJob };
}

export function stopR2BackfillJob(): R2BackfillJobStatus {
  if (backfillJob.status === 'running') {
    backfillStopRequested = true;
  }
  return getR2BackfillStatus();
}

export async function runR2BackfillSync(options: {
  deleteLocalAfterUpload?: boolean;
  minAgeHours?: number;
  uploadsDir?: string;
  configOverride?: R2StorageConfig;
} = {}): Promise<R2BackfillJobStatus> {
  const cfg = options.configOverride ?? getR2Config();
  if (!cfg.enabled || !isR2Configured(cfg)) {
    throw Object.assign(new Error('请先配置并启用 Cloudflare R2 存储'), { status: 400 });
  }
  if (backfillJob.status === 'running') {
    return getR2BackfillStatus();
  }

  const uploadsDir = options.uploadsDir || path.resolve(process.cwd(), 'data/uploads');
  const deleteLocalAfterUpload = Boolean(options.deleteLocalAfterUpload);
  const minAgeHours = Math.max(0, Number.isFinite(Number(options.minAgeHours)) ? Number(options.minAgeHours) : 24);
  const cutoffMs = Date.now() - minAgeHours * 3600 * 1000;

  backfillStopRequested = false;
  backfillJob = {
    status: 'running',
    deleteLocalAfterUpload,
    minAgeHours,
    total: 0,
    scanned: 0,
    uploaded: 0,
    skipped: 0,
    deletedLocal: 0,
    failed: 0,
    bytesUploaded: 0,
    bytesFreed: 0,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    lastError: null,
  };

  try {
    const files = await collectUploadFiles(uploadsDir);
    backfillJob.total = files.length;

    for (const file of files) {
      if (backfillStopRequested) {
        backfillJob.status = 'stopped';
        backfillJob.finishedAt = new Date().toISOString();
        return getR2BackfillStatus();
      }
      backfillJob.scanned += 1;
      const ext = path.extname(file.fullPath).toLowerCase();
      const contentType = BACKFILL_MIME_BY_EXT[ext] || 'application/octet-stream';

      try {
        let confirmedOnR2 = await objectExistsInR2(file.relPath, cfg);
        if (confirmedOnR2) {
          backfillJob.skipped += 1;
        } else {
          const buf = await fs.readFile(file.fullPath);
          await uploadBufferToR2(buf, file.relPath, contentType, { configOverride: cfg, timeoutMs: 120_000 });
          confirmedOnR2 = true;
          backfillJob.uploaded += 1;
          backfillJob.bytesUploaded += buf.length;
        }

        if (deleteLocalAfterUpload && confirmedOnR2 && (minAgeHours === 0 || file.mtimeMs <= cutoffMs)) {
          await fs.unlink(file.fullPath).catch(() => {});
          backfillJob.deletedLocal += 1;
          backfillJob.bytesFreed += file.size;
        }
      } catch (err: any) {
        backfillJob.failed += 1;
        backfillJob.lastError = err?.message || `同步失败 (${file.relPath})`;
      }
    }

    backfillJob.status = 'completed';
    backfillJob.finishedAt = new Date().toISOString();
    return getR2BackfillStatus();
  } catch (err: any) {
    backfillJob.status = 'failed';
    backfillJob.lastError = err?.message || '历史文件同步异常终止';
    backfillJob.finishedAt = new Date().toISOString();
    return getR2BackfillStatus();
  }
}

export function startR2BackfillJob(options: {
  deleteLocalAfterUpload?: boolean;
  minAgeHours?: number;
} = {}): R2BackfillJobStatus {
  const cfg = getR2Config();
  if (!cfg.enabled || !isR2Configured(cfg)) {
    throw Object.assign(new Error('请先配置并启用 Cloudflare R2 存储'), { status: 400 });
  }
  if (backfillJob.status === 'running') {
    return getR2BackfillStatus();
  }
  void runR2BackfillSync(options);
  return getR2BackfillStatus();
}
