import type { CanvasNode, Edge, GenerationDraft } from './model';
import { MEDIA_REFERENCE_LABELS, MEDIA_REFERENCE_NAMES, parseMediaReferences } from '../../../shared/mediaReferences';

export type ReferenceBindings = Record<string, string>;
export const referenceKinds = MEDIA_REFERENCE_LABELS;
const nativeNames = { 图片: 'Image', 视频: 'Video', 音频: 'Audio' } as const;
export function bindReferences(previous: ReferenceBindings = {}, nodes: CanvasNode[]): ReferenceBindings {
  const next = { ...previous };
  const bound = new Set(Object.values(previous));
  const originalSize = bound.size;
  const counters = { 图片: 1, 视频: 1, 音频: 1 };
  for (const node of nodes) {
    if (node.kind === 'text' || !node.src || bound.has(node.id)) continue;
    const prefix = referenceKinds[node.kind];
    while (next[prefix + counters[prefix]]) counters[prefix]++;
    next[prefix + counters[prefix]] = node.id;
    counters[prefix]++;
    bound.add(node.id);
  }
  return bound.size === originalSize ? previous : next;
}

/** Adding a reference from the target or any of its descendants would form a cycle. */
export function cyclicReferenceIds(edges: Edge[], targetId: string) {
  const outgoing = new Map<string, string[]>();
  for (const {from, to} of edges) {
    const next = outgoing.get(from) ?? [];
    next.push(to);
    outgoing.set(from, next);
  }
  const blocked = new Set<string>(), pending = [targetId];
  while (pending.length) {
    const id = pending.pop()!;
    if (blocked.has(id)) continue;
    blocked.add(id);
    for (const next of outgoing.get(id) ?? []) pending.push(next);
  }
  return blocked;
}
export function referenceLabel(bindings: ReferenceBindings, id: string) {
  return Object.keys(bindings).find(key => bindings[key] === id)?.replace(/^(图片|视频|音频)/, kind => nativeNames[kind as keyof typeof nativeNames]);
}
export function insertReference(prompt: string, start: number, end: number, label: string) {
  const token = '@' + label.replace(/^(图片|视频|音频)/, kind => nativeNames[kind as keyof typeof nativeNames]) + ' ';
  return { prompt: prompt.slice(0, start) + token + prompt.slice(end), caret: start + token.length };
}
/** Match the per-media order actually submitted by CanvasStudio, not visual position. */
export function resolveReferenceMentions(prompt: string, bindings: ReferenceBindings, nodes: CanvasNode[], options: Pick<GenerationDraft, 'kind' | 'videoMode' | 'firstFrameId' | 'lastFrameId'>) {
  let error = '';
  if (!/[@＠]|参考(?:图片|视频|音频)\d/.test(prompt)) return { prompt, error };
  // Use the same aliases and token boundaries as the submission endpoint.
  // Historical [ref_*] placeholders keep the numbering of their own adapter.
  const mentions = parseMediaReferences(prompt).filter(ref => ref.syntax === 'mention' || ref.syntax === 'canvas');
  if (!mentions.length) return { prompt, error };
  const positions = new Map<string, { node: CanvasNode; ordinal: number }>();
  const counts = { image: 0, video: 0, audio: 0 };
  for (const node of nodes) {
    if (node.kind !== 'text' && node.src) positions.set(node.id, { node, ordinal: ++counts[node.kind] });
  }
  let cursor = 0, resolved = '';
  for (const { kind, index, text, start } of mentions) {
    const id = bindings[referenceKinds[kind] + index] || bindings[MEDIA_REFERENCE_NAMES[kind] + index];
    const position = positions.get(id);
    const node = position?.node;
    let token = text;
    if (!node || node.kind !== kind || node.job?.status === 'running') {
      error ||= `${text} 的素材已断开或不可用，请重新引用或删除提示词中的标记。`;
    } else if (options.kind === 'video' && options.videoMode === 'frames' && kind === 'image') {
      if (node.id === options.firstFrameId) token = '首帧参考图片';
      else if (node.id === options.lastFrameId) token = '尾帧参考图片';
      else error ||= `${text} 未设为首帧或尾帧，本次不会使用，请重新选择。`;
    } else {
      token = '@' + MEDIA_REFERENCE_NAMES[kind] + position.ordinal;
    }
    resolved += prompt.slice(cursor, start) + token;
    cursor = start + text.length;
  }
  return { prompt: resolved + prompt.slice(cursor), error };
}
