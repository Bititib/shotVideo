import { bounds, uid, type CanvasDocument, type CanvasNode, type GenerationDraft } from './model';
import { bindReferences, resolveReferenceMentions, unboundError } from './referenceMentions';
import { studioNode } from './studioLayout';
import { frameSelection } from './videoInputs';
import type { StoryboardAsset, StoryboardRequest, StoryboardShot } from './storyboardAI';

export type StoryboardContext = Pick<StoryboardRequest, 'current' | 'assets'> & {
  projectId: string;
  anchorId?: string;
  // In memory only. Never send media URLs to the text model or save them with a receipt.
  sources: Map<string, string>;
};

export function storyboardContext(doc: CanvasDocument, selected: string[]): StoryboardContext {
  const anchorId = selected.length === 1 ? selected[0] : undefined;
  const nodes = new Map(doc.nodes.map(n => [n.id, n]));
  const active = anchorId ? nodes.get(anchorId) : undefined;
  const draft = active && doc.drafts?.[active.id];
  const pending = draft && unboundError(draft.prompt, draft.unboundReferences);
  if (pending) throw new Error('当前镜头的' + pending);
  const chosen = new Set(selected);
  if (selected.some(id => !nodes.has(id))) throw new Error('选中节点已变化，请重新选择。');
  // Match the composer's input order, including upstream notes and reordered references.
  const linked = active && active.kind !== 'text' && (!active.src || active.generator);
  const refs = linked
    ? doc.edges.filter(e => e.to === active.id).map(e => nodes.get(e.from)).filter((n): n is CanvasNode => !!n)
    : doc.nodes.filter(n => chosen.has(n.id));
  const bindings = bindReferences(draft?.referenceBindings, refs);
  let media = refs.filter(n => n.kind !== 'text');
  let roles = '';
  if (draft?.kind === 'video' && draft.videoMode === 'frames') {
    const frames = frameSelection(media.filter(n => n.kind === 'image'), {
      firstFrameId: draft.firstFrameId || '', lastFrameId: draft.lastFrameId || '',
    });
    const ordered = [frames.firstFrameId, frames.lastFrameId].filter(Boolean).map(id => nodes.get(id)!);
    media = [...ordered, ...media.filter(n => n.kind !== 'image')];
    if (ordered.length) roles = ordered.length === 2 ? '首帧 @Image1，尾帧 @Image2。' : '首帧 @Image1。';
  }
  if (media.some(n => !n.src || n.job?.status === 'running')) throw new Error('选中的参考素材尚未就绪，请等待生成完成或重新选择。');
  const assets: StoryboardAsset[] = [];
  const sources = new Map<string, string>();
  const assetIds = media.map(n => n.id);
  const priority = new Set([...assetIds, ...selected]);
  for (const id of new Set([...priority, ...nodes.keys()])) {
    const n = nodes.get(id);
    if (!n?.src || n.kind === 'text' || n.job?.status === 'running') continue;
    if (assets.length >= 100) {
      if (priority.has(id)) throw new Error('选中和已关联的素材超过 100 项，请缩小范围。');
      break;
    }
    sources.set(id, n.src);
    assets.push({id, title: n.title, kind: n.kind});
  }
  const notes = refs.filter(n => n.kind === 'text' && n !== active).map(n => n.text);
  const text = [...notes, draft?.prompt ?? active?.text].filter(Boolean).join('\n\n');
  // Frame roles were sorted above, so number them explicitly rather than losing
  // their identity in the descriptive frame-mode output used for video submission.
  const resolved = resolveReferenceMentions(text, bindings, media, {kind: 'video', videoMode: 'multimodal',
    namedReferences: draft?.namedReferences?.map(ref=>({...ref,start:ref.start + text.length - draft.prompt.length}))});
  if (resolved.error) throw new Error('当前镜头的' + resolved.error);
  const current = selected.length ? {
    title: active?.title ?? '所选素材',
    prompt: [roles, resolved.prompt].filter(Boolean).join('\n\n'),
    assetIds,
  } : undefined;
  return {projectId: doc.id, anchorId, assets, current, sources};
}

// Process one source at a time. Inline media can be large, and no digest work
// belongs on the canvas render/drag path.
async function sourceHash(src: string) {
  const bytes = new TextEncoder().encode(src);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
}

export async function storyboardSourceHashes(context: StoryboardContext): Promise<Record<string, string>> {
  const hashes: Record<string, string> = Object.create(null);
  for (const [index, { id }] of context.assets.entries()) {
    const src = context.sources.get(id);
    if (!src) throw new Error('待引用素材已不可用，请重新选择。');
    // The response names assets by their original A1…An slot, not by node ID.
    hashes[id] = index + ':' + await sourceHash(src);
  }
  return hashes;
}

export async function restoreStoryboardSources(doc: CanvasDocument, receipt: {
  assets: readonly StoryboardAsset[]; sourceHashes?: Record<string, string>;
}) {
  // The same node ID and title can now point at a different version. Leave
  // changed sources unavailable so appendStoryboard refuses only affected shots.
  const available = new Map<string, string>();
  const nodes = new Map(doc.nodes.map(n => [n.id, n]));
  for (const [index, { id, title, kind }] of receipt.assets.entries()) {
    const n = nodes.get(id), expected = receipt.sourceHashes?.[id];
    if (expected && n?.src && n.title === title && n.kind === kind && n.job?.status !== 'running'
        && index + ':' + await sourceHash(n.src) === expected) available.set(id, n.src);
  }
  return available;
}

export type StoryboardPlan = {
  requestId: string;
  context: StoryboardContext;
  shots: StoryboardShot[];
};

export function appendStoryboard(doc: CanvasDocument, plan: StoryboardPlan, vertical: boolean) {
  const { context, requestId, shots } = plan;
  if (!/^[\w-]{1,80}$/.test(requestId)) throw new Error('无效的分镜请求编号。');
  if (context.projectId !== doc.id) throw new Error('已切换画布，请返回原项目添加分镜。');
  if (!shots.length || shots.length > 20) throw new Error('每次可添加 1–20 个分镜。');
  if (doc.nodes.some(n => n.storyboardId === requestId)) throw new Error('这组分镜已添加到画布。');
  if (doc.nodes.length + shots.length > 1000 || Object.keys(doc.drafts ?? {}).length + shots.length > 1001 ||
      doc.edges.length + shots.reduce((sum, s) => sum + s.assetIds.length, 0) > 5000) {
    throw new Error('添加后会超出画布容量，请减少分镜数或另建画布。');
  }
  const nodes = new Map(doc.nodes.map(n => [n.id, n]));
  const anchor = context.anchorId ? nodes.get(context.anchorId) : undefined;
  const parent = anchor && doc.drafts?.[anchor.id];
  const original = new Map(context.assets.map(a => [a.id, a]));
  const links = [...doc.edges];
  const drafts = { ...doc.drafts };
  const frame = bounds(doc.nodes, doc.sections);
  const columns = vertical ? 1 : Math.ceil(Math.sqrt(shots.length / 1.5));
  // Append beyond the existing board, never moving a project node or resizing a section.
  const x = vertical ? anchor?.x ?? frame.x : frame.x + frame.width + 120;
  const y = vertical ? frame.y + frame.height + 140 : anchor?.y ?? frame.y;
  const created = shots.map((shot, index): CanvasNode => {
    if (new Set(shot.assetIds).size !== shot.assetIds.length) throw new Error('同一镜头出现了重复的素材编号。');
    const refs = shot.assetIds.map(id => {
      const node = nodes.get(id), source = original.get(id);
      if (id.length > 160 || !source || !node?.src || node.kind !== source.kind || node.title !== source.title ||
          node.job?.status === 'running' || node.src !== context.sources.get(id)) {
        throw new Error('分镜引用的素材已变化或不可用，请核对素材后重新规划。');
      }
      return node;
    });
    const videoMode = !refs.length ? 'text' : refs.some(n => n.kind !== 'image') ? 'multimodal' : 'reference';
    const bindings = bindReferences({}, refs);
    const resolved = resolveReferenceMentions(shot.prompt, bindings, refs, {kind:'video', videoMode});
    if (resolved.error) throw new Error(resolved.error);
    const model = parent?.kind === 'video' && parent.videoMode !== 'edit' ? parent.model : '';
    const ratio = (parent?.kind === 'video' && parent.ratio) || (anchor?.kind === 'video' && anchor.ratio) || '16:9';
    const resolution = (parent?.kind === 'video' && parent.resolution) || '720p';
    const draft: GenerationDraft = {
      kind: 'video', prompt: resolved.prompt, seconds: shot.seconds, model, ratio, resolution, videoMode, referenceBindings: bindings,
    };
    const node = studioNode('video', {x: x + (index % columns) * 528, y: y + Math.floor(index / columns) * 355}, draft.prompt);
    if (Math.abs(node.x) >= 1e7 || Math.abs(node.y) >= 1e7) throw new Error('分镜超出画布范围，请将现有节点移近画布中心。');
    drafts[node.id] = draft;
    for (const ref of refs) links.push({id: uid(), from: ref.id, to: node.id});
    return {...node, title: shot.title, generator: true, storyboardId: requestId, ratio, settings: {resolution, seconds: shot.seconds}};
  });
  return { created, next: { ...doc, nodes: [...doc.nodes, ...created], edges: links, drafts } };
}
