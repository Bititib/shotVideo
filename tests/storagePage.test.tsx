// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import StoragePage from '../client/src/pages/admin/StoragePage';
import { adminApi, type R2BucketPublic, type R2StoragePublicConfig } from '../client/src/api/admin';

function makeBucket(overrides: Partial<R2BucketPublic>): R2BucketPublic {
  const quotaGb = overrides.quotaGb ?? 10;
  const quotaBytes = quotaGb * 1024 * 1024 * 1024;
  const usedBytes = overrides.usedBytes ?? 0;
  return {
    id: 1,
    name: 'cmedia',
    accountId: 'acc_11111111',
    accessKeyId: 'ak_1',
    hasSecretAccessKey: true,
    secretAccessKeyMasked: 'sec****1111',
    bucket: 'video-m2',
    publicBaseUrl: 'https://cmedia.zhubo.asia',
    keyPrefix: '',
    quotaGb,
    quotaBytes,
    usedBytes,
    remainingBytes: Math.max(0, quotaBytes - usedBytes),
    usagePercent: Math.round((usedBytes / quotaBytes) * 1000) / 10,
    objectCount: 100,
    lastUsageCheckedAt: '2026-12-29T02:59:33.000Z',
    isActive: true,
    configured: true,
    priority: 0,
    inCooldown: false,
    cooldownUntil: null,
    createdAt: '2026-12-20 00:00:00',
    updatedAt: '2026-12-29 02:59:33',
    ...overrides,
  };
}

function makeConfig(overrides: Partial<R2StoragePublicConfig> = {}): R2StoragePublicConfig {
  const b1 = makeBucket({ id: 1, name: 'cmedia', bucket: 'video-m2', priority: 0, usedBytes: 6 * 1024 * 1024 * 1024 });
  const b2 = makeBucket({
    id: 2,
    name: 'video-m3',
    bucket: 'video-m3',
    publicBaseUrl: 'https://media1.zhubo.asia',
    priority: 1,
    usedBytes: 4 * 1024 * 1024 * 1024,
  });
  return {
    enabled: true,
    configured: true,
    activeSource: 'db',
    accountId: b1.accountId,
    accessKeyId: b1.accessKeyId,
    hasSecretAccessKey: true,
    secretAccessKeyMasked: b1.secretAccessKeyMasked,
    bucket: b1.bucket,
    publicBaseUrl: b1.publicBaseUrl,
    keyPrefix: '',
    storeReferences: false,
    storeUploads: false,
    deleteLocalAfterUpload: false,
    allocationStrategy: 'priority_fill',
    safetyThresholdPercent: 85,
    autoFailover: true,
    recommendedBucketId: 1,
    updatedAt: '2026-12-29 02:59:33',
    buckets: [b1, b2],
    totalQuotaBytes: 20 * 1024 * 1024 * 1024,
    totalUsedBytes: 10 * 1024 * 1024 * 1024,
    totalRemainingBytes: 10 * 1024 * 1024 * 1024,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('StoragePage R2 bucket priority UX', () => {
  it('promotes a lower-priority bucket to top via one-click reorder and updates dynamic hints', async () => {
    const initial = makeConfig();
    const reordered = makeConfig({
      recommendedBucketId: 2,
      buckets: [
        makeBucket({ ...initial.buckets[1], priority: 0 }),
        makeBucket({ ...initial.buckets[0], priority: 1 }),
      ],
    });

    vi.spyOn(adminApi, 'getR2StorageConfig').mockResolvedValue(initial);
    vi.spyOn(adminApi, 'getR2SyncStatus').mockResolvedValue({
      job: {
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
      },
      localSummary: { fileCount: 0, totalBytes: 0 },
    });
    const reorderSpy = vi.spyOn(adminApi, 'reorderR2Buckets').mockResolvedValue({
      message: 'R2 存储桶优先级顺序已更新',
      config: reordered,
    });

    render(<StoragePage />);

    expect(
      await screen.findByText('当前按优先级顺序填满：数字越小越优先写入；单桶达 85% 水位线后自动切下一桶'),
    ).toBeTruthy();

    const promoteBtn = screen.getByRole('button', { name: '设为优先' });
    fireEvent.click(promoteBtn);

    await waitFor(() => {
      expect(reorderSpy).toHaveBeenCalledWith([2, 1]);
    });

    expect(await screen.findByText('R2 存储桶优先级顺序已更新')).toBeTruthy();
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(headings.slice(0, 2)).toEqual(['video-m3', 'cmedia']);
  });

  it('displays cooldown and duplicate-priority badges and allows clearing priority input in edit modal', async () => {
    const b1 = makeBucket({
      id: 1,
      name: 'cmedia',
      priority: 0,
      inCooldown: true,
      cooldownUntil: '2026-12-29T04:30:00.000Z',
    });
    const b2 = makeBucket({
      id: 2,
      name: 'video-m3',
      bucket: 'video-m3',
      publicBaseUrl: 'https://media1.zhubo.asia',
      priority: 0,
    });
    const config = makeConfig({ recommendedBucketId: 2, buckets: [b1, b2] });

    vi.spyOn(adminApi, 'getR2StorageConfig').mockResolvedValue(config);
    vi.spyOn(adminApi, 'getR2SyncStatus').mockResolvedValue({
      job: {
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
      },
      localSummary: { fileCount: 0, totalBytes: 0 },
    });
    const updateSpy = vi.spyOn(adminApi, 'updateR2Bucket').mockResolvedValue({
      message: 'R2 存储桶已更新',
      bucket: makeBucket({ ...b2, priority: 3 }),
      config: makeConfig({ recommendedBucketId: 2, buckets: [b1, makeBucket({ ...b2, priority: 3 })] }),
    });

    render(<StoragePage />);

    expect(await screen.findByText('故障冷却中')).toBeTruthy();
    expect(screen.getAllByText('优先级并列')).toHaveLength(2);

    const editButtons = screen.getAllByRole('button', { name: '编辑' });
    fireEvent.click(editButtons[1]);

    expect(await screen.findByText('（越小越优先，0 最高）')).toBeTruthy();
    const numberInputs = screen.getAllByRole('spinbutton') as HTMLInputElement[];
    const priorityInput = numberInputs[1];
    expect(priorityInput.value).toBe('0');

    // Clearing the field must stay empty instead of snapping back to "0"
    fireEvent.change(priorityInput, { target: { value: '' } });
    expect(priorityInput.value).toBe('');

    fireEvent.change(priorityInput, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(
        2,
        expect.objectContaining({ priority: 3 }),
      );
    });
  });
});
