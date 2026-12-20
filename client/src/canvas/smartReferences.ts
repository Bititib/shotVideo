import type { SmartAsset, SmartReferenceResult } from '../components/SmartReference';
import { isImportedSource, LOCAL_ASSET_PROJECT } from '../utils/smartReferences';
import { canvasVideoReferenceLimits } from '../../../shared/canvasVideoReferences';
import { imageReferenceLimit } from '../api/imageGen';
import { newNode, uid, type CanvasDocument, type CanvasNode, type GenerationDraft, type Point } from './model';
import { bindReferences, cyclicReferenceIds, referenceLabel, resolveReferenceMentions, type ReferenceBindings } from './referenceMentions';
import { connectionError, frameSelection } from './videoInputs';
import type { CanvasModel } from './useCanvasModels';

export type CanvasSmartLimits = {
  image: number; video: number; audio: number; total?: number; wavOnly?: boolean;
};

export function smartLimits(kind: GenerationDraft['kind'], mode: GenerationDraft['videoMode'], model?: CanvasModel): CanvasSmartLimits {
  const none = { image: 0, video: 0, audio: 0 };
  if (!model || model.available === false || kind === 'audio') return none;
  const limits = model.routingLimits;
  if (kind === 'image') return { ...none, total: limits?.maxReferences,
    image: Math.min(limits?.maxImages ?? 10, imageReferenceLimit(model)) };
  if (mode === 'frames') {
    const first = limits ? limits.firstFrame : /^(veo|wan3\.0)/i.test(model.id);
    const slots = first ? (limits && !limits.lastFrame ? 1 : 2) : 0;
    return { ...none, image: Math.min(slots, limits?.maxImages ?? slots), total: limits?.maxReferences };
  }
  const legacy = limits ? undefined : canvasVideoReferenceLimits(model.id);
  return {
    image: limits?.maxImages ?? legacy?.images ?? 10,
    video: mode === 'edit' ? Math.min(1, limits?.maxVideos ?? 1) : limits?.maxVideos ?? legacy?.videos ?? 0,
    audio: mode === 'edit' ? 0 : limits?.maxAudios ?? legacy?.audios ?? 0,
    total: limits?.maxReferences, wavOnly: legacy?.wavOnly,
  };
}

export function currentAssets(nodes: CanvasNode[], bindings: ReferenceBindings, projectId?: string): SmartAsset[] {
  const assets: SmartAsset[] = [];
  for (const node of nodes) {
    if (node.kind === 'text' || !node.src || node.job?.status === 'running') continue;
    assets.push({ id: node.id, node, kind: node.kind, title: node.title, src: node.src, projectId, canvasId: projectId,
      label: referenceLabel(bindings, node.id) });
  }
  return assets;
}

const isWav = (src: string) => /^data:audio\/(x-)?wav[;,]/i.test(src) || src.split('?')[0].toLowerCase().endsWith('.wav');

/** Lazily build one reachability index when matching, never on ordinary typing. */
export function candidateFilter(projectId: string | undefined, edges: CanvasDocument['edges'] | undefined,
  targetId: string | undefined, wavOnly: boolean | undefined) {
  let blocked: Set<string> | undefined;
  return (asset: SmartAsset) => {
    if (asset.node?.job?.status === 'running' || (wavOnly && asset.kind === 'audio' && !isWav(asset.src))) return false;
    if (!targetId || !edges || asset.projectId !== projectId) return true;
    blocked ??= cyclicReferenceIds(edges, targetId);
    return !blocked.has(asset.node?.id ?? asset.id);
  };
}

/** Plan and validate every edge and every token before publishing a single canvas change. */
export function planSmartReferences(doc: CanvasDocument, projects: CanvasDocument[], selected: CanvasNode | undefined,
  references: CanvasNode[], draft: GenerationDraft, result: SmartReferenceResult, limits: CanvasSmartLimits, at: Point) {
  if (!result.isCurrent()) throw new Error('提示词或素材已变化，请重新匹配。');
  const byId = new Map(doc.nodes.map(node => [node.id, node]));
  const active = selected && byId.get(selected.id);
  if (selected && (!active || active.job?.status === 'running')) throw new Error('当前节点已变化或正在生成，请稍后重试。');
  const existing = active?.kind === draft.kind && (!active.src || active.generator) ? active : undefined;
  const target = existing ?? { ...newNode(draft.kind, at), generator: true };
  const connected = existing ? doc.edges.filter(edge => edge.to === target.id).map(edge => edge.from) : [];
  if (existing && (connected.length !== references.length || references.some((ref, i) => ref.id !== connected[i])))
    throw new Error('参考连线已变化，请重新匹配。');

  const accept = candidateFilter(doc.id, doc.edges, existing?.id, limits.wavOnly);
  const attached = new Map<string, CanvasNode>();
  const copies: CanvasNode[] = [];
  const imported = new Map<string, CanvasNode>();
  const originKey = (projectId: string, nodeId: string) => JSON.stringify([projectId, nodeId]);
  if (result.additions.some(asset => asset.projectId !== doc.id)) {
    for (const node of doc.nodes) if (node.origin && node.job?.status !== 'running')
      imported.set(originKey(node.origin.projectId, node.origin.nodeId), node);
  }
  const localIds = new Map<string, string>();
  for (const ref of references) {
    const node = byId.get(ref.id);
    if (!node || node.src !== ref.src || node.job?.status === 'running') throw new Error('已连接的素材已变化，请重新匹配。');
    attached.set(node.id, node);
    localIds.set(node.id, node.id);
  }
  // Text nodes are prepended at submission. A new edge must not silently fill
  // an unbound hand-written number in a different editor.
  const priorInputs = [...attached.values()];
  // An unselected image is still connected on the board, but is not an
  // input. Never make it the tail frame just because another name matched.
  const frames = draft.kind === 'video' && draft.videoMode === 'frames'
    ? frameSelection(priorInputs.filter(node => node.kind === 'image'), {
        firstFrameId: draft.firstFrameId || '', lastFrameId: draft.lastFrameId || '',
      }) : undefined;
  const unused = new Set(frames ? priorInputs.filter(node => node.kind === 'image'
    && node.id !== frames.firstFrameId && node.id !== frames.lastFrameId).map(node => node.id) : []);
  const linkedText = priorInputs.filter(n => n.kind === 'text').map(n => n.text).join('\n\n');
  if (linkedText) {
    const { error } = resolveReferenceMentions(linkedText, bindReferences(draft.referenceBindings, priorInputs),
      priorInputs, { ...draft, firstFrameId: draft.firstFrameId || priorInputs.find(n => n.kind === 'image' && n.src)?.id });
    if (error) throw new Error('上级文字节点中的 ' + error);
  }
  for (const asset of result.additions) {
    const id = asset.node?.id ?? asset.id;
    const project = asset.projectId === LOCAL_ASSET_PROJECT && asset.canvasId === doc.id && asset.node
      ? { id: LOCAL_ASSET_PROJECT, title: '本地资产库', nodes: [asset.node] }
      : asset.projectId === doc.id ? doc : projects.find(p => p.id === asset.projectId);
    const source = project === doc ? byId.get(id) : project?.nodes.find(node => node.id === id);
    if (!project || !source?.src || source.src !== asset.src || source.title !== asset.title || source.kind !== asset.kind || source.job?.status === 'running')
      throw new Error('素材「' + asset.title + '」已变化，请重新匹配。');
    const error = connectionError(source, target);
    if (error) throw new Error(error);
    let node = source;
    if (project !== doc) {
      const key = originKey(project.id, source.id);
      const copy = imported.get(key);
      if (copy && isImportedSource(copy, asset)) node = copy;
      else {
        node = { ...newNode(source.kind, { x: target.x - 380, y: target.y + copies.length * 310 }),
          title: source.title, src: source.src, text: source.text, model: source.model, ratio: source.ratio,
          origin: { projectId: project.id, nodeId: source.id, title: project.title } };
        copies.push(node);
        imported.set(key, node);
      }
    }
    if (!accept({ ...asset, projectId: doc.id, node })) throw new Error('素材「' + node.title + '」与当前节点形成循环或格式不受支持。');
    attached.set(node.id, node);
    localIds.set(asset.id, node.id);
  }

  const nodes = [...attached.values()];
  const images = nodes.filter(node => node.kind === 'image' && !unused.has(node.id));
  const videos = nodes.filter(node => node.kind === 'video');
  const audios = nodes.filter(node => node.kind === 'audio');
  if (images.length > limits.image || videos.length > limits.video || audios.length > limits.audio
    || images.length + videos.length + audios.length > (limits.total ?? Infinity))
    throw new Error('参考素材超过当前模型或模式上限，请减少素材后重试。');
  const bindings = bindReferences(draft.referenceBindings, nodes);
  if (Object.keys(bindings).length > 1000) throw new Error('此节点引用编号已满，请新建节点。');
  const prompt = result.render(asset => {
    const id = localIds.get(asset.id);
    if (id && unused.has(id)) throw new Error('请先将「' + asset.title + '」设为首帧或尾帧。');
    const label = id && referenceLabel(bindings, id);
    if (!label) throw new Error('素材「' + asset.title + '」未能绑定，请重新匹配。');
    return label;
  });
  const nextDraft = { ...draft, prompt, referenceBindings: bindings };
  if (draft.kind === 'video') {
    if (frames) {
      nextDraft.firstFrameId = frames.firstFrameId || images.find(n => n.id !== frames.lastFrameId)?.id;
      nextDraft.lastFrameId = frames.lastFrameId || images.find(n => n.id !== nextDraft.firstFrameId)?.id || '';
      if (!images.some(node => node.id === nextDraft.firstFrameId)
        || nextDraft.lastFrameId && !images.some(node => node.id === nextDraft.lastFrameId)
        || images.some(node => node.id !== nextDraft.firstFrameId && node.id !== nextDraft.lastFrameId))
        throw new Error('请先核对已选择的首帧和尾帧。');
    } else if (draft.videoMode !== 'edit' && (videos.length || audios.length)) nextDraft.videoMode = 'multimodal';
    else if (draft.videoMode === 'text' && images.length) nextDraft.videoMode = 'reference';
  }
  const prior = new Set(connected);
  const additions = nodes.filter(node => !prior.has(node.id));
  const next = {
    ...doc, nodes: existing && !copies.length ? doc.nodes : [...doc.nodes, ...copies, ...(existing ? [] : [target])],
    edges: additions.length ? [...doc.edges, ...additions.map(node => ({ id: uid(), from: node.id, to: target.id }))] : doc.edges,
    drafts: { ...doc.drafts, [target.id]: nextDraft },
  };
  return { next, target, draft: nextDraft };
}
