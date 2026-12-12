import { describe, it, expect } from 'vitest';
import { aggregateModelSuccessRates } from '../server/services/modelSuccessRateService.js';
import { normalizeSuccessRateWindow } from '../shared/modelSuccessRate.js';

describe('modelSuccessRateService', () => {
  const now = Date.UTC(2026, 11, 12, 8, 0, 0); // 2026-12-12 16:00:00 Beijing Time

  it('normalizes invalid windows safely to 24h', () => {
    expect(normalizeSuccessRateWindow('1h')).toBe('1h');
    expect(normalizeSuccessRateWindow('6h')).toBe('6h');
    expect(normalizeSuccessRateWindow('7d')).toBe('7d');
    expect(normalizeSuccessRateWindow('30d')).toBe('24h');
    expect(normalizeSuccessRateWindow(undefined)).toBe('24h');
  });

  it('aggregates real terminal outcomes into time buckets and computes exact rates', () => {
    const records = [
      // 30 min ago: 2 succeeded, 1 failed -> 66.7%
      { modelId: 'wan-3.0-c2', type: 'video', status: 'completed', resultUrl: 'https://a/1.mp4', createdAt: '2026-12-12 07:30:00' },
      { modelId: 'wan-3.0-c2', type: 'video', status: 'success', resultUrl: 'https://a/2.mp4', createdAt: '2026-12-12 07:35:00' },
      { modelId: 'wan-3.0-c2', type: 'video', status: 'failed', resultUrl: null, createdAt: '2026-12-12 07:40:00' },
      // video completed without resultUrl counts as failed (consistent with videoModelStatusService)
      { modelId: 'wan-3.0-c2', type: 'video', status: 'completed', resultUrl: '', createdAt: '2026-12-12 07:45:00' },
      // processing record must be ignored
      { modelId: 'wan-3.0-c2', type: 'video', status: 'processing', resultUrl: null, createdAt: '2026-12-12 07:50:00' },
      // outside 24h window must be ignored
      { modelId: 'wan-3.0-c2', type: 'video', status: 'failed', resultUrl: null, createdAt: '2026-12-10 07:00:00' },
      // image model 100%
      { modelId: 'flux-pro', type: 'image', status: 'completed', resultUrl: 'https://a/img.png', createdAt: '2026-12-12 06:10:00' },
    ];

    const res = aggregateModelSuccessRates(records, '24h', now, new Map([['wan-3.0-c2', 'wan-3.0-public']]));

    expect(res.window).toBe('24h');
    const wan = res.models['wan-3.0-c2'];
    expect(wan).toBeDefined();
    expect(wan.total).toBe(4);
    expect(wan.succeeded).toBe(2);
    expect(wan.failed).toBe(2);
    expect(wan.rate).toBe(50);
    expect(wan.buckets).toHaveLength(12);
    expect(wan.buckets[11].total).toBe(4);
    expect(wan.buckets[11].rate).toBe(50);
    expect(wan.buckets[0].rate).toBeNull();

    // Alias mapping also populated
    expect(res.models['wan-3.0-public']?.rate).toBe(50);
    expect(res.models['flux-pro']?.rate).toBe(100);
  });

  it('uses 14 buckets for 7d window', () => {
    const res = aggregateModelSuccessRates(
      [{ modelId: 'seedance-2.5-720p', type: 'video', status: 'completed', resultUrl: 'https://a/v.mp4', createdAt: '2026-12-11 08:00:00' }],
      '7d',
      now,
    );
    expect(res.models['seedance-2.5-720p'].buckets).toHaveLength(14);
    expect(res.models['seedance-2.5-720p'].rate).toBe(100);
  });
});
