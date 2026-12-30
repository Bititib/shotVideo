import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestStoryJSON } from '../server/services/reconstructionTextAnalysisService.js';

// Keep real Gemini routing and response parsing. Only the configuration,
// key store and transport are fixtures, with a different global default.
const fixture = vi.hoisted(() => ({
  bound: {
    id: 22, type: 'gemini', baseUrl: 'https://story.invalid/v1beta/', apiKey: 'fixture-static',
    modelMapping: { 'story-model': 'gemini-story' },
  },
  globalChannels: vi.fn(() => [{ id: 11, type: 'gemini', baseUrl: 'https://other.invalid', apiKey: 'other' }]),
  keys: vi.fn((id: number) => id === 22 ? [{ id: 5, apiKey: 'fixture-pooled' }] : []),
}));
vi.mock('../server/services/channelService.js', () => ({
  ChannelService: {
    findChannelsForModel: (model: string) => model === 'story-model' ? [fixture.bound] : [],
    findChannelsByType: fixture.globalChannels,
  },
}));
vi.mock('../server/services/geminiKeyPool.js', () => ({
  getRotatableGeminiKeysForChannel: fixture.keys, markGeminiKeyRateLimited: vi.fn(),
}));
vi.mock('../server/config/env.js', () => ({ env: {} }));
vi.mock('../server/services/ttsCatalogService.js', () => ({ loadTtsVoiceCatalog: vi.fn() }));
vi.mock('../server/services/clonedVoiceService.js', () => ({ ClonedVoiceService: {} }));

afterEach(() => vi.clearAllMocks());

describe('story model channel isolation', () => {
  it('uses the selected channel URL, model mapping and key pool together', async () => {
    const markSending = vi.fn();
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      candidates: [{ content: { parts: [{ text: '{"advice":"保留伏笔"}' }] } }],
      usageMetadata: { promptTokenCount: 60, candidatesTokenCount: 10 },
    }));
    const result = await requestStoryJSON({
      modelId: 'story-model', promptText: '给出改编建议', markSending, fetchFn,
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://story.invalid/v1beta/models/gemini-story:generateContent');
    expect(new Headers(init?.headers).get('x-goog-api-key')).toBe('fixture-pooled');
    expect(JSON.parse(String(init?.body)).contents[0].parts[0].text).toBe('给出改编建议');
    expect(fixture.keys).toHaveBeenCalledWith(22, 'fixture-static');
    expect(fixture.globalChannels).not.toHaveBeenCalled();
    expect(markSending).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ parsed: { advice: '保留伏笔' }, usage: { promptTokens: 60, completionTokens: 10 } });
  });

  it('does not resend to other channels on a timeout after submission', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValue(new DOMException('timeout', 'TimeoutError'));
    const markSending = vi.fn();
    await expect(requestStoryJSON({
      modelId: 'story-model', promptText: '改编场次', markSending, fetchFn,
    })).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(markSending).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fixture.globalChannels).not.toHaveBeenCalled();
  });
});
