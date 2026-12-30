import { finishLocalTask, registerLocalTask, sameLocalFile } from './r2LocalTasks.js';
import { preserveUploadPreview } from './mediaPreviewService.js';
import { verifyReplica } from './verifiedReplica.js';
import crypto from 'node:crypto';
import { openAsBlob } from 'node:fs';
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

export interface R2BucketRecord {
  id: number;
  name: string;
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  publicBaseUrl: string;
  keyPrefix: string;
  quotaGb: number;
  usedBytes: number;
  objectCount: number;
  lastUsageCheckedAt: string | null;
  isActive: boolean;
  priority: number;
  createdAt: string;
  updatedAt: string;
}

export interface R2BucketPublic {
  id: number;
  name: string;
  accountId: string;
  accessKeyId: string;
  hasSecretAccessKey: boolean;
  secretAccessKeyMasked: string;
  bucket: string;
  publicBaseUrl: string;
  keyPrefix: string;
  quotaGb: number;
  quotaBytes: number;
  usedBytes: number;
  remainingBytes: number;
  usagePercent: number;
  objectCount: number;
  lastUsageCheckedAt: string | null;
  isActive: boolean;
  configured: boolean;
  priority: number;
  inCooldown: boolean;
  cooldownUntil: string | null;
  createdAt: string;
  updatedAt: string;
}

export type R2AllocationStrategy = 'lowest_usage_ratio' | 'most_free' | 'priority_fill';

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
  deleteLocalAfterUpload: boolean;
  allocationStrategy: R2AllocationStrategy;
  safetyThresholdPercent: number;
  autoFailover: boolean;
  recommendedBucketId: number | null;
  updatedAt: string | null;
  buckets: R2BucketPublic[];
  totalQuotaBytes: number;
  totalUsedBytes: number;
  totalRemainingBytes: number;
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

export interface R2BucketUsageResult {
  bucketId: number;
  usedBytes: number;
  objectCount: number;
  quotaBytes: number;
  remainingBytes: number;
  usagePercent: number;
  truncated: boolean;
  checkedAt: string;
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
  delete_local_after_upload?: number;
  allocation_strategy?: string;
  safety_threshold_percent?: number;
  auto_failover?: number;
  updated_at: string;
}

interface R2BucketRow {
  id: number;
  name: string;
  account_id: string;
  access_key_id: string;
  secret_access_key: string;
  bucket: string;
  public_base_url: string;
  key_prefix: string;
  quota_gb: number;
  used_bytes: number;
  object_count: number;
  last_usage_checked_at: string | null;
  is_active: number;
  priority: number;
  created_at: string;
  updated_at: string;
}

const GB = 1024 * 1024 * 1024;
const BUCKET_FAILOVER_COOLDOWN_MS = 120_000;
const bucketCooldownUntil = new Map<number, number>();
let cachedSettings: {
  enabled: boolean;
  storeReferences: boolean;
  storeUploads: boolean;
  deleteLocalAfterUpload: boolean;
  allocationStrategy: R2AllocationStrategy;
  safetyThresholdPercent: number;
  autoFailover: boolean;
  updatedAt: string | null;
  source: 'db' | 'env' | 'none';
} | null = null;
let cachedBuckets: R2BucketRecord[] | null = null;

function normalizeAllocationStrategy(raw: unknown): R2AllocationStrategy {
  if (raw === 'most_free' || raw === 'priority_fill' || raw === 'lowest_usage_ratio') return raw;
  return 'lowest_usage_ratio';
}

function normalizeSafetyThreshold(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return 95;
  return Math.min(100, Math.max(50, Math.round(num)));
}

export function noteEdgeStorageFailure(id:number) {
  if (id>0 && getGlobalSettings().autoFailover) {
    bucketCooldownUntil.set(id, Date.now()+BUCKET_FAILOVER_COOLDOWN_MS);
  }
}

export function clearBucketCooldown(bucketId: number) {
  if (bucketId > 0) bucketCooldownUntil.delete(bucketId);
}

export function isR2AutoFailoverEnabled(): boolean {
  return getGlobalSettings().autoFailover;
}

export function clearR2BucketCooldowns() {
  bucketCooldownUntil.clear();
}

function getBucketCooldownUntil(bucketId: number, now = Date.now()): number | null {
  const until = bucketCooldownUntil.get(bucketId);
  if (!until) return null;
  if (now >= until) {
    bucketCooldownUntil.delete(bucketId);
    return null;
  }
  return until;
}

function isBucketInCooldown(bucketId: number, now = Date.now()): boolean {
  return getBucketCooldownUntil(bucketId, now) !== null;
}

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
      delete_local_after_upload INTEGER NOT NULL DEFAULT 1,
      allocation_strategy TEXT NOT NULL DEFAULT 'lowest_usage_ratio',
      safety_threshold_percent INTEGER NOT NULL DEFAULT 95,
      auto_failover INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS r2_storage_buckets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL DEFAULT '默认 R2 桶',
      account_id TEXT NOT NULL DEFAULT '',
      access_key_id TEXT NOT NULL DEFAULT '',
      secret_access_key TEXT NOT NULL DEFAULT '',
      bucket TEXT NOT NULL DEFAULT '',
      public_base_url TEXT NOT NULL DEFAULT '',
      key_prefix TEXT NOT NULL DEFAULT '',
      quota_gb REAL NOT NULL DEFAULT 10,
      used_bytes INTEGER NOT NULL DEFAULT 0,
      object_count INTEGER NOT NULL DEFAULT 0,
      last_usage_checked_at TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      priority INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS r2_private_files (
      local_key TEXT PRIMARY KEY, object_key TEXT UNIQUE NOT NULL, secret BLOB NOT NULL,
      digest TEXT NOT NULL, verified INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS r2_local_tasks (
      relative_path TEXT PRIMARY KEY, stamp TEXT NOT NULL, kind TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS r2_edge_objects (
      path TEXT PRIMARY KEY, logical TEXT UNIQUE, object_key TEXT NOT NULL,
      bucket TEXT NOT NULL, prefix TEXT NOT NULL, mime TEXT NOT NULL,
      private INTEGER NOT NULL, size INTEGER NOT NULL, digest TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS r2_verified_files (
      relative_path TEXT PRIMARY KEY, public_url TEXT NOT NULL, digest TEXT NOT NULL,
      bucket_id INTEGER NOT NULL, size_bytes INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS r2_object_locations (
      relative_path TEXT PRIMARY KEY,
      bucket_id INTEGER NOT NULL,
      public_url TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Safe additive column migrations for existing databases
  try {
    const cols = db.prepare('PRAGMA table_info(r2_storage_config)').all() as Array<{ name: string }>;
    const names = new Set(cols.map((c) => c.name));
    if (!names.has('allocation_strategy')) {
      db.exec("ALTER TABLE r2_storage_config ADD COLUMN allocation_strategy TEXT NOT NULL DEFAULT 'lowest_usage_ratio'");
    }
    if (!names.has('safety_threshold_percent')) {
      db.exec('ALTER TABLE r2_storage_config ADD COLUMN safety_threshold_percent INTEGER NOT NULL DEFAULT 95');
    }
    if (!names.has('auto_failover')) {
      db.exec('ALTER TABLE r2_storage_config ADD COLUMN auto_failover INTEGER NOT NULL DEFAULT 1');
    }
    if (!names.has('delete_local_after_upload')) {
      db.exec('ALTER TABLE r2_storage_config ADD COLUMN delete_local_after_upload INTEGER NOT NULL DEFAULT 0');
    }
  } catch {
    // Non-critical migration guard
  }

  // Preserve all existing preferences. This schema upgrade must not opt
  // a site into any additional writes or historical cleanup.
  if (!(db.prepare('PRAGMA table_info(r2_storage_config)').all() as {name:string}[]).some(c => c.name === 'primary_policy')) {
    db.transaction(() => {
      db.exec('ALTER TABLE r2_storage_config ADD COLUMN primary_policy INTEGER NOT NULL DEFAULT 1');
    })();
  }

  // One-time lossless migration from legacy single-row r2_storage_config into r2_storage_buckets
  try {
    const countRow = db.prepare('SELECT COUNT(*) as cnt FROM r2_storage_buckets').get() as { cnt: number };
    if (countRow.cnt === 0) {
      const legacy = db.prepare('SELECT * FROM r2_storage_config WHERE id = 1').get() as R2ConfigRow | undefined;
      if (legacy && legacy.account_id && legacy.bucket) {
        db.prepare(
          `INSERT INTO r2_storage_buckets (
            name, account_id, access_key_id, secret_access_key, bucket,
            public_base_url, key_prefix, quota_gb, is_active, priority
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 10, 1, 0)`,
        ).run(
          legacy.bucket || '默认 R2 桶',
          legacy.account_id,
          legacy.access_key_id,
          legacy.secret_access_key,
          legacy.bucket,
          normalizePublicBaseUrl(legacy.public_base_url),
          normalizeKeyPrefix(legacy.key_prefix),
        );
      }
    }
  } catch {
    // Non-critical migration guard
  }
}

export function invalidateR2ConfigCache() {
  cachedSettings = null;
  cachedBuckets = null;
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

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeS3Path(objectKey: string): string {
  return objectKey.split('/').map(encodeRfc3986).join('/');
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
  queryParams?: Record<string, string>;
  presignGet?: boolean;
  body?: Buffer | string;
  bodyHash?: string;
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
  const encodedBucket = encodeRfc3986(params.bucket);
  const canonicalUri = params.objectKey
    ? `/${encodedBucket}/${encodeS3Path(params.objectKey)}`
    : `/${encodedBucket}`;

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const presign = params.presignGet && params.method === 'GET';
  const query = presign ? {
    ...params.queryParams,
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': params.accessKeyId + '/' + credentialScope,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': '900',
    'X-Amz-SignedHeaders': 'host',
  } : params.queryParams;
  const canonicalQueryString = query
    ? Object.entries(query)
        .filter(([, v]) => v !== undefined && v !== null)
        .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
        .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(String(v))}`)
        .join('&')
    : '';

  const payloadHash = presign ? 'UNSIGNED-PAYLOAD' : params.bodyHash ?? sha256Hex(params.body ?? '');

  const headerEntries: Array<[string, string]> = [
    ['host', host],
    ['x-amz-content-sha256', payloadHash],
    ['x-amz-date', amzDate],
  ];
  if (presign) headerEntries.splice(1);
  if (params.contentType) headerEntries.push(['content-type', params.contentType]);
  if (params.cacheControl) headerEntries.push(['cache-control', params.cacheControl]);
  headerEntries.sort((a, b) => a[0].localeCompare(b[0]));

  const canonicalHeaders = headerEntries.map(([k, v]) => `${k}:${v.trim()}\n`).join('');
  const signedHeaders = headerEntries.map(([k]) => k).join(';');
  const canonicalRequest = [
    params.method,
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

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

  if (presign) return {url:'https://' + host + canonicalUri + '?' + canonicalQueryString + '&X-Amz-Signature=' + signature, headers:{}};
  const headers: Record<string, string> = {
    Authorization: `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (params.contentType) headers['Content-Type'] = params.contentType;
  if (params.cacheControl) headers['Cache-Control'] = params.cacheControl;

  return {
    url: `https://${host}${canonicalUri}${canonicalQueryString ? `?${canonicalQueryString}` : ''}`,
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

export function isR2BucketConfigured(bucket: Pick<R2StorageConfig, 'accountId' | 'accessKeyId' | 'secretAccessKey' | 'bucket' | 'publicBaseUrl'>): boolean {
  return Boolean(
    bucket.accountId.trim()
      && bucket.accessKeyId.trim()
      && bucket.secretAccessKey.trim()
      && bucket.bucket.trim()
      && bucket.publicBaseUrl.trim(),
  );
}

export const isR2Configured = isR2BucketConfigured;

function rowToBucket(row: R2BucketRow): R2BucketRecord {
  return {
    id: row.id,
    name: row.name || row.bucket || `R2 桶 #${row.id}`,
    accountId: row.account_id || '',
    accessKeyId: row.access_key_id || '',
    secretAccessKey: row.secret_access_key || '',
    bucket: row.bucket || '',
    publicBaseUrl: normalizePublicBaseUrl(row.public_base_url || ''),
    keyPrefix: normalizeKeyPrefix(row.key_prefix || ''),
    quotaGb: Number(row.quota_gb) > 0 ? Number(row.quota_gb) : 10,
    usedBytes: Math.max(0, Number(row.used_bytes) || 0),
    objectCount: Math.max(0, Number(row.object_count) || 0),
    lastUsageCheckedAt: row.last_usage_checked_at || null,
    isActive: Boolean(row.is_active),
    priority: Number(row.priority) || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toBucketPublic(record: R2BucketRecord): R2BucketPublic {
  const quotaBytes = Math.round(record.quotaGb * GB);
  const remainingBytes = Math.max(0, quotaBytes - record.usedBytes);
  const usagePercent = quotaBytes > 0 ? Math.min(100, Math.round((record.usedBytes / quotaBytes) * 1000) / 10) : 0;
  const cooldownMs = getBucketCooldownUntil(record.id);
  return {
    id: record.id,
    name: record.name,
    accountId: record.accountId,
    accessKeyId: record.accessKeyId,
    hasSecretAccessKey: Boolean(record.secretAccessKey),
    secretAccessKeyMasked: maskSecret(record.secretAccessKey),
    bucket: record.bucket,
    publicBaseUrl: record.publicBaseUrl,
    keyPrefix: record.keyPrefix,
    quotaGb: record.quotaGb,
    quotaBytes,
    usedBytes: record.usedBytes,
    remainingBytes,
    usagePercent,
    objectCount: record.objectCount,
    lastUsageCheckedAt: record.lastUsageCheckedAt,
    isActive: record.isActive,
    configured: isR2BucketConfigured(record),
    priority: record.priority,
    inCooldown: cooldownMs !== null,
    cooldownUntil: cooldownMs !== null ? new Date(cooldownMs).toISOString() : null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function listR2Buckets(): R2BucketRecord[] {
  if (cachedBuckets) return cachedBuckets;
  try {
    ensureR2StorageTable(sqlite);
    const rows = sqlite
      .prepare('SELECT * FROM r2_storage_buckets ORDER BY priority ASC, id ASC')
      .all() as R2BucketRow[];
    cachedBuckets = rows.map(rowToBucket);
    return cachedBuckets;
  } catch {
    return [];
  }
}

function getGlobalSettings(): {
  enabled: boolean;
  storeReferences: boolean;
  storeUploads: boolean;
  deleteLocalAfterUpload: boolean;
  allocationStrategy: R2AllocationStrategy;
  safetyThresholdPercent: number;
  autoFailover: boolean;
  updatedAt: string | null;
  source: 'db' | 'env' | 'none';
} {
  if (cachedSettings) return cachedSettings;
  try {
    ensureR2StorageTable(sqlite);
    const row = sqlite.prepare('SELECT * FROM r2_storage_config WHERE id = 1').get() as R2ConfigRow | undefined;
    if (row) {
      cachedSettings = {
        enabled: Boolean(row.enabled),
        storeReferences: Boolean(row.store_references),
        storeUploads: Boolean(row.store_uploads),
        deleteLocalAfterUpload: Boolean(row.delete_local_after_upload),
        allocationStrategy: normalizeAllocationStrategy(row.allocation_strategy),
        safetyThresholdPercent: normalizeSafetyThreshold(row.safety_threshold_percent),
        autoFailover: row.auto_failover === undefined ? true : Boolean(row.auto_failover),
        updatedAt: row.updated_at || null,
        source: 'db',
      };
      return cachedSettings;
    }
  } catch {
    // Fall through to env
  }
  const envCfg = loadEnvConfig();
  if (envCfg) {
    cachedSettings = {
      enabled: envCfg.enabled,
      storeReferences: envCfg.storeReferences,
      storeUploads: envCfg.storeUploads,
      deleteLocalAfterUpload: true,
      allocationStrategy: 'lowest_usage_ratio',
      safetyThresholdPercent: 95,
      autoFailover: true,
      updatedAt: null,
      source: 'env',
    };
    return cachedSettings;
  }
  cachedSettings = {
    enabled: false,
    storeReferences: true,
    storeUploads: true,
    deleteLocalAfterUpload: true,
    allocationStrategy: 'lowest_usage_ratio',
    safetyThresholdPercent: 95,
    autoFailover: true,
    updatedAt: null,
    source: 'none',
  };
  return cachedSettings;
}

function compareBucketsByStrategy(a: R2BucketRecord, b: R2BucketRecord, strategy: R2AllocationStrategy): number {
  const quotaA = Math.max(1, Math.round(a.quotaGb * GB));
  const quotaB = Math.max(1, Math.round(b.quotaGb * GB));
  const remA = quotaA - a.usedBytes;
  const remB = quotaB - b.usedBytes;

  if (strategy === 'most_free') {
    if (remB !== remA) return remB - remA;
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.id - b.id;
  }

  if (strategy === 'lowest_usage_ratio') {
    const ratioA = a.usedBytes / quotaA;
    const ratioB = b.usedBytes / quotaB;
    if (Math.abs(ratioA - ratioB) > 1e-6) return ratioA - ratioB;
    if (remB !== remA) return remB - remA;
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.id - b.id;
  }

  // priority_fill
  if (a.priority !== b.priority) return a.priority - b.priority;
  return a.id - b.id;
}

function environmentBucket(): R2BucketRecord | undefined {
  const cfg=loadEnvConfig();
  if (!cfg || !isR2BucketConfigured(cfg)) return;
  return {
    id:0, name:cfg.bucket || '环境变量 R2', accountId:cfg.accountId, bucket:cfg.bucket,
    accessKeyId:cfg.accessKeyId, secretAccessKey:cfg.secretAccessKey,
    publicBaseUrl:cfg.publicBaseUrl, keyPrefix:cfg.keyPrefix, quotaGb:10, usedBytes:0,
    objectCount:0, lastUsageCheckedAt:null, isActive:true, priority:0, createdAt:'', updatedAt:'',
  };
}

/**
 * Returns active R2 buckets ordered for smart upload allocation & automatic failover:
 * Tier 1: Healthy (not in cooldown) & within safety watermark (quotaGb * safetyThresholdPercent%).
 * Tier 2: Healthy & above safety watermark (sorted by largest remaining headroom as overflow fallback).
 * Tier 3: Recently failed (in cooldown) buckets as last-resort fallback.
 */
export function getOrderedWritableR2Buckets(
  incomingBytes = 0,
  overrides?: { strategy?: R2AllocationStrategy; safetyThresholdPercent?: number },
): R2BucketRecord[] {
  const active = listR2Buckets().filter((b) => b.isActive && isR2BucketConfigured(b));
  if (!active.length) {
    const env=environmentBucket();
    return env ? [env] : [];
  }

  const settings = getGlobalSettings();
  const strategy = overrides?.strategy ?? settings.allocationStrategy;
  const thresholdPct = normalizeSafetyThreshold(overrides?.safetyThresholdPercent ?? settings.safetyThresholdPercent);
  const now = Date.now();

  const healthyWithinWatermark: R2BucketRecord[] = [];
  const healthyOverflow: R2BucketRecord[] = [];
  const cooledDown: R2BucketRecord[] = [];

  for (const b of active) {
    if (isBucketInCooldown(b.id, now)) {
      cooledDown.push(b);
      continue;
    }
    const safeLimitBytes = Math.round(b.quotaGb * GB * (thresholdPct / 100));
    if (b.usedBytes + incomingBytes <= safeLimitBytes) {
      healthyWithinWatermark.push(b);
    } else {
      healthyOverflow.push(b);
    }
  }

  healthyWithinWatermark.sort((a, b) => compareBucketsByStrategy(a, b, strategy));
  healthyOverflow.sort((a, b) => compareBucketsByStrategy(a, b, 'most_free'));
  cooledDown.sort((a, b) => compareBucketsByStrategy(a, b, strategy));

  return [...healthyWithinWatermark, ...healthyOverflow, ...cooledDown];
}

export function selectWritableR2Bucket(incomingBytes = 0): R2BucketRecord | null {
  return getOrderedWritableR2Buckets(incomingBytes)[0] ?? null;
}

export function getR2Config(): R2StorageConfig {
  const settings = getGlobalSettings();
  const primary = selectWritableR2Bucket(0) || listR2Buckets()[0];
  if (primary) {
    return {
      enabled: settings.enabled,
      accountId: primary.accountId,
      accessKeyId: primary.accessKeyId,
      secretAccessKey: primary.secretAccessKey,
      bucket: primary.bucket,
      publicBaseUrl: primary.publicBaseUrl,
      keyPrefix: primary.keyPrefix,
      storeReferences: settings.storeReferences,
      storeUploads: settings.storeUploads,
      updatedAt: settings.updatedAt || primary.updatedAt,
    };
  }
  const envCfg = loadEnvConfig();
  if (envCfg) return {...envCfg, enabled: settings.enabled, storeReferences: settings.storeReferences, storeUploads: settings.storeUploads};
  return {
    enabled: settings.enabled,
    accountId: '',
    accessKeyId: '',
    secretAccessKey: '',
    bucket: '',
    publicBaseUrl: '',
    keyPrefix: '',
    storeReferences: settings.storeReferences,
    storeUploads: settings.storeUploads,
  };
}

export function isR2ActiveForReferences(): boolean {
  const settings = getGlobalSettings();
  return settings.enabled && settings.storeReferences && Boolean(selectWritableR2Bucket(0));
}

export function isR2ActiveForUploads(): boolean {
  const settings = getGlobalSettings();
  return settings.enabled && settings.storeUploads && Boolean(selectWritableR2Bucket(0));
}

export function getR2PublicConfig(): R2StoragePublicConfig {
  const settings = getGlobalSettings();
  const buckets = listR2Buckets().map(toBucketPublic);
  const activeBuckets = buckets.filter((b) => b.isActive && b.configured);
  const primary = activeBuckets[0] || buckets[0];

  const totalQuotaBytes = activeBuckets.reduce((sum, b) => sum + b.quotaBytes, 0);
  const totalUsedBytes = activeBuckets.reduce((sum, b) => sum + b.usedBytes, 0);
  const totalRemainingBytes = Math.max(0, totalQuotaBytes - totalUsedBytes);
  const recommended = selectWritableR2Bucket(0);

  return {
    enabled: settings.enabled,
    configured: activeBuckets.length > 0 || Boolean(recommended),
    activeSource: buckets.length > 0 ? 'db' : settings.source,
    accountId: primary?.accountId || '',
    accessKeyId: primary?.accessKeyId || '',
    hasSecretAccessKey: primary?.hasSecretAccessKey || false,
    secretAccessKeyMasked: primary?.secretAccessKeyMasked || '',
    bucket: primary?.bucket || '',
    publicBaseUrl: primary?.publicBaseUrl || '',
    keyPrefix: primary?.keyPrefix || '',
    storeReferences: settings.storeReferences,
    storeUploads: settings.storeUploads,
    deleteLocalAfterUpload: settings.deleteLocalAfterUpload,
    allocationStrategy: settings.allocationStrategy,
    safetyThresholdPercent: settings.safetyThresholdPercent,
    autoFailover: settings.autoFailover,
    recommendedBucketId: settings.enabled && recommended && recommended.id > 0 ? recommended.id : null,
    updatedAt: settings.updatedAt,
    buckets,
    totalQuotaBytes,
    totalUsedBytes,
    totalRemainingBytes,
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
  deleteLocalAfterUpload?: boolean;
  allocationStrategy?: R2AllocationStrategy;
  safetyThresholdPercent?: number;
  autoFailover?: boolean;
}

export interface UpsertR2BucketInput {
  name?: string;
  accountId?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  bucket?: string;
  publicBaseUrl?: string;
  keyPrefix?: string;
  quotaGb?: number;
  isActive?: boolean;
  priority?: number;
}

export function validateR2ConfigInput(cfg: Pick<R2StorageConfig, 'enabled' | 'accountId' | 'accessKeyId' | 'secretAccessKey' | 'bucket' | 'publicBaseUrl'>): string | null {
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
  if (cfg.enabled && !isR2BucketConfigured(cfg)) {
    return '启用 R2 前请完整填写 Account ID、Bucket、Access Key ID、Secret Access Key 和公开访问域名';
  }
  return null;
}

export function createR2Bucket(input: UpsertR2BucketInput): R2BucketPublic {
  ensureR2StorageTable(sqlite);
  const candidate = {
    enabled: true,
    name: String(input.name || input.bucket || 'R2 存储桶').trim(),
    accountId: String(input.accountId || '').trim(),
    accessKeyId: String(input.accessKeyId || '').trim(),
    secretAccessKey: String(input.secretAccessKey || '').trim(),
    bucket: String(input.bucket || '').trim(),
    publicBaseUrl: normalizePublicBaseUrl(input.publicBaseUrl || ''),
    keyPrefix: normalizeKeyPrefix(input.keyPrefix || ''),
    quotaGb: Number(input.quotaGb) > 0 ? Number(input.quotaGb) : 10,
    isActive: input.isActive !== undefined ? Boolean(input.isActive) : true,
    priority: Number.isFinite(Number(input.priority)) ? Math.max(0, Math.round(Number(input.priority))) : listR2Buckets().length,
  };
  const err = validateR2ConfigInput(candidate);
  if (err) throw Object.assign(new Error(err), { status: 400 });

  const info = sqlite
    .prepare(
      `INSERT INTO r2_storage_buckets (
        name, account_id, access_key_id, secret_access_key, bucket,
        public_base_url, key_prefix, quota_gb, is_active, priority, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
    )
    .run(
      candidate.name,
      candidate.accountId,
      candidate.accessKeyId,
      candidate.secretAccessKey,
      candidate.bucket,
      candidate.publicBaseUrl,
      candidate.keyPrefix,
      candidate.quotaGb,
      candidate.isActive ? 1 : 0,
      candidate.priority,
    );

  invalidateR2ConfigCache();
  const created = listR2Buckets().find((b) => b.id === Number(info.lastInsertRowid));
  if (!created) throw new Error('创建 R2 桶失败');
  return toBucketPublic(created);
}

export function hasStoredObjects(bucketId: number) {
  return Boolean(sqlite.prepare('SELECT 1 FROM r2_object_locations WHERE bucket_id=? LIMIT 1').get(bucketId));
}

function protectStoredObjects(bucketId: number) {
  if (hasStoredObjects(bucketId)) throw Object.assign(Error('有历史作品依赖该存储桶，请保留原桶和访问地址。可关闭新作品的 R2 写入。'),{status:409});
}

export function updateR2Bucket(id: number, input: UpsertR2BucketInput): R2BucketPublic {
  ensureR2StorageTable(sqlite);
  const existing = listR2Buckets().find((b) => b.id === id);
  if (!existing) throw Object.assign(new Error('R2 存储桶不存在'), { status: 404 });

  const next = {
    enabled: input.isActive !== undefined ? Boolean(input.isActive) : existing.isActive,
    name: input.name !== undefined ? String(input.name).trim() || existing.bucket : existing.name,
    accountId: input.accountId !== undefined ? String(input.accountId).trim() : existing.accountId,
    accessKeyId: input.accessKeyId !== undefined ? String(input.accessKeyId).trim() : existing.accessKeyId,
    secretAccessKey:
      typeof input.secretAccessKey === 'string' && input.secretAccessKey.trim()
        ? input.secretAccessKey.trim()
        : existing.secretAccessKey,
    bucket: input.bucket !== undefined ? String(input.bucket).trim() : existing.bucket,
    publicBaseUrl:
      input.publicBaseUrl !== undefined ? normalizePublicBaseUrl(input.publicBaseUrl) : existing.publicBaseUrl,
    keyPrefix: input.keyPrefix !== undefined ? normalizeKeyPrefix(input.keyPrefix) : existing.keyPrefix,
    quotaGb: input.quotaGb !== undefined && Number(input.quotaGb) > 0 ? Number(input.quotaGb) : existing.quotaGb,
    isActive: input.isActive !== undefined ? Boolean(input.isActive) : existing.isActive,
    priority: input.priority !== undefined && Number.isFinite(Number(input.priority))
      ? Math.max(0, Math.round(Number(input.priority)))
      : existing.priority,
  };

  if ((existing.isActive && !next.isActive) || existing.accountId!==next.accountId || existing.bucket!==next.bucket ||
      existing.publicBaseUrl!==next.publicBaseUrl || existing.keyPrefix!==next.keyPrefix) protectStoredObjects(id);
  const err = validateR2ConfigInput(next);
  if (err) throw Object.assign(new Error(err), { status: 400 });

  sqlite
    .prepare(
      `UPDATE r2_storage_buckets SET
        name = ?, account_id = ?, access_key_id = ?, secret_access_key = ?,
        bucket = ?, public_base_url = ?, key_prefix = ?, quota_gb = ?,
        is_active = ?, priority = ?, updated_at = datetime('now')
       WHERE id = ?`,
    )
    .run(
      next.name,
      next.accountId,
      next.accessKeyId,
      next.secretAccessKey,
      next.bucket,
      next.publicBaseUrl,
      next.keyPrefix,
      next.quotaGb,
      next.isActive ? 1 : 0,
      next.priority,
      id,
    );

  invalidateR2ConfigCache();
  const updated = listR2Buckets().find((b) => b.id === id);
  if (!updated) throw new Error('更新 R2 桶失败');
  return toBucketPublic(updated);
}

export function reorderR2Buckets(orderedIds: number[]): R2StoragePublicConfig {
  ensureR2StorageTable(sqlite);
  const existing = listR2Buckets();
  const byId = new Map(existing.map((b) => [b.id, b]));
  const finalOrder: number[] = [];
  const seen = new Set<number>();

  for (const rawId of orderedIds) {
    const id = Number(rawId);
    if (!Number.isInteger(id) || seen.has(id) || !byId.has(id)) continue;
    seen.add(id);
    finalOrder.push(id);
  }
  if (finalOrder.length === 0) {
    throw Object.assign(new Error('请提供有效的 R2 存储桶排序列表'), { status: 400 });
  }
  for (const bucket of existing) {
    if (!seen.has(bucket.id)) {
      seen.add(bucket.id);
      finalOrder.push(bucket.id);
    }
  }

  const updateStmt = sqlite.prepare(
    `UPDATE r2_storage_buckets SET priority = ?, updated_at = datetime('now') WHERE id = ?`,
  );
  sqlite.transaction(() => {
    finalOrder.forEach((id, index) => {
      updateStmt.run(index, id);
    });
  })();

  invalidateR2ConfigCache();
  return getR2PublicConfig();
}

export function deleteR2Bucket(id: number): void {
  ensureR2StorageTable(sqlite);
  protectStoredObjects(id);
  const res = sqlite.prepare('DELETE FROM r2_storage_buckets WHERE id = ?').run(id);
  if (!res.changes) throw Object.assign(new Error('R2 存储桶不存在'), { status: 404 });
  bucketCooldownUntil.delete(id);

  // Sync or clear legacy mirror columns in r2_storage_config so deleting the last bucket
  // never triggers the one-time legacy migration to resurrect it.
  const remaining = sqlite
    .prepare('SELECT * FROM r2_storage_buckets ORDER BY priority ASC, id ASC LIMIT 1')
    .get() as R2BucketRow | undefined;
  if (remaining) {
    sqlite
      .prepare(
        `UPDATE r2_storage_config SET
          account_id = ?, access_key_id = ?, secret_access_key = ?,
          bucket = ?, public_base_url = ?, key_prefix = ?, updated_at = datetime('now')
         WHERE id = 1`,
      )
      .run(
        remaining.account_id,
        remaining.access_key_id,
        remaining.secret_access_key,
        remaining.bucket,
        remaining.public_base_url,
        remaining.key_prefix,
      );
  } else {
    sqlite
      .prepare(
        `UPDATE r2_storage_config SET
          enabled = 0, account_id = '', access_key_id = '', secret_access_key = '',
          bucket = '', public_base_url = '', key_prefix = '', updated_at = datetime('now')
         WHERE id = 1`,
      )
      .run();
  }
  invalidateR2ConfigCache();
}

export function saveR2Config(input: UpdateR2ConfigInput): R2StoragePublicConfig {
  ensureR2StorageTable(sqlite);
  const currentSettings = getGlobalSettings();

  // Backward-compatible support when single-bucket fields are sent to PUT /storage/r2
  const hasBucketFields =
    input.accountId !== undefined
    || input.bucket !== undefined
    || input.accessKeyId !== undefined
    || input.secretAccessKey !== undefined
    || input.publicBaseUrl !== undefined
    || input.keyPrefix !== undefined;

  if (hasBucketFields) {
    const existingBuckets = listR2Buckets();
    if (existingBuckets.length === 0) {
      createR2Bucket({
        name: input.bucket || '默认 R2 桶',
        accountId: input.accountId,
        accessKeyId: input.accessKeyId,
        secretAccessKey: input.secretAccessKey,
        bucket: input.bucket,
        publicBaseUrl: input.publicBaseUrl,
        keyPrefix: input.keyPrefix,
        isActive: true,
        priority: 0,
      });
    } else {
      updateR2Bucket(existingBuckets[0].id, {
        accountId: input.accountId,
        accessKeyId: input.accessKeyId,
        secretAccessKey: input.secretAccessKey,
        bucket: input.bucket,
        publicBaseUrl: input.publicBaseUrl,
        keyPrefix: input.keyPrefix,
      });
    }
  }

  const nextEnabled = input.enabled !== undefined ? Boolean(input.enabled) : currentSettings.enabled;
  // The global switch only chooses where new results are saved. The bucket
  // and its credentials remain in place for the lifetime of existing objects.
  const nextStoreRefs = input.storeReferences !== undefined ? Boolean(input.storeReferences) : currentSettings.storeReferences;
  const nextStoreUploads = input.storeUploads !== undefined ? Boolean(input.storeUploads) : currentSettings.storeUploads;
  const nextDeleteLocalAfterUpload = input.deleteLocalAfterUpload !== undefined
    ? Boolean(input.deleteLocalAfterUpload)
    : currentSettings.deleteLocalAfterUpload;
  const nextStrategy = input.allocationStrategy !== undefined
    ? normalizeAllocationStrategy(input.allocationStrategy)
    : currentSettings.allocationStrategy;
  const nextSafetyThreshold = input.safetyThresholdPercent !== undefined
    ? normalizeSafetyThreshold(input.safetyThresholdPercent)
    : currentSettings.safetyThresholdPercent;
  const nextAutoFailover = input.autoFailover !== undefined
    ? Boolean(input.autoFailover)
    : currentSettings.autoFailover;

  if (nextEnabled && !selectWritableR2Bucket(0)) {
    throw Object.assign(new Error('启用 R2 前请至少添加并启用一个完整的 R2 存储桶'), { status: 400 });
  }

  const primary = selectWritableR2Bucket(0) || listR2Buckets()[0];
  sqlite
    .prepare(
      `INSERT INTO r2_storage_config (
        id, enabled, account_id, access_key_id, secret_access_key, bucket,
        public_base_url, key_prefix, store_references, store_uploads, delete_local_after_upload,
        allocation_strategy, safety_threshold_percent, auto_failover, updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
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
        delete_local_after_upload = excluded.delete_local_after_upload,
        allocation_strategy = excluded.allocation_strategy,
        safety_threshold_percent = excluded.safety_threshold_percent,
        auto_failover = excluded.auto_failover,
        updated_at = datetime('now')`,
    )
    .run(
      nextEnabled ? 1 : 0,
      primary?.accountId || '',
      primary?.accessKeyId || '',
      primary?.secretAccessKey || '',
      primary?.bucket || '',
      primary?.publicBaseUrl || '',
      primary?.keyPrefix || '',
      nextStoreRefs ? 1 : 0,
      nextStoreUploads ? 1 : 0,
      nextDeleteLocalAfterUpload ? 1 : 0,
      nextStrategy,
      nextSafetyThreshold,
      nextAutoFailover ? 1 : 0,
    );

  if (!nextEnabled) {
    // Keep failed originals in place. A later enable must never replay an
    // old upload or restart an explicit historical sync.
    backfillStopRequested = true;
    sqlite.prepare("DELETE FROM r2_local_tasks WHERE kind='retry'").run();
  }
  invalidateR2ConfigCache();
  return getR2PublicConfig();
}

export function parseListObjectsV2Xml(xml: string): {
  totalBytes: number;
  objectCount: number;
  isTruncated: boolean;
  nextContinuationToken: string | null;
} {
  let totalBytes = 0;
  let objectCount = 0;
  const sizeRegex = /<Size>(\d+)<\/Size>/g;
  let match: RegExpExecArray | null;
  while ((match = sizeRegex.exec(xml)) !== null) {
    totalBytes += Number(match[1]) || 0;
    objectCount += 1;
  }
  const isTruncated = /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml);
  const tokenMatch = /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml);
  const nextContinuationToken = tokenMatch
    ? tokenMatch[1]
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
    : null;
  return { totalBytes, objectCount, isTruncated, nextContinuationToken };
}

export async function refreshR2BucketUsage(bucketId: number): Promise<R2BucketUsageResult> {
  ensureR2StorageTable(sqlite);
  const bucket = listR2Buckets().find((b) => b.id === bucketId);
  if (!bucket) throw Object.assign(new Error('R2 存储桶不存在'), { status: 404 });
  if (!isR2BucketConfigured(bucket)) throw Object.assign(new Error('该 R2 桶配置不完整'), { status: 400 });

  let totalBytes = 0;
  let objectCount = 0;
  let continuationToken: string | null = null;
  let truncated = false;
  const maxPages = 50;

  for (let page = 0; page < maxPages; page++) {
    const queryParams: Record<string, string> = { 'list-type': '2', 'max-keys': '1000' };
    if (bucket.keyPrefix) queryParams.prefix = `${bucket.keyPrefix}/`;
    if (continuationToken) queryParams['continuation-token'] = continuationToken;

    const signed = signR2Request({
      method: 'GET',
      accountId: bucket.accountId,
      accessKeyId: bucket.accessKeyId,
      secretAccessKey: bucket.secretAccessKey,
      bucket: bucket.bucket,
      queryParams,
    });
    const res = await fetch(signed.url, {
      method: 'GET',
      headers: signed.headers,
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw Object.assign(
        new Error(`查询 R2 空间失败 (HTTP ${res.status})${errText ? `: ${errText.slice(0, 140)}` : ''}`),
        { status: 502 },
      );
    }
    const xml = await res.text();
    const parsed = parseListObjectsV2Xml(xml);
    totalBytes += parsed.totalBytes;
    objectCount += parsed.objectCount;
    if (!parsed.isTruncated || !parsed.nextContinuationToken) {
      truncated = false;
      break;
    }
    continuationToken = parsed.nextContinuationToken;
    truncated = page === maxPages - 1;
  }

  const checkedAt = new Date().toISOString();
  sqlite
    .prepare(
      `UPDATE r2_storage_buckets SET used_bytes = ?, object_count = ?, last_usage_checked_at = ?, updated_at = datetime('now') WHERE id = ?`,
    )
    .run(totalBytes, objectCount, checkedAt, bucketId);
  invalidateR2ConfigCache();

  const quotaBytes = Math.round(bucket.quotaGb * GB);
  const remainingBytes = Math.max(0, quotaBytes - totalBytes);
  const usagePercent = quotaBytes > 0 ? Math.min(100, Math.round((totalBytes / quotaBytes) * 1000) / 10) : 0;

  return {
    bucketId,
    usedBytes: totalBytes,
    objectCount,
    quotaBytes,
    remainingBytes,
    usagePercent,
    truncated,
    checkedAt,
  };
}

export async function refreshAllR2BucketsUsage(): Promise<{
  results: Array<{ bucketId: number; ok: boolean; usage?: R2BucketUsageResult; error?: string }>;
}> {
  const buckets = listR2Buckets().filter((b) => isR2BucketConfigured(b));
  const results = await Promise.all(
    buckets.map(async (b) => {
      try {
        const usage = await refreshR2BucketUsage(b.id);
        return { bucketId: b.id, ok: true, usage };
      } catch (err: any) {
        return { bucketId: b.id, ok: false, error: err?.message || '空间查询失败' };
      }
    }),
  );
  return { results };
}

function recordObjectLocation(relativePath: string, bucketId: number, publicUrl: string, sizeBytes: number, required=false) {
  try {
    ensureR2StorageTable(sqlite);
    const cleanRel = relativePath.replace(/^\/+/, '');
    sqlite.prepare("DELETE FROM r2_verified_files WHERE relative_path=?").run(cleanRel);
    const previous = sqlite.prepare('SELECT bucket_id, size_bytes FROM r2_object_locations WHERE relative_path=?')
      .get(cleanRel) as { bucket_id: number; size_bytes: number } | undefined;
    sqlite
      .prepare(
        `INSERT INTO r2_object_locations (relative_path, bucket_id, public_url, size_bytes, created_at)
         VALUES (?, ?, ?, ?, datetime('now'))
         ON CONFLICT(relative_path) DO UPDATE SET
           bucket_id = excluded.bucket_id,
           public_url = excluded.public_url,
           size_bytes = excluded.size_bytes`,
      )
      .run(cleanRel, bucketId, publicUrl, sizeBytes);
    if (bucketId > 0) {
      sqlite
        .prepare(`UPDATE r2_storage_buckets SET used_bytes = used_bytes + ?, object_count = object_count + ? WHERE id = ?`)
        .run(sizeBytes - (previous?.bucket_id === bucketId ? previous.size_bytes : 0), previous?.bucket_id === bucketId ? 0 : 1, bucketId);
      invalidateR2ConfigCache();
    }
  } catch (error) {
    if (required) throw error;
    // Non-critical location index update
  }
}

// Commit Worker-verified objects in the same transaction as their delivery index.
export function indexEdgeObject(bucket:R2BucketRecord, key:string, size:number, digest:string) {
  const url=buildR2PublicUrl(bucket.publicBaseUrl,buildR2ObjectKey(key,bucket.keyPrefix));
  if (sqlite.prepare('SELECT 1 FROM r2_object_locations WHERE relative_path=?').get(key))
    throw Error('R2 对象路径已存在');
  recordObjectLocation(key,bucket.id,url,size,true);
  sqlite.prepare('INSERT INTO r2_verified_files(relative_path,public_url,bucket_id,digest,size_bytes) VALUES(?,?,?,?,?)')
    .run(key,url,bucket.id,digest,size);
}

// Stream large originals from the same immutable disk snapshot for signing and PUT.
async function uploadSource(file:string,size:number) {
  if (size < 8*1024**2) return fs.readFile(file);
  const blob=await openAsBlob(file);
  const digest=crypto.createHash('sha256');
  for await (const chunk of blob.stream() as unknown as AsyncIterable<Uint8Array>) digest.update(chunk);
  return {blob,length:blob.size,hash:digest.digest('hex')};
}

export async function uploadBufferToR2(
  buffer: Buffer | { blob:Blob; length:number; hash:string },
  relativePath: string,
  contentType: string,
  options: { deferIndex?: boolean; createOnly?: boolean; cacheControl?: string; configOverride?: R2StorageConfig; bucketId?: number; timeoutMs?: number } = {},
): Promise<string> {
  const candidates: Array<{ bucketId: number; cfg: R2StorageConfig }> = [];

  if (options.configOverride) {
    candidates.push({ bucketId: 0, cfg: options.configOverride });
  } else if (options.bucketId) {
    const explicit = listR2Buckets().find((b) => b.id === options.bucketId);
    if (explicit && isR2BucketConfigured(explicit)) {
      candidates.push({
        bucketId: explicit.id,
        cfg: {
          enabled: true,
          accountId: explicit.accountId,
          accessKeyId: explicit.accessKeyId,
          secretAccessKey: explicit.secretAccessKey,
          bucket: explicit.bucket,
          publicBaseUrl: explicit.publicBaseUrl,
          keyPrefix: explicit.keyPrefix,
          storeReferences: true,
          storeUploads: true,
        },
      });
    }
  } else {
    const settings = getGlobalSettings();
    const ordered = getOrderedWritableR2Buckets(buffer.length);
    const list = settings.autoFailover ? ordered : ordered.slice(0, 1);
    for (const b of list) {
      candidates.push({
        bucketId: b.id,
        cfg: {
          enabled: true,
          accountId: b.accountId,
          accessKeyId: b.accessKeyId,
          secretAccessKey: b.secretAccessKey,
          bucket: b.bucket,
          publicBaseUrl: b.publicBaseUrl,
          keyPrefix: b.keyPrefix,
          storeReferences: true,
          storeUploads: true,
        },
      });
    }
    if (candidates.length === 0) {
      const fallbackCfg = getR2Config();
      if (isR2BucketConfigured(fallbackCfg)) {
        candidates.push({ bucketId: 0, cfg: fallbackCfg });
      }
    }
  }

  if (candidates.length === 0) {
    throw new Error('R2 存储尚未完成配置');
  }

  let lastError: Error | null = null;
  for (let i = 0; i < candidates.length; i++) {
    const { bucketId, cfg } = candidates[i];
    if (!isR2BucketConfigured(cfg)) continue;
    const objectKey = buildR2ObjectKey(relativePath, cfg.keyPrefix);
    const signed = signR2Request({
      method: 'PUT',
      accountId: cfg.accountId,
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
      bucket: cfg.bucket,
      objectKey,
      bodyHash: Buffer.isBuffer(buffer) ? sha256Hex(buffer) : buffer.hash,
      contentType: contentType || 'application/octet-stream',
      cacheControl: options.cacheControl || 'public, max-age=31536000, immutable',
    });

    try {
      const res = await fetch(signed.url, {
        method: 'PUT',
        headers: options.createOnly ? { ...signed.headers, 'If-None-Match': '*' } : signed.headers,
        redirect: 'error',
        body: Buffer.isBuffer(buffer) ? new Uint8Array(buffer) : buffer.blob,
        signal: AbortSignal.timeout(options.timeoutMs ?? 60_000),
      });
      if (options.createOnly && res.status === 412) {
        await res.body?.cancel();
        return buildR2PublicUrl(cfg.publicBaseUrl, objectKey);
      }
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`R2 上传失败 (HTTP ${res.status})${errText ? `: ${errText.slice(0, 180)}` : ''}`);
      }
      if (bucketId > 0) bucketCooldownUntil.delete(bucketId);
      const publicUrl = buildR2PublicUrl(cfg.publicBaseUrl, objectKey);
      if (!options.deferIndex && !options.configOverride && !relativePath.startsWith('_healthcheck/')) {
        recordObjectLocation(relativePath, bucketId, publicUrl, buffer.length);
      }
      return publicUrl;
    } catch (err: any) {
      lastError = err instanceof Error ? err : new Error(String(err || 'R2 上传失败'));
      if (bucketId > 0 && candidates.length > 1) {
        bucketCooldownUntil.set(bucketId, Date.now() + BUCKET_FAILOVER_COOLDOWN_MS);
        console.warn(`[r2-failover] 桶 #${bucketId} (${cfg.bucket}) 上传失败，自动切换下一个健康桶: ${lastError.message}`);
      }
    }
  }

  throw lastError || new Error('R2 上传失败');
}

export async function deleteObjectFromR2(
  relativePath: string,
  configOverride?: R2StorageConfig,
): Promise<void> {
  const cfg = configOverride ?? getR2Config();
  if (!isR2BucketConfigured(cfg)) return;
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

const eligibleReplica = (rel: string) => /^(uploads|reference-assets|media-previews)\//.test(rel)
  && !rel.includes('..') && !rel.endsWith('.tmp.mp4') && !rel.includes('\\');

export function mappedBucket(rel: string) {
  const record = confirmedReplica(rel);
  if (!record) return;
  return historyBuckets().find(b => b.id === record.bucket_id &&
    buildR2PublicUrl(b.publicBaseUrl, buildR2ObjectKey(rel, b.keyPrefix)) === record.public_url);
}

export function verifiedFile(key: string) {
  // Verification belongs to the object, independent of the current write setting.
  if (!sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='r2_verified_files'").get()) return;
  return sqlite.prepare('SELECT v.* FROM r2_verified_files v JOIN r2_object_locations o USING(relative_path,public_url,bucket_id,size_bytes) WHERE relative_path=?')
    .get(key) as { public_url:string; digest:string; bucket_id:number; size_bytes:number } | undefined;
}

export async function indexEncryptedCopy(file:string,key:string,url:string,bytes:number) {
  const bucket = historyBuckets().find(b=>buildR2PublicUrl(b.publicBaseUrl,buildR2ObjectKey(key,b.keyPrefix))===url);
  if (!key.startsWith('sealed/') || !bucket) throw Error('无法确认私有文件存储桶');
  await verifyReplica(file,url,signR2Request({...bucket,method:'GET',objectKey:buildR2ObjectKey(key,bucket.keyPrefix)}));
  if (!confirmedReplica(key)) recordObjectLocation(key,bucket.id,url,bytes);
  if (mappedBucket(key)?.id!==bucket.id || confirmedReplica(key)?.size_bytes!==bytes) throw Error('加密对象索引不可用');
}

export function signedOrigin(key: string, method:'GET'|'HEAD'='GET') {
  const bucket = mappedBucket(key);
  if (!bucket) return;
  return signR2Request({ ...bucket, method, objectKey: buildR2ObjectKey(key, bucket.keyPrefix) });
}

const retained = new Map<string,number>();
export function expireLeases() {
  for (const key of retained.keys()) leased(key);
}
// Synchronous adapters read these files after asynchronous preflight. Renew the
// short working copy lease on each access, including when the file already exists.
export function retainWorkingCopy(key: string) {
  retained.set(key, Date.now() + 30 * 60_000);
}

export function leased(key: string) {
  if ((retained.get(key) || 0) > Date.now()) return true;
  retained.delete(key);
  return false;
}

export function r2CleanupEnabled() {
  return getGlobalSettings().enabled && getGlobalSettings().deleteLocalAfterUpload;
}

function canMirror(key: string) {
  return key.startsWith('reference-assets/') ? isR2ActiveForReferences() : isR2ActiveForUploads();
}

export function previewKey(file: string) {
  return 'media-previews/' + path.basename(file);
}

async function removeVerifiedCopy(file: string, rel: string, url: string, cfg: R2StorageConfig,
  allowed: () => boolean, managed = true, manual = false) {
  const objectKey = buildR2ObjectKey(rel, cfg.keyPrefix);
  if (buildR2PublicUrl(cfg.publicBaseUrl, objectKey) !== url) throw new Error('R2 地址已变化，已保留本地文件');
  const remove = await verifyReplica(file, url, signR2Request({
    method: 'GET', accountId: cfg.accountId, bucket: cfg.bucket, accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey, objectKey,
  }));
  if (rel.startsWith('uploads/')) {
    const preview = await preserveUploadPreview(file, rel);
    if (managed && preview) {
      // A poster must remain reachable even when the full-size video leaves disk.
      await mirrorOne(preview, previewKey(preview), path.extname(preview) === '.jpg' ? 'image/jpeg' : 'image/webp',manual);
      if (!verifiedFile(previewKey(preview))) throw Error('预览尚未验证，保留原件');
    }
  }
  await remove(digest => {
    if (leased(rel) || !allowed()) return false;
    if (!managed) return true;
    const bucket = mappedBucket(rel);
    const record = confirmedReplica(rel);
    if (!bucket || !record || record.public_url !== url || bucket.bucket !== cfg.bucket ||
        bucket.accountId !== cfg.accountId || record.size_bytes <= 0) return false;
    sqlite.prepare('INSERT OR REPLACE INTO r2_verified_files(relative_path,public_url,bucket_id,digest,size_bytes) VALUES(?,?,?,?,?)')
      .run(rel, url, bucket.id, digest, record.size_bytes);
    return true;
  });
}

async function mirrorOne(file:string, key:string, mime:string, manual=false, current=()=>true) {
  const enabled = () => current() && (manual ? getGlobalSettings().enabled && !backfillStopRequested : canMirror(key));
  const cleanup = () => manual ? enabled() : r2CleanupEnabled();
  if (!enabled() || !eligibleReplica(key) || (leased(key) && verifiedFile(key))) return;
  const stat = await fs.lstat(file);
  if (!stat.isFile() || !stat.size) throw Error('本地文件无效');
  const known = getConfirmedR2ObjectUrl(key);
  const cleanNow = cleanup() && !leased(key);
  if (known && !cleanNow) return;
  const existingBucket = known ? mappedBucket(key) : undefined;
  if (existingBucket) {
    const cfg={...existingBucket,enabled:true,storeReferences:true,storeUploads:true};
    if (!await objectExistsInR2(key,cfg)) {
      const saved=verifiedFile(key);
      const source=await uploadSource(file,stat.size);
      const digest=Buffer.isBuffer(source)?sha256Hex(source):source.hash;
      if (!saved || saved.digest!==digest) throw Error('原存储对象缺失且无法确认本地内容，保留待核对');
      await uploadBufferToR2(source,key,mime,{createOnly:true,configOverride:cfg,timeoutMs:120000});
    }
  }
  const url = known || await uploadBufferToR2(await uploadSource(file,stat.size),key,mime,{
    createOnly:true,timeoutMs:120000,deferIndex:true,
  });
  const bucket = known ? existingBucket : historyBuckets().find(b=>
    buildR2PublicUrl(b.publicBaseUrl,buildR2ObjectKey(key,b.keyPrefix))===url);
  if (!bucket) throw Error('原存储桶不可用，保留本地副本');
  const publish = () => {
    if (!enabled()) return false;
    if (!getConfirmedR2ObjectUrl(key)) recordObjectLocation(key,bucket.id,url,stat.size);
    return confirmedReplica(key)?.size_bytes===stat.size && getConfirmedR2ObjectUrl(key)===url
      && mappedBucket(key)?.id===bucket.id;
  };
  if (!cleanNow) {
    await verifyReplica(file,url,signR2Request({...bucket,method:'GET',objectKey:buildR2ObjectKey(key,bucket.keyPrefix)}));
    publish();
    return;
  }
  await removeVerifiedCopy(file,key,url,{...bucket,enabled:true,storeUploads:true,storeReferences:true},
    () => cleanup() && publish());
}

const inFlight = new Map<string,Promise<void>>();
let mirrorQueue = Promise.resolve();
export function mirrorFileToR2InBackground(file: string, key: string, mime: string): Promise<void> {
  if (!canMirror(key)) return Promise.resolve();
  const current = inFlight.get(key);
  if (current) return current;
  const pending = registerLocalTask(file,key,'retry');
  const task = mirrorQueue.then(async () => {
    if (!pending || !sameLocalFile(pending,file)) return;
    await mirrorOne(file,key,mime,false,()=>sameLocalFile(pending,file));
    finishLocalTask(pending);
  }).catch(err => {
    if (err?.code !== 'ENOENT') console.warn('[r2] 同步或校验失败，保留本地副本等待补传',
      String(err?.message || 'unknown').split('<')[0].replace(/https?:\/\/\S+/g,'[url]').slice(0,140));
  }).finally(() => inFlight.delete(key));
  inFlight.set(key,task);
  mirrorQueue = task;
  return task;
}

/**
 * Returns the exact R2 public URL ONLY if this object has been confirmed uploaded
 * to R2 (recorded in r2_object_locations). Safe for R2-first 302 redirects without
 * risking 404s on freshly generated files still uploading in the background.
 */
export function getConfirmedR2ObjectUrl(relativePath: string): string | null {
  return confirmedReplica(relativePath)?.public_url || null;
}

export function confirmedReplica(relativePath: string) {
  const cleanRel = relativePath.replace(/^\/+/, '');
  try {
    const located = sqlite
      .prepare('SELECT public_url, size_bytes, bucket_id FROM r2_object_locations WHERE relative_path = ?')
      .get(cleanRel) as { public_url: string; size_bytes: number; bucket_id: number } | undefined;
    return located || null;
  } catch {
    return null;
  }
}

// Historical reads are independent of the new-write strategy, quotas and
// cooldowns. Keep id 0 readable if the site later added database buckets.
export function historyBuckets(legacySearch=false) {
  // A disabled site may use the original bucket for a known key. Do not
  // try unrelated buckets when repairing a missing local file.
  if (legacySearch && !getGlobalSettings().enabled) return [];
  const buckets=listR2Buckets().filter(isR2BucketConfigured);
  const env=environmentBucket();
  return env ? [...buckets,env] : buckets;
}

export function getR2FallbackUrl(relativePath: string): string | null {
  // A missing local path has no relationship to the current write bucket.
  // Only redirect when there is an actual stored mapping.
  return getConfirmedR2ObjectUrl(relativePath);
}

export function r2ConnectionConfig(override?: UpdateR2ConfigInput & { bucketId?: number }): R2StorageConfig {
  const baseBucket = override?.bucketId
    ? listR2Buckets().find((b) => b.id === override.bucketId)
    : undefined;
  const current = baseBucket
    ? {
        enabled: true,
        accountId: baseBucket.accountId,
        accessKeyId: baseBucket.accessKeyId,
        secretAccessKey: baseBucket.secretAccessKey,
        bucket: baseBucket.bucket,
        publicBaseUrl: baseBucket.publicBaseUrl,
        keyPrefix: baseBucket.keyPrefix,
        storeReferences: true,
        storeUploads: true,
      }
    : getR2Config();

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

  return cfg;
}

export async function testR2Connection(override?: UpdateR2ConfigInput & { bucketId?: number }): Promise<R2ConnectionTestResult> {
  const started = Date.now();
  const cfg = r2ConnectionConfig(override);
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

export const BACKFILL_MIME_BY_EXT: Record<string, string> = {
  '.m4v': 'video/mp4', '.mkv': 'video/x-matroska', '.tif': 'image/tiff', '.tiff': 'image/tiff', '.flac': 'audio/flac',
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

export async function collectUploadFiles(rootDir: string): Promise<Array<{ fullPath: string; relPath: string; size: number; mtimeMs: number }>> {
  const results: Array<{ fullPath: string; relPath: string; size: number; mtimeMs: number }> = [];
  const walk = async (dir: string) => {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.endsWith('.part') || entry.name.endsWith('.tmp') || entry.name.endsWith('.tmp.mp4')) continue;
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
  if (!isR2BucketConfigured(cfg)) return false;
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
  if (res.status === 404) return false;
  if (!res.ok) throw new Error('R2 对象查询失败 HTTP ' + res.status);
  return true;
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
  const settings = getGlobalSettings();
  const hasWritable = Boolean(options.configOverride ? isR2BucketConfigured(options.configOverride) : selectWritableR2Bucket(0));
  if ((!options.configOverride && !settings.enabled) || !hasWritable) {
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
        if (!options.configOverride && confirmedReplica(file.relPath) && !mappedBucket(file.relPath))
          throw Error('原桶不可用，保留原索引与本地文件');
        const existingMappedBucket = options.configOverride ? null : mappedBucket(file.relPath) ?? null;
        let targetBucket = existingMappedBucket ?? (options.configOverride ? null : selectWritableR2Bucket(file.size));
        const toBucketCfg = (b: R2BucketRecord): R2StorageConfig => ({
          enabled: true,
          accountId: b.accountId,
          accessKeyId: b.accessKeyId,
          secretAccessKey: b.secretAccessKey,
          bucket: b.bucket,
          publicBaseUrl: b.publicBaseUrl,
          keyPrefix: b.keyPrefix,
          storeReferences: true,
          storeUploads: true,
        });
        let cfgForCheck: R2StorageConfig | undefined = options.configOverride
          ?? (targetBucket ? toBucketCfg(targetBucket) : undefined);

        if (!cfgForCheck) throw new Error('没有可用存储桶');
        let publicUrl = buildR2PublicUrl(cfgForCheck.publicBaseUrl, buildR2ObjectKey(file.relPath, cfgForCheck.keyPrefix));
        const confirmedOnR2 = await objectExistsInR2(file.relPath, cfgForCheck);
        if (confirmedOnR2) {
          backfillJob.skipped += 1;
        } else {
          const buf = await uploadSource(file.fullPath,file.size);
          publicUrl = await uploadBufferToR2(buf, file.relPath, contentType, {
            createOnly: true,
            deferIndex: deleteLocalAfterUpload && eligibleReplica(file.relPath) && file.mtimeMs <= cutoffMs,
            configOverride: options.configOverride,
            // Only pin bucketId when repairing an already-mapped historical object;
            // new uploads should allow automatic multi-bucket failover.
            bucketId: existingMappedBucket?.id,
            timeoutMs: 120_000,
          });
          if (!options.configOverride && !existingMappedBucket) {
            const actualBucket = historyBuckets().find((b) =>
              buildR2PublicUrl(b.publicBaseUrl, buildR2ObjectKey(file.relPath, b.keyPrefix)) === publicUrl);
            if (actualBucket) {
              targetBucket = actualBucket;
              cfgForCheck = toBucketCfg(actualBucket);
            }
          }
          backfillJob.uploaded += 1;
          backfillJob.bytesUploaded += buf.length;
        }

        if (deleteLocalAfterUpload && eligibleReplica(file.relPath) && (minAgeHours === 0 || file.mtimeMs <= cutoffMs)) {
          await removeVerifiedCopy(file.fullPath, file.relPath, publicUrl, cfgForCheck, () => {
            if (backfillStopRequested) return false;
            if (options.configOverride) return true;
            if (!targetBucket || !getGlobalSettings().enabled) return false;
            if (!getConfirmedR2ObjectUrl(file.relPath)) {
              recordObjectLocation(file.relPath, targetBucket.id, publicUrl, file.size);
            }
            return confirmedReplica(file.relPath)?.size_bytes === file.size && getConfirmedR2ObjectUrl(file.relPath) === publicUrl && mappedBucket(file.relPath)?.id === targetBucket.id;
          }, !options.configOverride,true);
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
  const settings = getGlobalSettings();
  if (!settings.enabled || !selectWritableR2Bucket(0)) {
    throw Object.assign(new Error('请先配置并启用 Cloudflare R2 存储'), { status: 400 });
  }
  if (backfillJob.status === 'running') {
    return getR2BackfillStatus();
  }
  void runR2BackfillSync(options);
  return getR2BackfillStatus();
}

let usageCalibrationStarted = false;

/**
 * Periodically calibrates live bucket usage from Cloudflare R2 every 6 hours
 * so smart allocation and safety watermarks always stay accurate.
 */
export function startR2UsageCalibrationScheduler() {
  if (usageCalibrationStarted) return;
  usageCalibrationStarted = true;

  const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
  const runCalibration = async () => {
    try {
      const settings = getGlobalSettings();
      if (!settings.enabled) return;
      const buckets = listR2Buckets().filter((b) => b.isActive && isR2BucketConfigured(b));
      if (buckets.length === 0) return;
      const now = Date.now();
      const stale = buckets.filter((b) => !b.lastUsageCheckedAt || now - Date.parse(b.lastUsageCheckedAt) >= SIX_HOURS_MS);
      if (stale.length === 0) return;
      await refreshAllR2BucketsUsage();
    } catch (err: any) {
      console.warn('[r2-usage-calibration] 定时校准空间失败:', err?.message || err);
    }
  };

  setTimeout(() => { void runCalibration(); }, 2 * 60 * 1000).unref();
  setInterval(() => { void runCalibration(); }, SIX_HOURS_MS).unref();
}
