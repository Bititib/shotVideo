import { describe, expect, it } from 'vitest';
import type { CanvasNode } from '../client/src/canvas/model';
import { bindReferences, cleanInvalidMentions, resolveReferenceMentions } from '../client/src/canvas/referenceMentions';

function asset(id: string, kind: CanvasNode['kind'] = 'image'): CanvasNode {
  return { id, kind, title: id, text: '', x: 0, y: 0, width: 120, height: 80, src: '/uploads/' + id };
}

describe('cleanup of disconnected canvas references', () => {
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
    const prompt = '＠图3 @3 @Image7 @Video1 @aUdIo2\r\n参考视频9 @音频4 @图片8 参考图片3';
    expect(cleanInvalidMentions(prompt, bindings, nodes)).toBe('＠图3 @3 @Video1 @aUdIo2\r\n参考图片3');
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
