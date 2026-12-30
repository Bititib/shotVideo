import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  parseStoryboard, recoverStoryboard, requestStoryboard, type StoryboardRequest,
} from '../client/src/canvas/storyboardAI';
import { bindReferences, resolveReferenceMentions } from '../client/src/canvas/referenceMentions';
import { newNode } from '../shared/canvasModel';

vi.mock('../client/src/api/authSession', () => ({
  getAuthSession: () => ({ token: 'mock-session', revision: 1 }),
  invalidateAuthSession: vi.fn(),
}));

const assets = (['audio', 'image', 'video', 'audio', 'image'] as const).map((kind, i) => ({
  ...newNode(kind, { x: 0, y: 0 }), kind, id: 'private-id-' + i,
  src: 'https://private.example/signed?token=secret', title: ['海浪声', '海边列车', '沿岸跟拍', '林夏音色', '林夏'][i],
}));
const shot = {
  title: '列车驶过', seconds: 6,
  prompt: '[[A5]] 看向 [[A2]]，沿用 [[A3]] 的运镜。[[A5]] 的声音取自 [[A4]]。',
  assetIds: ['A2', 'A1', 'A3', 'A5', 'A4'],
};
const answer = JSON.stringify({ shots: [shot, { title: '海岸', seconds: 4, prompt: '[[A5]] 独自远眺。', assetIds: ['A5'] }] });
const input: StoryboardRequest = {
  conversationId: randomUUID(), requestId: randomUUID(), model: 'chat-test',
  idea: '先出两个草稿', current: { title: '迎风', prompt: '海岸 https://private.example/signed?token=secret', assetIds: [assets[2].id] },
  assets,
};
const turn = { id: input.requestId, model: input.model, question: '分镜', answer, cost: 0.01, status: 'complete', error: null };
const signal = new AbortController().signal;
const fetchMock = vi.fn<typeof fetch>();
afterEach(() => { vi.unstubAllGlobals(); fetchMock.mockReset(); });

describe('canvas storyboard references', () => {
  it('keeps numbered headings on shots with no reference assets', () => {
    const empty = {...shot,prompt:'【参考视频2】参考图片1：海面。[ref_0]音频 3：海浪声。',assetIds:[]};
    expect(parseStoryboard(JSON.stringify({shots:[empty]}),[])).toEqual([empty]);
    expect(()=>parseStoryboard(JSON.stringify({shots:[{...empty,prompt:'视频2：@视频2'}]}),[])).toThrow('素材引用编号');
  });
  it('translates local codes into per-shot media order and retains explicitly selected audio without a body marker', () => {
    const [one, two] = parseStoryboard('这里是草稿：\n' + answer, assets);
    expect(one.assetIds).toEqual([assets[1].id, assets[0].id, assets[2].id, assets[4].id, assets[3].id]);
    expect(one.prompt.match(/@\w+/g)).toEqual(['@Image2', '@Image1', '@Video1', '@Image2', '@Audio2', '@Audio1']);
    expect(two.prompt.match(/@\w+/g)).toEqual(['@Image1']);
    const original = one.assetIds.map(id => assets.find(asset => asset.id === id)!);
    // The generated draft must work with the real canvas editor after a user reorders input edges.
    const bound = bindReferences({}, original);
    const resolved = resolveReferenceMentions(one.prompt, bound, [...original].reverse(), { kind: 'video', videoMode: 'multimodal' });
    expect(resolved.error).toBe('');
    expect(resolved.prompt.match(/@\w+/g)).toEqual(['@Image1', '@Image2', '@Video1', '@Image1', '@Audio1', '@Audio2']);
  });

  it('supports empty boards, fenced JSON and valid alternative typed references', () => {
    const empty = { ...shot, prompt: '推近海面。', assetIds: [] };
    expect(parseStoryboard('\x60\x60\x60json\n' + JSON.stringify({ shots: [empty] }) + '\n\x60\x60\x60', [])).toEqual([empty]);
    const explicit = { ...shot, prompt: '@图片1，@audio1', assetIds: ['A5', 'A1'] };
    expect(parseStoryboard(JSON.stringify({ shots: [explicit] }), assets)[0].prompt).toBe('@Image1，@Audio1');
  });

  it.each([
    { seconds: 0 }, { seconds: 4.5 }, { seconds: 121 }, { title: ' ' }, { prompt: '' },
    { assetIds: ['A1', 'A1'] }, { assetIds: undefined }, { assetIds: ['A1000'] },
    { assetIds: ['private-id-1'] }, { assetIds: [] }, { prompt: '[[A100]]' }, { prompt: '[[A5]' },
    { prompt: '参考 @Audio3' }, { prompt: '@Video0' }, { prompt: '@[ref_0]' },
  ])('rejects the entire response if a later shot is invalid (%j)', bad => {
    expect(() => parseStoryboard(JSON.stringify({ shots: [shot, { ...shot, ...bad }] }), assets)).toThrow('第 2 镜');
  });

  it('rejects partial or excessive results instead of silently dropping shots', () => {
    expect(() => parseStoryboard(answer.slice(0, -4), assets)).toThrow('JSON');
    expect(() => parseStoryboard(JSON.stringify({ shots: Array(21).fill(shot) }), assets)).toThrow('20');
  });
});

describe('canvas assistant over the existing metered chat transport', () => {
  it('sends only text and asset aliases, reads the completed turn and preserves billed cost', async () => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockResolvedValueOnce(new Response('data: {"delta":"incomplete"}\n\ndata: ' + JSON.stringify({ turn }) + '\n\n',
      { headers: { 'content-type': 'text/event-stream' } }));
    const result = await requestStoryboard(input, signal);
    expect(result).toEqual({ shots: parseStoryboard(answer, assets), cost: turn.cost });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe('/api/chat/conversations/' + input.conversationId + '/turns');
    expect(init?.method).toBe('POST');
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ requestId: input.requestId, model: input.model, create: true });
    expect(body.question).not.toMatch(/private-id|private\.example|secret/);
    const data = JSON.parse(body.question.split('\n').at(-1));
    expect(data.assets[1]).toEqual({ id: 'A2', kind: 'image', title: '海边列车' });
    expect(data.current.assetIds).toEqual(['A3']);
  });

  it('recovers only the original turn with GET after a lost response, without retrying the paid POST', async () => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockRejectedValueOnce(new TypeError('network down')).mockResolvedValueOnce(Response.json([
      { ...turn, id: randomUUID(), answer: '别的消息' }, turn,
    ]));
    await expect(requestStoryboard(input, signal)).rejects.toThrow('勿重复发送');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const recovered = await recoverStoryboard(input, signal);
    expect(recovered.shots).toEqual(parseStoryboard(answer, assets));
    expect(fetchMock.mock.calls.map(([_, init]) => init?.method)).toEqual(['POST', 'GET']);
    expect(fetchMock.mock.calls[1][0]).toBe('/api/chat/conversations/' + input.conversationId);
  });

  it.each([
    [{ status: 'running' }, '仍在处理中'],
    [{ status: 'failed', error: 'HTTP 402 · 余额不足' }, 'HTTP 402 · 余额不足'],
    [{ status: 'review', error: '用量缺失' }, '用量缺失'],
    [{ answer: '格式错误' }, '¥0.01'],
    [{ id: randomUUID() }, '未找到原分镜对话'],
  ])('does not publish partial, invalid or unrelated turns (%j)', async (failure, expected) => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockResolvedValueOnce(Response.json({ ...turn, ...failure }));
    await expect(requestStoryboard(input, signal)).rejects.toThrow(expected);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects missing inputs and ambiguous snapshots before sending a request', async () => {
    vi.stubGlobal('fetch', fetchMock);
    await expect(requestStoryboard({ ...input, idea: ' ' }, signal)).rejects.toThrow('描述');
    await expect(requestStoryboard({ ...input, assets: [] }, signal)).rejects.toThrow('候选清单');
    await expect(requestStoryboard({ ...input, assets: [assets[0], assets[0]] }, signal)).rejects.toThrow('重复');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
