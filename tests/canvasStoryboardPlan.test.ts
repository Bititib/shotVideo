import { describe, expect, it } from 'vitest';
import { newDocument, newNode, parseDocument, type CanvasDocument, type GenerationDraft } from '../shared/canvasModel';
import { appendStoryboard, restoreStoryboardSources, storyboardContext, storyboardSourceHashes } from '../client/src/canvas/storyboardPlan';
import { parseStoryboard } from '../client/src/canvas/storyboardAI';
import { resolveReferenceMentions } from '../client/src/canvas/referenceMentions';

function media(id: string, kind: 'image' | 'video' | 'audio') {
  return { ...newNode(kind, { x: 20, y: 50 }), id, title: id, src: '/api/media/' + id };
}
const river = media('river', 'image'), sun = media('sun', 'image'), sail = media('sail', 'video');
const breeze = media('breeze', 'audio'), voice = media('voice', 'audio');
const output = {
  ...media('anchor', 'video'), generator: true, text: '旧文案',
  versions: [{ id: 'first', createdAt: 1234, src: '/api/media/old', prompt: '保留上一版' }],
  job: { requestId: 'saved-request-00001', status: 'done' as const, contentId: 1234, message: '完成' },
};
const draft: GenerationDraft = {
  kind: 'video', videoMode: 'multimodal', model: 'original', seconds: 15, ratio: '9:16', resolution: '720p',
  prompt: '@Image1 远处传来 @Audio2。', referenceBindings: { 图片1: 'sun', 图片2: 'river', 音频1: 'voice', 音频2: 'breeze' },
};
function board(): CanvasDocument {
  const note = { ...newNode('text', { x: 0, y: 0 }, '画面左侧为 @Image2。'), id: 'note' };
  return {
    ...newDocument(), nodes: [river, sun, output, note, breeze, voice, sail],
    edges: [note, river, voice, breeze, sail, sun].map(n => ({ from: n.id, to: output.id, id: n.id + '-edge' })),
    drafts: { anchor: draft },
  };
}
function plan(doc: CanvasDocument) {
  const context = storyboardContext(doc, [output.id]);
  const shots = parseStoryboard(JSON.stringify({ shots: [
    { title: '远处的船', seconds: 8, assetIds: ['A4', 'A3', 'A5', 'A1', 'A2'], prompt: '[[A4]] 从 [[A1]] 驶来。' },
    { title: '日落', seconds: 4, assetIds: ['A5'], prompt: '[[A5]] 落下。' },
    { title: '结束', seconds: 5, assetIds: [], prompt: '夜幕降临。' },
  ] }), context.assets);
  return { context, requestId: 'storyboard-request-01', shots };
}

describe('storyboard context', () => {
  it('uses current edge order, text inputs and the live draft rather than stale saved text', () => {
    const context = storyboardContext(board(), [output.id]);
    expect(context.current).toEqual({
      title: output.title, prompt: '画面左侧为 @Image1。\n\n@Image2 远处传来 @Audio2。',
      assetIds: ['river', 'voice', 'breeze', 'sail', 'sun'],
    });
    expect(context.assets.map(a => a.id)).toEqual([...context.current!.assetIds!, 'anchor']);
    expect(() => storyboardContext({ ...board(), nodes: board().nodes.filter(n => n.id !== sun.id) }, ['anchor'])).toThrow('已断开');
  });

  it('distinguishes multiple selected assets from other candidates in the same document', () => {
    const context = storyboardContext(board(), [breeze.id, sun.id]);
    expect(context.current?.assetIds).toEqual(['sun', 'breeze']);
    expect(context.assets.slice(0, 2).map(a => a.id)).toEqual(['sun', 'breeze']);
    expect(context.anchorId).toBeUndefined();
    expect(storyboardContext(board(), []).current).toBeUndefined();
  });

  it('retains explicit frame roles even after input edges move', () => {
    const doc = board();
    doc.edges = doc.edges.filter(e => e.from === river.id || e.from === sun.id);
    doc.drafts!.anchor = { ...draft, videoMode: 'frames', firstFrameId: 'sun', lastFrameId: 'river', prompt: '@Image1 转入 @Image2' };
    const context = storyboardContext(doc, [output.id]);
    expect(context.current?.assetIds).toEqual(['sun', 'river']);
    expect(context.current?.prompt).toBe('首帧 @Image1，尾帧 @Image2。\n\n@Image1 转入 @Image2');
    doc.drafts!.anchor.lastFrameId = '';
    expect(() => storyboardContext(doc, [output.id])).toThrow('已断开');
  });
});

describe('append storyboard to the live graph', () => {
  it.each([false, true])('preserves previous work and rehydrates all material links and indices (vertical=%s)', vertical => {
    const doc = board(), original = structuredClone(doc);
    const request = plan(doc);
    const { next, created } = appendStoryboard(doc, request, vertical);
    expect(doc).toEqual(original);
    expect(next.nodes.slice(0, doc.nodes.length)).toEqual(original.nodes);
    expect(next.drafts!.anchor).toBe(draft);
    expect(created.every(n => !n.job && !n.src && n.generator && n.storyboardId === request.requestId)).toBe(true);
    expect(created[1].x === created[0].x).toBe(vertical);
    const saved = parseDocument(JSON.parse(JSON.stringify(next)));
    expect(saved.nodes.find(n => n.id === output.id)?.versions?.[0].prompt).toBe('保留上一版');
    expect(saved.nodes.find(n => n.id === output.id)?.job?.contentId).toBe(1234);
    for (const [i, node] of created.entries()) {
      const shot = request.shots[i];
      const restored = saved.drafts![node.id];
      const refs = saved.edges.filter(e => e.to === node.id).map(e => saved.nodes.find(n => n.id === e.from)!);
      expect(refs.map(n => n.id)).toEqual(shot.assetIds);
      expect(restored).toMatchObject({
        videoMode: ['multimodal', 'reference', 'text'][i],
        prompt: shot.prompt, seconds: shot.seconds, ratio: draft.ratio, model: draft.model,
      });
      expect(resolveReferenceMentions(restored.prompt, restored.referenceBindings!, refs, restored)).toEqual({ prompt: shot.prompt, error: '' });
    }
    expect(() => appendStoryboard(saved, request, vertical)).toThrow('已添加');
  });

  it('verifies each saved media digest on recovery and refuses to substitute a changed source', async () => {
    const doc = board();
    const request = plan(doc);
    const sourceHashes = await storyboardSourceHashes(request.context);
    expect(JSON.stringify(sourceHashes)).not.toContain('/api/media/');
    const receipt = { sourceHashes, assets: request.context.assets };
    expect(await restoreStoryboardSources(doc, receipt)).toEqual(request.context.sources);
    const swapped = { ...receipt, assets: [...receipt.assets].reverse() };
    expect((await restoreStoryboardSources(doc, swapped)).size).toBe(0);
    const changed = { ...doc, nodes: doc.nodes.map(n => n.id === voice.id ? { ...n, src: '/api/media/replaced' } : n) };
    expect(() => appendStoryboard(changed, request, true)).toThrow('素材已变化');
    const sources = await restoreStoryboardSources(changed, receipt);
    expect(sources.has(voice.id)).toBe(false);
    expect(sources.has(sun.id)).toBe(true);
    expect(() => appendStoryboard(changed, { ...request, context: { ...request.context, sources } }, false)).toThrow('素材已变化');
    const noHashes = await restoreStoryboardSources(doc, { assets: receipt.assets });
    expect(noHashes.size).toBe(0);
  });

  it('never replaces old drafts, truncates edges or adds a partial set on a failed append', () => {
    const doc = board(), request = plan(doc);
    const original = structuredClone(doc);
    expect(() => appendStoryboard({ ...doc, id: 'new project' }, request, false)).toThrow('切换画布');
    expect(() => appendStoryboard({ ...doc, drafts: Object.fromEntries(Array.from({length: 1000}, (_, i) => [i, draft])) }, request, false)).toThrow('容量');
    expect(() => appendStoryboard({ ...doc, edges: Array(4999).fill(doc.edges[0]) }, request, false)).toThrow('容量');
    request.shots[2].assetIds = ['sun', 'sun'];
    expect(() => appendStoryboard(doc, request, false)).toThrow('重复');
    expect(doc).toEqual(original);
  });
});
