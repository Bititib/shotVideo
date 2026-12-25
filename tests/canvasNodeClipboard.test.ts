import { describe, expect, it } from 'vitest';
import { captureNodes, pasteNodes } from '../client/src/canvas/nodeClipboard';
import { bounds, newDocument, newNode, type CanvasDocument, type GenerationDraft } from '../client/src/canvas/model';
import { resolveReferenceMentions } from '../client/src/canvas/referenceMentions';

function board(): CanvasDocument {
  const first = { ...newNode('image', { x: 50, y: 30 }), id: 'a', group: 'original', src: '/a.jpg' };
  const last = { ...newNode('image', { x: 50, y: 400 }), id: 'b', group: 'original', src: '/b.jpg' };
  const target = { ...newNode('video', { x: 560, y: 140 }), id: 'v', generator: true,
    job: { status: 'running' as const, message: '生成中', requestId: 'pending' } };
  const draft: GenerationDraft = {
    kind: 'video', prompt: '露西 @Image1 走向 @Image2', model: 'test', ratio: '9:16', resolution: '720p', seconds: 5,
    videoMode: 'frames', firstFrameId: first.id, lastFrameId: last.id, referenceBindings: { 图片1: first.id, 图片2: last.id },
  };
  return { ...newDocument(), nodes: [last, target, first],
    edges: [first, last].map(node => ({ id: 'edge-' + node.id, from: node.id, to: target.id })),
    drafts: { v: draft, general: { ...draft, prompt: '非选中草稿' } } };
}

describe('canvas node clipboard', () => {
  it('copies only selected nodes and remaps internal edges, groups and frame IDs independently on each paste', () => {
    const doc = board();
    const clip = captureNodes(doc, ['a', 'b', 'v', 'b']);
    expect(Object.keys(clip.drafts)).toEqual(['v']);
    const pasted = pasteNodes(doc, clip);
    const [b, v, a] = pasted.ids;
    const [last, target, first] = pasted.document.nodes.slice(3);
    expect(first).toMatchObject({ id: a, x: 90, y: 70, src: '/a.jpg' });
    expect(last.group).toBe(first.group);
    expect(first.group).not.toBe('original');
    expect(target.job).toBeUndefined();
    expect(pasted.document.edges.slice(2)).toMatchObject([{ from: a, to: v }, { from: b, to: v }]);
    expect(pasted.document.drafts![v]).toMatchObject({
      firstFrameId: a, lastFrameId: b, referenceBindings: { 图片1: a, 图片2: b }, prompt: '露西 @Image1 走向 @Image2',
    });
    const again = pasteNodes(pasted.document, clip, { x: 125, y: -250 });
    const area = bounds(again.document.nodes.slice(6));
    expect(area.x + area.width / 2).toBe(125);
    expect(area.y + area.height / 2).toBe(-250);
    expect(again.document.nodes[6].group).not.toBe(last.group);
    expect(new Set(again.document.nodes.map(n => n.id)).size).toBe(9);
    expect(new Set(again.document.edges.map(e => e.id)).size).toBe(6);
    expect(doc.nodes[1].job?.requestId).toBe('pending');
    expect(doc.edges).toHaveLength(2);
  });

  it('pins surviving labels in pre-copy edge order and drops omitted sources without changing the original', () => {
    const doc = board();
    const clip = captureNodes(doc, ['b', 'v']);
    const { document, ids: [b, v] } = pasteNodes(doc, clip);
    expect(document.edges.slice(2)).toMatchObject([{ from: b, to: v }]);
    expect(document.drafts![v]).toMatchObject({ prompt: '露西 走向 @Image2', firstFrameId: b, lastFrameId: '' });
    expect(document.drafts![v].referenceBindings).toEqual({ 图片2: b });
    expect(doc.drafts!.v.prompt).toBe('露西 @Image1 走向 @Image2');
    expect(doc.drafts!.v.firstFrameId).toBe('a');
    const legacy = board();
    legacy.nodes[1].text = legacy.drafts!.v.prompt;
    delete legacy.drafts!.v;
    const copy = pasteNodes(newDocument(), captureNodes(legacy, ['b', 'v']));
    const draft = copy.document.drafts![copy.ids[1]];
    expect(resolveReferenceMentions(draft.prompt, draft.referenceBindings!, [copy.document.nodes[0]], draft))
      .toEqual({ error: '', prompt: '露西 走向 @Image1' });
  });

  it('keeps a copy-time snapshot independent of later edits and prior pastes', () => {
    const doc = board();
    const clip = captureNodes(doc, ['a', 'b', 'v']);
    doc.nodes[0].src = '/changed.jpg';
    doc.drafts!.v.referenceBindings!.图片1 = 'b';
    const one = pasteNodes(newDocument(), clip);
    one.document.drafts![one.ids[1]].referenceBindings!.图片1 = 'edited';
    const two = pasteNodes(newDocument(), clip);
    expect(two.document.nodes[0].src).toBe('/b.jpg');
    expect(two.document.drafts![two.ids[1]].referenceBindings!.图片1).toBe(two.ids[2]);
  });

  it('does not reassign a stale mention to another selected node that has no incoming edge', () => {
    const doc = board();
    doc.edges = doc.edges.slice(1);
    doc.drafts!.v.referenceBindings = { 图片1: 'a' };
    const clip = captureNodes(doc, ['a', 'b', 'v']);
    expect(clip.drafts.v.referenceBindings).toEqual({ 图片2: 'b' });
    const { document, ids: [b, v] } = pasteNodes(newDocument(), clip);
    expect(document.drafts![v]).toMatchObject({
      prompt: '露西 走向 @Image2', firstFrameId: '', lastFrameId: b, referenceBindings: { 图片2: b },
    });
    expect(document.edges).toHaveLength(1);
  });

  it('rejects empty and oversized pastes without changing the board', () => {
    const doc = board();
    expect(pasteNodes(doc, captureNodes(doc, [])).document).toBe(doc);
    const full = { ...doc, nodes: Array.from({length: 1000}, (_, index) => ({...doc.nodes[0], id: String(index)})) };
    expect(pasteNodes(full, captureNodes(doc, ['a']))).toEqual({ document: full, ids: [] });
  });
});
