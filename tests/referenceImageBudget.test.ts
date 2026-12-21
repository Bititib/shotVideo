import { describe, expect, it } from 'vitest';
import { referenceImageBudget } from '../client/src/utils/referenceImageBudget';

describe('website JSON reference image limits', () => {
  it.each([[1, 0], [30, 0], [30, 56_000_000], [600, 0]])('keeps %i images within budget after %i other characters', (count, other) => {
    const bytes = referenceImageBudget(count, other);
    const jsonLength = (4 * Math.ceil(bytes / 3) + 'data:image/jpeg;base64,'.length) * count + other;
    expect(jsonLength).toBeLessThanOrEqual(140 * 1024 ** 2);
    expect(jsonLength).toBeGreaterThan(139 * 1024 ** 2);
  });
  it('refuses to discard references if no image budget remains', () => {
    expect(() => referenceImageBudget(2, 150 * 1024 ** 2)).toThrow(/减少素材/);
  });
});
