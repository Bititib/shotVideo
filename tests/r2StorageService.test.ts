import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildR2ObjectKey,
  buildR2PublicUrl,
  getR2PublicConfig,
  invalidateR2ConfigCache,
  maskSecret,
  runR2BackfillSync,
  saveR2Config,
  signR2Request,
  testR2Connection,
} from '../server/services/r2StorageService.js';

describe('r2StorageService', () => {
  beforeEach(() => {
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
});
