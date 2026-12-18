import { getCachedVideoModels } from '../api/video';
import { isZhiyingVideoModel, zhiyingVideoDisplayName } from '../../../shared/zhiyingVideo';
import { HUSS_MJ_MODEL } from '../../../shared/hussMidjourney';
import { publicGenerationError } from '../../../shared/generationMessages';
import { bindReferences, referenceLabel, insertReference } from './referenceMentions';
import { planSmartReferences } from './smartReferences';
import BrandMark from '../components/BrandMark';
import ProjectLibrary from './ProjectLibrary';
import AssetPicker from './AssetPicker';
import { connectionError } from './videoInputs';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { Link } from 'react-router-dom';
import { usePhoneLayout } from '../hooks/usePhoneLayout';
import { Ellipsis, ArrowLeft, ArrowUpRight, Check, ChevronDown, Copy, Download, FolderOpen, Frame, Hand, HelpCircle, Image as ImageIcon, LayoutGrid, Link2, Maximize, Minus, MousePointer2, PanelRightClose, Plus, Redo2, Search, Sparkles, Trash2, Type, Undo2, Upload, Video, X, Layers3, Loader2, CheckCircle2, Music2, Eye, EyeOff, Sun, Moon } from 'lucide-react';
import { useAuthGuard } from '../hooks/useAuthGuard';
import { contentApi } from '../api/content';
import { api } from '../api/client';
import { analysisApi } from '../api/analysis';
import { downloadGeneratedImage } from '../api/imageGen';
import { normalizeImageFile, isSupportedImageFile } from '../utils/imageNormalization';
import { startPolling } from '../utils/polling';
import GeneratorPanel from './GeneratorPanel';
import CanvasNodeCard, { type CanvasNodeActions } from './CanvasNodeCard';
import CanvasConnections from './CanvasConnections';
import CanvasMinimapNodes from './CanvasMinimapNodes';
import CanvasImagePreview from './CanvasImagePreview';
import MjImagePicker, { latestMjImages } from './MjImagePicker';

import ImageTools from './ImageTools';
import { VIDEO_EDIT_MODEL, videoInputError, readVideoDuration } from './videoInputs';
import { canvasVideoReferenceLimits } from '../../../shared/canvasVideoReferences';
import type { GenerateOptions } from './GeneratorPanel';
import { canvasImageParameters, applyGenerationEvent, applyPendingGeneration, referenceDataUrl, streamGeneration } from './generation';
import { arrange, bounds, canConnect, checkpoint, clamp, duplicateSelection, fitView, intersects, newDocument, newNode, newSection, nodesInSection, parseDocument, safeMedia, screenToWorld, SECTION_COLORS, stepHistory, templateNodes, uid, zoomAround } from './model';
import type { CanvasDocument, CanvasNode, CanvasSection, CanvasVersion, GenerationDraft, History, NodeKind, Point, Snapshot } from './model';
import { formatBeijingTime } from '../../../shared/time';

type Props = { key?: string; initial: CanvasDocument; projects: CanvasDocument[]; status: string; onSync?: () => void; onImportGuest?: () => Promise<void>; onPersist?: () => Promise<void>; onChange: (doc: CanvasDocument) => void; onSwitch: (id: string) => void; onCreate: (doc: CanvasDocument) => void };
type Gesture = { kind: 'pan' | 'move' | 'box' | 'resize' | 'section-draw' | 'section-move' | 'section-resize'; pointer: number; start: Point; last: Point; doc: CanvasDocument; originals: Map<string, CanvasNode>; origSection?: CanvasSection; additive: boolean; checkpointed: boolean; altClone?: boolean; blankDeselect?: boolean; shiftToggleOff?: string };
const isEditing = (target: EventTarget | null) => target instanceof HTMLElement && Boolean(target.closest('input,textarea,select,[contenteditable="true"]'));
const iconFor = (kind: NodeKind) => kind === 'image' ? ImageIcon : kind === 'video' ? Video : kind === 'audio' ? Music2 : Type;
const playable = (src: string) => src.startsWith('data:') || src.startsWith('blob:') ? src : `/api/video/play?url=${encodeURIComponent(src)}`;

export default function CanvasStudio({ initial, projects, status, onSync, onImportGuest, onPersist, onChange, onSwitch, onCreate }: Props) {
  const [doc, setDoc] = useState(() => parseDocument(initial));
  const docRef = useRef(doc);
  const [selected, setSelected] = useState<string[]>([]);
  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(null);
  const [sectionDraft, setSectionDraft] = useState<{ a: Point; b: Point } | null>(null);
  const [history, setHistory] = useState<History>({ past: [], future: [] });
  const historyRef = useRef(history);
  const [mode, setMode] = useState<'select' | 'box' | 'section' | 'hand'>('select');
  const [space, setSpace] = useState(false);
  const [alt, setAlt] = useState(false);
  const [panel, setPanel] = useState(false);
  const phone = usePhoneLayout();
  const [phoneMore,setPhoneMore] = useState(false);
  useEffect(()=>{if(panel || !phone) setPhoneMore(false);},[panel,phone]);
  const composerElement = useRef<HTMLDivElement>(null);
  const [composerHeight, setComposerHeight] = useState(300);
  useEffect(() => {
    if (!panel || !composerElement.current) return;
    const observer = new ResizeObserver(entries => { const height = entries[0]?.contentRect.height; if (height) setComposerHeight(height); });
    observer.observe(composerElement.current); return () => observer.disconnect();
  }, [panel]);
  const [library, setLibrary] = useState(false);
  const [projectMenu, setProjectMenu] = useState(false);
  const [help, setHelp] = useState(false);

  const [notice, setNotice] = useState('');
  const [connecting, setConnecting] = useState<string | null>(null);
  const linkDrag = useRef<{ id: string; side: 'in' | 'out'; pointer: number; start: Point; moved: boolean } | null>(null);
  const suppressPortClick = useRef(false);
  const [linkPreview, setLinkPreview] = useState<{ from: Point; to: Point; target?: string; valid: boolean } | null>(null);
  const [marquee, setMarquee] = useState<{ a: Point; b: Point } | null>(null);
  const [context, setContext] = useState<(Point & { nodeId?: string; link?: { id: string; side: 'in' | 'out'; at: Point } }) | null>(null);
  const [preview, setPreview] = useState<CanvasNode | null>(null);
  const [compare, setCompare] = useState<CanvasNode[] | null>(null);

  const [nodeHistory, setNodeHistory] = useState<string | null>(null);
  const [assetBrowser, setAssetBrowser] = useState(false);
  const [assetIntent, setAssetIntent] = useState<{id:string;mode:'fill'|'reference'} | null>(null);
  const openAssets = (id:string, mode:'fill'|'reference') => {setAssetIntent({id,mode});setAssetBrowser(true);};
  const [imageTools, setImageTools] = useState<CanvasNode | null>(null);
  const [batch, setBatch] = useState(false);
  const [batchText, setBatchText] = useState('');
  const [batchKind, setBatchKind] = useState<'image' | 'video'>('image');
  const [showConnections, setShowConnections] = useState(true);
  const [snap, setSnap] = useState(false);
  const [dark, setDark] = useState(() => localStorage.getItem('canvas-theme') !== 'light');
  const [importing, setImporting] = useState(false);
  const surface = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const importAt = useRef<Point | undefined>(undefined);
  const referenceInput = useRef<HTMLInputElement>(null);
  const referenceUploadTarget = useRef<string | undefined>(undefined);
  const backupInput = useRef<HTMLInputElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const [activeGesture, setActiveGesture] = useState<Gesture['kind'] | null>(null);
  const suppressContextMenu = useRef(false);
  const titleCandidate = useRef<{ input: HTMLInputElement; pointer: number; start: Point; moved: boolean; wasSelected: boolean } | null>(null);
  const minimapDrag = useRef<number | null>(null);
  const touches = useRef(new Map<number, Point>());
  const pinch = useRef<{ distance: number; anchor: Point; zoom: number } | null>(null);
  const textStart = useRef<Snapshot | null>(null);
  const mounted = useRef(true);
  const controllers = useRef(new Map<string, AbortController>());
  const guard = useAuthGuard();
  const [size, setSize] = useState({ width: 1000, height: 700 });
  const selection = useMemo(() => {
    const ids = new Set(selected);
    return doc.nodes.filter(n => ids.has(n.id));
  }, [doc.nodes, selected]);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const active = selection.length === 1 ? selection[0] : undefined;
  const running = useMemo(() => doc.nodes.some(n => n.job?.status === 'running'), [doc.nodes]);
  const smartEdits = useRef(new WeakMap<Snapshot, { id: string; before?: GenerationDraft; prompt: string }>());
  const selectedHasEdges = useMemo(() => active && doc.edges.some(e => e.from === active.id || e.to === active.id), [active, doc.edges]);
  const connectableVideos = useMemo(() => selection.length > 1 ? doc.nodes.filter(n => n.kind === 'video') : [], [doc.nodes, selection.length]);

  const previousInitial = useRef(initial);
  useEffect(() => {
    if (initial.nodes === previousInitial.current.nodes) { previousInitial.current = initial; return; }
    const replacements = new Map<string,string>();
    const previousNodes = new Map<string, CanvasNode>(previousInitial.current.nodes.map(n => [n.id, n]));
    for (const node of initial.nodes) {
      const old = previousNodes.get(node.id);
      if (old?.src?.startsWith('data:') && node.src?.startsWith('/api/media/')) replacements.set(old.src,node.src);
      for (const version of node.versions || []) {
        const oldVersion=old?.versions?.find(v=>v.id===version.id);
        if(oldVersion?.src.startsWith('data:')&&version.src.startsWith('/api/media/'))replacements.set(oldVersion.src,version.src);
      }
    }
    previousInitial.current=initial;
    if (!replacements.size) return;
    // Upload acknowledgement changes storage addresses, not an undoable user edit.
    // Patch every retained snapshot so undo/redo cannot bring the inline bytes back.
    const migratedNodes = new Map<CanvasNode, CanvasNode>();
    const migrateNode = (node: CanvasNode): CanvasNode => {
      const cached = migratedNodes.get(node);
      if (cached) return cached;
      const src = replacements.get(node.src) || node.src;
      let versions = node.versions;
      if (versions?.some(v => replacements.has(v.src))) versions = versions.map(v => replacements.has(v.src) ? {...v, src: replacements.get(v.src)!} : v);
      const result = src === node.src && versions === node.versions ? node : {...node, src, versions};
      migratedNodes.set(node, result);
      return result;
    };
    const migratedArrays = new Map<CanvasNode[], CanvasNode[]>();
    const migrateSnapshot = <T extends Snapshot,>(snapshot: T): T => {
      let nodes = migratedArrays.get(snapshot.nodes);
      if (!nodes) {
        const next = snapshot.nodes.map(migrateNode);
        nodes = next.every((node, i) => node === snapshot.nodes[i]) ? snapshot.nodes : next;
        migratedArrays.set(snapshot.nodes, nodes);
      }
      if (nodes === snapshot.nodes) return snapshot;
      const migrated = { ...snapshot, nodes };
      const edit = smartEdits.current.get(snapshot);
      if (edit) smartEdits.current.set(migrated, edit);
      return migrated;
    };
    const past = historyRef.current.past.map(migrateSnapshot), future = historyRef.current.future.map(migrateSnapshot);
    if (past.some((s, i) => s !== historyRef.current.past[i]) || future.some((s, i) => s !== historyRef.current.future[i])) {
      historyRef.current = {past, future}; setHistory(historyRef.current);
    }
    if (gesture.current) {
      gesture.current.doc = migrateSnapshot(gesture.current.doc);
      gesture.current.originals = new Map([...gesture.current.originals].map(([id, node]) => [id, migrateNode(node)]));
    }
    if (textStart.current) textStart.current = migrateSnapshot(textStart.current);
    const current = migrateSnapshot(docRef.current);
    docRef.current=current;setDoc(current);
  },[initial]);

  const interactionFrame = useRef<number | null>(null);
  const changeHandler = useRef(onChange);
  changeHandler.current = onChange;
  const flushInteraction = (paint = true) => {
    if (interactionFrame.current === null) return;
    cancelAnimationFrame(interactionFrame.current); interactionFrame.current = null;
    if (paint) setDoc(docRef.current);
    changeHandler.current(docRef.current);
  };
  const update = (next: CanvasDocument) => {
    if (interactionFrame.current !== null) { cancelAnimationFrame(interactionFrame.current); interactionFrame.current = null; }
    const result = { ...next, updatedAt: Date.now() };
    docRef.current = result; setDoc(result); changeHandler.current(result);
  };
  const updateInteraction = (next: CanvasDocument) => {
    // Keep deltas cumulative immediately, but publish at most once per display frame.
    docRef.current = { ...next, updatedAt: Date.now() };
    if (interactionFrame.current === null) interactionFrame.current = requestAnimationFrame(() => flushInteraction());
  };
  useEffect(() => {
    const flush = () => flushInteraction();
    window.addEventListener('pagehide', flush, true);
    window.addEventListener('beforeunload', flush, true);
    document.addEventListener('visibilitychange', flush, true);
    return () => { flushInteraction(false); window.removeEventListener('pagehide', flush, true); window.removeEventListener('beforeunload', flush, true); document.removeEventListener('visibilitychange', flush, true); };
  }, []);
  const record = (snapshot: Snapshot = docRef.current) => {
    const entry: Snapshot = {
      nodes: snapshot.nodes,
      edges: snapshot.edges,
      ...(snapshot.sections?.length ? { sections: snapshot.sections } : {}),
    };
    const next = checkpoint(historyRef.current, entry);
    historyRef.current = next; setHistory(next);
    return entry;
  };
  const commit = (transform: (current: CanvasDocument) => CanvasDocument) => { record(); update(transform(docRef.current)); };
  const selectImageVersion = (nodeId: string, version: CanvasVersion) => {
    const node = docRef.current.nodes.find(item => item.id === nodeId);
    if (!node || node.job?.status === 'running' || node.src === version.src) return;
    commit(current => ({ ...current, nodes: current.nodes.map(item => item.id === nodeId ? {
      ...item, src: version.src, text: version.prompt, model: version.model || item.model, ratio: version.ratio || item.ratio,
      settings: { resolution: version.resolution || item.settings?.resolution || '1K', seconds: item.settings?.seconds || 5, mjOptions: version.mjOptions || item.settings?.mjOptions },
      job: { ...item.job, status: 'done', contentId: version.contentId ?? item.job?.contentId, message: '已设为当前版本' },
    } : item), drafts: { ...current.drafts, [nodeId]: {
      ...current.drafts?.[nodeId], kind: 'image', prompt: version.prompt, model: version.model || node.model || '',
      ratio: version.ratio || node.ratio || '1:1', resolution: version.resolution || node.settings?.resolution || '1K',
      seconds: node.settings?.seconds || 5, count: 4, mjOptions: version.mjOptions || node.settings?.mjOptions,
    } } }));
  };
  const editNode = (id: string, patch: Partial<CanvasNode>) => update({ ...docRef.current, nodes: docRef.current.nodes.map(n => n.id === id ? { ...n, ...patch } : n) });
  const editSection = (id: string, patch: Partial<CanvasSection>) => update({
    ...docRef.current,
    sections: (docRef.current.sections || []).map(s => s.id === id ? { ...s, ...patch } : s),
  });
  const undo = (direction: 'undo' | 'redo') => {
    if (running) { setNotice('生成过程中可以继续编辑；任务完成后可撤销或重做。'); return; }
    const result = stepHistory(historyRef.current, docRef.current, direction);
    const latestNodes = new Map<string, CanvasNode>(docRef.current.nodes.map(node => [node.id, node]));
    const nodes = result.snapshot.nodes.map(node => {
      const latest = latestNodes.get(node.id);
      const savedJob = node.job, latestJob = latest?.job;
      const sameJob = savedJob?.requestId || latestJob?.requestId
        ? Boolean(savedJob?.requestId && savedJob.requestId === latestJob?.requestId)
        : Boolean(savedJob?.contentId && savedJob.contentId === latestJob?.contentId);
      // Undo layout changes, not a receipt that arrived after that layout snapshot.
      // Completed version selections still use their own undo history normally.
      if (sameJob && (savedJob?.status === 'running' || savedJob?.status === 'interrupted') && (latestJob?.status === 'done' || latestJob?.status === 'error')) {
        return {...node, src: latest.src, versions: latest.versions, job: latestJob};
      }
      return node;
    });
    historyRef.current = result.history; setHistory(result.history);
    const restored = { ...docRef.current, ...result.snapshot, sections: result.snapshot.sections, nodes };
    const smart = smartEdits.current.get(result.snapshot);
    if (smart && restored.drafts?.[smart.id]?.prompt === smart.prompt) {
      restored.drafts = { ...restored.drafts };
      if (smart.before) restored.drafts[smart.id] = smart.before;
      else delete restored.drafts[smart.id];
    }
    update(restored); setSelected([]); setSelectedSectionId(null);
  };
  const localPoint = (clientX: number, clientY: number): Point => {
    const rect = surface.current!.getBoundingClientRect(); return { x: clientX - rect.left, y: clientY - rect.top };
  };
  const center = (): Point => {
    const p = screenToWorld({ x: size.width / 2, y: size.height / 2 }, docRef.current.view);
    return { x: p.x - 150, y: p.y - 110 };
  };
  const safeFit = (nodes = docRef.current.nodes, w = size.width, h = size.height, withLibrary = library, extraSections: CanvasSection[] = []) => {
    if (!nodes.length && !extraSections.length) return fitView(nodes, w, h);
    const leftPad = w < 640 ? 64 : (withLibrary ? 412 : 96);
    const rightPad = w < 640 ? 20 : 48;
    const topPad = h < 520 ? 68 : 88;
    const bottomPad = h < 520 ? 76 : 96;
    const b = bounds(nodes, extraSections);
    const availW = Math.max(120, w - leftPad - rightPad);
    const availH = Math.max(120, h - topPad - bottomPad);
    const zoom = clamp(Math.min(availW / b.width, availH / b.height), 0.15, 1.15);
    return {
      zoom,
      x: leftPad + (availW - b.width * zoom) / 2 - b.x * zoom,
      y: topPad + (availH - b.height * zoom) / 2 - b.y * zoom,
    };
  };
  const fit = (nodes = docRef.current.nodes, secs = nodes === docRef.current.nodes ? (docRef.current.sections || []) : []) => update({ ...docRef.current, view: safeFit(nodes, size.width, size.height, library, secs) });
  const focusNode = (node: CanvasNode) => { setPanel(false); setSelected([node.id]); fit([node]); };
  const addAssets = (assets: CanvasNode[]) => {
    const at = center();
    const nodes = assets.map((n, i) => ({ ...n, id: uid(), x: at.x + i % 3 * 350, y: at.y + Math.floor(i / 3) * 320 }));
    commit(d => ({ ...d, nodes: [...d.nodes, ...nodes], view: fitView(nodes, size.width, size.height) }));
    setSelected(nodes.map(n => n.id)); setAssetBrowser(false);
  };
  const createBatch = () => {
    const prompts = batchText.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (!prompts.length || prompts.length > 20) { setNotice('每行一个提示词，每次可创建 1–20 个节点。'); return; }
    const at = center();
    const nodes = prompts.map((text, i) => ({ ...newNode(batchKind, { x: at.x + i % 4 * 370, y: at.y + Math.floor(i / 4) * 340 }, text), generator: true, title: `${batchKind === 'image' ? '图片' : '视频'} ${String(i + 1).padStart(2, '0')}` }));
    commit(d => ({ ...d, nodes: [...d.nodes, ...nodes], view: fitView(nodes, size.width, size.height) })); setBatch(false); setBatchText(''); setSelected([nodes[0].id]); setPanel(true);
    setNotice(`已创建 ${nodes.length} 个独立生成节点，尚未调用模型。`);
  };
  const continueCreation = (kind: 'image' | 'video') => {
    if (!active?.src) return;
    const node: CanvasNode = { ...newNode(kind, { x: active.x + active.width + 100, y: active.y + 40 }),
      title: kind === 'image' ? '继续修改 · 新版本' : '图片生成视频', ratio: active.ratio,
      text: kind === 'image' ? '保留主体与构图，' : '保留主体细节，镜头缓慢推进，自然流畅的运动',
      origin: { projectId: doc.id, nodeId: active.id, title: active.title } };
    commit(d => ({ ...d, nodes: [...d.nodes, node], edges: [...d.edges, { id: uid(), from: active.id, to: node.id }] }));
    setSelected([node.id]); setPanel(true); fit([active, node]);
  };
  const editVideo = () => {
    if (active?.kind !== 'video' || !active.src) return;
    const node: CanvasNode = { ...newNode('video', { x: active.x + active.width + 100, y: active.y }), generator: true, title: '视频编辑 · 新版本', ratio: '16:9', origin: { projectId: doc.id, nodeId: active.id, title: active.title } };
    commit(d => ({ ...d, nodes: [...d.nodes, node], edges: [...d.edges, { id: uid(), from: active.id, to: node.id }], drafts: { ...d.drafts, [node.id]: { kind: 'video', videoMode: 'edit', prompt: '', model: VIDEO_EDIT_MODEL, ratio: '16:9', resolution: '720p', seconds: 10 } } }));
    setSelected([node.id]); setPanel(true); fit([active, node]);
  };
  const reuse = (project: CanvasDocument, asset: CanvasNode) => {
    const node = { ...asset, ...center(), id: uid(), group: undefined, job: undefined,
      title: `${asset.title} · 引用`, origin: { projectId: project.id, nodeId: asset.id, title: project.title } };
    commit(d => ({ ...d, nodes: [...d.nodes, node] })); setSelected([node.id]); setLibrary(false);
    setNotice('素材已加入当前画布，原项目保持完整。');
  };
  const add = (kind: NodeKind, at = center(), text = '') => {
    const node = { ...newNode(kind, at, text), generator: kind !== 'text' };
    commit(d => ({ ...d, nodes: [...d.nodes, node] })); setSelected([node.id]); setContext(null);
    if (kind !== 'text') setPanel(true);
    return node;
  };
  const removeSection = (secId: string, withNodes = false) => {
    const sec = (docRef.current.sections || []).find(s => s.id === secId);
    if (!sec) return;
    if (!withNodes) {
      commit(d => {
        const nextSecs = (d.sections || []).filter(s => s.id !== secId);
        return { ...d, sections: nextSecs.length ? nextSecs : undefined };
      });
      setSelectedSectionId(null);
      setNotice('已移除分区框，内部素材完整保留（可按 Ctrl / ⌘ Z 撤销）。');
      return;
    }
    const inside = nodesInSection(sec, docRef.current.nodes).filter(n => n.job?.status !== 'running').map(n => n.id);
    commit(d => {
      const nextSecs = (d.sections || []).filter(s => s.id !== secId);
      return {
        ...d,
        sections: nextSecs.length ? nextSecs : undefined,
        nodes: d.nodes.filter(n => !inside.includes(n.id)),
        edges: d.edges.filter(e => !inside.includes(e.from) && !inside.includes(e.to)),
      };
    });
    setSelectedSectionId(null); setSelected([]);
    setNotice('已删除分区及内部素材，可按 Ctrl / ⌘ Z 撤销。');
  };
  const wrapSelectionInSection = () => {
    if (!selection.length) return;
    const b = bounds(selection);
    const nextIdx = (docRef.current.sections?.length || 0) + 1;
    const sec = newSection({ x: b.x - 36, y: b.y - 48 }, { width: b.width + 72, height: b.height + 84 }, nextIdx);
    commit(d => ({ ...d, sections: [...(d.sections || []), sec] }));
    setSelected([]); setPanel(false); setSelectedSectionId(sec.id); setContext(null);
  };
  const duplicateSectionById = (secId: string) => {
    const sec = (docRef.current.sections || []).find(s => s.id === secId);
    if (!sec) return;
    const insideIds = nodesInSection(sec, docRef.current.nodes).map(n => n.id);
    const dx = sec.width + 64;
    const cloned = duplicateSelection(docRef.current, insideIds);
    const cloneSet = new Set(cloned.ids);
    const shiftedNodes = cloned.snapshot.nodes.map(n => cloneSet.has(n.id) ? { ...n, x: n.x - 40 + dx, y: n.y - 40 } : n);
    const copySec: CanvasSection = { ...sec, id: uid(), title: `${sec.title} 副本`, x: sec.x + dx, y: sec.y };
    commit(d => ({ ...d, nodes: shiftedNodes, edges: cloned.snapshot.edges, sections: [...(d.sections || []), copySec] }));
    setSelected([]); setSelectedSectionId(copySec.id);
  };
  const fitSectionToContent = (secId: string) => {
    const sec = (docRef.current.sections || []).find(s => s.id === secId);
    if (!sec) return;
    const inside = nodesInSection(sec, docRef.current.nodes);
    if (!inside.length) return;
    const b = bounds(inside);
    commit(d => ({
      ...d,
      sections: (d.sections || []).map(s => s.id === secId ? {
        ...s,
        x: Math.round(b.x - 36),
        y: Math.round(b.y - 48),
        width: clamp(Math.round(b.width + 72), 240, 12000),
        height: clamp(Math.round(b.height + 84), 180, 12000),
      } : s),
    }));
  };
  const remove = () => {
    if (!selected.length && selectedSectionId) {
      removeSection(selectedSectionId, false);
      return;
    }
    const allowed = selected.filter(id => docRef.current.nodes.find(n => n.id === id)?.job?.status !== 'running');
    if (!allowed.length) return;
    commit(d => ({ ...d, nodes: d.nodes.filter(n => !allowed.includes(n.id)), edges: d.edges.filter(e => !allowed.includes(e.from) && !allowed.includes(e.to)) }));
    setSelected([]); setNotice('已删除素材，可按 Ctrl / ⌘ Z 撤销。');
  };
  const duplicate = () => {
    const result = duplicateSelection(docRef.current, selected); commit(d => ({ ...d, ...result.snapshot })); setSelected(result.ids);
  };
  const group = () => { const id = uid(); commit(d => ({ ...d, nodes: d.nodes.map(n => selected.includes(n.id) ? { ...n, group: id } : n) })); };
  const linkError = (from: string, to: string) => {
    const a = docRef.current.nodes.find(n => n.id === from), b = docRef.current.nodes.find(n => n.id === to);
    return a && b ? connectionError(a, b) : '节点不存在';
  };
  const connect = (id: string) => {
    if (!connecting) { setConnecting(id); setNotice('再点击另一张卡片的连接点，将它们关联。'); return; }
    if (!canConnect(docRef.current.edges, connecting, id)) { setNotice('不能重复连接、连接自身或形成循环。'); setConnecting(null); return; }
    const error = linkError(connecting, id); if (error) { setNotice(error); setConnecting(null); return; }
    commit(d => ({ ...d, edges: [...d.edges, { id: uid(), from: connecting, to: id }] })); setConnecting(null); setNotice('已连接为参考，请在目标节点中查看素材。');
  };
  const connectSelectionToVideo = (targetId: string) => {
    const current = docRef.current;
    const target = current.nodes.find(n => n.id === targetId && n.kind === 'video');
    if (!target || target.job?.status === 'running') { setNotice('请选择未在生成中的视频节点。'); return; }
    const edges = [...current.edges];
    let added = 0, existing = 0, skipped = 0;
    for (const source of current.nodes.filter(n => selected.includes(n.id) && n.id !== targetId)) {
      if (edges.some(e => e.from === source.id && e.to === targetId)) { existing++; continue; }
      if (source.job?.status === 'running' || (source.kind === 'text' ? !source.text.trim() : !source.src)
        || connectionError(source, target) || !canConnect(edges, source.id, targetId)) { skipped++; continue; }
      edges.push({ id: uid(), from: source.id, to: targetId }); added++;
    }
    if (added) commit(d => ({ ...d, edges }));
    setConnecting(null);
    setNotice(`已连接 ${added} 项素材到「${target.title}」${existing ? `，${existing} 项已连接` : ''}${skipped ? `，跳过 ${skipped} 项未就绪或会形成循环的素材` : ''}。生成前可在视频节点中确认参考和模型限制。`);
  };
  const portPoint = (node: CanvasNode, side: 'in' | 'out'): Point => ({ x: node.x + (side === 'out' ? node.width : 0), y: node.y + node.height / 2 });
  const linkTarget = (point: Point, drag: NonNullable<typeof linkDrag.current>) => {
    const opposite = drag.side === 'out' ? 'in' : 'out';
    return docRef.current.nodes.filter(n => n.id !== drag.id).map(node => ({ node, distance: Math.hypot(portPoint(node, opposite).x - point.x, portPoint(node, opposite).y - point.y) }))
      .filter(hit => hit.distance * docRef.current.view.zoom <= 24).sort((a, b) => a.distance - b.distance)[0]?.node;
  };
  const beginLink = (event: ReactPointerEvent, node: CanvasNode, side: 'in' | 'out') => {
    event.stopPropagation();
    if (event.button !== 0 || linkDrag.current || gesture.current) return;
    suppressPortClick.current = false;
    linkDrag.current = { id: node.id, side, pointer: event.pointerId, start: localPoint(event.clientX, event.clientY), moved: false };
    // Capture on the port: a short press still produces its ordinary accessible click.
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const cancelLink = () => { linkDrag.current = null; setLinkPreview(null); };
  const useTemplate = (type: 'story' | 'product' | 'mood') => {
    const at = center(); const existing = docRef.current.nodes;
    if (existing.length) at.x = bounds(existing).x + bounds(existing).width + 100;
    const template = templateNodes(type, at);
    commit(d => ({ ...d, nodes: [...d.nodes, ...template.nodes], edges: [...d.edges, ...template.edges], view: fitView(template.nodes, size.width, size.height) }));
    setSelected([]); setNotice('已添加可编辑的创作起点，不会自动产生生成费用。');
  };

  useEffect(() => {
    mounted.current = true;
    const element = surface.current!;
    let firstMeasure = true;
    const resize = new ResizeObserver(entries => {
      const { width, height } = entries[0].contentRect;
      setSize({ width, height });
      if (firstMeasure && width > 0 && height > 0) {
        firstMeasure = false;
        const current = docRef.current;
        if (current.nodes.length) {
          const b = bounds(current.nodes);
          const minX = b.x * current.view.zoom + current.view.x;
          const minY = b.y * current.view.zoom + current.view.y;
          const maxX = (b.x + b.width) * current.view.zoom + current.view.x;
          const maxY = (b.y + b.height) * current.view.zoom + current.view.y;
          const clippedByChrome = minX < 84 || minY < 76 || maxX > width - 24 || maxY > height - 84;
          if (clippedByChrome) update({ ...current, view: safeFit(current.nodes, width, height, false) });
        }
      }
    }); resize.observe(element);
    let wheelLock: { mode: 'pan' | 'zoom'; until: number } | null = null;
    const wheel = (event: WheelEvent) => {
      const target = event.target as HTMLElement | null;
      const modZoom = event.ctrlKey || event.metaKey;
      if (target?.closest('[data-canvas-ui]')) {
        if (modZoom) event.preventDefault();
        return;
      }
      const textarea = target?.closest('textarea') as HTMLTextAreaElement | null;
      if (textarea && !modZoom) return;
      if (target?.closest('video,audio') && !modZoom) return;
      event.preventDefault();
      const now = performance.now();
      const d = docRef.current, point = localPoint(event.clientX, event.clientY);
      let wheelMode: 'pan' | 'zoom';
      if (modZoom) {
        wheelMode = 'zoom';
        wheelLock = null;
      } else if (event.shiftKey) {
        wheelMode = 'pan';
        wheelLock = { mode: 'pan', until: now + 180 };
      } else if (wheelLock && now < wheelLock.until) {
        wheelMode = wheelLock.mode;
        wheelLock.until = now + 180;
      } else {
        const isTrackpadPan = event.deltaMode === 0 && (
          event.deltaX !== 0 ||
          !Number.isInteger(event.deltaY) ||
          Math.abs(event.deltaY) < 15
        );
        wheelMode = isTrackpadPan ? 'pan' : 'zoom';
        wheelLock = { mode: wheelMode, until: now + 180 };
      }
      if (wheelMode === 'zoom') {
        const sensitivity = event.deltaMode ? 0.04 : 0.002;
        const factor = Math.exp(clamp(-event.deltaY * sensitivity, -0.35, 0.35));
        updateInteraction({ ...d, view: zoomAround(d.view, point, factor) });
      } else {
        const dx = event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX;
        const dy = event.shiftKey && !event.deltaX ? 0 : event.deltaY;
        updateInteraction({ ...d, view: { ...d.view, x: d.view.x - dx, y: d.view.y - dy } });
      }
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => { mounted.current = false; resize.disconnect(); element.removeEventListener('wheel', wheel); controllers.current.forEach(c => c.abort()); };
  }, []);

  const importFiles = async (files: File[], at = center(), targetId?: string, fill = false, folder?: string) => {
    if (importing) return;
    const target = docRef.current.nodes.find(node => node.id === targetId);
    const selectedModel = target && (docRef.current.drafts[target.id]?.model || target.model);
    const registeredModel = getCachedVideoModels().find(m => m.id === selectedModel);
    const importLimit = registeredModel?.strictReferences ? registeredModel.routingLimits?.maxReferences ?? 50 : isZhiyingVideoModel(selectedModel) ? 50 : 20;
    if (files.length > importLimit) { setNotice(`每次最多导入 ${importLimit} 个素材，请分批选择。`); return; }
    const selectionAtStart = selectedRef.current.join(',');
    setImporting(true);
    const imported: CanvasNode[] = [], failures: string[] = [];
    for (const [i, file] of files.entries()) {
      try {
        const previousReferences = targetId ? docRef.current.edges.filter(e => e.to === targetId).length : 0;
        const position = targetId ? { x: at.x, y: at.y + (previousReferences + i) * 310 } : { x: at.x + (i % 3) * 340, y: at.y + Math.floor(i / 3) * 310 };
        if (isSupportedImageFile(file) || file.type === 'image/gif') {
          const image = await normalizeImageFile(file, { maxInputBytes: 20 * 1024 * 1024, maxDimension: 2560 });
          imported.push({ ...newNode('image', position), title: file.name, generator: false, src: image.dataUrl });
        } else if (['video/mp4', 'video/webm', 'audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/webm'].includes(file.type) && file.size <= 40 * 1024 * 1024) {
          const src = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsDataURL(file); });
          imported.push({ ...newNode(file.type.startsWith('audio/') ? 'audio' : 'video', position), title: file.name, src });
        } else throw new Error('图片限 20 MB，MP4 / WebM 视频限 40 MB');
      } catch { failures.push(file.name); }
    }
    if (!mounted.current) return;
    if (folder) imported.forEach(n=>{n.assetFolder=folder;});
    const keepFocus = selectedRef.current.join(',') === selectionAtStart;
    if (imported.length && fill && targetId) applyAssets(imported.slice(0,1), {id:targetId,mode:'fill'}, keepFocus);
    else if (imported.length && targetId) applyAssets(imported,{id:targetId,mode:'reference'}, keepFocus);
    else if (imported.length) {
      const targetExists = targetId && docRef.current.nodes.some(n => n.id === targetId);
      commit(d => ({ ...d, nodes: [...d.nodes, ...imported], edges: targetExists ? [...d.edges, ...imported.map(n => ({ id: uid(), from: n.id, to: targetId! }))] : d.edges }));
      setSelected(targetExists ? [targetId!] : imported.map(n => n.id));
      if (targetExists) setPanel(true);
    }
    if (!targetId || !imported.length) setNotice(`已导入 ${imported.length} 个素材`);
    const issues = [
      failures.length ? `${failures.length} 个文件未能导入（${failures.join('、')}）。支持常见图片（20 MB 内）、MP4 / WebM 视频与 MP3 / WAV / OGG 音频（40 MB 内）。` : '',
      files.length > 20 ? `每次最多导入 20 个文件，另有 ${files.length - 20} 个尚未处理。` : '',
    ].filter(Boolean);
    if (issues.length) setNotice(message => `${message}；${issues.join(' ')}`);
    setImporting(false);
  };
  const applyAssets = (assets: CanvasNode[], intent = assetIntent, focus = true) => {
    if (!intent) { addAssets(assets); return; }
    const target = docRef.current.nodes.find(n=>n.id === intent.id);
    if (!target || target.job?.status === 'running') {setNotice('目标节点不可用或正在生成');return;}
    const eligible=assets.filter(n=>n.src || n.kind === 'text' && n.text.trim());
    if (!eligible.length) {setNotice('没有可用的同类型素材');return;}
    const attached: CanvasNode[] = [];
    if (intent.mode === 'fill') {
      const source=eligible[0];if(source.kind !== target.kind){setNotice('请选择与当前节点相同类型的素材');return;}
      const versions=[...(target.versions || [])];if(target.src && !versions.some(v=>v.src === target.src))versions.push({id:uid(),src:target.src,prompt:target.text,createdAt:Date.now(),model:target.model});
      commit(d=>({...d,nodes:d.nodes.map(n=>n.id === target.id ? {...n,src:source.src,text:source.kind === 'text' ? source.text : n.text,origin:source.origin,versions,job:undefined} : n)}));
    } else {
      let next={...docRef.current,nodes:[...docRef.current.nodes],edges:[...docRef.current.edges]};
      for (const [i,source] of eligible.entries()) {
        const error=connectionError(source,target);if(error){setNotice(error);return;}
        const existing=source.origin?.projectId === next.id ? next.nodes.find(n=>n.id === source.origin?.nodeId) : undefined;
        const node=existing || {...source,id:uid(),generator:false,job:undefined,x:target.x-380,y:target.y+i*310};
        if (!canConnect(next.edges,node.id,target.id)) {setNotice('此素材已连接或会形成循环');return;}
        attached.push(node);
        if(!existing)next.nodes.push(node);
        next.edges.push({id:uid(),from:node.id,to:target.id});
      }
      commit(()=>next);
    }
    if (focus) {setSelected([target.id]);setPanel(true);}
    setAssetBrowser(false);setAssetIntent(null);setNotice(intent.mode === 'fill' ? '已填入节点，原素材保留' : '已引用素材并连接到当前节点');
    return attached;
  };
  const referenceTarget = (kind: GenerateOptions['kind']) => {
    if (active && active.kind === kind && (!active.src || active.generator)) return active;
    const node = { ...newNode(kind, center()), generator: true };
    const draft = docRef.current.drafts?.[active?.id || 'general'];
    commit(d => ({ ...d, nodes: [...d.nodes, node], drafts: draft ? { ...d.drafts, [node.id]: { ...draft, kind } } : d.drafts }));
    setSelected([node.id]); setPanel(true); return node;
  };
  const uploadReferences = (kind: GenerateOptions['kind'], files?: File[]) => {
    if (importing || files && !files.length) return;
    const target = referenceTarget(kind);
    if (files) void importFiles(files, { x: target.x - 380, y: target.y }, target.id);
    else { referenceUploadTarget.current = target.id; referenceInput.current?.click(); }
  };
  const actions = useRef<any>(null);
  actions.current = { undo, remove, duplicate, duplicateSectionById, fit, add, group, importFiles, selected, selectedSectionId, mode, projectMenu, preview: preview || compare || batch || nodeHistory || assetBrowser || imageTools || context, help };
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement)?.closest?.('.smart-ref-overlay')) return;
      if (event.altKey) setAlt(true);
      const a = actions.current, key = event.key.toLowerCase(), mod = event.ctrlKey || event.metaKey;
      if (key === 'escape') { suppressPortClick.current = true; cancelLink(); setConnecting(null); setContext(null); setHelp(false); setProjectMenu(false); setPreview(null); setCompare(null); setBatch(false); setNodeHistory(null); setAssetBrowser(false); setAssetIntent(null); setImageTools(null); setSectionDraft(null); if (a.mode === 'section') setMode('select'); setSelected([]); setSelectedSectionId(null); return; }
      if (isEditing(event.target)) return;
      if (a.help || a.projectMenu || a.preview) return;
      if (event.code === 'Space') { event.preventDefault(); setSpace(true); }
      else if (mod && key === 'z') { event.preventDefault(); a.undo(event.shiftKey ? 'redo' : 'undo'); }
      else if (mod && key === 'y') { event.preventDefault(); a.undo('redo'); }
      else if (mod && key === 'a') { event.preventDefault(); setSelectedSectionId(null); setSelected(docRef.current.nodes.map(n => n.id)); }
      else if (mod && key === 'd') { event.preventDefault(); if (a.selected.length) a.duplicate(); else if (a.selectedSectionId) a.duplicateSectionById(a.selectedSectionId); }
      else if (mod && key === 'g') { event.preventDefault(); if (a.selected.length > 1) a.group(); }
      else if (key === 'delete' || key === 'backspace') { event.preventDefault(); a.remove(); }
      else if (!mod && key === 'v') setMode('select');
      else if (!mod && key === 'b') setMode('box');
      else if (!mod && key === 's') { setMode('section'); setSelected([]); setPanel(false); }
      else if (!mod && key === 'h') setMode('hand');
      else if (!mod && key === 't') a.add('text');
      else if (!mod && key === 'f') a.fit();
      else if (!mod && key === '/') { event.preventDefault(); setPanel(true); document.getElementById('canvas-prompt')?.focus(); }
    };
    const up = (event: KeyboardEvent) => {
      if (event.code === 'Space') setSpace(false);
      if (!event.altKey) setAlt(false);
    };
    const blur = () => { flushInteraction(); suppressPortClick.current = true; suppressContextMenu.current = false; titleCandidate.current = null; minimapDrag.current = null; cancelLink(); setSpace(false); setAlt(false); gesture.current = null; setActiveGesture(null); pinch.current = null; touches.current.clear(); setMarquee(null); setSectionDraft(null); };
    const paste = (event: ClipboardEvent) => {
      if (isEditing(event.target) || actions.current.projectMenu || actions.current.help || actions.current.preview) return;
      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length) { event.preventDefault(); void actions.current.importFiles(files); }
      else { const text = event.clipboardData?.getData('text/plain'); if (text) { event.preventDefault(); actions.current.add('text', undefined, text); } }
    };
    window.addEventListener('keydown', down); window.addEventListener('keyup', up); window.addEventListener('blur', blur); window.addEventListener('paste', paste);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); window.removeEventListener('blur', blur); window.removeEventListener('paste', paste); };
  }, []);

  useEffect(() => {
    if (!projectMenu && !help && !preview && !compare && !batch && !nodeHistory && !assetBrowser && !imageTools) return;
    const previous = document.activeElement as HTMLElement | null;
    const dialog = document.querySelector<HTMLElement>('.studio-shell [role="dialog"]');
    const focusable = () => Array.from(dialog?.querySelectorAll<HTMLElement>('button:not(:disabled),input,select,textarea,a[href]') ?? []);
    focusable()[0]?.focus();
    const trap = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const elements = focusable(), first = elements[0], last = elements[elements.length - 1];
      if (!first) return;
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', trap);
    // Focusing a node title selects that node again, overriding the reference target.
    return () => { document.removeEventListener('keydown', trap); if (!previous?.closest('.studio-node')) previous?.focus(); };
  }, [projectMenu, help, preview, compare, batch, nodeHistory, assetBrowser, imageTools]);

  const beginSection = (event: ReactPointerEvent, section: CanvasSection, resize = false) => {
    if (linkDrag.current || gesture.current) return;
    if (space || mode === 'hand' || mode === 'section' || event.button === 1 || event.button === 2) {
      begin(event);
      return;
    }
    if (event.button !== 0) return;
    event.preventDefault(); event.stopPropagation(); setContext(null);
    setPanel(false); setSelected([]); setSelectedSectionId(section.id);
    const point = localPoint(event.clientX, event.clientY);
    const containedNodes = resize ? [] : nodesInSection(section, docRef.current.nodes);
    const originals = new Map(containedNodes.map(n => [n.id, n]));
    gesture.current = {
      kind: resize ? 'section-resize' : 'section-move',
      pointer: event.pointerId,
      start: point,
      last: point,
      doc: docRef.current,
      originals,
      origSection: section,
      additive: false,
      checkpointed: false,
      altClone: Boolean(!resize && event.altKey),
    };
    surface.current?.setPointerCapture(event.pointerId);
  };
  const begin = (event: ReactPointerEvent, ids?: string[], resize = false) => {
    if (linkDrag.current) return;
    if (event.pointerType === 'touch') {
      touches.current.set(event.pointerId, localPoint(event.clientX, event.clientY));
      if (touches.current.size === 2) {
        event.preventDefault(); event.stopPropagation();
        const [a, b] = [...touches.current.values()];
        pinch.current = { distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), anchor: screenToWorld({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, docRef.current.view), zoom: docRef.current.view.zoom };
        gesture.current = null; setMarquee(null); setSectionDraft(null); surface.current?.setPointerCapture(event.pointerId); return;
      }
    }
    if ((event.button !== 0 && event.button !== 1 && event.button !== 2) || gesture.current) return;
    const rightDragCandidate = event.button === 2;
    if (!rightDragCandidate) event.preventDefault();
    event.stopPropagation();
    if (!rightDragCandidate) setContext(null);
    suppressContextMenu.current = false;
    const point = localPoint(event.clientX, event.clientY);
    const forcePan = space || mode === 'hand' || event.button === 1 || rightDragCandidate;
    if (!forcePan && mode === 'section' && event.button === 0) {
      setPanel(false); setSelected([]); setSelectedSectionId(null);
      const wpt = screenToWorld(point, docRef.current.view);
      setSectionDraft({ a: wpt, b: wpt });
      gesture.current = {
        kind: 'section-draw',
        pointer: event.pointerId,
        start: point,
        last: point,
        doc: docRef.current,
        originals: new Map(),
        additive: false,
        checkpointed: false,
      };
      surface.current?.setPointerCapture(event.pointerId);
      return;
    }
    const blankPan = !ids && !resize && !forcePan && mode === 'select' && !event.shiftKey;
    const pan = forcePan || blankPan;
    // Selecting or moving a node never opens the composer; creation is explicit.
    if (ids && !rightDragCandidate) { setPanel(false); setSelectedSectionId(null); }
    let moving = ids ?? [];
    let shiftToggleOff: string | undefined;
    if (!forcePan && ids) {
      if (!resize && event.shiftKey && ids.length === 1) {
        titleCandidate.current = null;
        if (selected.includes(ids[0])) {
          moving = selected;
          shiftToggleOff = ids[0];
        } else {
          moving = [...selected, ids[0]];
          setSelected(moving);
        }
      } else {
        moving = ids.every(id => selected.includes(id)) ? selected : ids;
        setSelected(moving);
      }
    } else if (!pan && !event.shiftKey) {
      setSelected([]); setSelectedSectionId(null);
    }
    const movingIds = new Set(moving);
    const originals = new Map(docRef.current.nodes.filter(n => movingIds.has(n.id)).map(n => [n.id, n]));
    gesture.current = {
      kind: pan ? 'pan' : resize ? 'resize' : ids ? 'move' : 'box',
      pointer: event.pointerId,
      start: point,
      last: point,
      doc: docRef.current,
      originals,
      additive: event.shiftKey,
      checkpointed: false,
      altClone: Boolean(!pan && !resize && ids && event.altKey),
      blankDeselect: blankPan,
      shiftToggleOff,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: ReactPointerEvent) => {
    if (titleCandidate.current && titleCandidate.current.pointer === event.pointerId) {
      if (Math.hypot(event.clientX - titleCandidate.current.start.x, event.clientY - titleCandidate.current.start.y) >= 4) {
        titleCandidate.current.moved = true;
      }
    }
    const drag = linkDrag.current;
    if (drag) {
      if (drag.pointer !== event.pointerId) return;
      const local = localPoint(event.clientX, event.clientY);
      if (!drag.moved && Math.hypot(local.x - drag.start.x, local.y - drag.start.y) < 4) return;
      drag.moved = true; suppressPortClick.current = true; setConnecting(null);
      const point = screenToWorld(local, docRef.current.view), source = docRef.current.nodes.find(n => n.id === drag.id);
      if (!source) { cancelLink(); return; }
      const target = linkTarget(point, drag), fixed = portPoint(source, drag.side);
      const moving = target ? portPoint(target, drag.side === 'out' ? 'in' : 'out') : point;
      const from = drag.side === 'out' ? drag.id : target?.id, to = drag.side === 'out' ? target?.id : drag.id;
      const batchVideo = drag.side === 'out' && target?.kind === 'video' && selected.length > 1 && selected.includes(drag.id);
      const valid = batchVideo ? target.job?.status !== 'running' && docRef.current.nodes.some(n => selected.includes(n.id)
        && n.job?.status !== 'running' && (n.kind === 'text' ? n.text.trim() : n.src)
        && canConnect(docRef.current.edges, n.id, target.id) && !connectionError(n, target))
        : Boolean(from && to && canConnect(docRef.current.edges, from, to) && !linkError(from, to));
      setLinkPreview({ from: drag.side === 'out' ? fixed : moving, to: drag.side === 'out' ? moving : fixed,
        target: target?.id, valid });
      return;
    }
    if (touches.current.has(event.pointerId)) touches.current.set(event.pointerId, localPoint(event.clientX, event.clientY));
    if (pinch.current && touches.current.size === 2) {
      const [a, b] = [...touches.current.values()], p = pinch.current;
      const zoom = clamp(p.zoom * Math.hypot(a.x - b.x, a.y - b.y) / p.distance, .15, 2.5);
      updateInteraction({ ...docRef.current, view: { zoom, x: (a.x + b.x) / 2 - p.anchor.x * zoom, y: (a.y + b.y) / 2 - p.anchor.y * zoom } }); return;
    }
    const g = gesture.current; if (!g || g.pointer !== event.pointerId) return;
    const point = localPoint(event.clientX, event.clientY), dx = point.x - g.start.x, dy = point.y - g.start.y;
    if (Math.abs(dx) + Math.abs(dy) < 3 && !g.checkpointed) return;
    if (!g.checkpointed) {
      if (g.kind === 'move' && g.altClone) {
        record(g.doc);
        const origIds = [...g.originals.keys()];
        const cloned = duplicateSelection(g.doc, origIds);
        const cloneSet = new Set(cloned.ids);
        const zeroOffsetNodes = cloned.snapshot.nodes.map(n =>
          cloneSet.has(n.id) ? { ...n, x: n.x - 40, y: n.y - 40 } : n,
        );
        const baseDoc = { ...docRef.current, nodes: zeroOffsetNodes, edges: cloned.snapshot.edges };
        g.doc = baseDoc;
        g.originals = new Map(zeroOffsetNodes.filter(n => cloneSet.has(n.id)).map(n => [n.id, n]));
        docRef.current = baseDoc;
        setSelected(cloned.ids);
      } else if (g.kind === 'section-move' && g.altClone && g.origSection) {
        record(g.doc);
        const origIds = [...g.originals.keys()];
        const cloned = duplicateSelection(g.doc, origIds);
        const cloneSet = new Set(cloned.ids);
        const zeroOffsetNodes = cloned.snapshot.nodes.map(n =>
          cloneSet.has(n.id) ? { ...n, x: n.x - 40, y: n.y - 40 } : n,
        );
        const copySec: CanvasSection = { ...g.origSection, id: uid(), title: `${g.origSection.title} 副本` };
        const baseDoc = { ...docRef.current, nodes: zeroOffsetNodes, edges: cloned.snapshot.edges, sections: [...(docRef.current.sections || []), copySec] };
        g.doc = baseDoc;
        g.originals = new Map(zeroOffsetNodes.filter(n => cloneSet.has(n.id)).map(n => [n.id, n]));
        g.origSection = copySec;
        docRef.current = baseDoc;
        setSelectedSectionId(copySec.id);
      } else if (g.kind === 'move' || g.kind === 'resize' || g.kind === 'section-move' || g.kind === 'section-resize') {
        record(g.doc);
      }
      if (g.kind === 'pan' && event.buttons === 2) { suppressContextMenu.current = true; setContext(null); }
      g.checkpointed = true;
      setActiveGesture(g.kind);
    }
    g.last = point;
    const d = docRef.current;
    if (g.kind === 'pan') updateInteraction({ ...d, view: { ...g.doc.view, x: g.doc.view.x + dx, y: g.doc.view.y + dy } });
    else if (g.kind === 'box') setMarquee({ a: g.start, b: point });
    else if (g.kind === 'section-draw') {
      setSectionDraft({ a: screenToWorld(g.start, d.view), b: screenToWorld(point, d.view) });
    } else if (g.kind === 'section-move' && g.origSection) {
      let moveDx = dx, moveDy = dy;
      if (event.shiftKey) {
        if (Math.abs(dx) >= Math.abs(dy)) moveDy = 0;
        else moveDx = 0;
      }
      const wdx = moveDx / d.view.zoom, wdy = moveDy / d.view.zoom;
      const origSec = g.origSection;
      const nextX = snap ? Math.round((origSec.x + wdx) / 24) * 24 : origSec.x + wdx;
      const nextY = snap ? Math.round((origSec.y + wdy) / 24) * 24 : origSec.y + wdy;
      const appliedDx = nextX - origSec.x, appliedDy = nextY - origSec.y;
      updateInteraction({
        ...d,
        sections: (d.sections || []).map(s => s.id === origSec.id ? { ...s, x: nextX, y: nextY } : s),
        nodes: g.originals.size ? d.nodes.map(n => {
          const origNode = g.originals.get(n.id);
          if (!origNode) return n;
          return { ...n, x: origNode.x + appliedDx, y: origNode.y + appliedDy };
        }) : d.nodes,
      });
    } else if (g.kind === 'section-resize' && g.origSection) {
      const origSec = g.origSection;
      const rawW = origSec.width + dx / d.view.zoom, rawH = origSec.height + dy / d.view.zoom;
      updateInteraction({
        ...d,
        sections: (d.sections || []).map(s => s.id === origSec.id ? {
          ...s,
          width: clamp(snap ? Math.round(rawW / 24) * 24 : rawW, 240, 12000),
          height: clamp(snap ? Math.round(rawH / 24) * 24 : rawH, 180, 12000),
        } : s),
      });
    } else {
      let moveDx = dx, moveDy = dy;
      if (g.kind === 'move' && event.shiftKey) {
        if (Math.abs(dx) >= Math.abs(dy)) moveDy = 0;
        else moveDx = 0;
      }
      updateInteraction({ ...d, nodes: d.nodes.map(n => {
        const original = g.originals.get(n.id);
        if (!original) return n;
        return g.kind === 'resize' ? { ...n, width: clamp(original.width + dx / d.view.zoom, 220, 1000), height: clamp(original.height + dy / d.view.zoom, 160, 1000) }
          : { ...n, x: snap ? Math.round((original.x + moveDx / d.view.zoom) / 24) * 24 : original.x + moveDx / d.view.zoom, y: snap ? Math.round((original.y + moveDy / d.view.zoom) / 24) * 24 : original.y + moveDy / d.view.zoom };
      }) });
    }
  };
  const end = (event?: ReactPointerEvent) => {
    flushInteraction();
    const tc = titleCandidate.current;
    if (tc && (!event || event.pointerId === tc.pointer)) {
      titleCandidate.current = null;
      if (event?.type === 'pointerup' && !tc.moved && tc.wasSelected && !event.altKey && !event.shiftKey) {
        tc.input.focus();
        tc.input.select();
      }
    }
    const drag = linkDrag.current;
    if (drag) {
      if (event && event.pointerId !== drag.pointer) return;
      cancelLink();
      if (event?.type !== 'pointerup') { suppressPortClick.current = true; setConnecting(null); return; }
      if (!drag.moved) return;
      const local = localPoint(event.clientX, event.clientY), at = screenToWorld(local, docRef.current.view);
      const target = linkTarget(at, drag);
      const from = drag.side === 'out' ? drag.id : target?.id, to = drag.side === 'out' ? target?.id : drag.id;
      if (drag.side === 'out' && target?.kind === 'video' && selected.length > 1 && selected.includes(drag.id)) {
        connectSelectionToVideo(target.id); return;
      }
      if (from && to && linkError(from, to)) { setNotice(linkError(from, to)); return; }
      if (from && to && canConnect(docRef.current.edges, from, to)) {
        commit(d => ({ ...d, edges: [...d.edges, { id: uid(), from, to }] }));
        setNotice('已连接，参考素材会用于下一步创作。');
      } else if (target) setNotice('不能重复连接或形成循环，请选择其他节点。');
      else {
        const hit = document.elementFromPoint?.(event.clientX, event.clientY);
        const overNode = docRef.current.nodes.some(n => at.x >= n.x && at.x <= n.x + n.width && at.y >= n.y && at.y <= n.y + n.height);
        if (!overNode && local.x >= 0 && local.y >= 0 && local.x <= size.width && local.y <= size.height && (!hit || hit.closest('.studio-stage'))) {
          setContext({ ...local, link: { id: drag.id, side: drag.side, at } });
          setPanel(false);
        }
      }
      return;
    }
    if (event) touches.current.delete(event.pointerId);
    if (pinch.current) { pinch.current = null; gesture.current = null; setActiveGesture(null); setMarquee(null); setSectionDraft(null); return; }
    const g = gesture.current;
    if (g && event && event.pointerId !== g.pointer) return;
    if (g?.kind === 'section-draw') {
      setSectionDraft(null);
      if (event?.type === 'pointerup') {
        const nextIdx = (docRef.current.sections?.length || 0) + 1;
        const a = screenToWorld(g.start, docRef.current.view);
        const b = screenToWorld(g.last, docRef.current.view);
        const dragged = g.checkpointed && (Math.abs(g.last.x - g.start.x) >= 24 || Math.abs(g.last.y - g.start.y) >= 24);
        const sec = dragged
          ? newSection({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) }, { width: Math.max(260, Math.abs(b.x - a.x)), height: Math.max(180, Math.abs(b.y - a.y)) }, nextIdx)
          : newSection({ x: a.x - 340, y: a.y - 230 }, { width: 680, height: 460 }, nextIdx);
        commit(d => ({ ...d, sections: [...(d.sections || []), sec] }));
        setSelected([]); setSelectedSectionId(sec.id); setMode('select');
      }
      gesture.current = null; setActiveGesture(null);
      return;
    }
    if (g && !g.checkpointed && event?.type === 'pointerup') {
      if (g.blankDeselect) { setSelected([]); setSelectedSectionId(null); setPanel(false); }
      else if (g.shiftToggleOff) setSelected(current => current.filter(id => id !== g.shiftToggleOff));
    } else if (g?.kind === 'box' && g.checkpointed) {
      const a = screenToWorld(g.start, docRef.current.view), b = screenToWorld(g.last, docRef.current.view);
      const ids = docRef.current.nodes.filter(n => intersects(n, a, b)).map(n => n.id);
      setSelectedSectionId(null);
      setSelected(current => [...new Set([...(g.additive ? current : []), ...ids])]);
    }
    gesture.current = null; setActiveGesture(null); setMarquee(null);
  };

  const usesIncoming = active && active.kind !== 'text' && (!active.src || active.generator);
  const references = useMemo(() => {
    if (!usesIncoming) return selection.filter(n => n.src);
    const byId = new Map(doc.nodes.map(n => [n.id, n]));
    return doc.edges.filter(e => e.to === active.id).map(e => byId.get(e.from)).filter((n): n is CanvasNode => Boolean(n));
  }, [usesIncoming, active, doc.nodes, doc.edges, selection]);
  const generate = async (options: GenerateOptions) => {
    if (!guard()) return;
    if (!options.model || !options.prompt.trim()) { setNotice('请先填写提示词并选择模型。'); return; }
    if (active?.job?.status === 'running') { setNotice('这个节点正在生成，可以在其他节点继续创作。'); return; }
    const inputError = videoInputError(options, references, options.routingLimits);
    if (inputError) { setNotice(inputError); return; }
    let imageParams: Record<string, unknown> = {};
    try { if (options.kind === 'image') imageParams = canvasImageParameters(options); }
    catch (error) {setNotice(error instanceof Error ? error.message : '请检查图片参数');return;}
    const source = active;
    const target = source && source.kind === options.kind && (!source.src || source.generator) ? source
      : newNode(options.kind, source ? { x: source.x + source.width + 100, y: source.y } : center());
    const capturedRefs = references.slice();
    const imageLimit = options.routingLimits?.maxImages ?? (options.kind === 'video' ? canvasVideoReferenceLimits(options.model)?.images : undefined) ?? 10;
    const imageRefs = capturedRefs.filter(n => n.kind === 'image' && n.src);
    if (imageRefs.length > imageLimit) { setNotice(`当前模式最多使用 ${imageLimit} 张参考图片，请移除多余连线。`); return; }
    if (options.kind === 'video' && options.videoMode === 'frames' && (!(options.routingLimits ? options.routingLimits.firstFrame : /^(veo|wan3\.0)/i.test(options.model)) || !imageRefs.some(n => n.id === options.firstFrameId) || Boolean(options.lastFrameId && !imageRefs.some(n => n.id === options.lastFrameId)))) { setNotice('请重新选择有效的首尾帧，并使用支持首尾帧的模型。'); return; }
    const versions = [...(target.versions || [])];
    if (target.src && !versions.some(v => v.src === target.src)) versions.push({ id: uid(), src: target.src, prompt: target.text, model: target.model, ratio: target.ratio, resolution:target.settings?.resolution, mjOptions:target.settings?.mjOptions, createdAt: Date.now() });
    const result: CanvasNode = { ...target, versions, src: undefined, generator: true, text: options.prompt, model: options.model, ratio: options.ratio, settings: { resolution: options.resolution, seconds: options.seconds, mjOptions:options.model === HUSS_MJ_MODEL ? options.mjOptions : undefined },
      title: source?.id === target.id ? target.title : options.kind === 'image' ? 'AI 图像' : options.kind === 'audio' ? 'AI 配音' : 'AI 视频', job: { status: 'running', requestId: options.kind === 'audio' ? undefined : uid(), expectedCount: options.kind === 'image' ? options.count || 1 : 1, message: '正在准备参考素材…' } };
    const exists = docRef.current.nodes.some(n => n.id === result.id);
    // Switching generation types creates a new output. Keep the exact sources
    // and order used by this request rather than linking the old generator.
    const sources = usesIncoming ? capturedRefs : selection;
    commit(d => ({ ...d, drafts: { ...d.drafts, [result.id]: { ...options, prompt: options.inputPrompt ?? options.prompt } }, nodes: exists ? d.nodes.map(n => n.id === result.id ? result : n) : [...d.nodes, result],
      edges: exists ? d.edges : [...d.edges, ...sources.filter(n => n.id !== result.id).map(n => ({ id: uid(), from: n.id, to: result.id }))] }));
    setSelected([result.id]);
    const controller = new AbortController(); controllers.current.set(result.id, controller);
    const patch = (fn: (n: CanvasNode) => CanvasNode) => { if (mounted.current) update({ ...docRef.current, nodes: docRef.current.nodes.map(n => n.id === result.id && n.job?.requestId === result.job?.requestId ? fn(n) : n) }); };
    let submitted = false;
    try {
      if (options.kind === 'video' && options.videoMode === 'edit') {
        patch(n => ({ ...n, job: { ...n.job!, message: '正在检查原视频时长…' } }));
        await readVideoDuration(capturedRefs.find(n => n.kind === 'video' && n.src)!.src!, controller.signal);
      }
      await onPersist?.();
      if (options.kind === 'audio') {
        if (controller.signal.aborted) return;
        submitted = true;
        const audio = await analysisApi.generateTts(options.prompt, options.voice || 'Zephyr', options.model);
        const src = `data:${audio.mimeType};base64,${audio.audioBase64}`;
        if (!safeMedia(src)) throw new Error('音频格式暂不支持，请到配音工作台查看');
        patch(n => applyGenerationEvent(n, { type: 'complete', imageUrl: src })); return;
      }
      const refs = options.kind === 'video' && options.videoMode === 'text' ? [] : await Promise.all(imageRefs.map(n => referenceDataUrl(n.src!)));
      if (controller.signal.aborted) return;
      submitted = true;
      const params = { canvasRequestId: result.job!.requestId, prompt: options.prompt, model: options.model, aspect_ratio: options.ratio, resolution: options.resolution,
        ...(options.kind === 'video' && (options.videoMode === 'edit' || options.videoMode === 'multimodal') ? { reference_videos: capturedRefs.filter(n => n.kind === 'video' && n.src).map(n => n.src!), ...(options.videoMode === 'multimodal' ? { audio_urls: capturedRefs.filter(n => n.kind === 'audio' && n.src).map(n => n.src!) } : {}) } : {}),
        reference_images: options.kind === 'video' && (options.videoMode === 'text' || options.videoMode === 'frames') ? undefined : refs.length ? refs : undefined,
        ...(options.kind === 'video' && options.videoMode === 'frames' ? { first_frame: refs[imageRefs.findIndex(n => n.id === options.firstFrameId)], last_frame: refs[imageRefs.findIndex(n => n.id === options.lastFrameId)] } : {}),
        ...(options.kind === 'image' ? imageParams : { video_length: options.seconds, expectedCost: options.expectedCost }) };
      await streamGeneration(options.kind, params, controller.signal, event => patch(n => applyGenerationEvent(n, event)));
      patch(n => n.job?.status === 'running' ? { ...n, job: { ...n.job, status: n.job.contentId || n.job.requestId ? 'running' : 'interrupted', message: '响应已结束，正在核实结果。可到生成记录查看。' } } : n);
    } catch (error: any) {
      if (!controller.signal.aborted) patch(n => n.job?.status === 'done' ? n : { ...n, job: { ...n.job!, status: n.job?.contentId || submitted && n.job?.requestId ? 'running' : submitted ? 'interrupted' : 'error', message: submitted ? `${publicGenerationError(error.message)}。${options.kind === 'audio' ? '请先到生成记录核实配音结果，再决定是否重试。' : '正在核实任务，避免重复提交。'}` : publicGenerationError(error.message) } });
    } finally { controllers.current.delete(result.id); }
  };
  const reconciledJobs = useRef(new Set<string>());
  const jobKey = (node: CanvasNode) => `${node.id}:${node.job?.requestId || ''}:${node.job?.contentId || ''}`;
  const needsReconcile = (node: CanvasNode) => node.job && node.job.status !== 'done' && (node.job.contentId || node.job.requestId) && !reconciledJobs.current.has(jobKey(node));
  const pendingIds = useMemo(() => doc.nodes.filter(needsReconcile).map(jobKey).join(','), [doc.nodes]);
  useEffect(() => {
    if (!pendingIds) return;
    return startPolling(async signal => {
      const jobs = docRef.current.nodes.filter(needsReconcile);
      for (const node of jobs) {
        if (!node.job!.contentId) {
          if (controllers.current.has(node.id)) continue;
          try {
            const request = await api.get<{ contentId?: number; message: string; updatedAt: number }>(`/canvas/requests/${encodeURIComponent(node.job!.requestId!)}`, { signal });
            if (signal.aborted || !mounted.current) return;
            if (request.contentId) editNode(node.id, { job: { ...node.job!, contentId: request.contentId, message: '已恢复任务，正在查询结果…' } });
            else if (request.message || Date.now() - request.updatedAt > 120000) { reconciledJobs.current.add(jobKey(node)); editNode(node.id, { job: { ...node.job!, status: 'interrupted', message: request.message || '任务尚未关联生成记录，请核实后再创建新任务。' } }); }
          } catch (error: any) {
            if (signal.aborted) return;
            if (error.status === 404) { reconciledJobs.current.add(jobKey(node)); editNode(node.id, { job: { ...node.job!, status: 'interrupted', message: '未找到提交记录。请先检查生成记录，再重新创建任务。' } }); }
            else editNode(node.id, { job: { ...node.job!, message: '任务状态查询暂时失败，将自动重试，请勿重复提交。' } });
          }
          continue;
        }
        let data;
        try { data = await contentApi.getById(node.job!.contentId!, signal); }
        catch (error: any) {
          if (signal.aborted || !mounted.current) return;
          const current = docRef.current.nodes.find(n => n.id === node.id);
          if (current?.job?.status === 'running' && current.job.contentId === node.job!.contentId) {
            editNode(node.id, { job: { ...current.job, message: '结果查询暂时失败，将自动重试，请勿重复提交。' } });
          }
          continue;
        }
        if (signal.aborted || !mounted.current) return;
        const current = docRef.current.nodes.find(n => n.id === node.id);
        if (!current || !current.job || current.job.status === 'done' || current.job.contentId !== node.job!.contentId || current.job.requestId !== node.job!.requestId) continue;
        let meta: any = {};
        try { meta = typeof data.metadata === 'string' ? JSON.parse(data.metadata || '{}') : data.metadata || {}; } catch {}
        if (data.status === 'completed' || data.status === 'success') {
          const src = data.resultUrl || meta.imageUrls?.[0];
          if (src) { const finished = applyGenerationEvent(current, { type: 'complete', contentId: current.job.contentId, imageUrls: meta.imageUrls?.length ? meta.imageUrls : [src] }); editNode(node.id, finished); }
          else editNode(node.id, { job: { ...current.job, status: 'running', message: '后台已完成，正在等待结果地址，请勿重复提交。' } });
        } else if (data.status === 'failed' || data.status === 'error') { reconciledJobs.current.add(jobKey(current)); editNode(node.id, { job: { ...current.job, status: 'error', message: publicGenerationError(data.errorMessage || meta.error) } }); }
        else if (data.status === 'review' || meta.requiresReview || meta.hayaNeedsReview) {
          if (current.model !== HUSS_MJ_MODEL) reconciledJobs.current.add(jobKey(current));
          editNode(node.id, { job: { ...current.job, status: 'interrupted', message: current.model === HUSS_MJ_MODEL && meta.upstreamGenerated ? '图片已生成，结果保存待核实，将继续查询原任务。' : publicGenerationError('提交结果待核实，请勿重复提交') } });
        }
        else {
          const pending = applyPendingGeneration(current.job.status === 'running' ? current : {...current, job: {...current.job, status:'running'}}, data);
          if (pending !== current) editNode(node.id, pending);
        }
      }
    }, 5000);
  }, [pendingIds]);

  const exportBackup = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ ...docRef.current, format: 'creative-canvas-v2' })], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = `${docRef.current.title.replace(/[\\/:*?"<>|]/g, '-') || '画布'}.canvas.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice('画布备份已导出，包含当前素材与布局。');
  };
  const importBackup = async (file?: File) => {
    if (!file) return;
    try {
      if (file.size > 150 * 1024 * 1024) throw new Error('备份超过 150 MB');
      const raw = JSON.parse(await file.text());
      if ((raw?.nodes ?? raw?.items)?.length > 1000) throw new Error('每次最多导入 1000 个素材');
      const imported = parseDocument(raw);
      imported.id = uid(); imported.title += '（导入）';
      imported.nodes = imported.nodes.map(n => n.job?.status === 'running' ? { ...n, job: { status: 'interrupted', message: '备份中的历史任务，请在原账户生成记录中查看。' } } : n);
      onCreate(imported);
    } catch (error: any) { setNotice(`导入失败：${error.message}`); }
  };
  const downloadNode = async (node: CanvasNode) => {
    if (!node.src) return;
    try {
      if (node.src.startsWith('/api/media/')) await downloadGeneratedImage(node.src, /\.[a-z0-9]{2,5}$/i.test(node.title) ? node.title : `${node.title}.${node.kind==='image'?'png':node.kind==='video'?'mp4':'wav'}`);
      else if (node.kind === 'image') await downloadGeneratedImage(node.src, `${node.title}.png`);
      else {
        const a = document.createElement('a');
        a.download = `${node.title}.${node.kind === 'audio' ? /audio\/(mpeg|mp3)/.test(node.src) ? 'mp3' : /audio\/ogg/.test(node.src) ? 'ogg' : /audio\/webm/.test(node.src) ? 'webm' : 'wav' : 'mp4'}`;
        // Use the same attachment endpoint as the video page: cross-origin download attributes are ignored by browsers.
        a.href = node.kind === 'video' && !/^(data:|blob:)/.test(node.src)
          ? `/api/video/download?url=${encodeURIComponent(node.src)}&filename=${encodeURIComponent(a.download)}` : node.src;
        a.target = '_blank'; a.rel = 'noopener noreferrer'; a.click();
      }
    } catch (error: any) { setNotice(error.message || '下载失败，请重试'); }
  };
  const nodeActions = useRef<CanvasNodeActions>(null!);
  nodeActions.current = {
    begin, beginLink, editNode, downloadNode, previewNode: setPreview,
    select: (id, open) => { setSelected([id]); setSelectedSectionId(null); setPanel(open); },
    context: (event, node) => {
      if (suppressContextMenu.current || activeGesture === 'pan') { event.preventDefault(); event.stopPropagation(); suppressContextMenu.current = false; return; }
      event.stopPropagation(); if (isEditing(event.target)) return; event.preventDefault(); setSelected([node.id]); setSelectedSectionId(null); setContext({ ...localPoint(event.clientX, event.clientY), nodeId: node.id });
    },
    connectClick: (event, id) => { event.stopPropagation(); if (suppressPortClick.current && event.detail !== 0) { suppressPortClick.current = false; return; } connect(id); },
    startEdit: () => { textStart.current = docRef.current; },
    finishEdit: () => { if (textStart.current && textStart.current.nodes !== docRef.current.nodes) record(textStart.current); textStart.current = null; },
    titlePointerDown: (e, _id, isSelected) => {
      if (space || mode === 'hand' || e.button === 1 || e.button === 2) return;
      if (document.activeElement === e.currentTarget) { e.stopPropagation(); return; }
      e.preventDefault();
      titleCandidate.current = { input: e.currentTarget, pointer: e.pointerId, start: { x: e.clientX, y: e.clientY }, moved: false, wasSelected: isSelected };
    },
    textPointerDown: (event, id) => { if (space || mode === 'hand') begin(event); else { event.stopPropagation(); setSelected([id]); setSelectedSectionId(null); } },
    pick: id => { setSelected([id]); setSelectedSectionId(null); openAssets(id, 'fill'); },
  };
  const groups = useMemo(() => {
    const grouped = new Map<string, CanvasNode[]>();
    for (const node of doc.nodes) if (node.group) { const group = grouped.get(node.group) || []; group.push(node); grouped.set(node.group, group); }
    return [...grouped].map(([id, nodes]) => ({ id, nodes, bounds: bounds(nodes) }));
  }, [doc.nodes]);
  const sections = useMemo(() => doc.sections ?? [], [doc.sections]);
  const selectedSection = sections.find(s => s.id === selectedSectionId);
  const miniBounds = useMemo(() => bounds(doc.nodes, sections), [doc.nodes, sections]);
  const miniScale = Math.min(148 / Math.max(miniBounds.width, 1), 78 / Math.max(miniBounds.height, 1));
  const visibleNodes = useMemo(() => {
    const a = screenToWorld({ x: -128, y: -128 }, doc.view), b = screenToWorld({ x: size.width + 128, y: size.height + 128 }, doc.view);
    // Retain the single active editor, not every offscreen card in a bulk selection.
    return doc.nodes.filter(n => intersects(n, a, b) || selected.length === 1 && n.id === selected[0]);
  }, [doc.nodes, doc.view, size, selected]);
  let gridWorld = 48;
  while (gridWorld * doc.view.zoom < 24) gridWorld *= 2;
  while (gridWorld * doc.view.zoom > 96) gridWorld /= 2;
  const gridScreen = gridWorld * doc.view.zoom;
  const gridOffsetX = ((doc.view.x % gridScreen) + gridScreen) % gridScreen;
  const gridOffsetY = ((doc.view.y % gridScreen) + gridScreen) % gridScreen;
  const scrubMinimap = (e: ReactPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left - 10) / miniScale + miniBounds.x;
    const y = (e.clientY - r.top - 10) / miniScale + miniBounds.y;
    updateInteraction({ ...docRef.current, view: { ...docRef.current.view, x: size.width / 2 - x * docRef.current.view.zoom, y: size.height / 2 - y * docRef.current.view.zoom } });
  };
  const mjImages = active ? latestMjImages(active) : [];
  const composerWidth = Math.min(900, Math.max(240, size.width - 24));
  const nodeLeft = active ? active.x * doc.view.zoom + doc.view.x : 0;
  const nodeRight = active ? nodeLeft + active.width * doc.view.zoom : 0;
  const belowNode = active ? (active.y + active.height) * doc.view.zoom + doc.view.y + 16 : size.height - 530;

  // Keep the composer attached below the node in screen coordinates at every zoom.
  // Viewport constraints must never flip it above the node or pin it to the screen.
  const rawComposerLeft = active ? (nodeLeft + nodeRight - composerWidth) / 2
    : Math.max(12, (size.width - composerWidth) / 2);
  const composerLeft = library
    ? Math.max(412, Math.min(rawComposerLeft, Math.max(412, size.width - composerWidth - 16)))
    : rawComposerLeft;
  const composerTop = active ? belowNode : Math.max(70, size.height - composerHeight - 90);
  const selBounds = selection.length ? bounds(selection) : null;
  const selCenterX = selBounds ? (selBounds.x + selBounds.width / 2) * doc.view.zoom + doc.view.x : size.width / 2;
  const mjClearance = active && mjImages.length === 4 ? 128 : 0;
  const selRawTop = selBounds ? selBounds.y * doc.view.zoom + doc.view.y - 52 - mjClearance : 74;
  const minToolbarLeft = library ? 420 : 120;
  const selToolbarLeft = clamp(selCenterX, minToolbarLeft, Math.max(minToolbarLeft, size.width - 120));
  const selToolbarTop = clamp(selRawTop, 68, Math.max(68, size.height - 136));
  const secCenterX = selectedSection ? (selectedSection.x + selectedSection.width / 2) * doc.view.zoom + doc.view.x : size.width / 2;
  const secRawTop = selectedSection ? selectedSection.y * doc.view.zoom + doc.view.y - 52 : 74;
  const secToolbarLeft = clamp(secCenterX, minToolbarLeft, Math.max(minToolbarLeft, size.width - 140));
  const secToolbarTop = clamp(secRawTop, 68, Math.max(68, size.height - 136));
  const dropTargetSectionId = activeGesture === 'move' && selBounds
    ? sections.find(s => {
        const cx = selBounds.x + selBounds.width / 2, cy = selBounds.y + selBounds.height / 2;
        return cx >= s.x && cx <= s.x + s.width && cy >= s.y && cy <= s.y + s.height;
      })?.id
    : undefined;
  const focusActive = () => {
    if (!active) return;
    const panelHeight = composerElement.current?.getBoundingClientRect().height || composerHeight;
    const leftSafe = library ? 412 : 30;
    const availW = Math.max(160, size.width - leftSafe - 30);
    const available = Math.max(100, size.height - (panel ? panelHeight : 0) - 190);
    const zoom = Math.min(1, available / active.height, availW / active.width);
    update({...docRef.current, view:{zoom, x:leftSafe+(availW-active.width*zoom)/2-active.x*zoom, y:80-active.y*zoom}});
  };
  useEffect(() => {
    if (!panel || !active) return;
    // Reframe only when opening/selecting a node, not while the user pans or drags it.
    // Read the mounted panel before ResizeObserver has delivered its first measurement.
    const panelHeight = composerElement.current?.getBoundingClientRect().height || composerHeight;
    if (composerTop + panelHeight > size.height - 90 || active.y * doc.view.zoom + doc.view.y < 70
      || composerLeft < (library ? 408 : 12) || composerLeft + composerWidth > size.width - 12) focusActive();
  }, [panel, active?.id]);
  const contextNode = context?.nodeId ? doc.nodes.find(n => n.id === context.nodeId) : undefined;
  const historyNode = nodeHistory ? doc.nodes.find(n => n.id === nodeHistory) : undefined;
  const twoSelectedImages = selection.filter(n => n.kind === 'image' && n.src);

  return <main data-tools={phone && phoneMore || undefined} data-editing={phone && panel || undefined} data-theme={dark ? 'dark' : 'mood'} className={`studio-shell studio-node-first ${dark ? 'studio-dark' : ''}`}>
    <header className="studio-header">
      <div className="studio-brand-bar" data-canvas-ui>
        <Link to="/" className="studio-logo" aria-label="返回首页"><BrandMark /></Link>
        <span className="studio-bar-sep" />
        <button className="studio-project-trigger" onClick={() => setProjectMenu(v => !v)} aria-expanded={projectMenu}><span><small>灵序 AI · 无限画布</small><strong>{doc.title}</strong></span><ChevronDown size={14} /></button>
        <span className="studio-bar-sep" />
        <button className={`studio-save ${status.includes('失败') ? 'is-error' : ''}`} onClick={onSync} title={status + ' · 点击重试同步'}><span />{status}</button>
      </div>
      <div className="studio-header-actions" data-canvas-ui>
        <div className="studio-header-tools" onClick={()=>setPhoneMore(false)}>
          <button onClick={() => setBatch(true)}>批量节点</button>
          <button onClick={() => {setAssetIntent(null);setAssetBrowser(true);}}>生成资产</button>
          <button aria-pressed={snap} onClick={() => setSnap(v => !v)}>自动吸附 {snap ? '开' : '关'}</button>
        </div>
        <span className="studio-bar-sep" />
        <button className="studio-export" aria-label="导出画布" onClick={exportBackup}><Download size={14} /><span>导出画布</span></button>
        <button className={`studio-create-toggle ${panel ? 'active' : ''}`} onClick={() => setPanel(v => !v)}><Sparkles size={15} /> 创作</button>
      </div>
    </header>
    <div className="studio-body">
      {phone && !panel && <nav className="studio-phone-dock" data-canvas-ui aria-label="手机画布操作">
        <button onClick={()=>{setPhoneMore(false);fileInput.current?.click()}} disabled={importing}><Upload size={19}/>添加素材</button>
        <button onClick={()=>{setPhoneMore(false);add('text')}}><Type size={19}/>文字</button>
        <button className="studio-phone-create" onClick={()=>setPanel(true)}><Sparkles size={18}/>创作</button>
        <button aria-expanded={phoneMore} onClick={()=>setPhoneMore(!phoneMore)}>{phoneMore?<X size={19}/>:<Ellipsis size={19}/>}{phoneMore?'收起':'更多'}</button>
      </nav>}
      <nav className="studio-rail" aria-label="画布工具" onClick={()=>setPhoneMore(false)}>
        <button onClick={() => add('text')} aria-label="添加文字" title="文字 T"><Type size={19} /></button>
        <button onClick={() => add('image')} aria-label="添加图像节点" title="图像创作"><ImageIcon size={19} /></button>
        <button onClick={() => add('video')} aria-label="添加视频节点" title="视频创作"><Video size={19} /></button>
        <button onClick={() => add('audio')} aria-label="添加音频节点" title="音频创作"><Music2 size={18} /></button>
        <button className={mode === 'section' ? 'active' : ''} onClick={() => { setMode(m => m === 'section' ? 'select' : 'section'); setSelected([]); setPanel(false); }} aria-label="划定分区" title="划定分区框 (S) · 在画布按住拖拽划出区域"><Frame size={18} /></button>
        <button onClick={() => fileInput.current?.click()} disabled={importing} aria-label="导入素材" title="导入图片 / 视频 / 音频">{importing ? <Loader2 className="studio-spin" size={19} /> : <Upload size={18} />}</button><hr />
        <button className={library ? 'active' : ''} onClick={() => setLibrary(v => !v)} aria-label="素材列表" title="素材列表"><FolderOpen size={18} /></button>
        <div className="studio-rail-bottom"><button onClick={() => setHelp(true)} aria-label="操作帮助" title="快捷键与帮助"><HelpCircle size={19} /></button><Link to="/app" title="返回工作台" aria-label="返回工作台"><ArrowLeft size={18} /></Link></div>
      </nav>
      <div className="studio-stage-wrap">
        <div ref={surface} className={`studio-stage ${space || mode === 'hand' ? 'is-hand' : ''} ${mode === 'box' ? 'is-box-mode' : ''} ${mode === 'section' ? 'is-section-mode' : ''} ${alt ? 'is-alt' : ''} ${activeGesture === 'pan' ? 'is-panning' : ''} ${activeGesture === 'move' || activeGesture === 'section-move' ? 'is-moving-node' : ''} ${connecting ? 'is-connecting' : ''}`} aria-label="无限画布编辑区"
          style={{ backgroundSize: `${gridScreen}px ${gridScreen}px`, backgroundPosition: `${gridOffsetX}px ${gridOffsetY}px` }}
          onPointerDown={event => { if(phoneMore) setPhoneMore(false); begin(event); }} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
          onContextMenu={event => {
            if (suppressContextMenu.current || activeGesture === 'pan') { event.preventDefault(); suppressContextMenu.current = false; return; }
            if (isEditing(event.target)) return;
            event.preventDefault();
            setContext(localPoint(event.clientX, event.clientY));
          }}

          onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); void importFiles(Array.from(event.dataTransfer.files), screenToWorld(localPoint(event.clientX, event.clientY), doc.view)); }}>
          <div className="studio-world" style={{ transform: `translate(${doc.view.x}px, ${doc.view.y}px) scale(${doc.view.zoom})` }}>
            {sections.map(sec => {
              const insideCount = nodesInSection(sec, doc.nodes).length;
              const isSecSelected = selectedSectionId === sec.id;
              return <section key={sec.id} aria-label={sec.title}
                className={`studio-section color-${sec.color} ${isSecSelected ? 'is-selected' : ''} ${dropTargetSectionId === sec.id ? 'is-drop-target' : ''} ${insideCount === 0 ? 'is-empty-section' : ''}`}
                style={{ left: sec.x, top: sec.y, width: sec.width, height: sec.height }}
                onPointerDown={insideCount === 0 ? e => beginSection(e, sec) : undefined}>
                <div className="studio-section-header" onPointerDown={e => beginSection(e, sec)}>
                  <span className="studio-section-dot" />
                  <input aria-label="分区名称" value={sec.title} maxLength={80} title="拖动标题移动整个分区（含内部卡片），再次点击或双击重命名"
                    onPointerDown={e => {
                      if (space || mode === 'hand' || mode === 'section' || e.button === 1 || e.button === 2) return;
                      if (document.activeElement === e.currentTarget) { e.stopPropagation(); return; }
                      e.preventDefault();
                      titleCandidate.current = { input: e.currentTarget, pointer: e.pointerId, start: { x: e.clientX, y: e.clientY }, moved: false, wasSelected: isSecSelected };
                    }}
                    onDoubleClick={e => { e.stopPropagation(); e.currentTarget.focus(); e.currentTarget.select(); }}
                    onFocus={() => { textStart.current = docRef.current; setPanel(false); setSelected([]); setSelectedSectionId(sec.id); }}
                    onChange={e => editSection(sec.id, { title: e.target.value })}
                    onBlur={() => { if (textStart.current && textStart.current.sections !== docRef.current.sections) record(textStart.current); textStart.current = null; }}
                  />
                  <small>{insideCount} 项</small>
                </div>
                <span className="studio-sec-edge edge-top" onPointerDown={e => beginSection(e, sec)} />
                <span className="studio-sec-edge edge-right" onPointerDown={e => beginSection(e, sec)} />
                <span className="studio-sec-edge edge-bottom" onPointerDown={e => beginSection(e, sec)} />
                <span className="studio-sec-edge edge-left" onPointerDown={e => beginSection(e, sec)} />
                {isSecSelected && <button className="studio-section-resize" aria-label={`调整分区 ${sec.title} 大小`} title="拖动调整分区大小" onPointerDown={e => beginSection(e, sec, true)} />}
              </section>;
            })}
            {sectionDraft && (() => {
              const x = Math.min(sectionDraft.a.x, sectionDraft.b.x), y = Math.min(sectionDraft.a.y, sectionDraft.b.y);
              const w = Math.max(4, Math.abs(sectionDraft.b.x - sectionDraft.a.x)), h = Math.max(4, Math.abs(sectionDraft.b.y - sectionDraft.a.y));
              const enclosed = nodesInSection({ x, y, width: w, height: h }, doc.nodes).length;
              return <div className="studio-section-draft" data-testid="section-draft" style={{ left: x, top: y, width: w, height: h }}>
                <span>新分区 · {Math.round(Math.max(260, w))} × {Math.round(Math.max(180, h))}{enclosed ? ` · 包入 ${enclosed} 项` : ''}</span>
              </div>;
            })()}
            {groups.map(g => { const b = g.bounds; return <div key={g.id} className="studio-group" style={{ left: b.x - 20, top: b.y - 45, width: b.width + 40, height: b.height + 65 }}><button onPointerDown={e => begin(e, g.nodes.map(n => n.id))}><Frame size={13} /> 素材分组 · {g.nodes.length} 项</button></div>; })}
            <CanvasConnections nodes={doc.nodes} edges={doc.edges} view={doc.view} viewport={size} visible={showConnections || Boolean(linkPreview)} color={dark ? '#777e98' : '#899775'}/><svg className="studio-connections" aria-label="正在连接素材">{linkPreview && <path className={`studio-link-preview ${linkPreview.target && !linkPreview.valid ? 'invalid' : ''}`} data-testid="connection-preview" d={`M${linkPreview.from.x},${linkPreview.from.y} C${linkPreview.from.x + 80},${linkPreview.from.y} ${linkPreview.to.x - 80},${linkPreview.to.y} ${linkPreview.to.x},${linkPreview.to.y}`} />}</svg>
            {visibleNodes.map(node => <CanvasNodeCard key={node.id} node={node} isSelected={selected.includes(node.id)}
              incomingReady={Boolean(connecting || linkPreview)} outgoingReady={connecting === node.id || Boolean(linkPreview)}
              linkState={linkPreview?.target === node.id ? linkPreview.valid ? 'valid' : 'invalid' : ''} actions={nodeActions} />)}
          </div>
          {!doc.nodes.length && !sections.length && <div className="studio-welcome" data-canvas-ui onPointerDown={e => e.stopPropagation()}><span className="studio-welcome-mark"><BrandMark size={56} /></span><p className="studio-eyebrow">A LITTLE SPACE. ENDLESS POSSIBILITIES.</p><h1>给灵感，一点自由。</h1><p>想法、参考图和新的作品，在这里自然连接。</p><div className="studio-start-actions"><button onClick={() => fileInput.current?.click()}><Plus size={17} /> 导入第一份素材</button><button onClick={() => add('text')}><Type size={16} /> 记下一个想法</button></div><div className="studio-start-label"><span /> 或者，从一个创作起点开始 <span /></div><div className="studio-template-grid"><button onClick={() => useTemplate('story')}><span className="template-symbol story">01 / 02 / 03</span><strong>短片分镜</strong><small>从故事到镜头，让叙事连贯</small><ArrowUpRight size={15} /></button><button onClick={() => useTemplate('product')}><span className="template-symbol product"><Frame size={27} /><Sparkles size={15} /></span><strong>产品视觉</strong><small>整理卖点，找到品牌的表达</small><ArrowUpRight size={15} /></button><button onClick={() => useTemplate('mood')}><span className="template-symbol mood"><i /><i /><i /></span><strong>灵感情绪板</strong><small>收集色彩、质感与视觉参考</small><ArrowUpRight size={15} /></button></div><p className="studio-welcome-tip">{phone?'单指拖动画布 · 双指缩放':'拖入文件或直接粘贴 · 点击左侧「划定分区」组织画布'}</p></div>}
          {mode === 'section' && !sectionDraft && <div className="studio-mode-banner" data-canvas-ui>在画布上按住左键拖拽划定区域（单击创建标准大小）· 按 <kbd>Esc</kbd> 退出</div>}
          {marquee && <div className="studio-marquee" style={{ left: Math.min(marquee.a.x, marquee.b.x), top: Math.min(marquee.a.y, marquee.b.y), width: Math.abs(marquee.a.x - marquee.b.x), height: Math.abs(marquee.a.y - marquee.b.y) }} />}
        </div>
        {selectedSection && !selection.length && <div className="studio-selection-bar studio-context-toolbar studio-section-toolbar" data-canvas-ui role="toolbar" aria-label="所选分区操作" style={{ left: secToolbarLeft, top: secToolbarTop }}>
          <span className="studio-sel-count">{selectedSection.title}</span>
          <div className="studio-color-dots" role="group" aria-label="分区主题色">
            {SECTION_COLORS.map(c => <button key={c.id} type="button" className={`studio-color-dot ${selectedSection.color === c.id ? 'active' : ''}`} style={{ '--dot-color': c.hex } as any} aria-label={`分区颜色 ${c.label}`} title={c.label} onClick={() => { record(); editSection(selectedSection.id, { color: c.id }); }} />)}
          </div>
          <span className="studio-bar-sep" />
          <button className="studio-ctx-chip" onClick={() => update({ ...docRef.current, view: safeFit([], size.width, size.height, library, [selectedSection]) })}><Maximize size={13} />聚焦分区</button>
          {nodesInSection(selectedSection, doc.nodes).length > 0 && <button className="studio-ctx-chip" onClick={() => fitSectionToContent(selectedSection.id)}><LayoutGrid size={13} />贴合内容</button>}
          <button onClick={() => duplicateSectionById(selectedSection.id)} aria-label="复制分区" title="复制整块分区及内部卡片"><Copy size={14} /></button>
          <button onClick={() => removeSection(selectedSection.id, false)} aria-label="移除分区框" title="仅移除分区边框，保留内部素材">解散框</button>
          {nodesInSection(selectedSection, doc.nodes).length > 0 && <button className="studio-ctx-danger" onClick={() => removeSection(selectedSection.id, true)} aria-label="连同内容删除" title="删除分区及内部素材"><Trash2 size={14} /></button>}
        </div>}
        {!!selection.length && <div className="studio-selection-bar studio-context-toolbar" data-canvas-ui role="toolbar" aria-label="所选素材操作" style={{ left: selToolbarLeft, top: selToolbarTop }}>
          <span className="studio-sel-count">{selection.length} 项已选</span>
          {selection.length > 1 && <select className="studio-batch-connect" aria-label="批量连接到视频节点" value="" onChange={e => connectSelectionToVideo(e.target.value)}><option value="" disabled>连接到视频…</option>{connectableVideos.map(n => <option key={n.id} value={n.id} disabled={n.job?.status === 'running'}>{n.title}{n.job?.status === 'running' ? '（生成中）' : ''}</option>)}</select>}
          {twoSelectedImages.length === 2 && <button className="studio-ctx-chip" onClick={() => setCompare(twoSelectedImages)}><Layers3 size={13} />并排对比这两张图</button>}
          {active?.kind === 'image' && active.src && <><button className="studio-ctx-chip" onClick={() => continueCreation('image')}><Sparkles size={13} />继续修改</button><button className="studio-ctx-chip" onClick={() => continueCreation('video')}><Video size={13} />生成视频</button></>}
          {active?.kind === 'video' && active.src && <button className="studio-ctx-chip" onClick={editVideo}><Video size={13}/>编辑视频 · 保留原片</button>}
          {active && <button className="studio-ctx-chip" onClick={() => { const node = { ...newNode('image', { x: active.x + active.width + 120, y: active.y }), generator: true }; commit(d => ({ ...d, nodes: [...d.nodes, node], edges: [...d.edges, { id: uid(), from: active.id, to: node.id }] })); setSelected([node.id]); setPanel(true); }}>＋ 连接下一步</button>}
          {active?.kind === 'image' && active.src && <button className="studio-ctx-chip" onClick={() => setImageTools(active)}>裁剪 / 旋转</button>}
          {active && <button className="studio-ctx-chip" onClick={() => setNodeHistory(active.id)}>节点历史 · {active.versions?.length || 0}</button>}
          <button className="studio-ctx-chip" onClick={wrapSelectionInSection} title="用分区框包裹所选素材"><Frame size={13} />划为分区</button>
          <span className="studio-bar-sep" />
          <button onClick={duplicate} aria-label="复制所选" title="复制 Ctrl / ⌘ D"><Copy size={14} /></button>
          <button onClick={() => commit(d => ({ ...d, nodes: arrange(d.nodes, selected) }))} aria-label="排列所选" title="整齐排列"><LayoutGrid size={14} /></button>
          {selection.length > 1 && <button onClick={group} aria-label="组合所选" title="组合 Ctrl / ⌘ G"><Frame size={14} /></button>}
          {selection.some(n => n.group) && <button className="studio-ctx-chip" onClick={() => commit(d => ({ ...d, nodes: d.nodes.map(n => selected.includes(n.id) ? { ...n, group: undefined } : n) }))}>取消分组</button>}
          {active && selectedHasEdges && <button onClick={() => commit(d => ({ ...d, edges: d.edges.filter(e => e.from !== active.id && e.to !== active.id) }))} aria-label="断开素材连线" title="断开此素材的连线"><Link2 size={14} /></button>}
          {active?.src && <button onClick={() => setPreview(active)} aria-label="预览素材" title="放大预览"><Maximize size={14} /></button>}
          {active?.src && <button onClick={() => void downloadNode(active)} aria-label="下载素材" title="下载到本地"><Download size={14} /></button>}
          <button className="studio-ctx-danger" onClick={remove} disabled={selection.every(n => n.job?.status === 'running')} aria-label="删除所选" title="删除，可撤销"><Trash2 size={14} /></button>
          <button className="studio-selection-create" onClick={() => setPanel(true)}><Sparkles size={13} /> 创作</button>
        </div>}
        {library && <ProjectLibrary document={doc} projects={projects} selected={active} onClose={()=>setLibrary(false)} onFocus={focusNode} onReuse={reuse} onReference={(p,n)=>{if(active)applyAssets([{...n,origin:{projectId:p.id,nodeId:n.id,title:p.title}}],{id:active.id,mode:'reference'});}} onMove={(id,folder)=>commit(d=>({...d,nodes:d.nodes.map(n=>n.id===id?{...n,assetFolder:folder}:n)}))} onCreateFolder={name=>update({...docRef.current,assetFolders:[...new Set([...(docRef.current.assetFolders||[]),name])].slice(0,100)})} onUpload={(files,folder)=>void importFiles(files,center(),undefined,false,folder)} onDownload={n=>void downloadNode(n)}/>}
        {context && <div className="studio-context" data-canvas-ui role="menu" aria-label={contextNode ? '节点操作' : context.link ? '添加并连接节点' : '添加节点'} style={{ left: clamp(context.x, 8, Math.max(8, size.width - 206)), top: clamp(context.y, 8, Math.max(8, size.height - 340)) }}>
          {contextNode ? <>
            <p className="studio-context-title">{contextNode.title}</p>
            <button role="menuitem" onClick={() => { duplicate(); setContext(null); }}><Copy size={15}/> 复制节点</button>
            <button role="menuitem" onClick={() => { const node = { ...newNode(contextNode.kind, { x: contextNode.x + contextNode.width + 60, y: contextNode.y }), generator: contextNode.kind !== 'text' }; commit(d => ({ ...d, nodes: [...d.nodes, node] })); setSelected([node.id]); setContext(null); setPanel(node.kind !== 'text'); }}><Plus size={15}/> 克隆空节点</button>
            {contextNode.kind !== 'text' && <button role="menuitem" onClick={() => { setPanel(true); setContext(null); }}><Sparkles size={15}/> 打开创作面板</button>}
            {contextNode.src && <><hr/><button role="menuitem" onClick={() => { setPreview(contextNode); setContext(null); }}><Maximize size={15}/> 预览素材</button><button role="menuitem" onClick={() => { void downloadNode(contextNode); setContext(null); }}><Download size={15}/> 下载素材</button></>}
            {!!contextNode.versions?.length && <button role="menuitem" onClick={() => { setNodeHistory(contextNode.id); setContext(null); }}><Layers3 size={15}/> 生成历史</button>}
            {doc.edges.some(e => e.from === contextNode.id || e.to === contextNode.id) && <button role="menuitem" onClick={() => { commit(d => ({ ...d, edges: d.edges.filter(e => e.from !== contextNode.id && e.to !== contextNode.id) })); setContext(null); }}><Link2 size={15}/> 断开连线</button>}
            <hr/><button role="menuitem" className="studio-context-danger" disabled={contextNode.job?.status === 'running'} onClick={() => { remove(); setContext(null); }}><Trash2 size={15}/> 删除节点</button>
          </> : <>
          {context.link && <p className="studio-context-title">添加并连接节点</p>}
          {!context.link && <button role="menuitem" disabled={importing} onClick={() => { importAt.current = screenToWorld(context, doc.view); setContext(null); fileInput.current?.click(); }}><Upload size={15}/> 上传素材</button>}
          {(['text', 'image', 'video', 'audio'] as NodeKind[]).map(kind => { const Icon = iconFor(kind); return <button role="menuitem" key={kind} onClick={() => {
            const link = context.link;
            if (!link) { add(kind, screenToWorld(context, doc.view)); return; }
            if (!docRef.current.nodes.some(n => n.id === link.id)) { setContext(null); return; }
            const node = { ...newNode(kind, link.at), generator: kind !== 'text' };
            node.x = link.at.x - (link.side === 'in' ? node.width : 0); node.y = link.at.y - node.height / 2;
            commit(d => ({ ...d, nodes: [...d.nodes, node], edges: [...d.edges, { id: uid(), from: link.side === 'out' ? link.id : node.id, to: link.side === 'out' ? node.id : link.id }] }));
            setContext(null); setSelected([node.id]); setPanel(kind !== 'text');
          }}><Icon size={15} /> 添加{kind === 'text' ? '文字' : kind === 'image' ? '图像节点' : kind === 'audio' ? '音频节点' : '视频节点'}</button>; })}
          {!context.link && <><hr/><button role="menuitem" onClick={() => { const at = screenToWorld(context, doc.view); const nextIdx = (docRef.current.sections?.length || 0) + 1; const sec = newSection({ x: at.x - 40, y: at.y - 40 }, { width: 680, height: 460 }, nextIdx); commit(d => ({ ...d, sections: [...(d.sections || []), sec] })); setSelected([]); setSelectedSectionId(sec.id); setContext(null); }}><Frame size={15}/> 在此添加分区</button><button role="menuitem" onClick={() => { setAssetIntent(null); setAssetBrowser(true); setContext(null); }}><FolderOpen size={15}/> 生成资产库</button><button role="menuitem" onClick={() => { setBatch(true); setContext(null); }}><LayoutGrid size={15}/> 批量创建节点</button></>}
          {!context.link && <button role="menuitem" onClick={() => { fit(); setContext(null); }}><Maximize size={15} /> 查看全部素材</button>}<button role="menuitem" onClick={() => setContext(null)}><X size={15} /> 关闭菜单</button></>}</div>}
        <div className="studio-bottom-left"><span className="studio-board-count"><span /> {doc.nodes.length} 个素材{sections.length ? ` · ${sections.length} 个分区` : ''}{running && ' · 正在生成'}</span><span className="studio-key-hint"><kbd>拖空白</kbd> 平移 <kbd>S</kbd> 划分区 <kbd>Shift+拖空白</kbd> 框选 <kbd>Alt+拖卡片</kbd> 复制</span></div>
        <div className="studio-navigation">
          {(!!doc.nodes.length || !!sections.length) && <div className="studio-minimap" data-canvas-ui title="点击或拖动定位画布"
            onPointerDown={e => { if (e.button !== 0) return; e.stopPropagation(); minimapDrag.current = e.pointerId; e.currentTarget.setPointerCapture(e.pointerId); scrubMinimap(e); }}
            onPointerMove={e => { if (minimapDrag.current === e.pointerId) scrubMinimap(e); }}
            onPointerUp={e => { flushInteraction(); if (minimapDrag.current === e.pointerId) minimapDrag.current = null; }}
            onPointerCancel={() => { flushInteraction(); minimapDrag.current = null; }}
            onLostPointerCapture={() => { flushInteraction(); minimapDrag.current = null; }}
          ><svg viewBox="0 0 168 98" aria-label="画布缩略图">{sections.map(s => <rect key={s.id} x={10 + (s.x - miniBounds.x) * miniScale} y={10 + (s.y - miniBounds.y) * miniScale} width={s.width * miniScale} height={s.height * miniScale} rx="3" className={`section color-${s.color}`} />)}<CanvasMinimapNodes nodes={doc.nodes} selected={selected} origin={miniBounds} scale={miniScale} /><rect className="viewport" x={10 + (-doc.view.x / doc.view.zoom - miniBounds.x) * miniScale} y={10 + (-doc.view.y / doc.view.zoom - miniBounds.y) * miniScale} width={size.width / doc.view.zoom * miniScale} height={size.height / doc.view.zoom * miniScale} /></svg></div>}
          <div className="studio-zoom" role="toolbar" aria-label="画布视图工具">
            <button className={mode === 'select' ? 'active' : ''} onClick={() => setMode('select')} aria-label="选择工具" title="智能指针 V · 拖空白平移 / Shift+拖空白框选"><MousePointer2 size={18} /></button>
            <button className={mode === 'box' ? 'active' : ''} onClick={() => setMode('box')} aria-label="框选工具" title="框选工具 B · 左键直接拉框多选"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray="4 3"><rect x="3" y="3" width="18" height="18" rx="3" /></svg></button>
            <button className={mode === 'section' ? 'active' : ''} onClick={() => { setMode(m => m === 'section' ? 'select' : 'section'); setSelected([]); setPanel(false); }} aria-label="分区工具" title="划定分区 S · 在画布拖拽划出区域"><Frame size={17} /></button>
            <button className={mode === 'hand' ? 'active' : ''} onClick={() => setMode('hand')} aria-label="平移工具" title="纯平移 H · 按住空格无视卡片强制平移"><Hand size={18} /></button><hr />
<button onClick={() => update({ ...doc, view: zoomAround(doc.view, { x: size.width / 2, y: size.height / 2 }, 1 / 1.2) })} aria-label="缩小画布"><Minus size={15} /></button><button onClick={() => update({ ...doc, view: zoomAround(doc.view, { x: size.width / 2, y: size.height / 2 }, 1 / doc.view.zoom) })} title="恢复 100%">{Math.round(doc.view.zoom * 100)}%</button><button onClick={() => update({ ...doc, view: zoomAround(doc.view, { x: size.width / 2, y: size.height / 2 }, 1.2) })} aria-label="放大画布"><Plus size={15} /></button><button onClick={() => fit()} aria-label="查看全部素材" title="适应画布 F"><Maximize size={15} /></button><hr/><button aria-label={showConnections ? '隐藏连线' : '显示连线'} title="显示 / 隐藏连线" onClick={() => setShowConnections(v => !v)}>{showConnections ? <Eye size={16}/> : <EyeOff size={16}/>}</button><button aria-label={dark ? '浅色画布' : '深色画布'} title={dark ? '切换到灵感浅色 · 鼠尾草绿 / 暖沙 / 奶油米' : '切换到经典黑色'} onClick={() => { const next = !dark; setDark(next); localStorage.setItem('canvas-theme', next ? 'dark' : 'light'); }}>{dark ? <Sun size={16}/> : <Moon size={16}/>}</button><hr/><button className="studio-icon" disabled={!history.past.length || running} onClick={() => undo('undo')} aria-label="撤销" title="撤销 Ctrl / ⌘ Z"><Undo2 size={17} /></button><button className="studio-icon" disabled={!history.future.length || running} onClick={() => undo('redo')} aria-label="重做" title="重做 Ctrl / ⌘ Shift Z"><Redo2 size={17} /></button></div>
        </div>
      {active && mjImages.length === 4 && <MjImagePicker key={active.id + ':' + mjImages[0].id} node={active} versions={mjImages} view={doc.view} viewport={size} onSelect={version => selectImageVersion(active.id, version)} />}
      {panel && <div ref={composerElement} className="studio-composer-anchor" data-canvas-ui style={{ left: composerLeft, top: composerTop, width: composerWidth }}><GeneratorPanel onPreviewReference={setPreview} document={doc} projects={projects}
      onSmartReferences={(draft, result, limits) => {
        const current = docRef.current;
        const plan = planSmartReferences(current, projects, active, references, draft, result, limits, center());
        const entry = record();
        smartEdits.current.set(entry, { id: plan.target.id, before: active?.id === plan.target.id ? draft : undefined, prompt: plan.draft.prompt });
        update(plan.next);
        if (active?.id !== plan.target.id) setSelected([plan.target.id]);
        return plan.draft;
      }}
      onMentionReference={(source,draft,start,end) => {
        const target=referenceTarget(draft.kind);
        // Creating a generator from selected media must retain the inputs already mentioned.
        const carry=references.filter(node=>!docRef.current.edges.some(edge=>edge.from===node.id&&edge.to===target.id))
          .map(node=>({...node,origin:{projectId:docRef.current.id,nodeId:node.id,title:docRef.current.title}}));
        const nodes=applyAssets([...carry,source],{id:target.id,mode:'reference'});
        const picked=nodes?.at(-1);
        if(!picked) return;
        const bindings=bindReferences(draft.referenceBindings,nodes);
        const result=insertReference(draft.prompt,start,end,referenceLabel(bindings,picked.id)!);
        update({...docRef.current,drafts:{...docRef.current.drafts,[target.id]:{...draft,prompt:result.prompt,referenceBindings:bindings}}});
        return {...result,bindings};
      }} onPickReferences={kind => {const target=referenceTarget(kind);openAssets(target.id,'reference');}} onFocus={active ? focusActive : undefined} onReorderReference={active ? (id, direction) => { const incoming = docRef.current.edges.filter(e => e.to === active.id); const index = incoming.findIndex(e => e.from === id); const next = index + direction; if (index < 0 || next < 0 || next >= incoming.length) return; [incoming[index], incoming[next]] = [incoming[next], incoming[index]]; commit(d => ({...d, edges:[...d.edges.filter(e => e.to !== active.id), ...incoming]})); } : undefined} importing={importing} onUploadReferences={kind => uploadReferences(kind)} onDropReferences={(kind, files) => uploadReferences(kind, files)} key={active?.id || "general"} draft={doc.drafts?.[active?.id || "general"]} onDraft={draft => { const key = active?.id || "general"; if (JSON.stringify(docRef.current.drafts?.[key]) !== JSON.stringify(draft)) update({ ...docRef.current, drafts: { ...docRef.current.drafts, [key]: draft } }); }} onRemoveReference={active && (active.generator || !active.src) ? id => { commit(d => ({ ...d, edges: d.edges.filter(e => !(e.from === id && e.to === active.id)) })); } : undefined} references={references} selected={active} busy={active?.job?.status === 'running'} onClose={() => setPanel(false)} onGenerate={options => void generate(options)} onConnect={() => { setLibrary(true); setNotice('选中一张图片即可作为参考；按 Shift 可选择多张。'); }} /></div>}
        {notice && <div className="studio-toast" role="status"><span>{notice}</span><button onClick={() => setNotice('')} aria-label="关闭提示"><X size={15} /></button></div>}
      </div>

    </div>
    <input ref={referenceInput} type="file" aria-label="上传节点参考素材" accept="image/*,video/mp4,video/webm,audio/mpeg,audio/wav,audio/x-wav,audio/ogg,audio/webm" multiple hidden onChange={e => { const targetId = referenceUploadTarget.current; referenceUploadTarget.current = undefined; const target = docRef.current.nodes.find(n => n.id === targetId); void importFiles(Array.from(e.target.files ?? []), target ? { x: target.x - 380, y: target.y } : center(), targetId); e.target.value = ''; }} />
    <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/heic,image/heif,video/mp4,video/webm,audio/mpeg,audio/wav,audio/ogg" multiple hidden onChange={e => { void importFiles(Array.from(e.target.files ?? []), importAt.current); importAt.current = undefined; e.target.value = ''; }} />
    <input ref={backupInput} type="file" accept=".json" hidden onChange={e => { void importBackup(e.target.files?.[0]); e.target.value = ''; }} />
    {assetBrowser && <div className="studio-overlay" onClick={() => {setAssetBrowser(false);setAssetIntent(null);}}><div onClick={e => e.stopPropagation()}><AssetPicker document={doc} projects={projects} target={doc.nodes.find(n=>n.id === assetIntent?.id)} mode={assetIntent?.mode || 'add'} onClose={()=>{setAssetBrowser(false);setAssetIntent(null);}} onChoose={nodes=>applyAssets(nodes)} onFiles={files=>{const intent=assetIntent;setAssetBrowser(false);setAssetIntent(null);void importFiles(files,center(),intent?.id,intent?.mode === 'fill');}}/></div></div>}
    {imageTools && <div className="studio-overlay"><ImageTools node={imageTools} onClose={() => setImageTools(null)} onApply={src => { const source = imageTools; const node = { ...newNode('image', { x: source.x + source.width + 100, y: source.y }), src, title: `${source.title} · 编辑`, origin: { projectId: doc.id, nodeId: source.id, title: source.title } }; commit(d => ({ ...d, nodes: [...d.nodes, node], edges: [...d.edges, { id: uid(), from: source.id, to: node.id }] })); setImageTools(null); setSelected([node.id]); }}/></div>}
    {batch && <div className="studio-overlay"><section className="studio-batch-dialog" role="dialog" aria-modal="true" aria-label="批量创建生成节点"><header><h2>批量创建生成节点</h2><button onClick={() => setBatch(false)} aria-label="关闭批量节点">✕</button></header><p>每行一个提示词，最多 20 个。先创建草稿，再按节点设置模型与参考图。</p><label>节点类型<select value={batchKind} onChange={e => setBatchKind(e.target.value as 'image' | 'video')}><option value="image">图片生成</option><option value="video">视频生成</option></select></label><textarea aria-label="批量节点提示词" value={batchText} onChange={e => setBatchText(e.target.value)} placeholder={'远景：晨雾中的山间湖泊\n近景：人物沿湖边小路前行\n特写：阳光透过树叶落在水面'} /><button className="studio-primary-action" onClick={createBatch}>创建节点 · 不产生生成费用</button></section></div>}
    {historyNode && <div className="studio-overlay"><section className="studio-node-history" role="dialog" aria-modal="true" aria-label="节点生成历史"><header><div><h2>{historyNode.title} · 生成历史</h2><p>每次生成的结果都保留在节点中</p></div><button onClick={() => setNodeHistory(null)} aria-label="关闭节点历史">✕</button></header><div className="studio-version-grid">{[...(historyNode.versions || [])].reverse().map(v => <article key={v.id}>{historyNode.kind === 'image' ? <img src={v.src} alt="历史生成结果"/> : historyNode.kind === 'audio' ? <audio src={v.src} controls/> : <video src={playable(v.src)} controls preload="metadata"/>}<small title="北京时间">{formatBeijingTime(new Date(v.createdAt))} · {zhiyingVideoDisplayName(v.model) || v.model || '生成结果'}</small><p>{v.prompt}</p><div><button disabled={historyNode.job?.status === 'running'} onClick={() => { commit(d => ({ ...d, nodes: d.nodes.map(n => n.id === historyNode.id ? { ...n, src: v.src, text: v.prompt, model: v.model, ratio: v.ratio, settings:{resolution:v.resolution || '1K',seconds:historyNode.settings?.seconds || 5,mjOptions:v.mjOptions}, job: { status: 'done', contentId: v.contentId, message: '已恢复历史版本' } } : n), drafts: { ...d.drafts, [historyNode.id]: { kind: historyNode.kind === 'text' ? 'image' : historyNode.kind, prompt: v.prompt, mjOptions:v.mjOptions, model: v.model || '', ratio: v.ratio || '16:9', resolution: v.resolution || '1K', seconds: historyNode.settings?.seconds || 5 } } })); setNodeHistory(null); setPanel(false); }}>设为当前版本</button><button onClick={() => { addAssets([{ ...newNode(historyNode.kind, center()), src: v.src, text: v.prompt, model: v.model, settings:{resolution:v.resolution || '1K',seconds:5,mjOptions:v.mjOptions}, title: `${historyNode.title} · 历史版本` }]); setNodeHistory(null); }}>复制到画布</button></div></article>)}</div>{!historyNode.versions?.length && <p>此节点还没有生成结果。生成后可以在这里比较、恢复或复制各个版本。</p>}</section></div>}
    {projectMenu && <div className="studio-overlay" onClick={() => setProjectMenu(false)}><section className="studio-project-menu" role="dialog" aria-modal="true" aria-label="画布项目" onClick={e => e.stopPropagation()}><header><h2>我的创作空间</h2><button className="studio-icon" onClick={() => setProjectMenu(false)} aria-label="关闭项目列表"><X size={18} /></button></header><label className="studio-field">当前画布名称<input value={doc.title} maxLength={80} onChange={e => update({ ...docRef.current, title: e.target.value })} /></label><div className="studio-project-list">{projects.map(p => <button key={p.id} onClick={() => { onSwitch(p.id); setProjectMenu(false); }}><Layers3 size={18} /><span><strong>{p.title || '未命名画布'}</strong><small>{p.nodes.length} 个素材</small></span>{p.id === doc.id && <Check size={15} />}</button>)}</div><div className="studio-project-actions"><button onClick={() => onCreate(newDocument(`新画布 ${projects.length + 1}`))}><Plus size={16} /> 新建画布</button><button onClick={() => backupInput.current?.click()}><Upload size={16} /> 导入备份</button></div><p>{status}</p>{onImportGuest && <button className="studio-import-guest" onClick={() => void onImportGuest()}>导入此浏览器的访客作品</button>}<p>访客保存在此浏览器；登录后自动同步到账户。云端暂不可用时可继续编辑，导出备份可独立保存作品。</p></section></div>}
    {help && <div className="studio-overlay" onClick={() => setHelp(false)}><section className="studio-help" role="dialog" aria-modal="true" aria-label="画布操作帮助" onClick={e => e.stopPropagation()}><header><div><span className="studio-eyebrow">MAKE YOURSELF AT HOME</span><h2>顺手的小技巧</h2></div><button className="studio-icon" onClick={() => setHelp(false)} aria-label="关闭操作帮助"><X size={18} /></button></header><dl>{[['左键拖动空白处', '直接平移画布（单击空白取消选中）'], ['S / 划定分区', '在画布拖拽划定区域框，整体组织与拖动卡片'], ['Shift + 拖动空白处 / B', '拉框多选素材'], ['Alt / Option + 拖动卡片/分区', '原地克隆并拖走'], ['Shift + 拖动卡片/分区', '水平 / 垂直正交直线对齐移动'], ['空格 + 拖动 / 中键 / 右键拖动', '无视卡片阻挡，强制平移画布'], ['V / B / S / H', '切换智能指针 / 框选 / 分区 / 纯平移工具'], ['鼠标滚轮 / 触控板捏合', '以指针位置为中心缩放'], ['触控板双指滑动', '平移画布'], ['Shift + 单击', '增减多选素材'], ['Ctrl / ⌘ Z / Shift Z', '撤销 / 重做'], ['Ctrl / ⌘ D / G', '复制 / 组合所选素材'], ['F', '一键查看全部'], ['双击节点', '打开创作面板'], ['T / 添加文字', '创建文字节点']].map(([keys, label]) => <div key={keys}><dt>{label}</dt><dd>{keys}</dd></div>)}</dl><p>按住卡片右侧连接点，拖到另一张卡片左侧，松手完成关联；也可反向拖拽或逐点点击。拖动时按 Esc 取消。选中素材后，可在卡片正上方工具条排列、划为分区、复制和下载。</p></section></div>}
    {compare && <div className="studio-overlay" onClick={() => setCompare(null)}><section className="studio-compare" role="dialog" aria-modal="true" aria-label="版本对比" onClick={e => e.stopPropagation()}><header><h2>并排对比 · 保留每次探索</h2><button onClick={() => setCompare(null)} aria-label="关闭对比"><X size={20} /></button></header><div>{compare.map(n => <figure key={n.id}><img src={n.src} alt={n.title} /><figcaption><strong>{n.title}</strong><small>{[n.model, n.ratio, n.settings?.resolution].filter(Boolean).join(' · ') || '原始素材'}</small><p>{n.text || '未填写提示词'}</p><button onClick={() => { focusNode(n); setCompare(null); setPanel(true); }}>使用这个版本继续创作</button></figcaption></figure>)}</div></section></div>}
    {preview && (preview.kind === 'image' ? <CanvasImagePreview key={preview.src} src={preview.src!} title={preview.title} onClose={() => setPreview(null)}/> : <div className="studio-overlay studio-preview" onClick={() => setPreview(null)} role="dialog" aria-modal="true" aria-label="素材预览"><button className="studio-preview-close" onClick={() => setPreview(null)} aria-label="关闭预览"><X size={24} /></button>{preview.kind === 'audio' ? <audio src={preview.src} controls autoPlay onClick={e => e.stopPropagation()} /> : <video src={playable(preview.src!)} controls autoPlay onClick={e => e.stopPropagation()} />}<span>{preview.title}</span></div>)}
  </main>;
}
