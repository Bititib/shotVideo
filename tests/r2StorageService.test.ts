import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sqlite } from '../server/db/index.js';
import {
  buildR2ObjectKey,
  buildR2PublicUrl,
  clearR2BucketCooldowns,
  createR2Bucket,
  deleteR2Bucket,
  ensureR2StorageTable,
  getConfirmedR2ObjectUrl,
  getOrderedWritableR2Buckets,
  getR2FallbackUrl,
  getR2PublicConfig,
  invalidateR2ConfigCache,
  maskSecret,
  mirrorFileToR2InBackground,
  parseListObjectsV2Xml,
  refreshR2BucketUsage,
  reorderR2Buckets,
  runR2BackfillSync,
  saveR2Config,
  selectWritableR2Bucket,
  signR2Request,
  testR2Connection,
  updateR2Bucket,
  uploadBufferToR2,
} from '../server/services/r2StorageService.js';

// R2 fixtures use short synthetic buffers, not actual media streams.
vi.mock('../server/services/mediaPreviewService.js', () => ({preserveUploadPreview:vi.fn()}));

describe('r2StorageService', () => {
  beforeEach(() => {
    ensureR2StorageTable(sqlite);
    sqlite.exec('DELETE FROM r2_object_locations; DELETE FROM r2_storage_buckets; DELETE FROM r2_storage_config;');
    clearR2BucketCooldowns();
    invalidateR2ConfigCache();
  });

  it('builds normalized object keys and public URLs', () => {
    expect(buildR2ObjectKey('/reference-assets/abc.jpg', '')).toBe('reference-assets/abc.jpg');
    expect(buildR2ObjectKey('uploads/v1.mp4', '/prod/')).toBe('prod/uploads/v1.mp4');
    expect(buildR2PublicUrl('https://media.zhubo.asia/', 'prod/uploads/v1.mp4')).toBe(
      'https://media.zhubo.asia/prod/uploads/v1.mp4',
    );
  });

  it('masks secrets safely', () => {
    expect(maskSecret('')).toBe('');
    expect(maskSecret('short')).toBe('****');
    expect(maskSecret('abcdefghijklmnop')).toBe('abc****mnop');
  });

  it('generates valid AWS SigV4 Authorization headers for Cloudflare R2', () => {
    const signed = signR2Request({
      method: 'PUT',
      accountId: 'acc12345678',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'SECRETEXAMPLEKEY123456',
      bucket: 'shotvideo-media',
      objectKey: 'reference-assets/test file.jpg',
      body: Buffer.from('hello'),
      contentType: 'image/jpeg',
      now: new Date('2026-12-22T08:00:00.000Z'),
    });
    expect(signed.url).toBe('https://acc12345678.r2.cloudflarestorage.com/shotvideo-media/reference-assets/test%20file.jpg');
    expect(signed.headers.Authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/20261222\/auto\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[a-f0-9]{64}$/,
    );
    expect(signed.headers['x-amz-date']).toBe('20261222T080000Z');
  });

  it('persists config in SQLite, preserves existing secret when omitted, and never leaks raw secret', () => {
    const saved = saveR2Config({
      enabled: true,
      accountId: 'acc1234567890',
      bucket: 'shotvideo-media',
      accessKeyId: 'key_123456',
      secretAccessKey: 'super_secret_value_9999',
      publicBaseUrl: 'https://media.zhubo.asia/',
      keyPrefix: '/prod/',
      storeReferences: true,
      storeUploads: true,
    });
    expect(saved.enabled).toBe(true);
    expect(saved.configured).toBe(true);
    expect(saved.publicBaseUrl).toBe('https://media.zhubo.asia');
    expect(saved.keyPrefix).toBe('prod');
    expect(saved.hasSecretAccessKey).toBe(true);
    expect(saved.secretAccessKeyMasked).toBe('sup****9999');
    expect(JSON.stringify(saved)).not.toContain('super_secret_value_9999');

    // Updating without secretAccessKey must preserve the stored secret
    const updated = saveR2Config({ enabled: false });
    expect(updated.enabled).toBe(false);
    expect(updated.hasSecretAccessKey).toBe(true);
    expect(getR2PublicConfig().secretAccessKeyMasked).toBe('sup****9999');
  });

  it('verifies bucket, upload, and public URL in testR2Connection', async () => {
    const fetchMock = vi.fn(async (_url: any, init?: any) => {
      if (init?.method === 'HEAD') return new Response(null, { status: 200 });
      if (init?.method === 'PUT') return new Response(null, { status: 200 });
      if (init?.method === 'GET') return new Response('ok', { status: 200 });
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const result = await testR2Connection({
        accountId: 'acc1234567890',
        bucket: 'shotvideo-media',
        accessKeyId: 'key_123456',
        secretAccessKey: 'super_secret_value_9999',
        publicBaseUrl: 'https://media.zhubo.asia',
      });
      expect(result.ok).toBe(true);
      expect(result.bucketOk).toBe(true);
      expect(result.uploadOk).toBe(true);
      expect(result.publicUrlOk).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('backfills local uploads idempotently and deletes old local files only after R2 verification', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'r2-backfill-'));
    const existingFile = path.join(tmpDir, 'already.jpg');
    const newFile = path.join(tmpDir, 'new-video.mp4');
    await fs.writeFile(existingFile, Buffer.from('jpg-bytes'));
    await fs.writeFile(newFile, Buffer.from('mp4-bytes'));

    const fetchMock = vi.fn(async (url: any, init?: any) => {
      const target = String(url);
      if (init?.method === 'HEAD') {
        return new Response(null, { status: target.includes('already.jpg') ? 200 : 404 });
      }
      if (init?.method === 'PUT') return new Response(null, { status: 200 });
      if (init?.headers?.Range) return new Response('m',{status:206,headers:{'content-type':'video/mp4','content-range':'bytes 0-0/9','content-length':'1'}});
      if (init?.method === 'GET') return new Response(target.includes('already.jpg') ? 'jpg-bytes' : 'mp4-bytes', {headers:{'content-type':target.includes('already.jpg') ? 'image/jpeg' : 'video/mp4','content-length':'9'}});
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const status = await runR2BackfillSync({
        uploadsDir: tmpDir,
        deleteLocalAfterUpload: true,
        minAgeHours: 0,
        configOverride: {
          enabled: true,
          accountId: 'acc1234567890',
          bucket: 'shotvideo-media',
          accessKeyId: 'key_123456',
          secretAccessKey: 'super_secret_value_9999',
          publicBaseUrl: 'https://media.zhubo.asia',
          keyPrefix: '',
          storeReferences: true,
          storeUploads: true,
        },
      });
      expect(status.status).toBe('completed');
      expect(status.total).toBe(2);
      expect(status.skipped).toBe(1);
      expect(status.uploaded).toBe(1);
      expect(status.deletedLocal).toBe(2);
      expect(status.failed).toBe(0);
      await expect(fs.access(existingFile)).rejects.toThrow();
      await expect(fs.access(newFile)).rejects.toThrow();
    } finally {
      vi.unstubAllGlobals();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports multi-bucket CRUD, preserves secret on edit, and aggregates pool quota', () => {
    const b1 = createR2Bucket({
      name: '主桶 A',
      accountId: 'acc_bucket_one_1',
      bucket: 'media-bucket-1',
      accessKeyId: 'ak_one_123456',
      secretAccessKey: 'secret_bucket_one_1111',
      publicBaseUrl: 'https://r2-1.zhubo.asia/',
      quotaGb: 10,
      priority: 0,
    });
    const b2 = createR2Bucket({
      name: '备用桶 B',
      accountId: 'acc_bucket_two_2',
      bucket: 'media-bucket-2',
      accessKeyId: 'ak_two_654321',
      secretAccessKey: 'secret_bucket_two_2222',
      publicBaseUrl: 'https://r2-2.zhubo.asia',
      quotaGb: 10,
      priority: 1,
    });

    expect(b1.publicBaseUrl).toBe('https://r2-1.zhubo.asia');
    expect(b1.secretAccessKeyMasked).toBe('sec****1111');
    expect(b2.quotaGb).toBe(10);

    const updatedB1 = updateR2Bucket(b1.id, { name: '主桶 A-改', quotaGb: 15 });
    expect(updatedB1.name).toBe('主桶 A-改');
    expect(updatedB1.quotaGb).toBe(15);
    expect(updatedB1.secretAccessKeyMasked).toBe('sec****1111');

    const pub = getR2PublicConfig();
    expect(pub.buckets).toHaveLength(2);
    expect(pub.totalQuotaBytes).toBe(25 * 1024 * 1024 * 1024);
    expect(pub.totalRemainingBytes).toBe(25 * 1024 * 1024 * 1024);

    deleteR2Bucket(b2.id);
    expect(getR2PublicConfig().buckets).toHaveLength(1);

    // Deleting the last remaining bucket after saving global config must NOT resurrect it
    saveR2Config({ enabled: true });
    deleteR2Bucket(b1.id);
    const afterDeleteAll = getR2PublicConfig();
    expect(afterDeleteAll.buckets).toHaveLength(0);
    expect(afterDeleteAll.enabled).toBe(false);
  });

  it('auto-rotates to next active bucket when primary exceeds quota and records exact 302 fallback URL', async () => {
    const b1 = createR2Bucket({
      name: '满载桶 1',
      accountId: 'acc_bucket_full_1',
      bucket: 'media-full-1',
      accessKeyId: 'ak_full_1',
      secretAccessKey: 'secret_full_1_aaaa',
      publicBaseUrl: 'https://full-1.zhubo.asia',
      quotaGb: 10,
      priority: 0,
    });
    const b2 = createR2Bucket({
      name: '空闲桶 2',
      accountId: 'acc_bucket_free_2',
      bucket: 'media-free-2',
      accessKeyId: 'ak_free_2',
      secretAccessKey: 'secret_free_2_bbbb',
      publicBaseUrl: 'https://free-2.zhubo.asia',
      quotaGb: 10,
      priority: 1,
    });
    saveR2Config({ enabled: true, storeReferences: true, storeUploads: true });

    // Mark bucket 1 as nearly full (10 GB used)
    sqlite.prepare('UPDATE r2_storage_buckets SET used_bytes = ? WHERE id = ?').run(10 * 1024 * 1024 * 1024, b1.id);
    invalidateR2ConfigCache();

    const selected = selectWritableR2Bucket(1024);
    expect(selected?.id).toBe(b2.id);

    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const publicUrl = await uploadBufferToR2(Buffer.from('video-payload'), 'uploads/rotated-video.mp4', 'video/mp4');
      expect(publicUrl).toBe('https://free-2.zhubo.asia/uploads/rotated-video.mp4');
      expect(getR2FallbackUrl('uploads/rotated-video.mp4')).toBe('https://free-2.zhubo.asia/uploads/rotated-video.mp4');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('parses ListObjectsV2 XML and refreshes live bucket space usage across multiple pages', async () => {
    const b = createR2Bucket({
      name: '空间统计桶',
      accountId: 'acc_usage_test_1',
      bucket: 'usage-bucket',
      accessKeyId: 'ak_usage_1',
      secretAccessKey: 'secret_usage_1_xxxx',
      publicBaseUrl: 'https://usage.zhubo.asia',
      keyPrefix: 'prod',
      quotaGb: 10,
      priority: 0,
    });

    const page1Xml = `<?xml version="1.0" encoding="UTF-8"?>
      <ListBucketResult>
        <IsTruncated>true</IsTruncated>
        <NextContinuationToken>tok&amp;page2</NextContinuationToken>
        <Contents><Key>prod/a.mp4</Key><Size>1048576</Size></Contents>
        <Contents><Key>prod/b.jpg</Key><Size>524288</Size></Contents>
      </ListBucketResult>`;
    const page2Xml = `<?xml version="1.0" encoding="UTF-8"?>
      <ListBucketResult>
        <IsTruncated>false</IsTruncated>
        <Contents><Key>prod/c.mp4</Key><Size>2097152</Size></Contents>
      </ListBucketResult>`;

    const quickParse = parseListObjectsV2Xml(page1Xml);
    expect(quickParse.totalBytes).toBe(1572864);
    expect(quickParse.objectCount).toBe(2);
    expect(quickParse.isTruncated).toBe(true);
    expect(quickParse.nextContinuationToken).toBe('tok&page2');

    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (url: any) => {
      const target = String(url);
      requestedUrls.push(target);
      if (target.includes('continuation-token=tok%26page2')) {
        return new Response(page2Xml, { status: 200 });
      }
      return new Response(page1Xml, { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const usage = await refreshR2BucketUsage(b.id);
      expect(requestedUrls).toHaveLength(2);
      expect(requestedUrls[0]).toContain('list-type=2');
      expect(requestedUrls[0]).toContain('prefix=prod%2F');
      expect(requestedUrls[1]).toContain('continuation-token=tok%26page2');
      expect(usage.usedBytes).toBe(3670016);
      expect(usage.objectCount).toBe(3);
      expect(usage.remainingBytes).toBe(10 * 1024 * 1024 * 1024 - 3670016);
      expect(usage.truncated).toBe(false);

      const refreshedPub = getR2PublicConfig();
      expect(refreshedPub.totalUsedBytes).toBe(3670016);
      expect(refreshedPub.buckets[0].objectCount).toBe(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('routes uploads by smart allocation strategies and enforces safety watermark', () => {
    const GB = 1024 * 1024 * 1024;
    const b1 = createR2Bucket({
      name: '小桶 10GB',
      accountId: 'acc_strat_one_11',
      bucket: 'strat-bucket-1',
      accessKeyId: 'ak_strat_1',
      secretAccessKey: 'secret_strat_1_aaaa',
      publicBaseUrl: 'https://s1.zhubo.asia',
      quotaGb: 10,
      priority: 0,
    });
    const b2 = createR2Bucket({
      name: '大桶 20GB',
      accountId: 'acc_strat_two_22',
      bucket: 'strat-bucket-2',
      accessKeyId: 'ak_strat_2',
      secretAccessKey: 'secret_strat_2_bbbb',
      publicBaseUrl: 'https://s2.zhubo.asia',
      quotaGb: 20,
      priority: 1,
    });

    // b1: 2 GB / 10 GB (20% used, 8 GB free)
    // b2: 10 GB / 20 GB (50% used, 10 GB free)
    sqlite.prepare('UPDATE r2_storage_buckets SET used_bytes = ? WHERE id = ?').run(2 * GB, b1.id);
    sqlite.prepare('UPDATE r2_storage_buckets SET used_bytes = ? WHERE id = ?').run(10 * GB, b2.id);
    invalidateR2ConfigCache();

    saveR2Config({ enabled: true, allocationStrategy: 'lowest_usage_ratio', safetyThresholdPercent: 95 });
    expect(selectWritableR2Bucket(0)?.id).toBe(b1.id);
    expect(getR2PublicConfig().recommendedBucketId).toBe(b1.id);

    saveR2Config({ enabled: true, allocationStrategy: 'most_free', safetyThresholdPercent: 95 });
    expect(selectWritableR2Bucket(0)?.id).toBe(b2.id);

    saveR2Config({ enabled: true, allocationStrategy: 'priority_fill', safetyThresholdPercent: 95 });
    expect(selectWritableR2Bucket(0)?.id).toBe(b1.id);

    // Push b1 to 9.6 GB (96% > 95% safety watermark) -> must rotate to b2 even under priority_fill
    sqlite.prepare('UPDATE r2_storage_buckets SET used_bytes = ? WHERE id = ?').run(Math.round(9.6 * GB), b1.id);
    invalidateR2ConfigCache();
    expect(selectWritableR2Bucket(0)?.id).toBe(b2.id);
  });

  it('automatically fails over to next healthy bucket on HTTP 503 and cools down the failing bucket', async () => {
    const b1 = createR2Bucket({
      name: '主桶故障测试',
      accountId: 'acc_failover_111',
      bucket: 'failover-primary',
      accessKeyId: 'ak_fo_1',
      secretAccessKey: 'secret_fo_1_aaaa',
      publicBaseUrl: 'https://fo1.zhubo.asia',
      quotaGb: 10,
      priority: 0,
    });
    const b2 = createR2Bucket({
      name: '备桶故障测试',
      accountId: 'acc_failover_222',
      bucket: 'failover-backup',
      accessKeyId: 'ak_fo_2',
      secretAccessKey: 'secret_fo_2_bbbb',
      publicBaseUrl: 'https://fo2.zhubo.asia',
      quotaGb: 10,
      priority: 1,
    });
    saveR2Config({ enabled: true, allocationStrategy: 'priority_fill', autoFailover: true });

    const calls: string[] = [];
    const fetchMock = vi.fn(async (url: any) => {
      const target = String(url);
      calls.push(target);
      if (target.includes('failover-primary')) {
        return new Response('Service Unavailable', { status: 503 });
      }
      return new Response(null, { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const publicUrl = await uploadBufferToR2(Buffer.from('hello-r2'), 'uploads/failover.mp4', 'video/mp4');
      expect(calls).toHaveLength(2);
      expect(calls[0]).toContain('failover-primary');
      expect(calls[1]).toContain('failover-backup');
      expect(publicUrl).toBe('https://fo2.zhubo.asia/uploads/failover.mp4');
      expect(getR2FallbackUrl('uploads/failover.mp4')).toBe('https://fo2.zhubo.asia/uploads/failover.mp4');

      // Primary bucket is now in cooldown, so next selection skips it and picks backup immediately
      const ordered = getOrderedWritableR2Buckets(0);
      expect(ordered[0].id).toBe(b2.id);
      expect(ordered[1].id).toBe(b1.id);

      const pub = getR2PublicConfig();
      const pubB1 = pub.buckets.find((b) => b.id === b1.id);
      const pubB2 = pub.buckets.find((b) => b.id === b2.id);
      expect(pubB1?.inCooldown).toBe(true);
      expect(pubB1?.cooldownUntil).toBeTruthy();
      expect(pubB2?.inCooldown).toBe(false);
      expect(pub.recommendedBucketId).toBe(b2.id);

      clearR2BucketCooldowns();
      const afterClear = getR2PublicConfig();
      expect(afterClear.buckets.find((b) => b.id === b1.id)?.inCooldown).toBe(false);
      expect(afterClear.recommendedBucketId).toBe(b1.id);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reorders bucket priorities atomically and updates priority_fill target immediately', () => {
    const b1 = createR2Bucket({
      name: 'cmedia',
      accountId: 'acc_reorder_1111',
      bucket: 'video-m2',
      accessKeyId: 'ak_ro_1',
      secretAccessKey: 'secret_ro_1_aaaa',
      publicBaseUrl: 'https://cmedia.zhubo.asia',
      quotaGb: 10,
      priority: 0,
    });
    const b2 = createR2Bucket({
      name: 'video-m3',
      accountId: 'acc_reorder_2222',
      bucket: 'video-m3',
      accessKeyId: 'ak_ro_2',
      secretAccessKey: 'secret_ro_2_bbbb',
      publicBaseUrl: 'https://media1.zhubo.asia',
      quotaGb: 10,
      priority: 1,
    });
    const b3 = createR2Bucket({
      name: 'video-m4',
      accountId: 'acc_reorder_3333',
      bucket: 'video-m4',
      accessKeyId: 'ak_ro_3',
      secretAccessKey: 'secret_ro_3_cccc',
      publicBaseUrl: 'https://media2.zhubo.asia',
      quotaGb: 10,
      priority: 0, // duplicate priority with b1
    });

    saveR2Config({ enabled: true, allocationStrategy: 'priority_fill', safetyThresholdPercent: 85 });
    expect(selectWritableR2Bucket(0)?.id).toBe(b1.id);

    // Promote b2 to top; omitted b3 is preserved at the tail with sequential priority 2
    const reordered = reorderR2Buckets([b2.id, b1.id, 999999]);
    expect(reordered.buckets.map((b) => ({ id: b.id, priority: b.priority }))).toEqual([
      { id: b2.id, priority: 0 },
      { id: b1.id, priority: 1 },
      { id: b3.id, priority: 2 },
    ]);
    expect(reordered.recommendedBucketId).toBe(b2.id);
    expect(selectWritableR2Bucket(0)?.id).toBe(b2.id);
  });

  it('returns confirmed R2 URL only after upload and optionally deletes local file after R2 mirror', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'r2-mirror-'));
    const localVideo = path.join(tmpDir, 'fast.mp4');
    await fs.writeFile(localVideo, Buffer.from('mp4-content'));

    createR2Bucket({
      name: '加速桶',
      accountId: 'acc_fast_cdn_111',
      bucket: 'fast-cdn-bucket',
      accessKeyId: 'ak_fast_1',
      secretAccessKey: 'secret_fast_1_aaaa',
      publicBaseUrl: 'https://cmedia.zhubo.asia',
      quotaGb: 10,
      priority: 0,
    });
    saveR2Config({ enabled: true, storeUploads: true, deleteLocalAfterUpload: true });

    // Before upload finishes, confirmed URL must be null so local disk serves without 404
    expect(getConfirmedR2ObjectUrl('uploads/fast.mp4')).toBeNull();

    const fetchMock = vi.fn(async (_url: any, init?: any) => init?.headers?.Range
      ? new Response('m',{status:206,headers:{'content-type':'video/mp4','content-range':'bytes 0-0/11','content-length':'1'}})
      : new Response(init?.method === 'GET' ? 'mp4-content' : null, { status: 200,headers:{'content-type':'video/mp4','content-length':'11'} }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      mirrorFileToR2InBackground(localVideo, 'uploads/fast.mp4', 'video/mp4');
      await vi.waitFor(async () => {
        expect(getConfirmedR2ObjectUrl('uploads/fast.mp4')).toBe('https://cmedia.zhubo.asia/uploads/fast.mp4');
        await expect(fs.access(localVideo)).rejects.toThrow();
      });
    } finally {
      vi.unstubAllGlobals();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
