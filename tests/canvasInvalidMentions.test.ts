import { describe, expect, it } from 'vitest';
import { newDocument, parseDocument, type CanvasNode } from '../client/src/canvas/model';
import { bindReferences, cleanInvalidMentions, detachedDrafts, resolveReferenceMentions } from '../client/src/canvas/referenceMentions';

function asset(id: string, kind: CanvasNode['kind'] = 'image'): CanvasNode {
  return { id, kind, title: id, text: '', x: 0, y: 0, width: 120, height: 80, src: '/uploads/' + id };
}

describe('cleanup of disconnected canvas references', () => {
  it('cleans a batch removal using each former source ID and leaves the other inputs and literal text intact', () => {
    const inputs = [asset('kept'), asset('hero'), asset('speech', 'audio'), asset('motion', 'video'), asset('pending', 'audio')];
    inputs[4].src = undefined;
    const shared = { ...asset('shared', 'text'), text: '露西 @Audio1' };
    const target = { ...asset('target', 'video'), generator: true, text: '上次生成 @Image1 @Audio1' };
    const literal = '  露西 参考图片1.png a@Image1.test https://a.test/@Image1 [ref_0] @露西';
    const draft = {
      kind: 'video' as const, model: 'test', ratio: '9:16', resolution: '720p', seconds: 10,
      referenceBindings: { 图片1: 'hero', 图片2: 'kept', 音频1: 'speech', 音频2: 'pending', 视频3: 'motion' },
      prompt: literal + '\r\n露西 @aUdIo1 说话＠音频1。@Image1特写 @1 @参考图片1 ＠图1 @Video3，动作@参考视频3。\n@Image2 @Audio2 @Image8',
    };
    const edges = [...inputs, shared].map(n => ({ id: 'e' + n.id, from: n.id, to: target.id }));
    const before = { ...newDocument(), nodes: [...inputs, target, shared], edges, drafts: { target: draft } };
    const after = { ...before, nodes: [inputs[0], inputs[4], target, shared], edges: [edges[0], edges[4], edges[5]] };
    const edits = detachedDrafts(before, after);
    expect(edits).toEqual([{ id: 'target', before: draft, after: {
      ...draft, prompt: literal + '\r\n露西 说话。特写，动作。\n@Image2 @Audio2 @Image8',
    } }]);
    expect(shared.text).toBe('露西 @Audio1');
    expect(target.text).toBe('上次生成 @Image1 @Audio1');
    expect(before.drafts.target.prompt).toContain('@aUdIo1');
  });

  it.each(['@Image1 露西 @Image2', '露西 @Image2'])('pins old numbering before detaching the first image from a legacy node with %s', text => {
    const a = asset('a'), b = asset('b');
    const target = { ...asset('target', 'video'), generator: true, text };
    const edges = [a, b].map(n => ({ id: 'e' + n.id, from: n.id, to: target.id }));
    const before = { ...newDocument(), nodes: [b, target, a], edges };
    const next = { ...before, edges: [edges[1]] };
    const [edit] = detachedDrafts(before, next);
    const saved = parseDocument({ ...next, drafts: { target: edit.after } }).drafts!.target;
    expect(saved.prompt).toBe('露西 @Image2');
    expect(saved.referenceBindings).toEqual({ 图片1: 'a', 图片2: 'b' });
    expect(resolveReferenceMentions(saved.prompt, saved.referenceBindings!, [b], saved)).toEqual({ prompt: '露西 @Image1', error: '' });
    expect(target.text).toBe(text);
  });

  it('ignores reordering, duplicate links, deleted targets, ordinary sources and text nodes', () => {
    const input = asset('photo');
    const target = { ...asset('target', 'video'), generator: true, text: '@Image1' };
    const copy = { ...target, id: 'copy', generator: false };
    const note = { ...target, id: 'note', kind: 'text' as const };
    const edges = [target, target, copy, note].map((n, i) => ({ id: String(i), from: input.id, to: n.id }));
    const before = { ...newDocument(), nodes: [input, target, copy, note], edges };
    expect(detachedDrafts(before, { ...before, edges: [...edges].reverse() })).toEqual([]);
    expect(detachedDrafts(before, { ...before, edges: [edges[1]] })).toEqual([]);
    expect(detachedDrafts(before, { ...before, nodes: [input, copy, note], edges: [] })).toEqual([]);
  });

  it('cleans every disconnected mention without renumbering the remaining draft or rebinding replacement images', () => {
    const originals = Array.from({ length: 10 }, (_, index) => asset(String(index + 1)));
    const connected = [originals[9], originals[0], asset('replacement')];
    const bindings = bindReferences(bindReferences({}, originals), connected);
    const prompt = '@Image8 慢推 @Image10 再转 @Image1 @Image8\n镜头二 @Image11';
    const cleaned = cleanInvalidMentions(prompt, bindings, connected);
    expect(cleaned).toBe('慢推 @Image10 再转 @Image1\n镜头二 @Image11');
    expect(cleanInvalidMentions(cleaned, bindings, connected)).toBe(cleaned);
    expect(bindings['图片8']).toBe('8');
    expect(resolveReferenceMentions(cleaned, bindings, connected, { kind: 'video', videoMode: 'reference' }))
      .toEqual({ error: '', prompt: '慢推 @Image1 再转 @Image2\n镜头二 @Image3' });
  });

  it('uses the same aliases and media types as the editor, including English binding keys', () => {
    const nodes = [asset('frame'), asset('voice', 'audio'), asset('clip', 'video')];
    const bindings = { Image3: 'frame', 视频1: 'clip', 音频2: 'voice', 图片7: 'clip' };
    const prompt = '＠图3 @3 @Image7 @Video1 @aUdIo2\r\n@参考视频9 @音频4 @图片8 @参考图片3';
    expect(cleanInvalidMentions(prompt, bindings, nodes)).toBe('＠图3 @3 @Video1 @aUdIo2\r\n@参考图片3');
    expect(bindReferences({ Image1: 'removed' }, [asset('new')])).toEqual({ Image1: 'removed', 图片2: 'new' });
  });

  it('keeps pending, generating and non-frame references even when submission is blocked', () => {
    const nodes: CanvasNode[] = [
      { ...asset('pending'), src: undefined },
      { ...asset('creating'), job: { status: 'running', message: '生成中' } },
      asset('other'),
    ];
    const bindings = { 图片1: 'pending', 图片2: 'creating', 图片3: 'other' };
    const prompt = '@Image1 @Image2 @Image3';
    expect(cleanInvalidMentions(prompt + ' @Image4', bindings, nodes)).toBe(prompt);
    expect(resolveReferenceMentions(prompt, bindings, nodes, { kind: 'video', videoMode: 'frames' }).error).toContain('@Image1');
    expect(resolveReferenceMentions('@Image3', bindings, nodes, { kind: 'video', videoMode: 'frames' }).error).toContain('首帧');
  });

  it('preserves names, ordinary text, legacy syntax, URLs, files, whitespace and line breaks', () => {
    const literal = '  镜头1：图片8 参考图片8.png [ref_7] [ref_audio_2]\n\n\t@小张 @@Image8 @Image8suffix a@Image8.test https://a.test/@Image8';
    expect(cleanInvalidMentions(literal, {}, [])).toBe(literal);
    expect(cleanInvalidMentions(literal + '\n阿明 @Image8 走来\n@Video1\n尾声', {}, []))
      .toBe(literal + '\n阿明 走来\n\n尾声');
    expect(cleanInvalidMentions('特写 @Image9 ，移向窗边 @Video7。', {}, [])).toBe('特写，移向窗边。');
  });
});
