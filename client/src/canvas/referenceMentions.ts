import type { CanvasNode, Edge, GenerationDraft } from './model';

export type ReferenceBindings = Record<string, string>;
export const referenceKinds = { image: '图片', video: '视频', audio: '音频' } as const;
const nativeNames = { 图片: 'Image', 视频: 'Video', 音频: 'Audio' } as const;
const chineseNames: Record<string, keyof typeof nativeNames> = { image: '图片', video: '视频', audio: '音频', 图: '图片' };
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
  if (!/[@＠]/.test(prompt)) return { prompt, error };
  const positions = new Map<string, { node: CanvasNode; ordinal: number }>();
  const counts = { image: 0, video: 0, audio: 0 };
  for (const node of nodes) {
    if (node.kind !== 'text' && node.src) positions.set(node.id, { node, ordinal: ++counts[node.kind] });
  }
  const resolved = prompt.replace(/[@＠](图片|图|视频|音频|Image|Video|Audio)(\d+)(?![A-Za-z0-9_])/gi, (token, kind, number) => {
    const bindingKind = chineseNames[kind.toLowerCase()] || kind;
    const position = positions.get(bindings[bindingKind + number] || bindings[kind + number]);
    const node = position?.node;
    if (!node || node.kind === 'text' || referenceKinds[node.kind] !== bindingKind || node.job?.status === 'running') {
      error ||= `${token} 的素材已断开或不可用，请重新引用或删除提示词中的标记。`;
      return token;
    }
    if (options.kind === 'video' && options.videoMode === 'frames' && node.kind === 'image') {
      if (node.id === options.firstFrameId) return '首帧参考图片';
      if (node.id === options.lastFrameId) return '尾帧参考图片';
      error ||= `${token} 未设为首帧或尾帧，本次不会使用，请重新选择。`;
      return token;
    }
    return `@${nativeNames[referenceKinds[node.kind]]}${position.ordinal}`;
  });
  return { prompt: resolved, error };
}
