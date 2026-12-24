import type { CanvasNode, Edge, GenerationDraft } from './model';
import { MEDIA_REFERENCE_LABELS, MEDIA_REFERENCE_NAMES, parseMediaReferences, type MediaReference } from '../../../shared/mediaReferences';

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

function canvasMentions(prompt: string) {
  if (!/[@＠]|参考(?:图片|视频|音频)\d/.test(prompt)) return [];
  // Historical [ref_*] placeholders keep the numbering of their own adapter.
  return parseMediaReferences(prompt).filter(ref => ref.syntax === 'mention' || ref.syntax === 'canvas');
}

function boundNodeId(bindings: ReferenceBindings, { kind, index }: MediaReference) {
  return bindings[referenceKinds[kind] + index] || bindings[MEDIA_REFERENCE_NAMES[kind] + index];
}

/** Only remove broken bindings. A connected node can still be generating its source. */
export function cleanInvalidMentions(prompt: string, bindings: ReferenceBindings, nodes: CanvasNode[]): string {
  const mentions = canvasMentions(prompt);
  if (!mentions.length) return prompt;
  const connected = new Map(nodes.map(node => [node.id, node.kind]));
  let cursor = 0, cleaned = '';
  for (const ref of mentions) {
    if (connected.get(boundNodeId(bindings, ref)) === ref.kind) continue;
    cleaned += prompt.slice(cursor, ref.start);
    cursor = ref.start + ref.text.length;
    // Drop at most one redundant separator, leaving indentation and newlines intact.
    if (prompt[cursor] === ' ' && (!cleaned || /[ \r\n]$/.test(cleaned))) cursor++;
    if ((cursor === prompt.length || /[\r\n，。、：；！？,.:;!?]/.test(prompt[cursor])) && /\S $/.test(cleaned)) cleaned = cleaned.slice(0, -1);
  }
  return cleaned + prompt.slice(cursor);
}

/** Match the per-media order actually submitted by CanvasStudio, not visual position. */
export function resolveReferenceMentions(prompt: string, bindings: ReferenceBindings, nodes: CanvasNode[], options: Pick<GenerationDraft, 'kind' | 'videoMode' | 'firstFrameId' | 'lastFrameId'>) {
  let error = '';
  const mentions = canvasMentions(prompt);
  if (!mentions.length) return { prompt, error };
  const positions = new Map<string, { node: CanvasNode; ordinal: number }>();
  const counts = { image: 0, video: 0, audio: 0 };
  for (const node of nodes) {
    if (node.kind !== 'text' && node.src) positions.set(node.id, { node, ordinal: ++counts[node.kind] });
  }
  let cursor = 0, resolved = '';
  for (const ref of mentions) {
    const { kind, text, start } = ref;
    const position = positions.get(boundNodeId(bindings, ref));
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
