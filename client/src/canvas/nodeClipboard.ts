import { bounds, duplicateSelection, type CanvasDocument, type CanvasNode, type GenerationDraft, type Point } from './model';
import { bindReferences, cleanInvalidMentions, detachedDrafts } from './referenceMentions';

export type NodeClipboard = Pick<CanvasDocument, 'nodes' | 'edges'> & { drafts: Record<string, GenerationDraft> };

export function captureNodes(doc: CanvasDocument, ids: string[]): NodeClipboard {
  const selected = new Set(ids);
  const nodes = doc.nodes.filter(node => selected.has(node.id));
  const byId = new Map(nodes.map(node => [node.id, node]));
  const edges = doc.edges.filter(edge => byId.has(edge.from) && byId.has(edge.to));
  const drafts = Object.fromEntries(Object.entries(doc.drafts ?? {}).filter(([id]) => byId.has(id)));
  // Detach omitted sources before remapping IDs, while the original edge order
  // is still available to resolve legacy @ImageN prompts and frame roles.
  for (const edit of detachedDrafts(doc, { ...doc, nodes, edges, drafts })) drafts[edit.id] = edit.after;
  const clip = structuredClone({ nodes, edges, drafts });
  // Older drafts can still reserve labels for disconnected sources. Bind the
  // remaining inputs before dropping those slots so a label cannot change owners.
  const incoming = new Map<string, CanvasNode[]>();
  for (const { from, to } of edges) {
    const inputs = incoming.get(to) ?? [];
    inputs.push(byId.get(from)!);
    incoming.set(to, inputs);
  }
  for (const [id, draft] of Object.entries(clip.drafts)) {
    const target = byId.get(id)!;
    const inputs = target.src && !target.generator ? [target] : incoming.get(id) ?? [];
    const linked = new Set(inputs.map(input => input.id));
    if (draft.firstFrameId && !linked.has(draft.firstFrameId)) draft.firstFrameId = '';
    if (draft.lastFrameId && !linked.has(draft.lastFrameId)) draft.lastFrameId = '';
    if (!draft.referenceBindings || Object.values(draft.referenceBindings).every(from => linked.has(from))) continue;
    const bindings = bindReferences(draft.referenceBindings, inputs);
    draft.prompt = cleanInvalidMentions(draft.prompt, bindings, inputs);
    draft.referenceBindings = Object.fromEntries(Object.entries(bindings).filter(([, from]) => linked.has(from)));
  }
  return clip;
}

export function pasteNodes(doc: CanvasDocument, clip: NodeClipboard, at?: Point): { document: CanvasDocument; ids: string[] } {
  if (!clip.nodes.length || doc.nodes.length + clip.nodes.length > 1000 || doc.edges.length + clip.edges.length > 5000
    || Object.keys(doc.drafts ?? {}).length + Object.keys(clip.drafts).length > 1001) return { document: doc, ids: [] };

  const source = structuredClone(clip);
  const { snapshot, ids } = duplicateSelection(source, source.nodes.map(node => node.id));
  // duplicateSelection emits copies in document order, with fresh group and edge IDs.
  const mapping = new Map(source.nodes.map((node, index) => [node.id, ids[index]]));
  const copies = snapshot.nodes.slice(source.nodes.length);
  if (at) {
    const box = bounds(copies);
    for (const node of copies) {
      node.x += at.x - box.x - box.width / 2;
      node.y += at.y - box.y - box.height / 2;
    }
  }
  const drafts = { ...doc.drafts };
  for (const [id, draft] of Object.entries(source.drafts)) {
    const target = mapping.get(id);
    if (!target) continue;
    if (draft.firstFrameId) draft.firstFrameId = mapping.get(draft.firstFrameId) ?? '';
    if (draft.lastFrameId) draft.lastFrameId = mapping.get(draft.lastFrameId) ?? '';
    if (draft.referenceBindings) {
      draft.referenceBindings = Object.fromEntries(Object.entries(draft.referenceBindings)
        .filter(([, from]) => mapping.has(from)).map(([label, from]) => [label, mapping.get(from)!]));
    }
    drafts[target] = draft;
  }
  return { ids, document: {
    ...doc, nodes: [...doc.nodes, ...copies], edges: [...doc.edges, ...snapshot.edges.slice(source.edges.length)], drafts,
  } };
}
