import type { CanvasDocument, CanvasNode, Edge, GenerationDraft, NamedReference } from './model';
import { connectionError, frameSelection } from './videoInputs';
import { MEDIA_REFERENCE_LABELS, MEDIA_REFERENCE_NAMES, mediaExtension, mediaFilenameSuffix, parseMediaReferences, type MediaReference } from '../../../shared/mediaReferences';

export type ReferenceBindings = Record<string, string>;
export const referenceKinds = MEDIA_REFERENCE_LABELS;
const nativeNames = { 图片: 'Image', 视频: 'Video', 音频: 'Audio' } as const;
export function bindReferences(previous: ReferenceBindings = {}, nodes: CanvasNode[], reserved?: ReadonlySet<string>): ReferenceBindings {
  const next = { ...previous };
  const bound = new Set(Object.values(previous));
  const originalSize = bound.size;
  const counters = { 图片: 1, 视频: 1, 音频: 1 };
  for (const node of nodes) {
    if (node.kind === 'text' || !node.src || bound.has(node.id)) continue;
    const prefix = referenceKinds[node.kind];
    while (next[prefix + counters[prefix]] || next[nativeNames[prefix] + counters[prefix]] || reserved?.has(prefix + counters[prefix])) counters[prefix]++;
    next[prefix + counters[prefix]] = node.id;
    counters[prefix]++;
    bound.add(node.id);
  }
  return bound.size === originalSize ? previous : next;
}

// Unresolved slots in shared text must stay unresolved when this generator
// gains a new input. Leave their validation to the submission boundary.
export function bindAdditionalReferences(previous: ReferenceBindings | undefined, existing: CanvasNode[], additions: CanvasNode[]) {
  const bound = bindReferences(previous, existing);
  const reserved = new Set<string>();
  for (const node of existing) {
    if (node.kind !== 'text') continue;
    for (const ref of canvasMentions(node.text)) reserved.add(referenceKinds[ref.kind] + ref.index);
  }
  return bindReferences(bound, additions, reserved);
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
// Both attachment strips show the visible number. The actual insertion uses
// the connected node's draft slot, never this display number as an array index.
export function insertionMarker(node: CanvasNode, label: string | undefined, kind: GenerationDraft['kind']) {
  if (!label || node.kind === 'text' || !node.src || node.job?.status === 'running' || connectionError(node, {kind})) return;
  return '@' + label.replace(/^\D+/, referenceKinds[node.kind]);
}
type MediaTitle = { kind: CanvasNode['kind']; title: string };
function titleNumber(source: MediaTitle) {
  if (source.kind === 'text') return;
  const match = /^(图片|视频|音频|Image|Video|Audio)([1-9]\d{0,4})$/i.exec(source.title.trim().replace(mediaExtension, ''));
  if (match && (match[1] === referenceKinds[source.kind] || match[1].toLowerCase() === MEDIA_REFERENCE_NAMES[source.kind].toLowerCase()))
    return Number(match[2]);
}

// A picker click and a thumbnail click use the same spelling. A deliberately
// typed prefix (including case and full-width ＠) wins over the default.
export function insertReference(prompt: string, start: number, end: number, label: string, unbound?: number[], named?: NamedReference[]) {
  const original = prompt.slice(start, end).trimEnd();
  const kind = slotKind(label);
  const ordinal = label.replace(/^\D+/, '');
  const prefix = /^[@＠]/.test(original) ? original.replace(/\d+$/, '').slice(1) : '';
  const spelling = prefix.toLowerCase() === MEDIA_REFERENCE_NAMES[kind].toLowerCase() ||
    prefix === referenceKinds[kind] || prefix === '参考' + referenceKinds[kind] || (kind === 'image' && prefix === '图' && /\d$/.test(original))
    ? prefix : referenceKinds[kind];
  const token = (original.startsWith('＠') ? '＠' : '@') + spelling + ordinal + ' ';
  const caret = start + token.length;
  const remaining = unbound?.filter(offset => offset < start || offset >= end)
    .map(offset => offset < start ? offset : caret + offset - end);
  return { prompt: prompt.slice(0, start) + token + prompt.slice(end), caret, unboundReferences: remaining?.length ? remaining : undefined,
    namedReferences: moveNames(named, start, end, caret - end) };
}

function slotKind(label: string): MediaReference['kind'] {
  return /^(视频|Video)/.test(label) ? 'video' : /^(音频|Audio)/.test(label) ? 'audio' : 'image';
}
type Mention = Pick<MediaReference, 'kind' | 'index' | 'start' | 'text'> & {labels?: string[]};
function forSlot(label: string) {
  return {kind:slotKind(label), index:Number(label.replace(/^\D+/, ''))};
}
// One name may cover a whole filename (@图片2.png) or represent both voice
// and portrait. Its occurrence wins over any numeric substring of the name.
export function canvasMentions(prompt: string, named?: NamedReference[]): Mention[] {
  if (!/[@＠]/.test(prompt)) return [];
  // Historical [ref_*] placeholders keep the numbering of their own adapter.
  const refs = parseMediaReferences(prompt, 'canvas').filter(ref => ref.syntax === 'mention' || ref.syntax === 'canvas');
  if (!named?.length) return refs;
  const mentions: Mention[] = [];
  let i = 0;
  for (const name of named) {
    if (!prompt.startsWith(name.text,name.start)) continue;
    while (i < refs.length && refs[i].start < name.start) mentions.push(refs[i++]);
    mentions.push({...name, ...forSlot(name.labels[0])});
    while (i < refs.length && refs[i].start < name.start + name.text.length) i++;
  }
  return mentions.concat(refs.slice(i));
}

function boundNodeId(bindings: ReferenceBindings, { kind, index }: Pick<Mention,'kind'|'index'>) {
  return bindings[referenceKinds[kind] + index] || bindings[MEDIA_REFERENCE_NAMES[kind] + index];
}

function moveNames(names: NamedReference[] | undefined, from: number, to: number, delta: number) {
  if (!names) return;
  const next = names.flatMap(ref => ref.start >= to ? [{...ref,start:ref.start+delta}]
    : ref.start + ref.text.length <= from ? [ref] : []);
  return next.length ? next : undefined;
}

function editRange(previous: string, value: string, caret?: number) {
  const delta = value.length - previous.length;
  let left = 0, right = value.length;
  if (caret != null && caret >= delta && previous.slice(caret - delta) === value.slice(caret)) right = caret;
  while (left < Math.min(right, right - delta) && previous[left] === value[left]) left++;
  while (right > left && right - delta > left && previous[right - delta - 1] === value[right - 1]) right--;
  return {left,right,delta};
}

export function namesAfterEdit(previous: string, named: NamedReference[] | undefined, value: string, caret?: number) {
  if (!named?.length) return;
  const {left,right,delta} = editRange(previous,value,caret);
  const moved = moveNames(named,left,right-delta,delta)?.filter(ref => {
    const end = ref.start + ref.text.length;
    if (mediaFilenameSuffix(value,end)) return false;
    if (end !== left) return true;
    // Appending a digit or extension starts a different name. Never let a
    // previous @图片2 binding consume the prefix of @图片23 or @图片2.png.
    if (/[0-9_]/.test(value[end] ?? '')) return false;
    return !/[a-z]/i.test(value[end] ?? '') || /^[@＠](?:参考)?(?:图片|图|视频|音频)\d+$/.test(ref.text);
  });
  return moved?.length ? moved : undefined;
}

/** Saved labels can refer to existing bindings. Newly entered @names have no
 * source until a picker selection or an exact project match identifies one. */
export function unboundAfterEdit(previous: string, unbound: readonly number[] | undefined, value: string,
  visible: ReferenceBindings, caret?: number, edit?: 'paste' | 'typing', named?: NamedReference[]): number[] | undefined {
  const mentions = canvasMentions(value,named);
  if (!mentions.length && !unbound?.length) return;
  // Native textarea edits replace one range. Anchor the suffix at the caret
  // when possible so inserting identical text before a marker keeps its identity.
  const {left,right,delta} = editRange(previous,value,caret);
  // Keep the untouched suffix even when an adjacent picker query temporarily
  // hides a marker from the parser (e.g. the second @ in "@@图片1").
  const offsets: number[] = [], pending = new Set(unbound);
  for (const ref of mentions) {
    if (ref.start >= right) break;
    if (ref.labels) continue;
    const entered = edit === 'paste' || (edit === 'typing' && /^[@＠]/.test(ref.text));
    const end = ref.start + ref.text.length;
    const shortened = right - delta > left && (end === left && /\d/.test(previous[left]) ||
      end <= left && end + mediaFilenameSuffix(previous,end).length > left);
    const keep = end + mediaFilenameSuffix(value,end).length <= left && !shortened
      ? pending.has(ref.start) : entered || !boundNodeId(visible, ref);
    if (keep) offsets.push(ref.start);
  }
  for (const offset of pending) if (offset >= right - delta) offsets.push(offset + delta);
  return offsets.length ? offsets : undefined;
}

export function unboundError(prompt: string, unbound?: number[], visible?: ReferenceBindings) {
  if (!unbound?.length) return '';
  const pending = new Set(unbound);
  const ref = canvasMentions(prompt).find(item => pending.has(item.start));
  if (!ref) return '';
  const reason = visible && !boundNodeId(visible, ref) ? ' 的素材已断开或尚未绑定' : ' 尚未绑定素材';
  return ref.text + reason + '，请选中该标记，输入 @ 选择素材或删除它。';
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

/** Reserve explicit titles before numbering other attachments. Never use this
 * map to index request arrays or to infer the identity of an unbound marker. */
export function editorReferencePositions(nodes: CanvasNode[], mode?: ReferenceMode) {
  const positions = referencePositions(nodes, mode);
  const reserved = { image: new Set<number>(), video: new Set<number>(), audio: new Set<number>() };
  const next = { image: 1, video: 1, audio: 1 };
  const preferred = new Map<string, number>();
  // A linked 图片2.png must not take the display number of an exact 图片2.
  for (const hasExtension of [false, true]) {
    for (const {node} of positions.values()) {
      if (node.kind === 'text' || mediaExtension.test(node.title.trim()) !== hasExtension) continue;
      const number = titleNumber(node);
      if (!number || reserved[node.kind].has(number)) continue;
      reserved[node.kind].add(number);
      preferred.set(node.id, number);
    }
  }
  // Keep unaffected labels in place. Only a genuine collision needs a free
  // number, e.g. an ordinary second attachment alongside a node named 图片2.
  for (const {node, ordinal} of positions.values()) {
    if (node.kind === 'text' || preferred.has(node.id) || reserved[node.kind].has(ordinal)) continue;
    preferred.set(node.id, ordinal);
    reserved[node.kind].add(ordinal);
  }
  for (const position of positions.values()) {
    const {id, kind} = position.node;
    if (kind === 'text') continue;
    while (reserved[kind].has(next[kind])) next[kind]++;
    position.ordinal = preferred.get(id) ?? next[kind]++;
    position.label = MEDIA_REFERENCE_NAMES[kind] + position.ordinal;
  }
  return positions;
}

/** Draft slots belong to node IDs, even after disconnect. Only translate numbers
 * at the editor boundary. Never renumber a saved graph or a shared text node. */
export function editorReferenceOrder(bindings: ReferenceBindings, nodes: CanvasNode[], mode: ReferenceMode) {
  const positions = editorReferencePositions(nodes, mode);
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

  function translate(value: string, numbers: Map<string, number>, unbound?: number[], named?: NamedReference[]) {
    if (!numbers.size) return {text: value, unbound, named};
    let start = 0, output = '';
    const pending = new Set(unbound);
    const moved: number[] = [];
    const names: NamedReference[] = [];
    let i = 0;
    const moveThrough = (end: number) => {
      while (unbound && i < unbound.length && unbound[i] <= end)
        moved.push(output.length + unbound[i++] - start);
    };
    for (const ref of canvasMentions(value, named)) {
      if (ref.labels) {
        names.push({start:output.length + ref.start - start, text:ref.text, labels:ref.labels.map(label =>
          numbers.has(label) ? label.replace(/\d+$/,String(numbers.get(label))) : label)});
        continue;
      }
      if (pending.has(ref.start)) continue;
      const index = numbers.get(referenceKinds[ref.kind] + ref.index);
      if (!index || index === ref.index) continue;
      moveThrough(ref.start);
      // Preserve the spelling, punctuation and surrounding text, including
      // @1, ＠图片2, @参考视频3 and @Audio4. Never touch URLs or adapter tags.
      output += value.slice(start, ref.start) + ref.text.replace(/\d*$/, String(index));
      start = ref.start + ref.text.length;
    }
    moveThrough(value.length);
    return { text: start ? output + value.slice(start) : value, unbound: moved.length ? moved : undefined, named:names.length ? names : undefined };
  }
  return { positions, visible, forEditor: (value: string, pending?: number[], named?: NamedReference[]) => translate(value, toEditor, pending, named),
    forDraft: (value: string, pending?: number[], named?: NamedReference[]) => translate(value, toDraft, pending, named) };
}

function removeMentions(prompt: string, mentions: Mention[], remove: (ref: Mention) => boolean, preserve?: number[]) {
  let cursor = 0, cleaned = '';
  const pending = new Set(preserve), moved: number[] = [];
  const names: NamedReference[] = [];
  for (const ref of mentions) {
    if (pending.has(ref.start)) {
      moved.push(cleaned.length + ref.start - cursor);
      continue;
    }
    if (ref.labels) {
      const labels = ref.labels.filter(label => !remove({...ref, ...forSlot(label)}));
      if (labels.length) {
        names.push({start:cleaned.length + ref.start - cursor, text:ref.text, labels});
        continue;
      }
    } else if (!remove(ref)) continue;
    cleaned += prompt.slice(cursor, ref.start);
    cursor = ref.start + ref.text.length;
    // Drop at most one redundant separator, leaving indentation and newlines intact.
    if (prompt[cursor] === ' ' && (!cleaned || /[ \r\n]$/.test(cleaned))) cursor++;
    if ((cursor === prompt.length || /[\r\n，。、：；！？,.:;!?]/.test(prompt[cursor])) && /\S $/.test(cleaned)) cleaned = cleaned.slice(0, -1);
  }
  return {prompt: cleaned + prompt.slice(cursor), unboundReferences: moved.length ? moved : undefined, namedReferences:names.length ? names : undefined};
}

/** Only remove broken bindings. A connected node can still be generating its source. */
export function cleanInvalidReferences(prompt: string, bindings: ReferenceBindings, nodes: CanvasNode[], unbound?: number[], named?: NamedReference[]) {
  const connected = new Map(nodes.map(node => [node.id, node.kind]));
  const pending = new Set(unbound);
  return removeMentions(prompt, canvasMentions(prompt,named), ref => pending.has(ref.start) || connected.get(boundNodeId(bindings, ref)) !== ref.kind);
}
export function cleanInvalidMentions(prompt: string, bindings: ReferenceBindings, nodes: CanvasNode[], unbound?: number[]) {
  return cleanInvalidReferences(prompt, bindings, nodes, unbound).prompt;
}

/** A partial copy drops missing sources, but not unassigned text in the copied draft. */
export function copyLinkedMentions(draft: GenerationDraft, bindings: ReferenceBindings, linked: Set<string>) {
  return removeMentions(draft.prompt, canvasMentions(draft.prompt,draft.namedReferences),
    ref => !linked.has(boundNodeId(bindings, ref)), draft.unboundReferences);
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
    const mentions = canvasMentions(original, draft?.namedReferences);
    const resetFrame = draft?.kind === 'video' && draft.videoMode === 'frames'
      && (removed.has(draft.firstFrameId || '') || removed.has(draft.lastFrameId || ''));
    if (!mentions.length && !resetFrame) continue;
    // Older drafts may have no bindings yet. Bind in the pre-removal order
    // so that removing Image1 cannot change the meaning of Image2.
    const bindings = bindReferences(draft?.referenceBindings, inputs);
    const {prompt, unboundReferences, namedReferences} = removeMentions(original, mentions, ref => {
      const id = boundNodeId(bindings, ref);
      return removed.has(id) && sources.get(id)?.kind === ref.kind;
    }, draft?.unboundReferences);
    if (prompt === original && !resetFrame && bindings === draft?.referenceBindings &&
        JSON.stringify(namedReferences) === JSON.stringify(draft.namedReferences)) continue;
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
    changes.push({ id: node.id, before: draft, after: { ...base, ...frames, prompt, unboundReferences, namedReferences, referenceBindings: bindings } });
  }
  return changes;
}

/** Match the per-media order actually submitted by CanvasStudio, not visual position. */
export function resolveReferenceMentions(prompt: string, bindings: ReferenceBindings, nodes: CanvasNode[], options: ReferenceMode & Pick<GenerationDraft, 'unboundReferences'|'namedReferences'>) {
  let error = unboundError(prompt, options.unboundReferences);
  if (error) return {prompt, error};
  const mentions = canvasMentions(prompt, options.namedReferences);
  if (!mentions.length) return { prompt, error };
  const positions = referencePositions(nodes, options);
  const tokenFor = (ref: Mention) => {
    const { kind, text } = ref;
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
    return token;
  };
  let cursor = 0, resolved = '';
  for (const ref of mentions) {
    const { start, text } = ref;
    let token = ref.labels ? ref.labels.map(label => tokenFor({...ref, ...forSlot(label)})).join(' ') : tokenFor(ref);
    if (token.startsWith('@') && /[A-Za-z]/.test(prompt[start + text.length] || '')) token += ' ';
    resolved += prompt.slice(cursor, start) + token;
    cursor = start + text.length;
  }
  return { prompt: resolved + prompt.slice(cursor), error };
}
