import { hussMjFields, type HussMjOptions } from './hussMidjourney.js';
import { normalizeHmStudioPublicModelId } from './hmStudioVideo.js';
import { publicCanvasJobMessage } from './generationMessages.js';
import { normalizeMjModelId } from './mj.js';
export type Point = { x: number; y: number };
export type View = Point & { zoom: number };
export type NodeKind = 'text' | 'image' | 'video' | 'audio';
export type SectionColor = 'sage' | 'sky' | 'amber' | 'lavender' | 'rose' | 'slate';
export const SECTION_COLORS: readonly { id: SectionColor; label: string; hex: string }[] = [
  { id: 'sage', label: '松石绿', hex: '#689f73' },
  { id: 'sky', label: '晴空蓝', hex: '#5b8fd4' },
  { id: 'amber', label: '暖珀黄', hex: '#cf9440' },
  { id: 'lavender', label: '暮光紫', hex: '#9072cc' },
  { id: 'rose', label: '珊瑚粉', hex: '#cf6b7d' },
  { id: 'slate', label: '星岩灰', hex: '#788496' },
];
const SECTION_COLOR_IDS = new Set<string>(SECTION_COLORS.map(c => c.id));
export type CanvasSection = Point & { id: string; title: string; width: number; height: number; color: SectionColor };
/** Nodes and versions show the original editor text. Store the draft spelling
 * separately only when stable binding slots differ from the visible numbers. */
export type CanvasPromptDraft = Pick<GenerationDraft, 'referenceBindings' | 'namedReferences' | 'videoMode' | 'firstFrameId' | 'lastFrameId'> & { prompt?: string };
export type CanvasVersion = { mjOptions?: HussMjOptions; id: string; src: string; prompt: string; promptDraft?: CanvasPromptDraft; model?: string; ratio?: string; resolution?: string; createdAt: number; requestId?: string; contentId?: number };
export type CanvasNode = Point & {
  id: string; kind: NodeKind; title: string; text: string; width: number; height: number;
  src?: string; assetFolder?: string; group?: string; model?: string; ratio?: string;
  generator?: boolean; versions?: CanvasVersion[]; promptDraft?: CanvasPromptDraft;
  /** Identifies drafts inserted by the same assistant response, never an upstream job. */
  storyboardId?: string;
  settings?: { resolution: string; seconds: number; mjOptions?: HussMjOptions };
  origin?: { projectId: string; nodeId: string; title: string };
  job?: { status: 'running' | 'done' | 'error' | 'interrupted'; contentId?: number; requestId?: string; expectedCount?: number; message: string; progress?: number };
};
export type Edge = { id: string; from: string; to: string };
export type GenerationDraft = { mjOptions?: HussMjOptions; kind: 'image' | 'video' | 'audio'; prompt: string; model: string; ratio: string; resolution: string; seconds: number; count?: number; videoMode?: 'text' | 'reference' | 'frames' | 'edit' | 'multimodal'; firstFrameId?: string; lastFrameId?: string; voice?: string; referenceBindings?: Record<string, string>;
  /** UTF-16 offsets of unbound markers in the stored prompt, independent of media order. */
  unboundReferences?: number[];
  /** Exact project names as written. Each occurrence refers to stable draft slots. */
  namedReferences?: NamedReference[];
};
export type NamedReference = { start: number; text: string; labels: string[] };

export function parseNamedReferences(prompt: string, value: unknown): NamedReference[] | undefined {
  if (!Array.isArray(value)) return;
  const names: NamedReference[] = [];
  let end = 0;
  for (const item of value) {
    if (!item || !Number.isSafeInteger(item.start) || item.start < end || typeof item.text !== 'string' ||
        item.text.length > 128 || !/^[@＠][^@＠\r\n]+$/u.test(item.text) || !prompt.startsWith(item.text, item.start) ||
        !Array.isArray(item.labels) || !item.labels.length || item.labels.length > 3 ||
        !item.labels.every((label: unknown) => typeof label === 'string' && /^(图片|视频|音频)[1-9]\d{0,4}$/.test(label))) continue;
    names.push({start: item.start, text: item.text, labels: [...new Set<string>(item.labels)]});
    end = item.start + item.text.length;
  }
  return names.length ? names : undefined;
}
export type CanvasDocument = { assetFolders?: string[]; id: string; title: string; nodes: CanvasNode[]; edges: Edge[]; sections?: CanvasSection[]; view: View; updatedAt: number; drafts?: Record<string, GenerationDraft> };
export type Workspace = { version: 2; activeId: string; projects: CanvasDocument[]; cloudRevision?: number; cloudPending?: boolean };
export type Snapshot = Pick<CanvasDocument, 'nodes' | 'edges'> & { sections?: CanvasSection[] };
export const uid = () => globalThis.crypto?.randomUUID?.() ?? `canvas-${Date.now()}-${Math.random().toString(36).slice(2)}`;
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
export function newDocument(title = '未命名画布'): CanvasDocument {
  return { id: uid(), title, nodes: [], edges: [], view: { x: 0, y: 0, zoom: 1 }, updatedAt: Date.now() };
}
export function newNode(kind: NodeKind, at: Point, text = ''): CanvasNode {
  return { id: uid(), kind, ...at, title: kind === 'text' ? '灵感笔记' : kind === 'image' ? '图像创作' : kind === 'audio' ? '音频创作' : '视频素材', text, width: 300, height: kind === 'text' ? 228 : kind === 'audio' ? 180 : 270 };
}
export function screenToWorld(point: Point, view: View): Point { return { x: (point.x - view.x) / view.zoom, y: (point.y - view.y) / view.zoom }; }
export function zoomAround(view: View, point: Point, factor: number): View {
  const zoom = clamp(view.zoom * factor, .15, 2.5), ratio = zoom / view.zoom;
  return { zoom, x: point.x - (point.x - view.x) * ratio, y: point.y - (point.y - view.y) * ratio };
}
export function newSection(at: Point, size = { width: 680, height: 460 }, index = 1, title?: string): CanvasSection {
  const palette = SECTION_COLORS[(Math.max(1, index) - 1) % SECTION_COLORS.length].id;
  return {
    id: uid(),
    x: Math.round(at.x),
    y: Math.round(at.y),
    width: clamp(Math.round(size.width), 240, 12000),
    height: clamp(Math.round(size.height), 180, 12000),
    title: (title || `分区 ${String(index).padStart(2, '0')}`).slice(0, 80),
    color: palette,
  };
}
export function nodesInSection(section: Pick<CanvasSection, 'x' | 'y' | 'width' | 'height'>, nodes: CanvasNode[]): CanvasNode[] {
  return nodes.filter(n => {
    const cx = n.x + n.width / 2, cy = n.y + n.height / 2;
    return cx >= section.x && cx <= section.x + section.width && cy >= section.y && cy <= section.y + section.height;
  });
}
export function bounds(nodes: CanvasNode[], sections: CanvasSection[] = []) {
  const items: Array<Point & { width: number; height: number }> = [...nodes, ...sections];
  if (!items.length) return { x: 0, y: 0, width: 600, height: 400 };
  const x = Math.min(...items.map(n => n.x)), y = Math.min(...items.map(n => n.y));
  return { x, y, width: Math.max(...items.map(n => n.x + n.width)) - x, height: Math.max(...items.map(n => n.y + n.height)) - y };
}
export function fitView(nodes: CanvasNode[], width: number, height: number): View {
  const b = bounds(nodes), zoom = clamp(Math.min(Math.max(1, width - (width < 600 ? 48 : 160)) / b.width, Math.max(1, height - (height < 500 ? 48 : 160)) / b.height), .15, 1.25);
  return { zoom, x: (width - b.width * zoom) / 2 - b.x * zoom, y: (height - b.height * zoom) / 2 - b.y * zoom };
}
export function intersects(node: CanvasNode, a: Point, b: Point) {
  return node.x + node.width >= Math.min(a.x, b.x) && node.x <= Math.max(a.x, b.x)
    && node.y + node.height >= Math.min(a.y, b.y) && node.y <= Math.max(a.y, b.y);
}
export function arrange(nodes: CanvasNode[], ids: string[]): CanvasNode[] {
  const chosen = nodes.filter(n => ids.includes(n.id));
  if (!chosen.length) return nodes;
  const b = bounds(chosen), columns = Math.ceil(Math.sqrt(chosen.length));
  const cellW = Math.max(...chosen.map(n => n.width)) + 48, cellH = Math.max(...chosen.map(n => n.height)) + 64;
  return nodes.map(n => {
    const i = chosen.findIndex(c => c.id === n.id);
    return i < 0 ? n : { ...n, x: b.x + (i % columns) * cellW, y: b.y + Math.floor(i / columns) * cellH };
  });
}
type ConnectionIndex = Map<string, Set<string>>;
function indexConnection(index: ConnectionIndex, from: string, to: string) {
  const targets = index.get(from) ?? new Set<string>();
  targets.add(to); index.set(from, targets);
}
function canConnectIndexed(index: ConnectionIndex, from: string, to: string): boolean {
  if (from === to || index.get(from)?.has(to)) return false;
  const visited = new Set<string>();
  const pending = [to];
  while (pending.length) {
    const id = pending.pop()!;
    if (id === from) return false;
    if (visited.has(id)) continue;
    visited.add(id);
    for (const target of index.get(id) ?? []) pending.push(target);
  }
  return true;
}
export function canConnect(edges: Edge[], from: string, to: string): boolean {
  const index: ConnectionIndex = new Map();
  for (const edge of edges) indexConnection(index, edge.from, edge.to);
  return canConnectIndexed(index, from, to);
}
export function duplicateSelection(doc: Snapshot, ids: string[]): { snapshot: Snapshot; ids: string[] } {
  const mapping = new Map(ids.map(id => [id, uid()]));
  const groups = new Map<string, string>();
  // History keeps every slot, even when copying only the output. Give omitted
  // sources fresh, disconnected IDs so new links cannot inherit their slots.
  const omitted = new Map<string, string>();
  const remap = (id: string) => {
    if (!id || mapping.has(id)) return mapping.get(id) ?? id;
    if (!omitted.has(id)) omitted.set(id, uid());
    return omitted.get(id)!;
  };
  const copyDraft = (draft?: CanvasPromptDraft): CanvasPromptDraft | undefined => draft && ({
    ...draft,
    referenceBindings: draft.referenceBindings && Object.fromEntries(Object.entries(draft.referenceBindings)
      .map(([label, source]) => [label, remap(source)])),
    firstFrameId: draft.firstFrameId && remap(draft.firstFrameId),
    lastFrameId: draft.lastFrameId && remap(draft.lastFrameId),
  });
  const copies = doc.nodes.filter(n => mapping.has(n.id)).map(n => {
    if (n.group && !groups.has(n.group)) groups.set(n.group, uid());
    return { ...n, id: mapping.get(n.id)!, title: `${n.title} 副本`, x: n.x + 40, y: n.y + 40,
      promptDraft: copyDraft(n.promptDraft),
      versions: n.versions?.map(v => v.promptDraft ? { ...v, promptDraft: copyDraft(v.promptDraft) } : v),
      group: n.group ? groups.get(n.group) : undefined, job: n.job?.status === 'running' ? undefined : n.job };
  });
  const edges = doc.edges.filter(e => mapping.has(e.from) && mapping.has(e.to)).map(e => ({ id: uid(), from: mapping.get(e.from)!, to: mapping.get(e.to)! }));
  return { snapshot: { nodes: [...doc.nodes, ...copies], edges: [...doc.edges, ...edges] }, ids: copies.map(n => n.id) };
}
export type History = { past: Snapshot[]; future: Snapshot[] };
export function checkpoint(history: History, snapshot: Snapshot): History { return { past: [...history.past.slice(-39), snapshot], future: [] }; }
export function stepHistory(history: History, current: Snapshot, direction: 'undo' | 'redo') {
  const source = direction === 'undo' ? history.past : history.future;
  if (!source.length) return { history, snapshot: current };
  const snapshot = source[source.length - 1];
  return { snapshot, history: direction === 'undo'
    ? { past: history.past.slice(0, -1), future: [...history.future, current] }
    : { past: [...history.past, current], future: history.future.slice(0, -1) } };
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 1e7;
export function safeMedia(value: unknown): value is string {
  return typeof value === 'string' && (/^data:(image\/(png|jpeg|webp|gif)|video\/(mp4|webm)|audio\/(mpeg|mp3|wav|x-wav|ogg|webm));base64,[a-z0-9+/=\s]+$/i.test(value)
    || /^https?:\/\//i.test(value) || /^\/(?!\/)/.test(value));
}
export function storedHussMjOptions(value: unknown): HussMjOptions | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const fields = value as Record<string, unknown>;
  return Object.fromEntries(hussMjFields.filter(k => ['string','number','boolean'].includes(typeof fields[k])).map(k => [k,fields[k]])) as HussMjOptions;
}
function parseReferenceBindings(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  return Object.fromEntries(Object.entries(value)
    .filter(([label, id]) => /^(图片|视频|音频)[1-9][0-9]{0,4}$/.test(label) && typeof id === 'string' && id)
    .slice(0, 1000).map(([label, id]) => [label, (id as string).slice(0, 160)]));
}

function parsePromptDraft(editorPrompt: unknown, value: unknown): CanvasPromptDraft | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const draft = value as Record<string, unknown>;
  const prompt = typeof draft.prompt === 'string' && draft.prompt !== editorPrompt ? draft.prompt : undefined;
  const mode = draft.videoMode;
  return {
    prompt,
    referenceBindings: parseReferenceBindings(draft.referenceBindings),
    namedReferences: parseNamedReferences(prompt ?? (typeof editorPrompt === 'string' ? editorPrompt : ''), draft.namedReferences),
    videoMode: mode === 'text' || mode === 'reference' || mode === 'frames' || mode === 'edit' || mode === 'multimodal' ? mode : undefined,
    firstFrameId: typeof draft.firstFrameId === 'string' ? draft.firstFrameId.slice(0, 160) : undefined,
    lastFrameId: typeof draft.lastFrameId === 'string' ? draft.lastFrameId.slice(0, 160) : undefined,
  };
}

// Validate backups before they can enter the editor. Legacy drafts keep their positions and images.
export function parseDocument(raw: any): CanvasDocument {
  if (!raw || typeof raw !== 'object') throw new Error('画布文件格式不正确');
  const source = raw.nodes ?? raw.items;
  if (!Array.isArray(source)) throw new Error('画布文件格式不正确');
  const ids = new Set<string>();
  const nodes: CanvasNode[] = source.map((n: any) => {
    if (!n || !finite(n.x) || !finite(n.y) || typeof n.id !== 'string' || ids.has(n.id)) throw new Error('画布中存在无效素材');
    ids.add(n.id);
    const kind: NodeKind = n.kind ?? (n.image ? 'image' : 'text');
    if (!['text', 'image', 'video', 'audio'].includes(kind)) throw new Error('不支持的素材类型');
    const src = n.src ?? n.image;
    if (src && !safeMedia(src)) throw new Error('画布中存在不支持的素材地址');
    return { id: n.id, kind, x: n.x, y: n.y, width: finite(n.width) ? clamp(n.width, 220, 1000) : 300,
      height: finite(n.height) ? clamp(n.height, 160, 1000) : kind === 'text' ? 228 : 270,
      title: typeof n.title === 'string' ? n.title.slice(0, 120) : kind === 'text' ? '灵感笔记' : '图片素材',
      text: typeof n.text === 'string' ? n.text : '', src,
      promptDraft: parsePromptDraft(n.text, n.promptDraft),
      assetFolder: typeof n.assetFolder === 'string' && n.assetFolder.trim() ? n.assetFolder.trim().slice(0,40) : undefined,
      generator: n.generator === true || undefined,
      storyboardId: typeof n.storyboardId === 'string' && /^[\w-]{1,80}$/.test(n.storyboardId) ? n.storyboardId : undefined,
      versions: Array.isArray(n.versions) ? n.versions.slice(-100).filter((v: any) => v && typeof v.id === 'string' && safeMedia(v.src)).map((v: any) => ({
        mjOptions:storedHussMjOptions(v.mjOptions), id: v.id, src: v.src, prompt: typeof v.prompt === 'string' ? v.prompt : '',
        promptDraft: parsePromptDraft(v.prompt, v.promptDraft),
        model: typeof v.model === 'string' ? normalizeHmStudioPublicModelId(normalizeMjModelId(v.model)) : undefined, ratio: typeof v.ratio === 'string' ? v.ratio : undefined, resolution: typeof v.resolution === 'string' ? v.resolution : undefined, createdAt: Number.isSafeInteger(v.createdAt) ? v.createdAt : 0, requestId: typeof v.requestId === 'string' ? v.requestId : undefined, contentId: Number.isSafeInteger(v.contentId) ? v.contentId : undefined })) : undefined,
      group: typeof n.group === 'string' ? n.group : undefined, model: typeof n.model === 'string' ? normalizeHmStudioPublicModelId(normalizeMjModelId(n.model)) : undefined,
      ratio: typeof n.ratio === 'string' ? n.ratio : undefined,
      settings: n.settings && typeof n.settings.resolution === 'string' && finite(n.settings.seconds) ? { resolution: n.settings.resolution.slice(0, 20), seconds: n.settings.seconds, mjOptions:storedHussMjOptions(n.settings.mjOptions) } : undefined,
      origin: n.origin && ['projectId', 'nodeId', 'title'].every(k => typeof n.origin[k] === 'string') ? { projectId: n.origin.projectId, nodeId: n.origin.nodeId, title: n.origin.title.slice(0, 120) } : undefined,
      job: n.job && ['running', 'done', 'error', 'interrupted'].includes(n.job.status) ? {
        status: n.job.status === 'running' && !(Number.isSafeInteger(n.job.contentId) && n.job.contentId > 0) && !(typeof n.job.requestId === 'string' && /^[a-zA-Z0-9-]{16,100}$/.test(n.job.requestId)) ? 'interrupted' : n.job.status,
        requestId: typeof n.job.requestId === 'string' && /^[a-zA-Z0-9-]{16,100}$/.test(n.job.requestId) ? n.job.requestId : undefined,
        expectedCount: Number.isInteger(n.job.expectedCount) ? clamp(n.job.expectedCount, 1, 4) : undefined,
        contentId: Number.isSafeInteger(n.job.contentId) && n.job.contentId > 0 ? n.job.contentId : undefined,
        message: publicCanvasJobMessage({ status: n.job.status, message: typeof n.job.message === 'string' ? n.job.message : '' }), progress: finite(n.job.progress) ? clamp(n.job.progress, 0, 100) : undefined,
      } : undefined,
    };
  });
  const edges: Edge[] = [];
  // Reuse accepted connections while validating a backup, rather than rescanning
  // every edge at every step of every reachability walk.
  const connectionIndex: ConnectionIndex = new Map();
  for (const e of Array.isArray(raw.edges) ? raw.edges : []) {
    if (ids.has(e.from) && ids.has(e.to) && canConnectIndexed(connectionIndex, e.from, e.to)) {
      edges.push({ id: typeof e.id === 'string' ? e.id : uid(), from: e.from, to: e.to });
      indexConnection(connectionIndex, e.from, e.to);
    }
  }
  const sectionIds = new Set<string>();
  const sections: CanvasSection[] = [];
  for (const s of (Array.isArray(raw.sections) ? raw.sections : []).slice(0, 200)) {
    if (!s || !finite(s.x) || !finite(s.y) || typeof s.id !== 'string' || !s.id || sectionIds.has(s.id)) continue;
    sectionIds.add(s.id);
    sections.push({
      id: s.id.slice(0, 120),
      x: s.x,
      y: s.y,
      width: finite(s.width) ? clamp(s.width, 200, 12000) : 680,
      height: finite(s.height) ? clamp(s.height, 160, 12000) : 460,
      title: typeof s.title === 'string' && s.title.trim() ? s.title.slice(0, 80) : '未命名分区',
      color: typeof s.color === 'string' && SECTION_COLOR_IDS.has(s.color) ? (s.color as SectionColor) : 'sage',
    });
  }
  const v = raw.view;
  const drafts: Record<string, GenerationDraft> = Object.create(null);
  for (const [key, value] of Object.entries(raw.drafts && typeof raw.drafts === 'object' ? raw.drafts : {}).slice(0, 1001)) {
    const d = value as any;
    if (d && ['image', 'video', 'audio'].includes(d.kind) && ['prompt', 'model', 'ratio', 'resolution'].every(k => typeof d[k] === 'string') && finite(d.seconds)) {
      drafts[key.slice(0, 160)] = { mjOptions:storedHussMjOptions(d.mjOptions), kind: d.kind, prompt: d.prompt, model: normalizeHmStudioPublicModelId(normalizeMjModelId(d.model.slice(0, 200))), ratio: d.ratio.slice(0, 20), resolution: d.resolution.slice(0, 20), seconds: d.seconds, count: [1, 2, 4].includes(d.count) ? d.count : 1, videoMode: ['text', 'reference', 'frames', 'edit', 'multimodal'].includes(d.videoMode) ? d.videoMode : 'reference', firstFrameId: typeof d.firstFrameId === 'string' ? d.firstFrameId : '', lastFrameId: typeof d.lastFrameId === 'string' ? d.lastFrameId : '', voice: typeof d.voice === 'string' ? d.voice.slice(0, 40) : 'Zephyr', referenceBindings: parseReferenceBindings(d.referenceBindings) };
      const names = parseNamedReferences(d.prompt, d.namedReferences);
      if (names) drafts[key.slice(0, 160)].namedReferences = names;
      if (Array.isArray(d.unboundReferences)) {
        const offsets = d.unboundReferences.filter((n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n < d.prompt.length);
        if (offsets.length) drafts[key.slice(0, 160)].unboundReferences = [...new Set<number>(offsets)].sort((a,b) => a - b);
      }
    }
  }
  return { id: typeof raw.id === 'string' ? raw.id : uid(), title: typeof raw.title === 'string' ? raw.title.slice(0, 80) : '我的画布', nodes, edges,
    ...(sections.length ? { sections } : {}),
    assetFolders: Array.isArray(raw.assetFolders) ? [...new Set<string>(raw.assetFolders.filter((f:unknown)=>typeof f === 'string' && f.trim()).map((f:string)=>f.trim().slice(0,40)))].slice(0,100) : undefined,
    drafts: Object.keys(drafts).length ? drafts : undefined,
    view: v && finite(v.x) && finite(v.y) && finite(v.zoom) ? { x: v.x, y: v.y, zoom: clamp(v.zoom, .15, 2.5) } : { x: 0, y: 0, zoom: 1 }, updatedAt: Number.isSafeInteger(raw.updatedAt) && raw.updatedAt > 0 ? raw.updatedAt : Date.now() };
}

export function templateNodes(type: 'story' | 'product' | 'mood', at: Point): Snapshot {
  const outlines = type === 'story' ? [
    ['故事起点', '一句话讲清楚这个故事。\n\n主角是谁？\n想得到什么？\n遇到了什么阻碍？'],
    ['镜头 01 · 建立场景', '景别：远景\n画面：交代时间、地点与氛围\n运镜：缓慢推进'],
    ['镜头 02 · 情绪与细节', '景别：近景\n画面：主角的动作和表情\n运镜：跟随主体'],
  ] : type === 'product' ? [
    ['产品与受众', '产品：\n核心卖点：\n目标人群：\n使用场景：'],
    ['视觉方向', '背景：简洁、有呼吸感\n光线：柔和的自然光\n构图：突出产品质感\n色彩：与品牌保持一致'],
    ['三个画面', '01 · 吸引注意的开场\n02 · 展示产品解决的问题\n03 · 使用场景与行动引导'],
  ] : [
    ['灵感关键词', '写下三个关键词。\n\n情绪 / 材质 / 色彩\n\n把参考图放在旁边，连接到图像节点。'],
    ['视觉语言', '主色：\n辅助色：\n光线：\n构图：\n想保留的细节：'],
    ['创作约定', '保持一致：\n\n可以探索：\n\n需要避免：'],
  ];
  const nodes = outlines.map(([title, text], i) => ({ ...newNode('text', { x: at.x + i * 350, y: at.y }, text), title }));
  const image = { ...newNode('image', { x: at.x + 350, y: at.y + 340 }), title: '把想法变成画面' };
  return { nodes: [...nodes, image], edges: [{ id: uid(), from: nodes[1].id, to: image.id }] };
}

export const DEFAULT_ASSET_FOLDERS = ['参考素材', '场景', '分镜', '风格', '角色', '文档', '音乐'];
export function assetFolder(node: CanvasNode): string { return node.assetFolder || (node.kind === 'text' ? '文档' : node.kind === 'audio' ? '音乐' : node.kind === 'video' ? '分镜' : '参考素材'); }
