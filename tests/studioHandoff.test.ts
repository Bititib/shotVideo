// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { saveStudioHandoff, consumeStudioHandoff, STUDIO_HANDOFF_KEY } from '../client/src/pages/ExploreHubPage';

afterEach(() => {
  consumeStudioHandoff();
  sessionStorage.clear();
  vi.useRealTimers();
});

it.each(['image', 'video'] as const)('carries the selected %s model only to its intended workspace and consumes it once', mode => {
  const draft = { mode, prompt: 'product demo', modelId: 'demo-model', createdAt: Date.now() };
  saveStudioHandoff(draft);
  expect(JSON.parse(sessionStorage.getItem(STUDIO_HANDOFF_KEY)!)).toMatchObject(draft);
  expect(consumeStudioHandoff(mode === 'image' ? 'video' : 'image')).toBeNull();
  expect(consumeStudioHandoff(mode)).toMatchObject(draft);
  expect(consumeStudioHandoff(mode)).toBeNull();
  expect(sessionStorage.getItem(STUDIO_HANDOFF_KEY)).toBeNull();
});

it('does not restore a stale model selection from storage', () => {
  sessionStorage.setItem(STUDIO_HANDOFF_KEY, JSON.stringify({
    mode: 'image', modelId: 'old', createdAt: Date.now() - 11 * 60_000,
  }));
  expect(consumeStudioHandoff('image')).toBeNull();
  expect(sessionStorage.getItem(STUDIO_HANDOFF_KEY)).toBeNull();
});
