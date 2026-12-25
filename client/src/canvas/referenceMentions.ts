import type { CanvasDocument, CanvasNode, Edge, GenerationDraft } from './model';
import { frameSelection } from './videoInputs';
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
    while (next[prefix + counters[prefix]] || next[nativeNames[prefix] + counters[prefix]]) counters[prefix]++;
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

type ReferenceMode = Pick<GenerationDraft, 'kind' | 'videoMode' | 'firstFrameId' | 'lastFrameId'>;

/** Use the same per-kind ordering as the request arrays. In frame mode the two
 * named inputs come first. Other images remain selectable but cannot be sent. */
export function referencePositions(nodes: CanvasNode[], mode?: ReferenceMode) {
  const positions = new Map<string, {node: CanvasNode; ordinal: number; label: string}>();
  const counts = { image: 0, video: 0, audio: 0 };
  const add = (node?: CanvasNode) => {
    if (!node?.src || node.kind === 'text' || positions.has(node.id)) return;
    const ordinal = ++counts[node.kind];
    positions.set(node.id, {node, ordinal, label: MEDIA_REFERENCE_NAMES[node.kind] + ordinal});
  };
  if (mode?.kind === 'video' && mode.videoMode === 'frames') {
    const images = nodes.filter(n => n.kind === 'image');
    const frames = frameSelection(images, {firstFrameId: mode.firstFrameId || '', lastFrameId: mode.lastFrameId || ''});
    add(images.find(n => n.id === frames.firstFrameId));
    add(images.find(n => n.id === frames.lastFrameId));
  }
  nodes.forEach(add);
  return positions;
}

/** Draft slots belong to node IDs, even after disconnect. Only translate numbers
 * at the editor boundary. Never renumber a saved graph or a shared text node. */
export function editorReferenceOrder(bindings: ReferenceBindings, nodes: CanvasNode[], mode: ReferenceMode) {
  const positions = referencePositions(nodes, mode);
  const visible: ReferenceBindings = {};
  const toEditor = new Map<string, number>(), toDraft = new Map<string, number>();
  const slots = new Map<string, number>();
  for (const [key, id] of Object.entries(bindings)) {
    const node = positions.get(id)?.node;
    if (!node || node.kind === 'text' || slots.has(id)) continue;
    const number = Number(key.match(/\d+$/)?.[0]);
    if (bindings[referenceKinds[node.kind] + number] === id || bindings[MEDIA_REFERENCE_NAMES[node.kind] + number] === id)
      slots.set(id, number);
  }
  for (const [id, {node, ordinal}] of positions) {
    if (node.kind === 'text') continue;
    const prefix = referenceKinds[node.kind];
    visible[prefix + ordinal] = id;
    const saved = slots.get(id);
    if (!saved || saved === ordinal) continue;
    // Swap, rather than overwrite, the displaced slot. An old disconnected
    // Image1 must not start pointing to the new first image (or vice versa).
    const prior = toEditor.get(prefix + saved) ?? saved;
    const displaced = toDraft.get(prefix + ordinal) ?? ordinal;
    toEditor.set(prefix + saved, ordinal);
    toDraft.set(prefix + ordinal, saved);
    toEditor.set(prefix + displaced, prior);
    toDraft.set(prefix + prior, displaced);
  }

  function translate(value: string, numbers: Map<string, number>) {
    if (!numbers.size) return value;
    let start = 0, output = '';
    for (const ref of canvasMentions(value)) {
      const index = numbers.get(referenceKinds[ref.kind] + ref.index);
      if (!index || index === ref.index) continue;
      // Preserve the spelling, punctuation and surrounding text, including
      // @1, ＠图片2, 参考视频3 and @Audio4. Never touch URLs or adapter tags.
      output += value.slice(start, ref.start) + ref.text.replace(/\d*$/, String(index));
      start = ref.start + ref.text.length;
    }
    return start ? output + value.slice(start) : value;
  }
  return { positions, visible, forEditor: (value: string) => translate(value, toEditor),
    forDraft: (value: string) => translate(value, toDraft) };
}

function removeMentions(prompt: string, mentions: MediaReference[], remove: (ref: MediaReference) => boolean) {
  let cursor = 0, cleaned = '';
  for (const ref of mentions) {
    if (!remove(ref)) continue;
    cleaned += prompt.slice(cursor, ref.start);
    cursor = ref.start + ref.text.length;
    // Drop at most one redundant separator, leaving indentation and newlines intact.
    if (prompt[cursor] === ' ' && (!cleaned || /[ \r\n]$/.test(cleaned))) cursor++;
    if ((cursor === prompt.length || /[\r\n，。、：；！？,.:;!?]/.test(prompt[cursor])) && /\S $/.test(cleaned)) cleaned = cleaned.slice(0, -1);
  }
  return cleaned + prompt.slice(cursor);
}

/** Only remove broken bindings. A connected node can still be generating its source. */
export function cleanInvalidMentions(prompt: string, bindings: ReferenceBindings, nodes: CanvasNode[]): string {
  const mentions = canvasMentions(prompt);
  if (!mentions.length) return prompt;
  const connected = new Map(nodes.map(node => [node.id, node.kind]));
  return removeMentions(prompt, mentions, ref => connected.get(boundNodeId(bindings, ref)) !== ref.kind);
}

export type DetachedDraft = { id: string; before?: GenerationDraft; after: GenerationDraft };

/** Run only for explicit edge removals. A slot belongs to its original source
 * even when a panel is closed, the edge order changes or the source is deleted. */
export function detachedDrafts(before: CanvasDocument, after: CanvasDocument): DetachedDraft[] {
  if (after.edges.length >= before.edges.length) return [];
  const remaining = new Map<string, Set<string>>();
  for (const { from, to } of after.edges) {
    const linked = remaining.get(to) ?? new Set<string>();
    linked.add(from);
    remaining.set(to, linked);
  }
  const sources = new Map(before.nodes.map(node => [node.id, node]));
  const targets = new Map<string, { inputs: CanvasNode[]; removed: Set<string> }>();
  for (const { from, to } of before.edges) {
    const source = sources.get(from);
    if (!source || source.kind === 'text') continue;
    const target = targets.get(to) ?? { inputs: [], removed: new Set<string>() };
    target.inputs.push(source);
    if (!remaining.get(to)?.has(from)) target.removed.add(from);
    targets.set(to, target);
  }

  const changes: DetachedDraft[] = [];
  for (const node of after.nodes) {
    const target = targets.get(node.id);
    if (!target?.removed.size || node.kind === 'text' || (node.src && !node.generator)) continue;
    const { inputs, removed } = target;
    const draft = after.drafts?.[node.id];
    const original = draft?.prompt ?? node.text;
    const mentions = canvasMentions(original);
    const resetFrame = draft?.kind === 'video' && draft.videoMode === 'frames'
      && (removed.has(draft.firstFrameId || '') || removed.has(draft.lastFrameId || ''));
    if (!mentions.length && !resetFrame) continue;
    // Older drafts may have no bindings yet. Bind in the pre-removal order
    // so that removing Image1 cannot change the meaning of Image2.
    const bindings = bindReferences(draft?.referenceBindings, inputs);
    const prompt = removeMentions(original, mentions, ref => {
      const id = boundNodeId(bindings, ref);
      return removed.has(id) && sources.get(id)?.kind === ref.kind;
    });
    if (prompt === original && !resetFrame && bindings === draft?.referenceBindings) continue;
    const frames = resetFrame ? frameSelection(inputs.filter(n => n.kind === 'image' && !removed.has(n.id)), {
      firstFrameId: draft.firstFrameId || '', lastFrameId: draft.lastFrameId || '',
    }) : undefined;
    // A legacy node may still read its prompt from node.text. Leave the
    // original generation and its version history untouched.
    const base = draft ?? {
      kind: node.kind, model: node.model ?? '', ratio: node.ratio || '16:9',
      resolution: node.settings?.resolution || (node.kind === 'video' ? '720p' : '1K'),
      seconds: node.settings?.seconds ?? 5, mjOptions: node.settings?.mjOptions,
    };
    changes.push({ id: node.id, before: draft, after: { ...base, ...frames, prompt, referenceBindings: bindings } });
  }
  return changes;
}

/** Match the per-media order actually submitted by CanvasStudio, not visual position. */
export function resolveReferenceMentions(prompt: string, bindings: ReferenceBindings, nodes: CanvasNode[], options: ReferenceMode) {
  let error = '';
  const mentions = canvasMentions(prompt);
  if (!mentions.length) return { prompt, error };
  const positions = referencePositions(nodes, options);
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
      token = '@' + position.label;
    }
    resolved += prompt.slice(cursor, start) + token;
    cursor = start + text.length;
  }
  return { prompt: resolved + prompt.slice(cursor), error };
}
