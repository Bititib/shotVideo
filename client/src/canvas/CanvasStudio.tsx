import { directMedia } from '../api/directMedia';
import { canvasStorageStatus, prepareCanvasDirect } from './directReferences';
import { FrameButtons, VideoFramePreview } from './VideoFrameTools';
import { captureVideoFrame } from './videoFrameCapture';
import { createFrameNodes, type FrameAction } from './frameNodes';
import { getCachedVideoModels } from '../api/video';
import { isZhiyingVideoModel, zhiyingVideoDisplayName } from '../../../shared/zhiyingVideo';
import { HUSS_MJ_MODEL } from '../../../shared/hussMidjourney';
import { publicGenerationError } from '../../../shared/generationMessages';
import { bindAdditionalReferences, bindReferences, cyclicReferenceIds, detachedDrafts, referenceLabel, editorReferencePositions, insertReference, type DetachedDraft } from './referenceMentions';
import { matchClosedDraftUpload, planSmartReferences, type CanvasSmartLimits } from './smartReferences';
import { useSmartReferenceAuto } from '../hooks/useSmartReferenceAuto';
import { useAuthStore } from '../stores/authStore';
import CanvasWelcome from './CanvasWelcome';
import CanvasEditMenu from './CanvasEditMenu';
import StudioControls, { CanvasShortcutHelp, SelectionMore, useCanvasContextDismiss, type StudioTool } from './StudioControls';
import { cardViewport, composerPosition, focusForComposer, nextNode, referencePosition, selectionOverlay, selectionToolbarTop, studioNode } from './studioLayout';
import ProjectLibrary from './ProjectLibrary';
import { isLibraryDrag, readLibraryDrag } from './libraryDrag';
import StoryboardAssistant, { type AssistantActions } from './StoryboardAssistant';
import { appendStoryboard } from './storyboardPlan';
import AssetPicker from './AssetPicker';
import { connectionError } from './videoInputs';
import { captureNodes, pasteNodes, type NodeClipboard } from './nodeClipboard';
import { expandGroupIds } from './nodeGroups';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, PointerEvent as ReactPointerEvent } from 'react';
import { usePhoneLayout } from '../hooks/usePhoneLayout';
import { Camera, Check, Copy, Download, FolderOpen, Frame, Image as ImageIcon, LayoutGrid, Scan, Link2, Maximize, Plus, Sparkles, Trash2, Type, Upload, Video, X, Layers3, Music2, PencilLine, Crop, History as HistoryIcon } from 'lucide-react';
import { useAuthGuard } from '../hooks/useAuthGuard';
import { contentApi } from '../api/content';
import { api } from '../api/client';
import { analysisApi } from '../api/analysis';
import { downloadGeneratedImage } from '../api/imageGen';
import { blobToDataUrl, normalizeImageFile, isSupportedImageFile, referenceImageOptions, REFERENCE_IMAGE_MAX_BYTES } from '../utils/imageNormalization';
import { referenceImageBudget } from '../utils/referenceImageBudget';
import { getAuthSession, isCurrentAuthSession } from '../api/authSession';
import { startPolling } from '../utils/polling';
import GeneratorPanel from './GeneratorPanel';
import CanvasNodeCard, { type CanvasNodeActions } from './CanvasNodeCard';
import MultiSelectionActions, { arrangeSelection, downloadSelection } from './MultiSelectionActions';
import { arrangeSection } from './selectionLayout';
import CanvasConnections, { connectionAt, connectionPath, connectionPort, prefersVerticalPorts } from './CanvasConnections';
import CanvasMinimapNodes from './CanvasMinimapNodes';
import { resizeMedia, useMediaFrames } from './mediaFrames';
import CanvasImagePreview from './CanvasImagePreview';
import MjImagePicker, { latestMjImages } from './MjImagePicker';

import ImageTools from './ImageTools';
import { VIDEO_EDIT_MODEL, videoInputError, readVideoDuration, frameReferences } from './videoInputs';
import { canvasVideoReferenceLimits } from '../../../shared/canvasVideoReferences';
import type { GenerateOptions } from './GeneratorPanel';
import { canvasImageParameters, canvasVersion, applyGenerationEvent, applyPendingGeneration, referenceDataUrl, streamGeneration } from './generation';
import { bounds, canConnect, canvasMediaPath, canvasVideoSource as playable, checkpoint, clamp, duplicateSelection, fitView, intersects, newDocument, newNode, newSection, nodesInSection, parseDocument, safeMedia, screenToWorld, SECTION_COLORS, stepHistory, templateNodes, uid, zoomAround } from './model';
import type { CanvasDocument, CanvasNode, CanvasSection, CanvasVersion, GenerationDraft, History, NodeKind, Point, Snapshot } from './model';
import { formatBeijingTime } from '../../../shared/time';

type Props = { signedIn?: boolean; key?: string; initial: CanvasDocument; projects: CanvasDocument[]; status: string; onSync?: () => void; onImportGuest?: () => Promise<void>; onPersist?: () => Promise<void>; onChange: (doc: CanvasDocument) => void; onSwitch: (id: string) => void; onCreate: (doc: CanvasDocument) => void };
// A prospective generator lives only in the picker until valid inputs have been selected.
type AssetIntent = { id: string; mode: 'fill' | 'reference'; viaMention?: boolean; pending?: {
  target: CanvasNode & { kind: GenerationDraft['kind'] }; inputs: CanvasNode[]; draftKey: string;
} };
type Gesture = { kind: 'pan' | 'move' | 'box' | 'resize' | 'section-draw' | 'section-move' | 'section-resize'; pointer: number; start: Point; last: Point; doc: CanvasDocument; originals: Map<string, CanvasNode>; origSection?: CanvasSection; additive: boolean; checkpointed: boolean; altClone?: boolean; blankDeselect?: boolean; shiftToggleOff?: ReadonlySet<string> };
const isEditing = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]'));
const CLIPBOARD_TYPE = 'application/x-lingxu-canvas-selection';
const EDGE_HINT = '已选中连线，按 Delete 或 Backspace 断开。';
function restorePrompt(version: CanvasVersion) {
  return {
    ...version.promptDraft,
    prompt: version.promptDraft?.prompt ?? version.prompt,
    namedReferences: version.promptDraft?.namedReferences,
    unboundReferences: undefined,
  };
}
const LARGE_BOARD_SIZE = 60;
type LinkPort = { id: string; side: 'in' | 'out'; sourceIds?: ReadonlySet<string>; selectionOnly?: false };
// A selection handle never falls back to connecting just one member.
type SelectionPort = { selectionOnly: true; id?: never; side: 'out'; sourceIds: ReadonlySet<string> };
type LinkOrigin = LinkPort | SelectionPort;
const generatorTarget = (node: CanvasNode) => node.kind !== 'text' && (!node.src || node.generator);
const generatorKinds = ['image', 'video', 'audio'] as const;
const kindNames = { image: '图像', video: '视频', audio: '音频', text: '文字' };
const readySource = (node: CanvasNode) => node.job?.status !== 'running' && Boolean(node.kind === 'text' ? node.text.trim() : node.src);

// All additions point at one target. Its descendants cannot change as inputs
// are added, so one traversal covers the whole preview or drop.
function batchSources(doc: CanvasDocument, ids: ReadonlySet<string>, target?: CanvasNode) {
  const incoming = new Set(target ? doc.edges.filter(e => e.to === target.id).map(e => e.from) : []);
  const blocked = target ? cyclicReferenceIds(doc.edges, target.id) : undefined;
  const sources: CanvasNode[] = [];
  let existing = 0, skipped = 0;
  for (const node of doc.nodes) {
    if (!ids.has(node.id) || node.id === target?.id) continue;
    if (incoming.has(node.id)) { existing++; continue; }
    if (!readySource(node) || blocked?.has(node.id)) {
      skipped++; continue;
    }
    sources.push(node);
  }
  return { sources, existing, skipped, error: target ? incompatibleInput(sources, target) : '' };
}
function incompatibleInput(sources: CanvasNode[], target: Pick<CanvasNode, 'kind' | 'job'>) {
  for (const source of sources) {
    const reason = connectionError(source, target);
    if (reason) return reason;
  }
  return '';
}
const iconFor = (kind: NodeKind) => kind === 'image' ? ImageIcon : kind === 'video' ? Video : kind === 'audio' ? Music2 : Type;

export default function CanvasStudio({ signedIn, initial, projects, status, onSync, onImportGuest, onPersist, onChange, onSwitch, onCreate }: Props) {
  const [doc, setDoc] = useState(() => parseDocument(initial));
  const docRef = useRef(doc);
  const { frames, frameFor, sizes, report } = useMediaFrames(doc.nodes);
  const connected = useMemo(() => ({
    inputs: new Set(doc.edges.map(edge => edge.to)),
    outputs: new Set(doc.edges.map(edge => edge.from)),
  }), [doc.edges]);
  const [selected, setSelected] = useState<string[]>([]);
  const [edgeId, setEdgeId] = useState<string>();
  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(null);
  const [sectionDraft, setSectionDraft] = useState<{ a: Point; b: Point } | null>(null);
  const [history, setHistory] = useState<History>({ past: [], future: [] });
  const historyRef = useRef(history);
  const [mode, setMode] = useState<StudioTool>('select');
  const [space, setSpace] = useState(false);
  const [alt, setAlt] = useState(false);
  const [panel, setPanel] = useState(false);
  const [focusSession, setFocusSession] = useState<{ id: string; view: CanvasDocument['view']; panel: boolean } | null>(null);
  const phone = usePhoneLayout();
  // Lock the port orientation for this document so dragging never moves the handles mid-gesture.
  const vertical = useMemo(() => phone && prefersVerticalPorts(docRef.current), [phone, doc.id]);
  const composerElement = useRef<HTMLDivElement>(null);
  const [composerHeight, setComposerHeight] = useState(352);
  useEffect(() => {
    if (!panel || !composerElement.current) return;
    const observer = new ResizeObserver(entries => { const height = entries[0]?.contentRect.height; if (height) setComposerHeight(height); });
    observer.observe(composerElement.current); return () => observer.disconnect();
  }, [panel]);
  const [library, setLibrary] = useState(false);
  const [assistant, setAssistant] = useState(false);
  const [assistantVisited, setAssistantVisited] = useState(false);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const addedDraftIds = useRef(new WeakMap<Snapshot, string[]>());
  const notifySourceMigration = useRef<((changed: Map<string, string>) => void) | null>(null);
  const [projectMenu, setProjectMenu] = useState(false);
  const [help, setHelp] = useState(false);

  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice.includes('个文件未能导入')) return;
    const timer = window.setTimeout(() => setNotice(current => current === notice ? '' : current), 12000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const [connecting, setConnecting] = useState<LinkPort | null>(null);
  const linkDrag = useRef<{ origin: LinkOrigin; pointer: number; start: Point; moved: boolean } | null>(null);
  const suppressPortClick = useRef(false);
  const [linkPointer, setLinkPointer] = useState<Point | null>(null);
  const [marquee, setMarquee] = useState<{ a: Point; b: Point } | null>(null);
  const [context, setContext] = useState<(Point & { nodeId?: string; framesOnly?: boolean; link?: LinkOrigin & { at: Point } }) | null>(null);
  useCanvasContextDismiss(!!context, () => { setContext(null); setConnecting(null); });
  const [preview, setPreview] = useState<CanvasNode | null>(null);
  const [frameBusy, setFrameBusy] = useState<FrameAction>();
  const [frameError, setFrameError] = useState('');
  const [previewTime, setPreviewTime] = useState<number>();
  const capturing = useRef<AbortController | null>(null);
  useEffect(() => () => capturing.current?.abort(), [doc.id]);
  const closePreview = () => {
    capturing.current?.abort();
    setFrameError('');
    setPreviewTime(undefined);
    setPreview(null);
  };
  const [compare, setCompare] = useState<CanvasNode[] | null>(null);

  const [nodeHistory, setNodeHistory] = useState<string | null>(null);
  const [assetBrowser, setAssetBrowser] = useState(false);
  const [assetIntent, setAssetIntent] = useState<AssetIntent | null>(null);
  const openAssets = (intent: AssetIntent) => { setAssetIntent(intent); setAssetBrowser(true); };
  const [imageTools, setImageTools] = useState<CanvasNode | null>(null);
  const [batch, setBatch] = useState(false);
  const [batchText, setBatchText] = useState('');
  const [batchKind, setBatchKind] = useState<'image' | 'video'>('image');
  const [showConnections, setShowConnections] = useState(true);
  const [snap, setSnap] = useState(false);
  const [dark, setDark] = useState(() => {
    const siteTheme = typeof document !== 'undefined' ? document.documentElement.getAttribute('data-theme') : null;
    if (siteTheme === 'light' || siteTheme === 'dark') return siteTheme === 'dark';
    return localStorage.getItem('canvas-theme') !== 'light';
  });
  const [importing, setImporting] = useState(false);
  const importLock = useRef(false);
  // Only trust images rendered and size-checked in this editor session.
  const normalizedImages = useRef(new Map<string, number>());
  const surface = useRef<HTMLDivElement>(null);
  const [clipboard, setClipboard] = useState<{ token: string; data: NodeClipboard } | null>(null);
  const cursor = useRef<Point | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const importAt = useRef<Point | undefined>(undefined);
  const referenceInput = useRef<HTMLInputElement>(null);
  const referenceUploadTarget = useRef<AssetIntent | undefined>(undefined);
  const backupInput = useRef<HTMLInputElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const [activeGesture, setActiveGesture] = useState<Gesture['kind'] | null>(null);
  const suppressContextMenu = useRef(false);
  const titleCandidate = useRef<{ input: HTMLInputElement | HTMLTextAreaElement; pointer: number; start: Point; moved: boolean; wasSelected: boolean } | null>(null);
  const minimapDrag = useRef<number | null>(null);
  const touches = useRef(new Map<number, Point>());
  const pinch = useRef<{ distance: number; anchor: Point; zoom: number } | null>(null);
  const textStart = useRef<Snapshot | null>(null);
  const mounted = useRef(true);
  const controllers = useRef(new Map<string, AbortController>());
  const guard = useAuthGuard();
  const [size, setSize] = useState({ width: 1000, height: 700 });
  const sideBySide = !phone && size.width >= 1260;
  const workSize = { width: size.width - (assistant && !phone ? 366 : 0), height: size.height };
  useEffect(() => { if (!sideBySide && assistant && library) setLibrary(false); }, [sideBySide, assistant, library]);
  const openLibrary = (value: boolean) => {
    if (value && !sideBySide) setAssistant(false);
    setLibrary(value);
  };
  const selectedIds = useMemo(() => new Set<string>(selected), [selected]);
  const selection = useMemo(() => selectedIds.size ? doc.nodes.filter(n => selectedIds.has(n.id)) : [], [doc.nodes, selectedIds]);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const active = selection.length === 1 ? selection[0] : undefined;
  // Promoting a general draft into a real generator is still the same edit.
  // Keep the textarea and its open picker mounted only for this transition.
  const [promoted, setPromoted] = useState<{id:string; previousKey:string}>();
  const composerKey = promoted && active?.id === promoted.id
    ? promoted.previousKey : JSON.stringify([promoted?.id, active?.id]);
  const running = useMemo(() => doc.nodes.some(n => n.job?.status === 'running'), [doc.nodes]);
  type SmartEdit = { id: string; before?: GenerationDraft; prompt: string };
  const smartEdits = useRef(new WeakMap<Snapshot, SmartEdit[]>());
  const owner = useAuthStore(state => state.user?.id);
  const [autoMatch] = useSmartReferenceAuto(owner, 'canvas');
  const waitingForUpload = useMemo(() => new WeakMap<GenerationDraft, CanvasSmartLimits>(), [owner, doc.id, autoMatch]);
  const uploadState = {autoMatch, waitingForUpload, openKey:panel ? active?.id ?? 'general' : undefined};
  const uploadContext = useRef(uploadState);
  uploadContext.current = uploadState;
  const undoneMatches = useRef(new WeakSet<GenerationDraft>());
  const detachEdits = useRef(new WeakMap<Snapshot, DetachedDraft[]>());
  // A new connection may target a closed panel. Remember only explicit user
  // additions until that panel first sees them, never in the saved document.
  const manualLinks = useRef(new Map<string, Set<string>>());
  const markLink = (from: string, to: string) => {
    const pending = manualLinks.current.get(to) ?? new Set<string>();
    pending.add(from);
    manualLinks.current.set(to, pending);
  };
  const takeManualLinks = (to: string) => {
    const pending = manualLinks.current.get(to);
    manualLinks.current.delete(to);
    return pending;
  };
  const selectedHasEdges = useMemo(() => active && doc.edges.some(e => e.from === active.id || e.to === active.id), [active, doc.edges]);
  const selectedEdge = useMemo(() => {
    if (!edgeId || selected.length || selectedSectionId || !showConnections || panel) return;
    const edge = doc.edges.find(item => item.id === edgeId);
    const from = edge && frames.find(n => n.id === edge.from), to = edge && frames.find(n => n.id === edge.to);
    if (edge && from && to) return { id: edge.id, path: connectionPath(connectionPort(from, 'out', vertical), connectionPort(to, 'in', vertical), vertical) };
  }, [edgeId, selected.length, selectedSectionId, showConnections, panel, doc.edges, frames, vertical]);
  useEffect(() => {
    if (selectedEdge) return;
    if (edgeId) setEdgeId(undefined);
    setNotice(current => current === EDGE_HINT ? '' : current);
  }, [selectedEdge, edgeId]);
  const connectableTargets = useMemo(() => selection.length > 1 ? doc.nodes.filter(generatorTarget) : [], [doc.nodes, selection.length]);

  const previousInitial = useRef(initial);
  useEffect(() => {
    if (initial.nodes === previousInitial.current.nodes) { previousInitial.current = initial; return; }
    const replacements = new Map<string,string>();
    // Position changes retain version arrays. Avoid scanning every historical result during a drag.
    const previous = previousInitial.current.nodes;
    let byId: Map<string, CanvasNode> | undefined;
    for (const [i, node] of initial.nodes.entries()) {
      if (node === previous[i]) continue;
      if (node.id !== previous[i]?.id) byId ??= new Map(previous.map(n => [n.id, n]));
      const old = byId ? byId.get(node.id) : previous[i];
      if (!old || old === node) continue;
      if (old.src?.startsWith('data:') && node.src?.startsWith('/api/media/')) replacements.set(old.src, node.src);
      if (old.versions === node.versions || !old.versions?.length || !node.versions?.length) continue;
      const inline = new Map<string, string>();
      for (const v of old.versions) if (v.src.startsWith('data:')) inline.set(v.id, v.src);
      if (!inline.size) continue;
      for (const v of node.versions) {
        const src = inline.get(v.id);
        if (src && v.src.startsWith('/api/media/')) replacements.set(src, v.src);
      }
    }
    previousInitial.current=initial;
    if (!replacements.size) return;
    notifySourceMigration.current?.(replacements);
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
      const detached = detachEdits.current.get(snapshot);
      if (detached) detachEdits.current.set(migrated, detached);
      const addedDrafts = addedDraftIds.current.get(snapshot);
      if (addedDrafts) addedDraftIds.current.set(migrated, addedDrafts);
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
  const applyDetachments = (entry: Snapshot, next: CanvasDocument) => {
    if (next.edges.length >= docRef.current.edges.length) return next;
    const edits = detachedDrafts(docRef.current, next);
    detachEdits.current.set(entry, edits);
    if (!edits.length) return next;
    const drafts = { ...next.drafts };
    for (const { id, after } of edits) drafts[id] = after;
    return { ...next, drafts };
  };
  const commit = (transform: (current: CanvasDocument) => CanvasDocument) => {
    const entry = record();
    update(applyDetachments(entry, transform(docRef.current)));
  };
  const restoreVersion = (node: CanvasNode, version: CanvasVersion) => {
    const resolution = version.resolution || '1K', seconds = node.settings?.seconds || 5;
    commit(current => ({
      ...current,
      nodes: current.nodes.map(item => item.id === node.id ? {
        ...item, src: version.src, text: version.prompt, promptDraft: version.promptDraft,
        model: version.model, ratio: version.ratio, settings: { resolution, seconds, mjOptions: version.mjOptions },
        job: { status: 'done', contentId: version.contentId, message: '已恢复历史版本' },
      } : item),
      drafts: { ...current.drafts, [node.id]: {
        kind: node.kind === 'text' ? 'image' : node.kind, ...restorePrompt(version),
        model: version.model || '', ratio: version.ratio || '16:9', resolution, seconds, mjOptions: version.mjOptions,
      } },
    }));
    setNodeHistory(null);
    setPanel(false);
  };
  const selectImageVersion = (nodeId: string, version: CanvasVersion) => {
    const node = docRef.current.nodes.find(item => item.id === nodeId);
    if (!node || node.job?.status === 'running' || node.src === version.src) return;
    commit(current => ({ ...current, nodes: current.nodes.map(item => item.id === nodeId ? {
      ...item, src: version.src, text: version.prompt, promptDraft: version.promptDraft, model: version.model || item.model, ratio: version.ratio || item.ratio,
      settings: { resolution: version.resolution || item.settings?.resolution || '1K', seconds: item.settings?.seconds || 5, mjOptions: version.mjOptions || item.settings?.mjOptions },
      job: { ...item.job, status: 'done', contentId: version.contentId ?? item.job?.contentId, message: '已设为当前版本' },
    } : item), drafts: { ...current.drafts, [nodeId]: {
      ...current.drafts?.[nodeId], kind: 'image', ...restorePrompt(version), model: version.model || node.model || '',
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
    if (!(direction === 'undo' ? historyRef.current.past : historyRef.current.future).length) return;
    setNotice('');
    setConnecting(null);
    setEdgeId(undefined);
    manualLinks.current.clear();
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
    let restored: CanvasDocument = { ...docRef.current, ...result.snapshot, sections: result.snapshot.sections, nodes };
    const detached = detachEdits.current.get(result.snapshot);
    if (detached) {
      // stepHistory uses the current document as the reverse snapshot. Keep
      // later edits in every draft, including when redoing a disconnect.
      const reverse = docRef.current;
      restored.drafts = reverse.drafts;
      if (direction === 'redo') {
        restored = applyDetachments(reverse, restored);
      } else {
        detachEdits.current.set(reverse, detached);
        restored.drafts = { ...restored.drafts };
        for (const { id, before, after } of detached) {
          const latest = restored.drafts[id];
          if (!latest) continue;
          if (latest === after) {
            if (before) restored.drafts[id] = before;
            else delete restored.drafts[id];
            continue;
          }
          const draft = { ...latest };
          if (latest.prompt === after.prompt) {
            draft.prompt = before?.prompt ?? latestNodes.get(id)?.text ?? latest.prompt;
            draft.unboundReferences = before?.unboundReferences;
            draft.namedReferences = before?.namedReferences;
          }
          if (before?.videoMode === 'frames' && latest.firstFrameId === after.firstFrameId && latest.lastFrameId === after.lastFrameId) {
            draft.firstFrameId = before.firstFrameId;
            draft.lastFrameId = before.lastFrameId;
          }
          restored.drafts[id] = draft;
        }
      }
    }
    const removedDrafts = addedDraftIds.current.get(result.snapshot);
    if (removedDrafts?.length) {
      restored.drafts = { ...restored.drafts };
      for (const id of removedDrafts) delete restored.drafts[id];
    }
    const edits = smartEdits.current.get(result.snapshot);
    if (edits) {
      restored.drafts = { ...restored.drafts };
      for (const smart of edits) {
        if (direction === 'undo') {
          const draft = smart.before ?? restored.drafts.general;
          if (draft) undoneMatches.current.add(draft);
        }
        if (restored.drafts[smart.id]?.prompt !== smart.prompt) continue;
        if (smart.before) restored.drafts[smart.id] = smart.before;
        else delete restored.drafts[smart.id];
      }
    }
    // Dropping the selection must not reopen the general composer or write
    // an empty general draft when undo removes the new video target.
    if (panel && selection.length) setPanel(false);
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
    const leftPad = w < 768 ? 24 : (withLibrary ? 348 : 96);
    const rightPad = w < 768 ? 24 : assistant ? 392 : 48;
    const topPad = h < 520 ? 78 : 118;
    const bottomPad = h < 520 ? 92 : 118;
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
  const fitSelection = () => {
    const section = docRef.current.sections?.find(s => s.id === selectedSectionId);
    if (selection.length) fit(selection.map(frameFor));
    else if (section) fit([], [section]);
    else setNotice('先选中需要查看的节点或分区。');
  };
  const zoomBy = (factor: number) => {
    const current = docRef.current;
    update({ ...current, view: zoomAround(current.view, { x: size.width / 2, y: size.height / 2 }, factor) });
  };
  const focusNode = (node: CanvasNode) => {
    setPanel(false); setSelected([node.id]); fit([node]);
    if (phone) setLibrary(false);
  };
  const exitFocus = () => {
    if (!focusSession) return;
    setFocusSession(null); setPanel(focusSession.panel);
    update({ ...docRef.current, view: focusSession.view });
    surface.current?.focus({ preventScroll: true });
  };
  const focusEditor = () => {
    if (!active) return;
    const current = docRef.current, f = frameFor(active);
    const text = active.kind === 'text';
    const zoom = clamp(Math.min((workSize.width - 80) / f.width,
      (size.height - (text ? 160 : composerHeight + 145)) / f.height), .15, text ? 2.25 : 1.4);
    setContext(null); setNotice(''); setConnecting(null); setMode('select');
    setFocusSession({ id: active.id, view: current.view, panel });
    setPanel(!text);
    update({ ...current, view: { zoom,
      x: workSize.width / 2 - (f.x + f.width / 2) * zoom,
      y: (size.height - (text ? 0 : composerHeight)) / 2 - (f.y + f.height / 2) * zoom + 15 } });
    requestAnimationFrame(() => {
      if (text) surface.current?.querySelector<HTMLTextAreaElement>('.studio-node.is-selected textarea')?.focus({ preventScroll: true });
      else composerElement.current?.querySelector<HTMLElement>('#canvas-prompt')?.focus({ preventScroll: true });
    });
  };
  const showRelated = (node: CanvasNode) => {
    const current = docRef.current;
    const ids = new Set<string>([node.id]);
    for (const edge of current.edges) {
      if (edge.from === node.id) ids.add(edge.to);
      if (edge.to === node.id) ids.add(edge.from);
    }
    setContext(null); setPanel(false); setShowConnections(true);
    fit(current.nodes.filter(item => ids.has(item.id)).map(frameFor));
    setNotice(`已定位「${node.title}」和 ${ids.size - 1} 个直接关联的节点。`);
  };
  const addAssets = (assets: CanvasNode[]) => {
    const at = center();
    const cellWidth = Math.max(300, ...assets.map(n => n.width)) + 50;
    const cellHeight = Math.max(240, ...assets.map(n => n.height)) + 80;
    const nodes = assets.map((n, i) => ({ ...n, id: uid(), x: at.x + i % 3 * cellWidth, y: at.y + Math.floor(i / 3) * cellHeight }));
    commit(d => ({ ...d, nodes: [...d.nodes, ...nodes], view: safeFit(nodes) }));
    setSelected(nodes.map(n => n.id)); setAssetBrowser(false);
  };
  const createBatch = () => {
    const prompts = batchText.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (!prompts.length || prompts.length > 20) { setNotice('每行一个提示词，每次可创建 1–20 个节点。'); return; }
    const at = center();
    const nodes = prompts.map((text, i) => ({ ...studioNode(batchKind, { x: at.x + i % 4 * (batchKind === 'video' ? 484 : 370), y: at.y + Math.floor(i / 4) * 340 }, text), generator: true, title: `${batchKind === 'image' ? '图片' : '视频'} ${String(i + 1).padStart(2, '0')}` }));
    commit(d => ({ ...d, nodes: [...d.nodes, ...nodes], view: safeFit(nodes) })); setBatch(false); setBatchText(''); setSelected([nodes[0].id]); setPanel(true);
    setNotice(`已创建 ${nodes.length} 个独立生成节点，尚未调用模型。`);
  };
  const continueCreation = (kind: 'image' | 'video') => {
    if (!active?.src) return;
    const node: CanvasNode = { ...nextNode(active, kind, vertical),
      title: kind === 'image' ? '继续修改 · 新版本' : '图片生成视频', ratio: active.ratio,
      text: kind === 'image' ? '保留主体与构图，' : '保留主体细节，镜头缓慢推进，自然流畅的运动',
      origin: { projectId: doc.id, nodeId: active.id, title: active.title } };
    commit(d => ({ ...d, nodes: [...d.nodes, node], edges: [...d.edges, { id: uid(), from: active.id, to: node.id }] }));
    setSelected([node.id]); setPanel(true); fit([active, node]);
  };
  const editVideo = () => {
    if (active?.kind !== 'video' || !active.src) return;
    const node: CanvasNode = { ...nextNode(active, 'video', vertical), generator: true, title: '视频编辑 · 新版本', ratio: '16:9', origin: { projectId: doc.id, nodeId: active.id, title: active.title } };
    commit(d => ({ ...d, nodes: [...d.nodes, node], edges: [...d.edges, { id: uid(), from: active.id, to: node.id }], drafts: { ...d.drafts, [node.id]: { kind: 'video', videoMode: 'edit', prompt: '', model: VIDEO_EDIT_MODEL, ratio: '16:9', resolution: '720p', seconds: 10 } } }));
    setSelected([node.id]); setPanel(true); fit([active, node]);
  };
  const reuse = (project: CanvasDocument, asset: CanvasNode) => {
    if (docRef.current.nodes.length >= 1000) { setNotice('画布已满，请在新项目中添加素材。'); return; }
    const node = { ...asset, ...center(), id: uid(), group: undefined, job: undefined, storyboardId: undefined,
      title: `${asset.title} · 引用`, origin: { projectId: project.id, nodeId: asset.id, title: project.title } };
    commit(d => ({ ...d, nodes: [...d.nodes, node] })); setSelected([node.id]); setLibrary(false);
    setNotice('素材已加入当前画布，原项目保持完整。');
  };
  const add = (kind: NodeKind, at = center(), text = '') => {
    const node = { ...studioNode(kind, at, text), generator: kind !== 'text' };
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
  const layoutSection = (secId: string) => {
    const current = docRef.current;
    const section = current.sections?.find(s => s.id === secId);
    if (!section) return;
    const next = arrangeSection(current, section);
    if (!next) { setNotice('分区空间不足，请移开相邻节点或拆分分区后再排列。'); return; }
    if (next === current) { setNotice('分区内的节点已经排好。'); return; }
    commit(() => next);
    setNotice('已排列分区内的节点，可撤销。');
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
    if (selectedEdge) {
      commit(d => ({ ...d, edges: d.edges.filter(edge => edge.id !== selectedEdge.id) }));
      setEdgeId(undefined); setNotice('已断开这条连线，素材仍保留在画布上。');
      return;
    }
    if (!selected.length && selectedSectionId) {
      removeSection(selectedSectionId, false);
      return;
    }
    const allowed = selected.filter(id => docRef.current.nodes.find(n => n.id === id)?.job?.status !== 'running');
    if (!allowed.length) return;
    commit(d => ({ ...d, nodes: d.nodes.filter(n => !allowed.includes(n.id)), edges: d.edges.filter(e => !allowed.includes(e.from) && !allowed.includes(e.to)) }));
    setSelected([]); setNotice('已删除素材，可按 Ctrl / ⌘ Z 撤销。');
  };
  const copyNodes = (transfer?: DataTransfer) => {
    if (!selection.length) return;
    const token = uid();
    // Keep private media and prompts in this editor. Only a marker travels
    // through the system clipboard, so a later external paste still works.
    transfer?.setData(CLIPBOARD_TYPE, token);
    setClipboard({ token, data: captureNodes(docRef.current, selected) });
    setNotice(`已复制 ${selection.length} 个节点，可在当前画布粘贴。`);
  };
  const copyFromMenu = () => {
    // Request the same native copy event as Ctrl+C. If custom clipboard
    // formats are unavailable the canvas context menu still supports paste.
    let written = false;
    const write = (event: ClipboardEvent) => {
      if (!event.clipboardData) return;
      event.preventDefault();
      copyNodes(event.clipboardData);
      written = true;
    };
    document.addEventListener('copy', write, { once: true });
    try { document.execCommand?.('copy'); }
    catch { /* The menu can still paste this editor's in-memory snapshot. */ }
    finally { document.removeEventListener('copy', write); }
    if (!written) copyNodes();
    setContext(null);
  };
  const insertCopies = (data: NodeClipboard, point?: Point) => {
    const current = docRef.current;
    const result = pasteNodes(current, data, point && screenToWorld(point, current.view));
    if (!result.ids.length) { setNotice('画布容量不足，请减少复制的节点。'); return; }
    const entry = record();
    addedDraftIds.current.set(entry, result.ids);
    update(result.document);
    setSelectedSectionId(null);
    setSelected(result.ids);
    setPanel(false);
    setContext(null);
  };
  const duplicate = () => insertCopies(captureNodes(docRef.current, selected));
  const group = () => {
    if (selection.length < 2 || (selection[0].group && selection.every(n => n.group === selection[0].group))) return;
    const id = uid();
    const members = expandGroupIds(docRef.current.nodes, selected);
    const ids = new Set(members);
    commit(d => ({ ...d, nodes: d.nodes.map(n => ids.has(n.id) ? { ...n, group: id } : n) }));
    setSelected(members);
  };
  const ungroup = () => {
    const ids = new Set(selection.map(node => node.group).filter(Boolean));
    if (ids.size) commit(d => ({ ...d, nodes: d.nodes.map(n => n.group && ids.has(n.group) ? { ...n, group: undefined } : n) }));
  };
  const linkError = (from: string, to: string) => {
    const a = docRef.current.nodes.find(n => n.id === from), b = docRef.current.nodes.find(n => n.id === to);
    return a && b ? connectionError(a, b) : '节点不存在';
  };
  // Capture membership at the source. Later selection changes cannot add
  // unrelated inputs to a pending drag or its blank-drop menu.
  const linkPort = (id: string, side: LinkPort['side']): LinkPort => ({
    id, side, sourceIds: side === 'out' && selectedIds.size > 1 && selectedIds.has(id) ? selectedIds : undefined,
  });
  const connectSelection = (targetId: string, ids: ReadonlySet<string> = selectedIds) => {
    const current = docRef.current;
    const target = current.nodes.find(n => n.id === targetId && generatorTarget(n));
    setConnecting(null);
    if (!target) { setNotice('请选择图像、视频或音频生成节点。'); return; }
    if (target.job?.status === 'running') { setNotice('此节点正在生成，请完成后再调整参考。'); return; }
    const { sources, existing, skipped, error } = batchSources(current, ids, target);
    if (error) { setNotice(error); return; }
    const skippedNote = skipped ? `跳过 ${skipped} 项未就绪或会形成循环的素材。` : '';
    if (!sources.length) {
      setNotice(existing ? `${existing} 项素材已连接到「${target.title}」，未重复添加。${skippedNote}` : skippedNote || '请先选择已就绪的参考素材。');
      return;
    }
    if (current.edges.length + sources.length > 5000) { setNotice('连线数量已达上限，请减少所选素材。'); return; }
    const edges = sources.map(s => ({ id: uid(), from: s.id, to: targetId }));
    for (const source of sources) markLink(source.id, targetId);
    commit(d => ({ ...d, edges: [...d.edges, ...edges] }));
    setNotice(`已连接 ${sources.length} 项素材到「${target.title}」${existing ? `，${existing} 项已连接` : ''}。${skippedNote}生成前可在${kindNames[target.kind]}节点中确认参考和模型限制。`);
  };
  const createFromSelection = (ids: ReadonlySet<string>, kind: GenerationDraft['kind'] = 'video', positionedNode?: CanvasNode) => {
    const current = docRef.current;
    setContext(null);
    setConnecting(null);
    const { sources, skipped } = batchSources(current, ids);
    if (!sources.length) { setNotice('请先选择已就绪的参考素材。'); return; }
    const error = incompatibleInput(sources, { kind });
    if (error) { setNotice(error); return; }
    if (current.nodes.length >= 1000 || current.edges.length + sources.length > 5000) {
      setNotice('画布节点或连线数量已达上限，未新增节点。'); return;
    }
    const target = { ...(positionedNode ?? studioNode(kind, { x: 0, y: 0 })), generator: true, title: 'AI ' + kindNames[kind] };
    if (!positionedNode) {
      const b = bounds(sources);
      target.x = Math.round(b.x + (vertical ? (b.width - target.width) / 2 : b.width + 140));
      target.y = Math.round(b.y + (vertical ? b.height + 140 : Math.max(0, (b.height - target.height) / 2)));
    }
    const edges = sources.map(s => ({ id: uid(), from: s.id, to: target.id }));
    for (const source of sources) markLink(source.id, target.id);
    const draft: GenerationDraft = {
      kind, ...(kind === 'video' ? {videoMode: sources.some(s => s.kind === 'video' || s.kind === 'audio') ? 'multimodal' : 'reference'} : {}),
      prompt: '', model: '', ratio: kind === 'image' ? '1:1' : '16:9', resolution: kind === 'image' ? '1K' : '720p',
      seconds: 5, referenceBindings: bindReferences({}, sources),
    };
    const entry = record();
    addedDraftIds.current.set(entry, [target.id]);
    update({ ...current, nodes: [...current.nodes, target], edges: [...current.edges, ...edges],
      drafts: { ...current.drafts, [target.id]: draft } });
    setSelected([target.id]); setPanel(true);
    setNotice(`已自动连线 ${sources.length} 项参考素材到新${kindNames[kind]}节点${skipped ? `，跳过 ${skipped} 项未就绪的素材` : ''}。`);
  };
  const connect = (id: string, side: LinkPort['side']) => {
    if (!connecting) {
      const current = docRef.current;
      const source = current.nodes.find(n => n.id === id);
      if (!source) return;
      const port = linkPort(id, side);
      const anchor = portPoint(source, side);
      const sign = side === 'out' ? 1 : -1;
      const { view } = current;
      const at = { x: anchor.x + (vertical ? 0 : sign * 120), y: anchor.y + (vertical ? sign * 120 : 0) };
      setConnecting(port);
      setNotice('');
      setContext({ x: anchor.x * view.zoom + view.x + (side === 'out' ? 16 : -214),
        y: anchor.y * view.zoom + view.y + 16, link: { ...port, at } });
      return;
    }
    setContext(null); setConnecting(null);
    if (connecting.id === id || connecting.side === side) return;
    const from = side === 'in' ? connecting.id : id, to = side === 'in' ? id : connecting.id;
    if (connecting.sourceIds) {
      if (connecting.sourceIds !== selectedIds) { setNotice('选区已变化，请重新选择连接点。'); return; }
      if (!connecting.sourceIds.has(to)) connectSelection(to, connecting.sourceIds);
      return;
    }
    if (!canConnect(docRef.current.edges, from, to)) { setNotice('不能重复连接、连接自身或形成循环。'); return; }
    const error = linkError(from, to); if (error) { setNotice(error); return; }
    markLink(from, to);
    commit(d => ({ ...d, edges: [...d.edges, { id: uid(), from, to }] })); setNotice('已连接为参考，请在目标节点中查看素材。');
  };
  const portPoint = (node: CanvasNode, side: 'in' | 'out') => connectionPort(frameFor(node), side, vertical);
  const linkTarget = (point: Point, drag: LinkOrigin) => {
    const opposite = drag.side === 'out' ? 'in' : 'out';
    const {nodes, view} = docRef.current;
    let nearest: CanvasNode | undefined;
    let over: CanvasNode | undefined;
    let distance = 24 / view.zoom;
    for (const node of nodes) {
      const frame = frameFor(node);
      if (intersects(frame, point, point)) over = node;
      if (node.id === drag.id || (drag.sourceIds?.has(node.id) && !generatorTarget(node))) continue;
      const port = connectionPort(frame, opposite, vertical);
      const delta = Math.hypot(port.x - point.x, port.y - point.y);
      if (delta <= distance) { distance = delta; nearest = node; }
    }
    // An explicit port wins. Only the top card can accept a body drop.
    // A selected clip with media is a source unless its input is targeted.
    if (!nearest && over && over.id !== drag.id && (drag.side === 'in' || generatorTarget(over)) && !(over.src && drag.sourceIds?.has(over.id))) return over;
    return nearest;
  };
  const beginLinkDrag = (event: ReactPointerEvent, origin: LinkOrigin) => {
    event.stopPropagation();
    if (event.button !== 0 || linkDrag.current || gesture.current) return;
    setEdgeId(undefined);
    suppressPortClick.current = false;
    if (origin.selectionOnly) { setConnecting(null); setContext(null); }
    linkDrag.current = { origin, pointer: event.pointerId, start: localPoint(event.clientX, event.clientY), moved: false };
    // Capture on the port: a short press still produces its ordinary accessible click.
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const beginLink = (event: ReactPointerEvent, node: CanvasNode, side: 'in' | 'out') =>
    beginLinkDrag(event, linkPort(node.id, side));
  const cancelLink = () => { linkDrag.current = null; setLinkPointer(null); };
  // A poster can finish loading while the pointer stays still. Resolve both
  // endpoints against the same current frames as the final drop.
  const previewLink = (point: Point, drag: LinkOrigin) => {
    const target = linkTarget(point, drag);
    const moving = target ? portPoint(target, drag.side === 'out' ? 'in' : 'out') : point;
    if (drag.sourceIds) {
      const { sources, error } = batchSources(doc, drag.sourceIds, target);
      const preview = sources.length ? sources : drag.selectionOnly ? selection.filter(readySource) : doc.nodes.filter(n => n.id === drag.id);
      const paths = preview.map(n => ({
        id: n.id, from: portPoint(n, 'out'), to: moving,
      }));
      return { paths, target: target?.id, valid: sources.length > 0 && !error && (!target || !!generatorTarget(target)) };
    }
    const source = doc.nodes.find(n => n.id === drag.id);
    if (!source) return null;
    const fixed = portPoint(source, drag.side);
    const from = drag.side === 'out' ? drag.id : target?.id, to = drag.side === 'out' ? target?.id : drag.id;
    return {
      paths: [{ id: source.id, from: drag.side === 'out' ? fixed : moving, to: drag.side === 'out' ? moving : fixed }],
      target: target?.id, valid: Boolean(from && to && canConnect(doc.edges, from, to) && !linkError(from, to)),
    };
  };
  const useTemplate = (type: 'story' | 'product' | 'mood') => {
    const at = center(); const existing = docRef.current.nodes;
    if (existing.length) at.x = bounds(existing).x + bounds(existing).width + 100;
    const template = templateNodes(type, at);
    commit(d => ({ ...d, nodes: [...d.nodes, ...template.nodes], edges: [...d.edges, ...template.edges], view: safeFit(template.nodes) }));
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
          const left = width < 768 ? 24 : 84;
          const clippedByChrome = minX < left || minY < 108 || maxX > width - 24 || maxY > height - 84;
          // A large project's saved working area rarely includes every node. Avoid
          // resetting it to 15% on each reload. Still fit new or empty views.
          const { x, y, zoom } = current.view;
          const hasWorkingArea = current.nodes.length >= LARGE_BOARD_SIZE && (x !== 0 || y !== 0 || zoom !== 1)
            && current.nodes.some(node => {
              const cx = (node.x + node.width / 2) * zoom + x;
              const cy = (node.y + node.height / 2) * zoom + y;
              return cx >= left && cx <= width - 24 && cy >= 108 && cy <= height - 84;
            });
          if (clippedByChrome && !hasWorkingArea) update({ ...current, view: safeFit(current.nodes, width, height, false) });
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
      if (target?.closest('video[controls],audio') && !modZoom) return;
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

  const importFiles = async (files: File[], at = center(), intent?: AssetIntent | null, folder?: string) => {
    if (!files.length) return;
    if (importLock.current) { setNotice('正在导入素材，请等待完成后再添加。'); return; }
    setNotice(current => current.includes('个文件未能导入') ? '' : current);
    const target = intent && (intent.pending?.target ?? docRef.current.nodes.find(node => node.id === intent.id));
    const selectedModel = target && (docRef.current.drafts?.[intent?.pending?.draftKey ?? target.id]?.model || target.model);
    const registeredModel = getCachedVideoModels().find(m => m.id === selectedModel);
    const importLimit = registeredModel?.strictReferences ? registeredModel.routingLimits?.maxReferences ?? 50 : isZhiyingVideoModel(selectedModel) ? 50 : 20;
    if (files.length > importLimit) { setNotice(`每次最多导入 ${importLimit} 个素材，请分批选择。`); return; }
    const oversized = intent?.mode === 'reference' && files.find(file => isSupportedImageFile(file) && file.size > REFERENCE_IMAGE_MAX_BYTES);
    if (oversized) { setNotice(`${oversized.name} 超过 500 MB，本次未添加参考素材，请重新选择。`); return; }
    const selectionAtStart = selectedRef.current.join(',');
    const projectId = docRef.current.id;
    const session = getAuthSession();
    const stillCurrent = () => mounted.current && docRef.current.id === projectId && isCurrentAuthSession(session);
    const persist = !!(signedIn && session.token && navigator.onLine !== false);
    const controller = new AbortController();
    controllers.current.set('import', controller);
    importLock.current = true;
    setImporting(true);
    const imported: CanvasNode[] = [], failures: string[] = [];
    let failedReference = false;
    for (const [i, file] of files.entries()) {
      if (!stillCurrent()) break;
      try {
        const position = { x: at.x + (i % 3) * 468, y: at.y + Math.floor(i / 3) * 330 };
        if (isSupportedImageFile(file)) {
          if (file.size > REFERENCE_IMAGE_MAX_BYTES) throw new Error('单张原图不能超过 500 MB');
          const image = await normalizeImageFile(file, {
            ...referenceImageOptions(selectedModel || undefined), deferDataUrl: persist,
            browserOnly: async () => !persist || (await canvasStorageStatus([], controller.signal)).enabled,
          });
          if (!stillCurrent()) break;
          let src = image.dataUrl;
          if (persist && image.blob) {
            const remote = await directMedia(image.blob, file.name, controller.signal);
            if (!stillCurrent()) break;
            if (remote) {
              if (!canvasMediaPath.test(remote.url) || remote.bytes !== image.blob.size) throw new Error('图片上传回执不匹配');
              src = remote.url;
              normalizedImages.current.set(src, remote.bytes);
            } else {
              // The grant explicitly confirmed local storage. Never retry a failed
              // Worker upload through this endpoint.
              const response = await fetch('/api/media/image?filename=' + encodeURIComponent(file.name), {
                method: 'POST', redirect: 'error', body: image.blob, headers: { Authorization: 'Bearer ' + session.token },
                signal: AbortSignal.timeout(60000),
              });
              const media = await response.json();
              if (!response.ok || media.bytes !== image.blob.size || !/^\/api\/media\/[\w-]+$/.test(media.url))
                throw new Error(media.error || '图片上传回执不匹配');
              src = media.url;
            }
          }
          imported.push({ ...studioNode('image', position), title: file.name, generator: false, src });
        } else if (['video/mp4', 'video/webm', 'audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/webm'].includes(file.type) && file.size <= 40 * 1024 * 1024) {
          const remote = persist ? await directMedia(file, file.name, controller.signal) : null;
          if (!stillCurrent()) break;
          if (remote && (!canvasMediaPath.test(remote.url) || remote.bytes !== file.size)) throw new Error('素材上传回执不匹配');
          const src = remote?.url ?? await blobToDataUrl(file);
          imported.push({ ...studioNode(file.type.startsWith('audio/') ? 'audio' : 'video', position), title: file.name, src });
        } else throw new Error('请使用常见图片（单张 ≤500 MB）、MP4 / WebM 视频或 MP3 / WAV / OGG 音频（≤40 MB）');
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          imported.length = 0;
          failures.push('已取消素材上传');
          break;
        }
        failedReference ||= isSupportedImageFile(file) || /^(video|audio)\//.test(file.type);
        failures.push(file.name + '（' + (error instanceof Error ? publicGenerationError(error.message) : '文件读取失败') + '）');
      }
    }
    importLock.current = false;
    controllers.current.delete('import');
    if (!mounted.current) return;
    setImporting(false);
    if (!stillCurrent()) { setNotice('画布或登录账号已变化，未导入素材。'); return; }
    if (failedReference && intent?.mode === 'reference' && imported.length) {
      // Never shift @Image slots or promote a last frame to first after a failed import.
      setNotice(`${failures.length} 个文件未能导入，本次未添加参考素材，避免引用错位。请检查 ${failures.join('、')}`);
      return;
    }
    if (folder) imported.forEach(n=>{n.assetFolder=folder;});
    const keepFocus = selectedRef.current.join(',') === selectionAtStart;
    const matchErrors: string[] = [];
    if (imported.length && intent) {
      applyAssets(intent.mode === 'fill' ? imported.slice(0, 1) : imported, intent, keepFocus);
    } else if (imported.length) {
      const {autoMatch, openKey, waitingForUpload} = uploadContext.current;
      const current = docRef.current;
      const openDraft = openKey && current.drafts?.[openKey];
      const keepComposer = autoMatch && openDraft && /[@＠]/.test(openDraft.prompt);
      const entry = record();
      let next = {...current, nodes:[...current.nodes, ...imported]};
      if (autoMatch) {
        const uploaded = new Set(imported.map(node => node.id));
        const edits: SmartEdit[] = [];
        for (const node of current.nodes) {
          // The live editor already rematches on a project change, including
          // caret protection, manual picks and any edits made during upload.
          if (node.id === openKey) continue;
          const draft = current.drafts?.[node.id];
          const limits = draft && waitingForUpload.get(draft);
          if (!draft || !limits || undoneMatches.current.has(draft)) continue;
          try {
            const match = matchClosedDraftUpload(next, node, draft, limits, uploaded);
            if (!match) continue;
            next = match.next;
            edits.push({id:node.id,before:draft,prompt:match.draft.prompt});
            waitingForUpload.set(match.draft, limits);
          } catch (error) {
            matchErrors.push(node.title + '（' + (error instanceof Error ? error.message : '引用未更新') + '）');
          }
        }
        if (edits.length) smartEdits.current.set(entry, edits);
      }
      update(next);
      if (keepFocus && !keepComposer) setSelected(imported.map(n => n.id));
    }
    if (!intent || !imported.length) setNotice(`已导入 ${imported.length} 个素材`);
    if (failures.length) setNotice(message => `${message}，${failures.length} 个文件未能导入，${failures.join('、')}`);
    if (matchErrors.length) setNotice(message => message + '。未能自动引用：' + matchErrors.join('、'));
  };
  const applyAssets = (assets: CanvasNode[], intent = assetIntent, focus = true) => {
    if (!intent) { addAssets(assets); return; }
    const current = docRef.current;
    const target = intent.pending?.target ?? current.nodes.find(n => n.id === intent.id);
    if (!target || target.job?.status === 'running') {setNotice('目标节点不可用或正在生成');return;}
    const eligible=assets.filter(n=>n.src || n.kind === 'text' && n.text.trim());
    if (!eligible.length) {setNotice('没有可用的同类型素材');return;}
    const attached: CanvasNode[] = [];
    if (intent.mode === 'fill') {
      const source=eligible[0];if(source.kind !== target.kind){setNotice('请选择与当前节点相同类型的素材');return;}
      const versions=[...(target.versions || [])];if(target.src && !versions.some(v=>v.src === target.src))versions.push(canvasVersion(target, target.src));
      commit(d=>({...d,nodes:d.nodes.map(n=>n.id === target.id ? {...n,src:source.src,text:source.kind === 'text' ? source.text : n.text,origin:source.origin,versions,job:undefined} : n)}));
    } else {
      const next = { ...current, nodes: [...current.nodes], edges: [...current.edges] };
      if (intent.pending) {
        const { inputs, draftKey } = intent.pending;
        const draft = current.drafts?.[draftKey];
        const byId = new Map<string, CanvasNode>(current.nodes.map(node => [node.id, node]));
        if (draftKey !== 'general' && !byId.has(draftKey)) {
          setNotice('原节点已移除，请重新选择素材。');
          return;
        }
        // Keep the visible inputs in order, without copying or modifying the original nodes.
        for (const input of inputs) {
          const node = byId.get(input.id);
          if (!node || node.src !== input.src || node.kind !== input.kind || node.job?.status === 'running') {
            setNotice('原参考素材已变化或正在生成，请重新选择。');
            return;
          }
          const error = connectionError(node, target);
          if (error) { setNotice(error); return; }
          attached.push(node);
          next.edges.push({ id: uid(), from: node.id, to: target.id });
        }
        next.nodes.push(target);
        if (draft) next.drafts = { ...current.drafts, [target.id]: { ...draft, kind: intent.pending.target.kind } };
      }
      const incoming = new Set(next.edges.filter(edge => edge.to === target.id).map(edge => edge.from));
      const offset = incoming.size;
      const attachedOrigins = new Set(next.nodes.flatMap(n => incoming.has(n.id) && n.origin
        ? [JSON.stringify([n.origin.projectId, n.origin.nodeId])] : []));
      for (const [i,source] of eligible.entries()) {
        const error=connectionError(source,target);if(error){setNotice(error);return;}
        const foreign = source.origin && source.origin.projectId !== next.id
          ? JSON.stringify([source.origin.projectId, source.origin.nodeId]) : undefined;
        if (foreign && attachedOrigins.has(foreign)) {setNotice('此素材已连接到当前节点。');return;}
        if (foreign) attachedOrigins.add(foreign);
        const existing=source.origin?.projectId === next.id ? next.nodes.find(n=>n.id === source.origin?.nodeId) : undefined;
        const node=existing || {...source,id:uid(),generator:false,job:undefined,storyboardId:undefined,...referencePosition(target, source, offset + i, vertical, next.nodes)};
        if (!canConnect(next.edges,node.id,target.id)) {setNotice('此素材已连接或会形成循环');return;}
        attached.push(node);
        if(!existing)next.nodes.push(node);
        next.edges.push({id:uid(),from:node.id,to:target.id});
      }
      if (next.nodes.length > 1000 || next.edges.length > 5000) {
        setNotice('引用后会超出画布容量，请减少素材或使用新项目。'); return;
      }
      if (focus && !intent.viaMention) {
        for (const node of attached.slice(-eligible.length)) markLink(node.id, target.id);
      }
      commit(()=>next);
    }
    if (focus) {setSelected([target.id]);setPanel(true);if (phone) setLibrary(false);}
    setAssetBrowser(false);setAssetIntent(null);setNotice(intent.mode === 'fill' ? '已填入节点，原素材保留' : '已引用素材并连接到当前节点');
    return attached;
  };
  const referenceIntent = (kind: GenerateOptions['kind']): AssetIntent => {
    if (active && active.kind === kind && (!active.src || active.generator)) return {id: active.id, mode: 'reference'};
    const target = { ...(active ? nextNode(active, kind, vertical) : studioNode(kind, center())), kind, generator: true };
    return {id: target.id, mode: 'reference', pending: {target, inputs: references, draftKey: active?.id || 'general'}};
  };
  const uploadReferences = (kind: GenerateOptions['kind'], files?: File[]) => {
    if (importing || files && !files.length) return;
    const intent = referenceIntent(kind);
    if (files) void importFiles(files, center(), intent);
    else { referenceUploadTarget.current = intent; referenceInput.current?.click(); }
  };
  const actions = useRef<any>(null);
  actions.current = { assistant, library, sideSheet: phone && (assistant || library), undo, remove, duplicate, duplicateSectionById,
    focusSession, focusEditor, exitFocus, active,
    fit, fitSelection, zoomBy, add, group, ungroup, copyNodes, insertCopies, clipboard, importFiles, selected, selectedSectionId,
    mode, projectMenu, assetBrowser, context, preview: preview || compare || batch || nodeHistory || assetBrowser || imageTools || context, help };
  useEffect(() => {
    let arrowRun: { key: string; ids: string[]; history: History } | undefined;
    const down = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || (event.target as HTMLElement)?.closest?.('.smart-ref-overlay')) return;
      if (event.altKey) setAlt(true);
      const a = actions.current, key = event.key.toLowerCase(), mod = event.ctrlKey || event.metaKey;
      if (a.focusSession && !a.preview && !a.help && !a.projectMenu) {
        if (key === 'escape' || (mod && event.shiftKey && key === 'f')) {
          event.preventDefault();
          if (!event.repeat) a.exitFocus();
        }
        return;
      }
      if (mod && event.shiftKey && key === 'f' && a.active && !a.preview && !a.help && !a.projectMenu
        && !gesture.current && !linkDrag.current && !event.altKey && !a.sideSheet
        && (!isEditing(event.target) || (event.target as Element).closest('.studio-node'))) {
        event.preventDefault(); if (!event.repeat) a.focusEditor(); return;
      }
      if (!a.preview && !a.projectMenu && !a.help && key === 'escape' && (a.assistant || a.library) && !gesture.current && !linkDrag.current) {
        if (a.assistant) setAssistant(false); else setLibrary(false);
        return;
      }
      if (a.sideSheet && !a.preview && !a.projectMenu && !a.help) return;
      if (key === 'escape' && a.assetBrowser) {
        setAssetBrowser(false); setAssetIntent(null);
        return;
      }
      if (key === 'escape' && (gesture.current?.kind === 'section-draw' || gesture.current?.kind === 'box')) {
        const pointer = gesture.current.pointer;
        gesture.current = null;
        touches.current.delete(pointer);
        setActiveGesture(null);
        setSectionDraft(null);
        setMarquee(null);
        if (a.mode === 'section') setMode('select');
        if (surface.current?.hasPointerCapture?.(pointer)) surface.current.releasePointerCapture(pointer);
        return;
      }
      if (key === 'escape' && (linkDrag.current || a.context || a.help)) {
        suppressPortClick.current = true;
        cancelLink(); setConnecting(null); setContext(null); setHelp(false);
        return;
      }
      if (key === 'escape') {
        suppressPortClick.current = true;
        if (a.preview?.kind === 'video') { closePreview(); return; }
        cancelLink(); setConnecting(null); setContext(null); setHelp(false); setProjectMenu(false); setPreview(null);
        setCompare(null); setBatch(false); setNodeHistory(null); setAssetBrowser(false); setAssetIntent(null);
        setImageTools(null); setSectionDraft(null); setEdgeId(undefined);
        if (a.mode !== 'select') setMode('select');
        setSelected([]); setSelectedSectionId(null); return;
      }
      if (isEditing(event.target)) return;
      if (a.help || a.projectMenu || a.preview || event.altKey) return;
      if (event.code === 'Space' || key === ' ') {
        if (!mod) { event.preventDefault(); setSpace(true); }
        return;
      }
      if (gesture.current || linkDrag.current || pinch.current) return;
      if (!mod && selectedRef.current.length && ['arrowleft', 'arrowright', 'arrowup', 'arrowdown'].includes(key)) {
        const focus = event.target instanceof Element ? event.target : document.activeElement;
        if (isEditing(focus) || focus?.closest('audio,video,[role="dialog"],[role="menu"],[role="slider"],[data-board-menu],.studio-composer-anchor,.studio-library')) return;
        event.preventDefault();
        const current = docRef.current;
        const members = expandGroupIds(current.nodes, selectedRef.current);
        const ids = new Set(members);
        if (members.length !== selectedRef.current.length) setSelected(members);
        // Keep a held arrow in one undo step, without merging a fresh press,
        // another selection or edits made in the meantime.
        if (!event.repeat || arrowRun?.key !== key || arrowRun.ids !== selectedRef.current || arrowRun.history !== historyRef.current) {
          record(current);
          arrowRun = { key, ids: members, history: historyRef.current };
        }
        const step = event.shiftKey ? 10 : 1;
        const dx = key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0;
        const dy = key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0;
        update({ ...current, nodes: current.nodes.map(node => ids.has(node.id) ?
          { ...node, x: node.x + dx, y: node.y + dy } : node) });
        return;
      }
      const digit = event.code?.startsWith('Digit') ? event.code.slice(5) : key;
      if (mod && ['+', '=', '-'].includes(key)) { event.preventDefault(); a.zoomBy(key === '-' ? 1 / 1.2 : 1.2); }
      else if (mod && !event.shiftKey && (digit === '1' || digit === '0')) { event.preventDefault(); a.zoomBy(1 / docRef.current.view.zoom); }
      else if (!mod && event.shiftKey && (digit === '1' || digit === '2')) {
        event.preventDefault();
        if (digit === '1') a.fit(); else a.fitSelection();
      }
      else if (mod && key === 'z') { event.preventDefault(); a.undo(event.shiftKey ? 'redo' : 'undo'); }
      else if (mod && key === 'y') { event.preventDefault(); a.undo('redo'); }
      else if (mod && key === 'a') { event.preventDefault(); setPanel(false); setSelectedSectionId(null); setSelected(docRef.current.nodes.map(n => n.id)); }
      else if (mod && key === 'd') { event.preventDefault(); if (event.repeat) return; if (a.selected.length) a.duplicate(); else if (a.selectedSectionId) a.duplicateSectionById(a.selectedSectionId); }
      else if (mod && key === 'g') { event.preventDefault(); if (event.repeat) return; if (event.shiftKey) a.ungroup(); else if (a.selected.length > 1) a.group(); }
      else if (!mod && (key === 'delete' || key === 'backspace')) { event.preventDefault(); if (!event.repeat) a.remove(); }
      else if (event.repeat) return;
      else if (!mod && key === '?') { event.preventDefault(); setHelp(true); }
      else if (!mod && key === 'v') setMode('select');
      else if (!mod && key === 'b') setMode('box');
      else if (!mod && key === 's') { setMode('section'); setSelected([]); setPanel(false); }
      else if (!mod && key === 'h') setMode('hand');
      else if (!mod && key === 't') a.add('text');
      else if (!mod && key === 'f') a.fit();
      else if (!mod && key === '/') {
        event.preventDefault();
        setPanel(true);
        requestAnimationFrame(() => composerElement.current?.querySelector<HTMLElement>('#canvas-prompt')?.focus({ preventScroll: true }));
      }
    };
    const up = (event: KeyboardEvent) => {
      if (arrowRun?.key === event.key.toLowerCase()) arrowRun = undefined;
      if (event.code === 'Space' || event.key === ' ') setSpace(false);
      if (!event.altKey) setAlt(false);
    };
    const blur = () => { arrowRun = undefined; flushInteraction(); suppressPortClick.current = true; suppressContextMenu.current = false; titleCandidate.current = null; minimapDrag.current = null; cancelLink(); setSpace(false); setAlt(false); gesture.current = null; setActiveGesture(null); pinch.current = null; touches.current.clear(); setMarquee(null); setSectionDraft(null); };
    const canUseClipboard = (event: ClipboardEvent) => !event.defaultPrevented && !isEditing(event.target) && !actions.current.focusSession
      && !gesture.current && !linkDrag.current && !actions.current.sideSheet && !actions.current.projectMenu
      && !actions.current.help && !actions.current.preview;
    const copy = (event: ClipboardEvent) => {
      if (!canUseClipboard(event) || !event.clipboardData || !actions.current.selected.length || window.getSelection()?.toString()) return;
      event.preventDefault();
      actions.current.copyNodes(event.clipboardData);
    };
    const paste = (event: ClipboardEvent) => {
      if (!canUseClipboard(event)) return;
      const saved = actions.current.clipboard;
      if (saved && event.clipboardData?.getData(CLIPBOARD_TYPE) === saved.token) {
        event.preventDefault();
        const pointer = cursor.current;
        actions.current.insertCopies(saved.data, pointer ? localPoint(pointer.x, pointer.y) : undefined);
        return;
      }
      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length) { event.preventDefault(); void actions.current.importFiles(files); }
      else { const text = event.clipboardData?.getData('text/plain'); if (text) { event.preventDefault(); actions.current.add('text', undefined, text); } }
    };
    window.addEventListener('keydown', down); window.addEventListener('keyup', up); window.addEventListener('blur', blur);
    window.addEventListener('copy', copy); window.addEventListener('paste', paste);
    return () => {
      window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); window.removeEventListener('blur', blur);
      window.removeEventListener('copy', copy); window.removeEventListener('paste', paste);
    };
  }, []);

  useEffect(() => {
    if (!projectMenu && !help && !preview && !compare && !batch && !nodeHistory && !assetBrowser && !imageTools) return;
    const previous = document.activeElement as HTMLElement | null;
    // A media preview can open over the long prompt. Focus and Escape
    // belong to the viewer until it closes, without clearing the selection.
    const viewer = preview && document.querySelector<HTMLElement>('.studio-shell .studio-image-viewer, .studio-shell .studio-frame-preview');
    const dialog = viewer || document.querySelector<HTMLElement>('.studio-shell [role="dialog"]');
    const focusable = () => Array.from(dialog?.querySelectorAll<HTMLElement>('button:not(:disabled),input,select,textarea,a[href],video[controls]') ?? []);
    focusable()[0]?.focus();
    const trap = (event: KeyboardEvent) => {
      if (viewer && event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        closePreview();
        return;
      }
      if (event.key !== 'Tab') return;
      const elements = focusable(), first = elements[0], last = elements[elements.length - 1];
      if (!first) return;
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', trap);
    // Focusing a node title selects that node again, overriding the reference target.
    return () => {
      document.removeEventListener('keydown', trap);
      const prompt = viewer && document.querySelector<HTMLElement>('.studio-prompt-editor.is-expanded #canvas-prompt');
      if (prompt) prompt.focus({preventScroll:true});
      else if (!previous?.closest('.studio-node')) previous?.focus();
    };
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
  // Native controls consume pointerdown. Wait for actual movement before
  // taking capture so taps and scrubbing keep their browser behavior.
  const videoDrag = useRef<{id:string; pointer:number; start:Point} | null>(null);
  const trackVideoPress = (event:ReactPointerEvent) => {
    videoDrag.current=null;
    if (focusSession || event.button!==0 || event.isPrimary===false || gesture.current) return;
    const player=event.target;
    if (!(player instanceof HTMLVideoElement) || !player.controls || document.fullscreenElement===player) return;
    const id=player.closest<HTMLElement>('.studio-node.kind-video')?.dataset.nodeId;
    if (!id) return;
    const bounds=player.getBoundingClientRect();
    const controlsHeight=Math.min(64,player.offsetHeight*.45)*bounds.height/(player.offsetHeight || 1);
    if (!bounds.height || event.clientY>=bounds.bottom-controlsHeight) return;
    videoDrag.current={id,pointer:event.pointerId,start:localPoint(event.clientX,event.clientY)};
  };
  const begin = (event: ReactPointerEvent, ids?: string[], resize = false, videoStart?: Point) => {
    const button = videoStart ? 0 : event.button;
    if (focusSession) return;
    if (linkDrag.current) return;
    if (event.pointerType === 'touch') {
      touches.current.set(event.pointerId, localPoint(event.clientX, event.clientY));
      if (touches.current.size === 2) {
        event.preventDefault(); event.stopPropagation();
        const [a, b] = [...touches.current.values()];
        pinch.current = { distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), anchor: screenToWorld({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, docRef.current.view), zoom: docRef.current.view.zoom };
        gesture.current = null; setActiveGesture(null); setMarquee(null); setSectionDraft(null); surface.current?.setPointerCapture(event.pointerId); return;
      }
    }
    if ((button !== 0 && button !== 1 && button !== 2) || gesture.current) return;
    const rightDragCandidate = button === 2;
    if (!rightDragCandidate) event.preventDefault();
    event.stopPropagation();
    if (!rightDragCandidate) setContext(null);
    suppressContextMenu.current = false;
    const point = videoStart ?? localPoint(event.clientX, event.clientY);
    const forcePan = space || mode === 'hand' || button === 1 || rightDragCandidate;
    // Pointer capture prevents the normal focus transfer. Leave a title or
    // prompt editor when the user clicks back into the board.
    if (!forcePan && button === 0 && isEditing(document.activeElement)) surface.current?.focus({ preventScroll: true });
    if (!forcePan && mode === 'section' && button === 0) {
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
    const blank = !ids && !resize && !forcePan;
    const pan = forcePan || (blank && event.pointerType === 'touch' && mode === 'select' && !event.shiftKey);
    // Selecting or moving a node never opens the composer; creation is explicit.
    if (ids && !forcePan) { setPanel(false); setSelectedSectionId(null); }
    let moving = ids ?? [];
    let shiftToggleOff: ReadonlySet<string> | undefined;
    if (!forcePan && ids) {
      const picked = resize ? ids : expandGroupIds(docRef.current.nodes, ids);
      const alreadySelected = picked.every(id => selectedIds.has(id));
      if (!resize && event.shiftKey) {
        titleCandidate.current = null;
        if (alreadySelected) {
          moving = selected;
          shiftToggleOff = new Set(picked);
        } else {
          moving = expandGroupIds(docRef.current.nodes, [...selected, ...picked]);
          setSelected(moving);
        }
      } else {
        moving = !resize && alreadySelected ? selected : picked;
        setSelected(moving);
      }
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
      blankDeselect: blank && !event.shiftKey,
      shiftToggleOff,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: ReactPointerEvent) => {
    const press=videoDrag.current;
    if (press && press.pointer===event.pointerId) {
      const point=localPoint(event.clientX,event.clientY);
      if (!(event.buttons & 1)) videoDrag.current=null;
      else if (Math.hypot(point.x-press.start.x,point.y-press.start.y)>=5) {
        videoDrag.current=null;
        begin(event,[press.id],false,press.start);
      }
    }
    if (event.pointerType !== 'touch') cursor.current = { x: event.clientX, y: event.clientY };
    if (titleCandidate.current && titleCandidate.current.pointer === event.pointerId) {
      if (Math.hypot(event.clientX - titleCandidate.current.start.x, event.clientY - titleCandidate.current.start.y) >= 4) {
        titleCandidate.current.moved = true;
      }
    }
    const drag = linkDrag.current;
    if (drag) {
      if (drag.pointer !== event.pointerId) return;
      const local = localPoint(event.clientX, event.clientY);
      if (!drag.moved) {
        if (Math.hypot(local.x - drag.start.x, local.y - drag.start.y) < 4) return;
        drag.moved = true; suppressPortClick.current = true; setConnecting(null); setContext(null); setNotice('');
      }
      setLinkPointer(local);
      return;
    }
    const touch = touches.current.has(event.pointerId) ? localPoint(event.clientX, event.clientY) : undefined;
    if (touch) touches.current.set(event.pointerId, touch);
    if (pinch.current && touches.current.size === 2) {
      const [a, b] = [...touches.current.values()], p = pinch.current;
      const zoom = clamp(p.zoom * Math.hypot(a.x - b.x, a.y - b.y) / p.distance, .15, 2.5);
      updateInteraction({ ...docRef.current, view: { zoom, x: (a.x + b.x) / 2 - p.anchor.x * zoom, y: (a.y + b.y) / 2 - p.anchor.y * zoom } }); return;
    }
    const g = gesture.current; if (!g || g.pointer !== event.pointerId) return;
    const point = touch ?? localPoint(event.clientX, event.clientY), dx = point.x - g.start.x, dy = point.y - g.start.y;
    if (Math.abs(dx) + Math.abs(dy) < 3 && !g.checkpointed) return;
    if (!g.checkpointed) {
      // The generation poller or upload acknowledgement may have advanced since pointerdown.
      // Keep the gesture's original coordinates, but clone and checkpoint the latest document.
      if (g.kind !== 'pan') g.doc = docRef.current;
      if (g.kind === 'move' && g.altClone) {
        const origIds = [...g.originals.keys()];
        const cloned = pasteNodes(g.doc, captureNodes(g.doc, origIds));
        if (!cloned.ids.length) {
          setNotice('画布容量不足，请减少复制的节点。');
          gesture.current = null;
          return;
        }
        addedDraftIds.current.set(record(g.doc), cloned.ids);
        const cloneSet = new Set(cloned.ids);
        const zeroOffsetNodes = cloned.document.nodes.map(n =>
          cloneSet.has(n.id) ? { ...n, x: n.x - 40, y: n.y - 40 } : n,
        );
        const baseDoc = { ...cloned.document, nodes: zeroOffsetNodes };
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
      // Snap one translation, never the individual members. Preserve an axis
      // left untouched by the mouse, even for an initially off-grid group.
      const anchor = g.originals.values().next().value;
      let worldDx = moveDx / d.view.zoom, worldDy = moveDy / d.view.zoom;
      if (g.kind === 'move' && snap && anchor) {
        if (moveDx) worldDx = Math.round((anchor.x + worldDx) / 24) * 24 - anchor.x;
        if (moveDy) worldDy = Math.round((anchor.y + worldDy) / 24) * 24 - anchor.y;
      }
      updateInteraction({ ...d, nodes: d.nodes.map(n => {
        const original = g.originals.get(n.id);
        if (!original) return n;
        if (g.kind === 'resize') {
          const frame = frameFor(original);
          if (frame !== original) return { ...n, ...resizeMedia(original, frame, dx / d.view.zoom, dy / d.view.zoom) };
          return { ...n, width: clamp(original.width + dx / d.view.zoom, 220, 1000), height: clamp(original.height + dy / d.view.zoom, 160, 1000) };
        }
        return { ...n, x: original.x + worldDx, y: original.y + worldDy };
      }) });
    }
  };
  const end = (event?: ReactPointerEvent) => {
    if (event?.type==='lostpointercapture' && event.target instanceof HTMLVideoElement &&
        surface.current?.hasPointerCapture?.(event.pointerId)) return;
    if (!event || event.pointerId===videoDrag.current?.pointer) videoDrag.current=null;
    flushInteraction();
    const tc = titleCandidate.current;
    if (tc && (!event || event.pointerId === tc.pointer)) {
      titleCandidate.current = null;
      if (event?.type === 'pointerup' && !tc.moved && tc.wasSelected && !event.altKey && !event.shiftKey) {
        tc.input.focus({ preventScroll: true });
        if (tc.input instanceof HTMLInputElement) tc.input.select();
      }
    }
    const drag = linkDrag.current;
    if (drag) {
      if (event && event.pointerId !== drag.pointer) return;
      cancelLink();
      if (event?.type !== 'pointerup') { suppressPortClick.current = true; setConnecting(null); return; }
      if (!drag.moved) return;
      const local = localPoint(event.clientX, event.clientY), at = screenToWorld(local, docRef.current.view);
      const origin = drag.origin;
      const target = linkTarget(at, origin);
      if (origin.sourceIds && target) {
        connectSelection(target.id, origin.sourceIds); return;
      }
      const from = origin.side === 'out' ? origin.id : target?.id, to = origin.side === 'out' ? target?.id : origin.id;
      if (from && to && linkError(from, to)) { setNotice(linkError(from, to)); return; }
      if (from && to && canConnect(docRef.current.edges, from, to)) {
        markLink(from, to);
        commit(d => ({ ...d, edges: [...d.edges, { id: uid(), from, to }] }));
        setNotice('已连接，参考素材会用于下一步创作。');
      } else if (target) setNotice('不能重复连接或形成循环，请选择其他节点。');
      else {
        const hit = document.elementFromPoint?.(event.clientX, event.clientY);
        const overNode = docRef.current.nodes.some(n => intersects(frameFor(n), at, at));
        if (!overNode && local.x >= 0 && local.y >= 0 && local.x <= size.width && local.y <= size.height && (!hit || hit.closest('.studio-stage'))) {
          setContext({ ...local, link: { ...origin, at } });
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
      if (g.blankDeselect) {
        const current = docRef.current;
        const hit = showConnections && mode === 'select' && event.pointerType !== 'touch'
          ? connectionAt(frames, current.edges, screenToWorld(g.start, current.view), current.view, vertical) : undefined;
        setEdgeId(hit);
        if (hit) setNotice(EDGE_HINT);
        setConnecting(null); setSelected([]); setSelectedSectionId(null); setPanel(false);
      }
      else if (g.shiftToggleOff) setSelected(current => current.filter(id => !g.shiftToggleOff?.has(id)));
    } else if (g?.kind === 'box' && g.checkpointed && event?.type === 'pointerup') {
      const a = screenToWorld(g.start, docRef.current.view), b = screenToWorld(localPoint(event.clientX, event.clientY), docRef.current.view);
      const ids = docRef.current.nodes.filter(n => intersects(frameFor(n), a, b)).map(n => n.id);
      setEdgeId(undefined); setConnecting(null); setPanel(false);
      setSelectedSectionId(null);
      setSelected(current => expandGroupIds(docRef.current.nodes, g.additive ? [...current, ...ids] : ids));
    }
    gesture.current = null; setActiveGesture(null); setMarquee(null);
  };

  const usesIncoming = active && active.kind !== 'text' && (!active.src || active.generator);
  const references = useMemo(() => {
    if (!usesIncoming) return selection.filter(n => n.src);
    const byId = new Map(doc.nodes.map(n => [n.id, n]));
    return doc.edges.filter(e => e.to === active.id).map(e => byId.get(e.from)).filter((n): n is CanvasNode => Boolean(n));
  }, [usesIncoming, active, doc.nodes, doc.edges, selection]);
  const attachLibraryAssets = (assets: CanvasNode[], target = active) => {
    if (!target || target.kind === 'text') { setNotice('请先选择需要引用素材的生成节点。'); return; }
    if (target.job?.status === 'running') { setNotice('正在生成的节点不能调整引用。'); return; }
    const current = docRef.current;
    const kind = current.drafts?.[target.id]?.kind ?? target.kind;
    if (target.id === active?.id) {
      applyAssets(assets, referenceIntent(kind));
      return;
    }
    if (target.kind === kind && (!target.src || target.generator)) {
      applyAssets(assets, { id: target.id, mode: 'reference' });
      return;
    }
    // Dropping on a source creates a new generator. Do not replace its media or history.
    const incoming = target.generator || !target.src
      ? current.edges.filter(e => e.to === target.id).map(e => current.nodes.find(n => n.id === e.from)).filter((n): n is CanvasNode => !!n)
      : [target];
    const pending = { ...nextNode(target, kind, vertical), kind, generator:true };
    applyAssets(assets, { id: pending.id, mode: 'reference',
      pending: { target: pending, inputs: incoming, draftKey: target.id } });
  };
  const libraryDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!isLibraryDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    const current = docRef.current;
    const result = readLibraryDrag(event.dataTransfer, current, projects);
    if (!result) { setNotice('素材已变化，请重新选择。'); return; }
    const {project, node} = result;
    const element = event.target as Element;
    const source = { ...node, origin: {projectId:project.id,nodeId:node.id,title:project.title} };
    if (element.closest('.studio-composer-anchor')) {
      const kind = current.drafts?.[active?.id || 'general']?.kind ?? (active && active.kind !== 'text' ? active.kind : 'video');
      applyAssets([source], referenceIntent(kind));
      return;
    }
    if (!element.closest('.studio-stage')) return;
    const card = element.closest<HTMLElement>('[data-node-id]');
    if (card) {
      const target = current.nodes.find(n => n.id === card.dataset.nodeId);
      if (target) attachLibraryAssets([source], target);
      return;
    }
    if (current.nodes.length >= 1000) { setNotice('画布已满，请在新项目中添加素材。'); return; }
    const point = screenToWorld(localPoint(event.clientX, event.clientY), current.view);
    const placed = {...source, id:uid(), group:undefined, generator:false, job:undefined, storyboardId:undefined,
      x:point.x - node.width / 2, y:point.y - node.height / 2};
    commit(d => ({...d, nodes:[...d.nodes, placed]}));
    setPanel(false); setSelectedSectionId(null); setSelected([placed.id]);
  };
  const assistantActions = useRef<AssistantActions>(null!);
  assistantActions.current = {
    close: () => setAssistant(false),
    batch: () => { setAssistant(false); setBatch(true); },
    add: plan => {
      const { created, next } = appendStoryboard(docRef.current, plan, vertical);
      const entry = record();
      addedDraftIds.current.set(entry, created.map(n => n.id));
      update({ ...next, view: safeFit(created) });
      setSelectedSectionId(null); setSelected([created[0].id]); setPanel(false);
      if (phone) setAssistant(false);
      setNotice(`已添加 ${created.length} 个分镜草稿，尚未生成视频。`);
    },
  };
  const labelMode = doc.drafts?.[active?.id || 'general'];
  const labels = useMemo(() => {
    const result = new Map<string, string>();
    if (!usesIncoming && !panel) return result;
    for (const [id, position] of editorReferencePositions(references, labelMode)) result.set(id, position.label);
    return result;
  }, [references, labelMode?.kind, labelMode?.videoMode, labelMode?.firstFrameId, labelMode?.lastFrameId, usesIncoming, panel]);
  const generate = async (options: GenerateOptions) => {
    if (importLock.current) { setNotice('参考素材仍在导入，请稍后再生成。'); return; }
    if (!guard()) return;
    const session = getAuthSession();
    if (!options.model || !options.prompt.trim()) { setNotice('请先填写提示词并选择模型。'); return; }
    if (active?.job?.status === 'running') { setNotice('这个节点正在生成，可以在其他节点继续创作。'); return; }
    const inputError = videoInputError(options, references, options.routingLimits);
    if (inputError) { setNotice(inputError); return; }
    let imageParams: Record<string, unknown> = {};
    try { if (options.kind === 'image') imageParams = canvasImageParameters(options); }
    catch (error) {setNotice(error instanceof Error ? error.message : '请检查图片参数');return;}
    const source = active;
    const target = source && source.kind === options.kind && (!source.src || source.generator) ? source
      : source ? nextNode(source, options.kind, vertical) : studioNode(options.kind, center());
    const capturedRefs = references.slice();
    const imageLimit = options.routingLimits?.maxImages ?? (options.kind === 'video' ? canvasVideoReferenceLimits(options.model)?.images : undefined) ?? 10;
    const imageRefs = frameReferences(options, capturedRefs).filter(n => n.kind === 'image' && n.src);
    if (imageRefs.length > imageLimit) { setNotice(`当前模式最多使用 ${imageLimit} 张参考图片，请移除多余连线。`); return; }
    if (options.kind === 'video' && options.videoMode === 'frames' && !(options.routingLimits ? options.routingLimits.firstFrame : /^(veo|wan3\.0)/i.test(options.model))) { setNotice('请选择支持首尾帧的模型。'); return; }
    const versions = [...(target.versions || [])];
    if (target.src && !versions.some(v => v.src === target.src)) versions.push(canvasVersion(target, target.src));
    // The request includes connected text and transport numbering. Keep both
    // out of history so restoring a version never prepends the text twice.
    const { inputPrompt = options.prompt, editorPrompt = inputPrompt, expectedCost, routingLimits, ...draft } = options;
    const promptDraft = {
      prompt: inputPrompt === editorPrompt ? undefined : inputPrompt,
      referenceBindings: draft.referenceBindings, namedReferences: draft.namedReferences,
      videoMode: draft.videoMode, firstFrameId: draft.firstFrameId, lastFrameId: draft.lastFrameId,
    };
    const result: CanvasNode = { ...target, versions, src: undefined, generator: true, text: editorPrompt, promptDraft, model: options.model, ratio: options.ratio, settings: { resolution: options.resolution, seconds: options.seconds, mjOptions:options.model === HUSS_MJ_MODEL ? options.mjOptions : undefined },
      title: source?.id === target.id ? target.title : options.kind === 'image' ? 'AI 图像' : options.kind === 'audio' ? 'AI 配音' : 'AI 视频', job: { status: 'running', requestId: options.kind === 'audio' ? undefined : uid(), expectedCount: options.kind === 'image' ? options.count || 1 : 1, message: '正在准备参考素材…' } };
    const exists = docRef.current.nodes.some(n => n.id === result.id);
    // Switching generation types creates a new output. Keep the exact sources
    // and order used by this request rather than linking the old generator.
    const sources = usesIncoming ? capturedRefs : selection;
    commit(d => ({ ...d, drafts: { ...d.drafts, [result.id]: { ...draft, prompt: inputPrompt } }, nodes: exists ? d.nodes.map(n => n.id === result.id ? result : n) : [...d.nodes, result],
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
      const includeVideo = options.kind === 'video' && (options.videoMode === 'edit' || options.videoMode === 'multimodal');
      const includeAudio = options.kind === 'video' && options.videoMode === 'multimodal';
      const originals = {
        images: options.kind === 'video' && options.videoMode === 'text' ? [] : imageRefs.map(n => n.src!),
        videos: includeVideo ? capturedRefs.filter(n => n.kind === 'video' && n.src).map(n => n.src!) : [],
        audios: includeAudio ? capturedRefs.filter(n => n.kind === 'audio' && n.src).map(n => n.src!) : [],
      };
      const otherChars = [...originals.videos, ...originals.audios].reduce((size, src) => size + src.length, 0);
      const maxBytes = referenceImageBudget(originals.images.length, otherChars);
      const direct = signedIn ? await prepareCanvasDirect(originals, options.model, maxBytes, normalizedImages.current, session, controller.signal) : undefined;
      const refs = direct?.images ?? [];
      if (!direct && originals.images.length) {
        // Keep remote downloads bounded and preserve the exact frame / mention order.
        for (let i = 0; i < imageRefs.length; i += 2) {
          if (controller.signal.aborted) return;
          if (!isCurrentAuthSession(session)) throw new Error('登录账号已变化，未提交任务。');
          refs.push(...await Promise.all(imageRefs.slice(i, i + 2).map(n => referenceDataUrl(n.src!, options.model, maxBytes))));
        }
      }
      if (controller.signal.aborted) return;
      if (!isCurrentAuthSession(session)) throw new Error('登录账号已变化，未提交任务。');
      const params = { canvasRequestId: result.job!.requestId, prompt: options.prompt, model: options.model, aspect_ratio: options.ratio, resolution: options.resolution,
        ...(direct ? {canvasR2Direct:true} : {}),
        ...(includeVideo ? {reference_videos: direct?.videos ?? originals.videos} : {}),
        ...(includeAudio ? {audio_urls: direct?.audios ?? originals.audios} : {}),
        reference_images: options.kind === 'video' && (options.videoMode === 'text' || options.videoMode === 'frames') ? undefined : refs.length ? refs : undefined,
        ...(options.kind === 'video' && options.videoMode === 'frames' ? { first_frame: refs[imageRefs.findIndex(n => n.id === options.firstFrameId)], last_frame: refs[imageRefs.findIndex(n => n.id === options.lastFrameId)] } : {}),
        ...(options.kind === 'image' ? imageParams : { video_length: options.seconds, expectedCost: options.expectedCost }) };
      submitted = true;
      await streamGeneration(options.kind, params, controller.signal, event => patch(n => applyGenerationEvent(n, event)));
      patch(n => n.job?.status === 'running' ? { ...n, job: { ...n.job, status: n.job.contentId || n.job.requestId ? 'running' : 'interrupted', message: '响应已结束，正在核实结果。可到生成记录查看。' } } : n);
    } catch (error: any) {
      if (!submitted || error.beforeSubmission) {
        patch(n => n.job?.contentId || n.job?.status === 'done' ? n : {
          ...n, job: { ...n.job!, requestId: undefined, status: 'error', message: publicGenerationError(error.message) },
        });
        return;
      }
      if (!controller.signal.aborted) patch(n => n.job?.status === 'done' ? n : { ...n, job: {
        ...n.job!, status: n.job?.contentId || n.job?.requestId ? 'running' : 'interrupted',
        message: `${publicGenerationError(error.message)}。${options.kind === 'audio' ? '请先到生成记录核实配音结果，再决定是否重试。' : '正在核实任务，避免重复提交。'}`,
      } });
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
        else {
          const pending = applyPendingGeneration(current,{status:data.status,metadata:meta});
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
      else if (node.kind === 'image') await downloadGeneratedImage(node.src,
        node.title + (node.src.startsWith('data:image/jpeg') ? '.jpg' : '.png'));
      else {
        const a = document.createElement('a');
        a.download = `${node.title}.${node.kind === 'audio' ? /audio\/(mpeg|mp3)/.test(node.src) ? 'mp3' : /audio\/ogg/.test(node.src) ? 'ogg' : /audio\/webm/.test(node.src) ? 'webm' : 'wav' : 'mp4'}`;
        // Use the same attachment endpoint as the video page: cross-origin download attributes are ignored by browsers.
        a.href = node.kind === 'video' && !/^(data:|blob:)/.test(node.src)
          ? `/api/video/download?url=${encodeURIComponent(node.src)}&filename=${encodeURIComponent(a.download)}` : node.src;
        a.target = '_blank'; a.rel = 'noopener noreferrer'; a.click();
        if (node.kind === 'video') window.dispatchEvent(new Event('video-download-requested'));
      }
    } catch (error: any) { setNotice(error.message || '下载失败，请重试'); }
  };
  const frameMenu = (node: CanvasNode, button: HTMLButtonElement) => {
    const rect = button.getBoundingClientRect();
    const anchor = localPoint(rect.left, rect.bottom + 6);
    setContext({...anchor, nodeId:node.id, framesOnly:true});
  };
  const cardPlayer = (id: string) => Array.from<HTMLVideoElement>(surface.current?.querySelectorAll('.studio-node video') ?? [])
    .find(video => video.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId === id);
  const openVideo = (node: CanvasNode, seek = false) => {
    const player = cardPlayer(node.id);
    if (player && !player.paused) player.pause();
    setPreviewTime(seek || player?.currentTime ? player?.currentTime ?? 0 : undefined);
    setFrameError('');
    setContext(null);
    setPreview(node);
  };
  const takeFrame = async (source: CanvasNode, action: FrameAction, previewVideo?: HTMLVideoElement) => {
    setContext(null);
    if (capturing.current || !source.src || source.kind !== 'video') return;
    const video = previewVideo ?? cardPlayer(source.id);
    if (action === 'current') {
      if (!previewVideo && (!video || (!video.currentTime && video.readyState < 2))) {
        openVideo(source, true);
        return;
      }
      if (video && !video.paused) video.pause();
    }
    const controller = new AbortController();
    capturing.current = controller;
    const projectId = docRef.current.id;
    const session = getAuthSession();
    const selectionAtStart = selectedRef.current;
    setFrameBusy(action);
    setFrameError('');
    setNotice('');
    try {
      const frame = await captureVideoFrame(source, action === 'continue' ? 'last' : action, {
        video, signal: controller.signal,
      });
      const current = docRef.current;
      if (controller.signal.aborted || !mounted.current || current.id !== projectId || !isCurrentAuthSession(session)) return;
      const live = current.nodes.find(node => node.id === source.id);
      if (!live || live.kind !== 'video' || live.src !== source.src || live.job?.status === 'running')
        throw new Error('原视频已更改或删除，未添加截图。');
      const {next, image, target} = createFrameNodes(current, live, action, frame, vertical,
        action === 'continue' ? getCachedVideoModels() : []);
      const focus = selectedRef.current === selectionAtStart;
      const entry = record();
      if (target) addedDraftIds.current.set(entry, [target.id]);
      if (focus) {
        const view = current.view;
        const last = target ?? image;
        const right = (last.x + last.width) * view.zoom + view.x;
        const bottom = (last.y + last.height) * view.zoom + view.y;
        if (right > workSize.width - 24 || bottom > workSize.height - 70 ||
            image.x * view.zoom + view.x < 16 || image.y * view.zoom + view.y < 60) {
          next.view = safeFit(target ? [image,target] : [live,image], size.width, size.height, !phone && library);
        }
        setSelected([last.id]);
        setSelectedSectionId(null);
        setPanel(!!target);
        if (phone) setLibrary(false);
      }
      update(next);
      if (previewVideo) { setPreview(null); setPreviewTime(undefined); }
      setNotice(target ? '已将尾帧设为下一段的首帧。填写提示词后再生成。'
        : '已添加图片「' + image.title + '」 · ' + frame.width + ' × ' + frame.height);
    } catch (error) {
      if (controller.signal.aborted || !mounted.current) return;
      const message = error instanceof Error ? error.message : '浏览器无法读取当前视频画面。';
      if (previewVideo) setFrameError(message);
      else setNotice(message);
    } finally {
      capturing.current = null;
      if (mounted.current) setFrameBusy(undefined);
    }
  };
  const nodeActions = useRef<CanvasNodeActions>(null!);
  nodeActions.current = {
    begin, beginLink, editNode, downloadNode, previewNode: setPreview, frameMenu, openHistory: setNodeHistory,
    select: (id, open) => { setSelected([id]); setSelectedSectionId(null); setPanel(open); },
    context: (event, node) => {
      if (suppressContextMenu.current || activeGesture === 'pan') { event.preventDefault(); event.stopPropagation(); suppressContextMenu.current = false; return; }
      event.stopPropagation(); if (isEditing(event.target)) return; event.preventDefault();
      if (!selectedIds.has(node.id)) setSelected(expandGroupIds(docRef.current.nodes, [node.id]));
      setSelectedSectionId(null); setContext({ ...localPoint(event.clientX, event.clientY), nodeId: node.id });
    },
    connectClick: (event, id) => {
      event.stopPropagation();
      if (suppressPortClick.current && event.detail !== 0) { suppressPortClick.current = false; return; }
      connect(id, event.currentTarget.classList.contains('port-out') ? 'out' : 'in');
    },
    startEdit: () => { textStart.current = docRef.current; },
    finishEdit: () => { if (textStart.current && textStart.current.nodes !== docRef.current.nodes) record(textStart.current); textStart.current = null; },
    titlePointerDown: (e, _id, isSelected) => {
      if (space || mode === 'hand' || e.button === 1 || e.button === 2) return;
      if (document.activeElement === e.currentTarget) { e.stopPropagation(); return; }
      e.preventDefault();
      titleCandidate.current = { input: e.currentTarget, pointer: e.pointerId, start: { x: e.clientX, y: e.clientY }, moved: false, wasSelected: isSelected };
    },
    textPointerDown: (event, id) => {
      if (space || mode === 'hand' || event.button === 1) begin(event);
      else if (event.shiftKey && document.activeElement !== event.target) begin(event, [id]);
      else if (event.button === 0 && event.currentTarget instanceof HTMLTextAreaElement && document.activeElement !== event.target
        && docRef.current.nodes.some(n => n.id === id && n.group)) {
        // A grouped note can be dragged by its body. A second click without
        // moving enters the textarea; subsequent pointer actions edit text.
        titleCandidate.current = { input: event.currentTarget, pointer: event.pointerId,
          start: { x: event.clientX, y: event.clientY }, moved: false, wasSelected: selectedIds.has(id) };
        begin(event, [id]);
      }
      else { event.stopPropagation(); setSelected([id]); setSelectedSectionId(null); }
    },
    pick: id => { setSelected([id]); setSelectedSectionId(null); openAssets({id, mode: 'fill'}); },
  };
  const groups = useMemo(() => {
    const grouped = new Map<string, CanvasNode[]>();
    for (const node of frames) if (node.group) { const group = grouped.get(node.group) || []; group.push(node); grouped.set(node.group, group); }
    return [...grouped].map(([id, nodes]) => ({ id, nodes, bounds: bounds(nodes) }));
  }, [frames]);
  const sections = useMemo(() => doc.sections ?? [], [doc.sections]);
  const selectedSection = sections.find(s => s.id === selectedSectionId);
  const sectionCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const section of sections) counts.set(section.id, nodesInSection(section, doc.nodes).length);
    return counts;
  }, [sections, doc.nodes]);
  const miniBounds = useMemo(() => bounds(doc.nodes, sections), [doc.nodes, sections]);
  const miniScale = Math.min(148 / Math.max(miniBounds.width, 1), 78 / Math.max(miniBounds.height, 1));
  // Buffer by world-space tiles in overview. Small pans then reuse the exact same card tree.
  // A little hysteresis avoids rebuilding hundreds of editors on every tiny pinch around 35%.
  const [smallScale, setSmallScale] = useState(doc.view.zoom < .35);
  const compactScale = doc.view.zoom < (smallScale ? .40 : .30);
  useLayoutEffect(() => { if (compactScale !== smallScale) setSmallScale(compactScale); }, [compactScale, smallScale]);
  const overview = compactScale && doc.nodes.length >= LARGE_BOARD_SIZE;
  // A move of the whole board has one visual displacement. Apply it once to the card
  // layer instead of forcing hundreds of style recalculations on each pointer sample.
  // Document positions, hit tests, the minimap and connections always use live coordinates.
  const moving = activeGesture === 'move' || activeGesture === 'section-move' ? gesture.current : null;
  const originals = moving && (moving.kind === 'section-move' || !snap)
    && doc.nodes.length >= LARGE_BOARD_SIZE && moving.originals.size === doc.nodes.length
    && doc.nodes.every(node => moving.originals.has(node.id)) ? moving.originals : undefined;
  const anchor = originals?.get(doc.nodes[0]?.id);
  const offset = anchor ? { x: doc.nodes[0].x - anchor.x, y: doc.nodes[0].y - anchor.y } : null;
  const { left, top, right, bottom } = cardViewport(doc.view, size, overview);
  const linkPreview = linkPointer && linkDrag.current ? previewLink(screenToWorld(linkPointer, doc.view), linkDrag.current.origin) : null;
  const menuSources = context?.link?.sourceIds ? batchSources(doc, context.link.sourceIds).sources : undefined;
  const menuOrigin = context?.link?.id ? doc.nodes.find(n => n.id === context.link?.id) : undefined;
  const disabledReason = (kind: NodeKind) => {
    if (!context?.link) return '';
    if (menuSources) return menuSources.length ? incompatibleInput(menuSources, {kind}) : '请先添加可用的参考素材';
    if (!menuOrigin) return '原节点已移除';
    return context.link.side === 'in' ? connectionError({kind}, menuOrigin) : connectionError(menuOrigin, {kind});
  };
  const addLinkedNode = (kind: NodeKind) => {
    if (!context || disabledReason(kind)) return;
    const link = context.link;
    if (!link) { add(kind, screenToWorld(context, doc.view)); return; }
    const current = docRef.current;
    setContext(null); setConnecting(null);
    if (current.nodes.length >= 1000 || current.edges.length >= 5000) { setNotice('画布节点或连线数量已达上限。'); return; }
    const node = { ...studioNode(kind, link.at), generator: kind !== 'text' };
    node.x = link.at.x - (vertical ? node.width / 2 : link.side === 'in' ? node.width : 0);
    node.y = link.at.y - (vertical ? link.side === 'in' ? node.height : 0 : node.height / 2);
    if (link.sourceIds) {
      if (kind !== 'text') createFromSelection(link.sourceIds, kind, node);
      return;
    }
    if (!link.id || !current.nodes.some(n => n.id === link.id)) return;
    const from = link.side === 'out' ? link.id : node.id, to = link.side === 'out' ? node.id : link.id;
    markLink(from, to);
    const entry = record();
    addedDraftIds.current.set(entry, [node.id]);
    update({ ...current, nodes: [...current.nodes, node], edges: [...current.edges, { id: uid(), from, to }] });
    setSelected([node.id]); setPanel(kind !== 'text');
  };
  const linkMoving = Boolean(linkPreview);
  const linkTo = linkPreview?.target;
  const linkValid = linkPreview?.valid;
  const storySources = useMemo(() => {
    if (overview || !doc.nodes.some(n => n.storyboardId && !n.src && !n.job)) return;
    const byId = new Map<string, CanvasNode>(doc.nodes.map(n => [n.id, n]));
    const sources = new Map<string, {count:number; image?:string}>();
    for (const {from, to} of doc.edges) {
      if (!byId.get(to)?.storyboardId) continue;
      const input = byId.get(from);
      const item = sources.get(to) || {count:0, image:undefined};
      item.count++;
      if (input?.kind === 'image' && input.src) item.image ??= input.src;
      sources.set(to, item);
    }
    return sources;
  }, [overview, doc.nodes, doc.edges]);
  const storyDrafts = storySources && doc.drafts;
  const cards = useMemo(() => {
    const a = {x: left, y: top}, b = {x: right, y: bottom};
    const single = selectedIds.size === 1;
    return doc.nodes.filter(n => intersects(n, a, b) || (single && selectedIds.has(n.id))).map(node => {
      const isSelected = selectedIds.has(node.id);
      const original = originals?.get(node.id);
      const card = !original ? node : original.job === node.job && original.src === node.src &&
        original.versions === node.versions && original.title === node.title && original.text === node.text
        ? original : { ...node, x: original.x, y: original.y };
      const isStory = node.storyboardId && !node.job && !node.src;
      const source = isStory ? storySources?.get(node.id) : undefined;
      const draft = isStory ? storyDrafts?.[node.id] : undefined;
      return <CanvasNodeCard key={node.id} phone={phone} vertical={vertical} overview={overview && !(single && isSelected)}
        mediaRatio={sizes.get(node.src)?.ratio} reportSize={report}
        incomingConnected={connected.inputs.has(node.id)} outgoingConnected={connected.outputs.has(node.id)}
        storyImage={source?.image} storyCount={source?.count} storyText={draft?.prompt} storySeconds={draft?.seconds}
        referenceLabel={labels.get(node.id)} node={card} isSelected={isSelected}
        incomingReady={Boolean(connecting || linkMoving)} outgoingReady={connecting?.id === node.id || linkMoving}
        linkState={linkTo === node.id ? linkValid ? 'valid' : 'invalid' : ''} actions={nodeActions}/>;
    });
  }, [storySources, storyDrafts, doc.nodes, left, top, right, bottom, selectedIds, phone, vertical, overview, originals, labels, connecting, linkMoving, linkTo, linkValid, sizes, report, connected]);
  let gridWorld = 24;
  while (gridWorld * doc.view.zoom < 17) gridWorld *= 2;
  while (gridWorld * doc.view.zoom > 38) gridWorld /= 2;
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
  const composerStyle = composerPosition(workSize, library, phone, active, doc.view, composerHeight);
  const selBounds = useMemo(() => selection.length ? bounds(selection) : null, [selection]);
  // Media slots can be much wider than the rendered cards. Only the visible
  // rectangles belong in the selection outline; keep layout/section bounds intact.
  const visibleBounds = useMemo(() => selection.length > 1 ? bounds(selection.map(frameFor)) : null, [selection, frameFor]);
  const selectionPort: SelectionPort = { selectionOnly: true, side: 'out', sourceIds: selectedIds };
  const zoom = doc.view.zoom;
  const overlay = useMemo(() => visibleBounds && !panel
    ? selectionOverlay(visibleBounds, frames, doc.view, overview, vertical)
    : null, [visibleBounds, frames, doc.view, overview, vertical, panel]);
  const toolbarBounds = active ? frameFor(active) : visibleBounds;
  const selCenterX = toolbarBounds ? (toolbarBounds.x + toolbarBounds.width / 2) * zoom + doc.view.x : size.width / 2;
  const mjClearance = active && mjImages.length === 4 ? 136 : 0;
  const halfToolbar = active ? (active.kind === 'video' && active.src ? 224 : 192) : Math.min(370, size.width / 2 - 16);
  const minToolbarLeft = (library ? 335 : 16) + halfToolbar;
  const selToolbarLeft = clamp(selCenterX, Math.min(minToolbarLeft, workSize.width / 2 + (library ? 156 : 0)), workSize.width - 16 - halfToolbar);
  const selToolbarTop = toolbarBounds ? selectionToolbarTop(toolbarBounds, doc.view, size.height, mjClearance) : 84;
  const secCenterX = selectedSection ? (selectedSection.x + selectedSection.width / 2) * doc.view.zoom + doc.view.x : size.width / 2;
  const halfSection = Math.min(size.width / 2 - 14, 345);
  const secToolbarLeft = clamp(secCenterX, halfSection + 14, workSize.width - halfSection - 14);
  const secToolbarTop = selectedSection ? selectionToolbarTop(selectedSection, doc.view, size.height) : 84;
  const dropTargetSectionId = activeGesture === 'move' && selBounds
    ? sections.find(s => {
        const cx = selBounds.x + selBounds.width / 2, cy = selBounds.y + selBounds.height / 2;
        return cx >= s.x && cx <= s.x + s.width && cy >= s.y && cy <= s.y + s.height;
      })?.id
    : undefined;
  // The temporary mobile reframe should not leave a tiny overview after the bottom sheet closes.
  const phoneFrame = useRef<{ id: string; before: CanvasDocument['view']; focused: CanvasDocument['view'] } | null>(null);
  const closeComposer = () => {
    if (focusSession) { exitFocus(); return; }
    const frame = phoneFrame.current;
    const current = docRef.current;
    if (phone && frame && frame.id === active?.id && current.view === frame.focused) {
      update({ ...current, view: frame.before });
    }
    setPanel(false);
  };
  const focusActive = (force = true) => {
    if (!active) return;
    const height = composerElement.current?.getBoundingClientRect().height || composerHeight;
    const current = docRef.current;
    const view = focusForComposer(workSize, library, phone, active, current.view, height, force, usesIncoming ? references : []);
    if (view !== current.view) {
      if (phone && !force) {
        const { x, y, zoom } = current.view;
        const visible = active.x * zoom + x >= 8 && active.y * zoom + y >= 72
          && (active.x + active.width) * zoom + x <= size.width - 8
          && (active.y + active.height) * zoom + y <= size.height - 100;
        phoneFrame.current = { id: active.id, before: visible ? current.view : safeFit([active]), focused: view };
      }
      update({ ...current, view });
    }
  };
  useLayoutEffect(() => {
    // Only reframe on entry, when switching nodes or layout. Typing, zooming and dragging stay independent.
    phoneFrame.current = null;
    if (panel && active && !focusSession) focusActive(false);
  }, [panel, active?.id, phone, library, assistant]);
  const highlighted = highlightId && panel ? references.find(n => n.id === highlightId) : undefined;
  const highlightFrame = highlighted && frameFor(highlighted);
  const contextNode = context?.nodeId ? doc.nodes.find(n => n.id === context.nodeId) : undefined;
  const videoActions = contextNode?.kind === 'video' && contextNode.src && contextNode.job?.status !== 'running' &&
    <FrameButtons menu busy={frameBusy} onAction={action => void takeFrame(contextNode, action)}/>;
  const historyNode = nodeHistory ? doc.nodes.find(n => n.id === nodeHistory) : undefined;
  const twoSelectedImages = selection.filter(n => n.kind === 'image' && n.src);
  const isGrouped = Boolean(selection[0]?.group && selection.every(n => n.group === selection[0].group));
  const layoutSelection = (layout: 'grid' | 'smart') => {
    const current = docRef.current;
    const nodes = arrangeSelection(current.nodes, selected, layout);
    if (nodes !== current.nodes) commit(d => ({ ...d, nodes }));
  };
  const saveToProject = (project: CanvasDocument) => {
    setContext(null);
    if (project.id === doc.id || !selection.length) return;
    const clip = captureNodes(docRef.current, selected);
    const b = bounds(project.nodes, project.sections), source = bounds(clip.nodes);
    const at = project.nodes.length || project.sections?.length
      ? { x: b.x + b.width + 100 + source.width / 2, y: b.y + source.height / 2 }
      : screenToWorld({x: workSize.width / 2, y: workSize.height / 2}, project.view);
    const result = pasteNodes(project, clip, at);
    if (!result.ids.length) { setNotice('目标画布容量不足，未复制素材。'); return; }
    onChange({ ...result.document, updatedAt: Date.now() });
    setNotice(`已将 ${result.ids.length} 个节点和选区内的连线复制到「${project.title}」。`);
  };
  const editMenu = context && !context.link && <CanvasEditMenu key={context.nodeId || 'blank'}
    onCopy={contextNode ? copyFromMenu : undefined} onDuplicate={contextNode ? duplicate : undefined}
    pasteCount={clipboard?.data.nodes.length ?? 0} onPaste={clipboard ? () => insertCopies(clipboard.data, context) : undefined}
    destinations={projects.filter(p => p.id !== doc.id)} onSaveTo={contextNode ? saveToProject : undefined}
    onUndo={!running && history.past.length ? () => { setContext(null); undo('undo'); } : undefined}
    onRedo={!running && history.future.length ? () => { setContext(null); undo('redo'); } : undefined} />;

  return <main data-focus-edit={focusSession ? true : undefined} data-library={library || undefined} data-assistant={assistant || undefined} data-editing={phone && panel || undefined} data-composing={panel || undefined} data-has-content={!!doc.nodes.length || !!sections.length || undefined} data-theme={dark ? 'dark' : 'mood'}
    className={`studio-shell studio-node-first studio-redesign ${dark ? 'studio-dark' : ''}`}>
    {focusSession && <button className="board-exit-focus" onClick={exitFocus} aria-label="退出聚焦编辑"><X size={16}/>退出聚焦 <kbd>Esc</kbd></button>}
    <StudioControls title={doc.title} status={status} onSync={onSync} projectsOpen={projectMenu} onProjects={() => setProjectMenu(v => !v)}
      assistant={assistant} onAssistant={() => {
        if (!assistant && !sideBySide) setLibrary(false);
        setAssistantVisited(true);
        setAssistant(!assistant);
      }}
      phone={phone} dark={dark} panel={panel} hasSelection={!!selection.length || !!selectedSection} library={library}
      importing={importing} snap={snap} connections={showConnections} mode={space ? 'hand' : mode} zoom={doc.view.zoom}
      canUndo={!!history.past.length && !running} canRedo={!!history.future.length && !running}
      onAdd={kind => add(kind)} onTool={tool => {
        setMode(mode === 'section' && tool === 'section' ? 'select' : tool);
        if (tool === 'section') { setSelected([]); setPanel(false); }
      }}
      onZoom={zoomBy} onFitSelection={fitSelection}
      onUndo={undo} onFit={() => fit()} onTheme={() => {setDark(!dark); localStorage.setItem('canvas-theme', dark ? 'light' : 'dark');}}
      onMoreNodes={() => {
        setPanel(false);
        setConnecting(null);
        setContext(context && !context.nodeId && !context.link ? null : {x: library ? 412 : 92, y: Math.max(80, size.height / 2 - 168)});
      }}
      onAssets={() => {setAssetIntent(null);setAssetBrowser(true);}} onExport={exportBackup} onCreate={() => setPanel(v => !v)}
      onBatch={() => setBatch(true)} onSnap={() => setSnap(v => !v)} onConnections={() => setShowConnections(v => !v)}
      onImport={() => fileInput.current?.click()} onLibrary={() => openLibrary(!library)} onHelp={() => setHelp(true)}
    />
    <div className="studio-body">
      <div className="studio-stage-wrap" onDropCapture={libraryDrop} onDragOverCapture={event => {
        if (isLibraryDrag(event.dataTransfer)) {event.preventDefault(); event.dataTransfer.dropEffect = 'copy';}
      }}>
        <div ref={surface} className={`studio-stage ${space || mode === 'hand' ? 'is-hand' : ''} ${mode === 'box' ? 'is-box-mode' : ''} ${mode === 'section' ? 'is-section-mode' : ''} ${alt ? 'is-alt' : ''} ${activeGesture === 'pan' ? 'is-panning' : ''} ${activeGesture === 'move' || activeGesture === 'section-move' ? 'is-moving-node' : ''} ${connecting ? 'is-connecting' : ''}`} aria-label="无限画布编辑区"
          tabIndex={-1} onPointerLeave={() => { cursor.current = null; }}
          style={{ backgroundSize: `${gridScreen}px ${gridScreen}px`, backgroundPosition: `${gridOffsetX}px ${gridOffsetY}px` }}
          onDoubleClick={event => {
            if (!focusSession && event.target === event.currentTarget && mode === 'select' && !space) setContext(localPoint(event.clientX, event.clientY));
          }}
          onPointerDownCapture={trackVideoPress}
          onPointerDown={event => { if (!focusSession) begin(event); }} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
          onContextMenu={event => {
            if (focusSession) { if (!isEditing(event.target)) event.preventDefault(); return; }
            if (suppressContextMenu.current || activeGesture === 'pan') { event.preventDefault(); suppressContextMenu.current = false; return; }
            if (isEditing(event.target)) return;
            event.preventDefault();
            setContext(localPoint(event.clientX, event.clientY));
          }}

          onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); void importFiles(Array.from(event.dataTransfer.files), screenToWorld(localPoint(event.clientX, event.clientY), doc.view)); }}>
          {overlay && <div className="board-selection-frame" data-testid="selection-frame" style={overlay.frame}>
            <button type="button" className="board-selection-plus" style={overlay.handle} data-board-add aria-label="从选区批量连线"
              title="拖到图像、视频或音频生成节点，或拖到空白处新建" aria-haspopup="menu" aria-expanded={!!context?.link?.selectionOnly}
              onPointerDown={e => beginLinkDrag(e, selectionPort)}
              onKeyDown={e => { if (e.code === 'Space') e.stopPropagation(); }}
              onClick={e => {
                e.stopPropagation();
                if (suppressPortClick.current && e.detail !== 0) { suppressPortClick.current = false; return; }
                const x = overlay.frame.left + overlay.handle.left + 22, y = overlay.frame.top + overlay.handle.top;
                setConnecting(null); setNotice('');
                setContext({ x, y, link: { ...selectionPort, at: screenToWorld({ x: x + 56, y }, doc.view) } });
              }}>
              <Plus size={16} aria-hidden="true" />
            </button>
          </div>}
          <div className="studio-world" data-overview={doc.view.zoom < .5 || undefined} data-small-nodes={phone && doc.view.zoom < .76 || undefined} style={{ transform: `translate(${doc.view.x}px, ${doc.view.y}px) scale(${doc.view.zoom})` }}>
            {sections.map(sec => {
              const insideCount = sectionCounts.get(sec.id) ?? 0;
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
            {groups.map(g => {
              const b = g.bounds;
              return <div key={g.id} className="studio-group" style={{ left: b.x - 20, top: b.y - 65, width: b.width + 40, height: b.height + 85 }}>
                <button type="button" onPointerDown={e => begin(e, g.nodes.map(n => n.id))} onClick={e => {
                  if (e.detail !== 0) return;
                  setPanel(false); setSelectedSectionId(null); setSelected(g.nodes.map(n => n.id));
                }}><Frame size={13} /> 素材分组 · {g.nodes.length} 项</button>
              </div>;
            })}
            <CanvasConnections vertical={vertical} nodes={frames} edges={doc.edges} view={doc.view} viewport={size} visible={showConnections || Boolean(linkPreview)} color={dark ? '#777e98' : '#899775'} activeTargetId={active?.id}/>
            {selectedEdge && <svg className="studio-connections" aria-label="已选中的连线">
              <path className="board-selected-edge" vectorEffect="non-scaling-stroke" d={selectedEdge.path}/>
            </svg>}
            <svg className="studio-connections" aria-label="正在连接素材">
              {linkPreview?.paths.map(path => <path key={path.id} className={`studio-link-preview ${linkPreview.target && !linkPreview.valid ? 'invalid' : ''}`}
                data-testid="connection-preview" d={connectionPath(path.from, path.to, vertical)} />)}
            </svg>
            <div className="studio-card-layer" style={offset ? {transform: `translate(${offset.x}px,${offset.y}px)`} : undefined}>{cards}</div>
            {highlighted && <>
              {active && usesIncoming && <svg className="studio-connections studio-ref-trace" aria-hidden="true">
                <path d={connectionPath(portPoint(highlighted,'out'), portPoint(active,'in'), vertical)} />
              </svg>}
              <div aria-hidden="true" className="studio-ref-outline" style={{left: highlightFrame.x, top: highlightFrame.y, width: highlightFrame.width, height: highlightFrame.height}}/>
            </>}
          </div>
          {!doc.nodes.length && !sections.length && mode !== 'section' && !panel && <CanvasWelcome phone={phone} importing={importing}
            onCreate={kind => add(kind)} onImport={() => fileInput.current?.click()} onTemplate={useTemplate} />}
          {mode === 'section' && !sectionDraft && <div className="studio-mode-banner" data-canvas-ui>{phone ? '单指拖动画出分区，轻点创建标准分区' : <>在画布上按住左键拖拽划定区域（单击创建标准大小）· 按 <kbd>Esc</kbd> 退出</>}</div>}
          {marquee && <div className="studio-marquee" style={{ left: Math.min(marquee.a.x, marquee.b.x), top: Math.min(marquee.a.y, marquee.b.y), width: Math.abs(marquee.a.x - marquee.b.x), height: Math.abs(marquee.a.y - marquee.b.y) }} />}
        </div>
        {selectedSection && !selection.length && <div className="studio-selection-bar studio-context-toolbar studio-section-toolbar" data-canvas-ui role="toolbar" aria-label="所选分区操作" style={{ left: secToolbarLeft, top: secToolbarTop }}>
          <span className="studio-sel-count" title={selectedSection.title}>{selectedSection.title}</span>
          <button type="button" className="studio-ctx-chip" onClick={() => layoutSection(selectedSection.id)}
            disabled={(sectionCounts.get(selectedSection.id) ?? 0) < 2}
            title={(sectionCounts.get(selectedSection.id) ?? 0) < 2 ? '分区内至少需要两个节点' : '按节点大小自动换行，整理当前分区'}>
            <LayoutGrid size={14}/>一键排列
          </button>
          <div className="studio-color-dots" role="group" aria-label="分区主题色">
            {SECTION_COLORS.map(c => <button key={c.id} type="button" className={`studio-color-dot ${selectedSection.color === c.id ? 'active' : ''}`} style={{ '--dot-color': c.hex } as any} aria-label={`分区颜色 ${c.label}`} title={c.label} onClick={() => { record(); editSection(selectedSection.id, { color: c.id }); }} />)}
          </div>
          <span className="studio-bar-sep" />
          <button className="studio-ctx-chip" onClick={() => update({ ...docRef.current, view: safeFit([], size.width, size.height, library, [selectedSection]) })}><Maximize size={13} />聚焦分区</button>
          {(sectionCounts.get(selectedSection.id) ?? 0) > 0 && <button className="studio-ctx-chip" onClick={() => fitSectionToContent(selectedSection.id)}><Scan size={13} />贴合内容</button>}
          <button onClick={() => duplicateSectionById(selectedSection.id)} aria-label="复制分区" title="复制整块分区及内部卡片"><Copy size={14} /></button>
          <button onClick={() => removeSection(selectedSection.id, false)} aria-label="移除分区框" title="仅移除分区边框，保留内部素材">解散框</button>
          {(sectionCounts.get(selectedSection.id) ?? 0) > 0 && <button className="studio-ctx-danger" onClick={() => removeSection(selectedSection.id, true)} aria-label="连同内容删除" title="删除分区及内部素材"><Trash2 size={14} /></button>}
        </div>}
        {!!selection.length && !panel && <div className={`board-selection ${phone ? 'board-dock' : ''}`} data-canvas-ui role="toolbar"
          aria-label="所选素材操作" style={phone ? undefined : { left: selToolbarLeft, top: selToolbarTop }}>
          <button className="board-primary" aria-label="创作" onClick={() => setPanel(true)}>
            {active ? <PencilLine size={17}/> : <Sparkles size={17}/>}{active ? phone ? '继续创作' : '编辑创作' : '创作'}
          </button>
          {active?.src && <button onClick={() => void downloadNode(active)} aria-label="下载素材" title="下载到本地"><Download size={16}/>下载</button>}
          {active?.kind === 'video' && active.src && active.job?.status !== 'running' &&
            <button className="studio-frame-trigger" aria-label="截帧与续拍" aria-haspopup="menu" title="截帧与续拍"
              onClick={event => frameMenu(active, event.currentTarget)}><Camera size={16}/>截帧</button>}
          {active && <>
            <hr/>
            <button aria-label="＋ 连接下一步" onClick={() => {
              const node = { ...nextNode(active, 'image', vertical), generator: true };
              commit(d => ({ ...d, nodes: [...d.nodes, node], edges: [...d.edges, { id: uid(), from: active.id, to: node.id }] }));
              setSelected([node.id]); setPanel(true);
            }}><Link2 size={16}/>{phone ? '连接' : '连接下一步'}</button>
          </>}
          {!active && <>
            <span>{selection.length} 项已选</span>
            {selection.some(readySource) && (
              <button className="board-quick-video" type="button" aria-label="新建视频并连线" title="新建视频并连线" onClick={() => createFromSelection(selectedIds)}>
                <Video size={15}/><span>新建视频并连线</span>
              </button>
            )}
            <MultiSelectionActions selection={selection} grouped={isGrouped} above={phone || selToolbarTop > size.height / 2}
              onGroup={group} onUngroup={ungroup} onLayout={layoutSelection} onNotice={setNotice} />
            {!phone && connectableTargets.some(n => n.kind === 'video') && <select className="studio-batch-connect" aria-label="批量连接到视频节点" value="" onChange={e => connectSelection(e.target.value)}>
              <option value="" disabled>连接到视频…</option>
              {connectableTargets.filter(n => n.kind === 'video').map(n => <option key={n.id} value={n.id} disabled={n.job?.status === 'running'}>{n.title}{n.job?.status === 'running' ? '（生成中）' : ''}</option>)}
            </select>}
            {twoSelectedImages.length === 2 && !phone && <button aria-label="并排对比这两张图" title="并排对比这两张图" onClick={() => setCompare(twoSelectedImages)}><Layers3 size={15}/></button>}
          </>}
          <SelectionMore key={active?.id || 'multiple'} phone={phone} above={phone || selToolbarTop > size.height / 2}>
            {twoSelectedImages.length === 2 && phone && <button onClick={() => setCompare(twoSelectedImages)}><Layers3 size={15}/>并排对比这两张图</button>}
            {active?.src && <button onClick={() => active.kind === 'video' ? openVideo(active) : setPreview(active)}><Maximize size={15}/>预览素材</button>}
            {active?.kind === 'image' && active.src && <>
              <button onClick={() => continueCreation('image')}><Sparkles size={15}/>继续修改</button>
              <button onClick={() => continueCreation('video')}><Video size={15}/>生成视频</button>
              <button onClick={() => setImageTools(active)}><Crop size={15}/>裁剪 / 旋转</button>
            </>}
            {active?.kind === 'video' && active.src && <button onClick={editVideo}><Video size={15}/>编辑视频 · 保留原片</button>}
            {active && <button onClick={() => setNodeHistory(active.id)}><HistoryIcon size={15}/>节点历史 · {active.versions?.length || 0}</button>}
            <button onClick={wrapSelectionInSection}><Frame size={15}/>划为分区</button>
            <button onClick={duplicate} title="复制 Ctrl / ⌘ D"><Copy size={15}/>复制所选</button>
            {selection.length > 1 && connectableTargets.length > 0 && <select className="studio-batch-connect" aria-label="批量连接到生成节点" value="" onChange={e => connectSelection(e.target.value)}>
              <option value="" disabled>连接到已有节点…</option>
              {connectableTargets.map(n => <option key={n.id} value={n.id} disabled={n.job?.status === 'running'}>{kindNames[n.kind]} · {n.title}</option>)}
            </select>}
            {!isGrouped && selection.some(n => n.group) && <button onClick={ungroup}><Frame size={15}/>取消分组</button>}
            {active && selectedHasEdges && <button onClick={() => commit(d => ({ ...d, edges: d.edges.filter(e => e.from !== active.id && e.to !== active.id) }))}><Link2 size={15}/>断开素材连线</button>}
            <button className="board-delete" onClick={remove} disabled={selection.every(n => n.job?.status === 'running')} title="删除，可撤销"><Trash2 size={15}/>删除所选</button>
          </SelectionMore>
        </div>}
        {phone && (library || assistant) && <button type="button" data-canvas-ui className="story-shade" aria-label="收起侧栏" onClick={() => {setLibrary(false); setAssistant(false);}}/>}
        {assistantVisited && <StoryboardAssistant visible={assistant} migration={notifySourceMigration} nodeCount={doc.nodes.length} documentRef={docRef} selection={selected} title={active?.title} actions={assistantActions}/>}
        {library && <ProjectLibrary document={doc} projects={projects} selected={active} phone={phone} references={references} importing={importing}
          targetKind={active && doc.drafts?.[active.id]?.kind} onClose={()=>setLibrary(false)} onFocus={focusNode} onReuse={reuse}
          onReferenceMany={assets => attachLibraryAssets(assets)}
          onReference={(p,n)=>attachLibraryAssets([{...n,origin:{projectId:p.id,nodeId:n.id,title:p.title}}])}
          onMove={(id,folder)=>commit(d=>({...d,nodes:d.nodes.map(n=>n.id===id?{...n,assetFolder:folder}:n)}))} onCreateFolder={name=>update({...docRef.current,assetFolders:[...new Set([...(docRef.current.assetFolders||[]),name])].slice(0,100)})} onUpload={(files,folder)=>void importFiles(files,center(),undefined,folder)} onDownload={n=>void downloadNode(n)}/>}
        {context && <div className="studio-context" data-canvas-ui role="menu" aria-label={context.framesOnly ? '截帧与续拍' : contextNode ? '节点操作' : context.link ? '添加并连接节点' : '添加节点'} style={{ left: clamp(context.x, 8, Math.max(8, size.width - 246)), top: clamp(context.y, 8, Math.max(8, size.height - (context.framesOnly ? 210 : phone ? 440 : 386))) }}>
          {context.framesOnly ? contextNode && <>
            <p className="studio-context-title">{contextNode.title}</p>
            {videoActions}
            <button role="menuitem" onClick={() => openVideo(contextNode)}><Maximize size={15}/>预览素材</button>
          </> : contextNode && selection.length > 1 ? <>
            <p className="studio-context-title">已选中 {selection.length} 项</p>
            {selection.some(readySource) && <button role="menuitem" onClick={() => createFromSelection(selectedIds)}><Video size={15}/>新建视频并连线</button>}
            {editMenu}
            <button role="menuitem" onClick={() => { setContext(null); void downloadSelection(selection, setNotice); }}><Download size={15}/>批量下载</button>
            {!isGrouped && <button role="menuitem" onClick={() => { group(); setContext(null); }}><Frame size={15}/>编组</button>}
            {selection.some(n => n.group) && <button role="menuitem" onClick={() => { ungroup(); setContext(null); }}><Frame size={15}/>取消编组</button>}
            <button role="menuitem" onClick={() => { fitSelection(); setContext(null); }}><Maximize size={15}/>缩放至选中项</button>
            <button role="menuitem" disabled={selection.every(n => n.job?.status === 'running')} onClick={() => { remove(); setContext(null); }}><Trash2 size={15}/>删除所选</button>
          </> : contextNode ? <>
            <p className="studio-context-title">{contextNode.title}</p>
            {videoActions}
            {editMenu}
            <button role="menuitem" disabled={!selectedHasEdges} onClick={() => showRelated(contextNode)}><Link2 size={15}/>查看引用节点</button>
            <button role="menuitem" onClick={focusEditor}><Maximize size={15}/>进入聚焦编辑视图<kbd aria-hidden="true">{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'}+Shift+F</kbd></button>
            {contextNode.kind === 'text' && <button role="menuitem" disabled={!contextNode.text.trim()} onClick={() => { setContext(null); void downloadSelection([contextNode], setNotice); }}><Download size={15}/>下载文本</button>}
            <button role="menuitem" onClick={() => {
              const targetId = contextNode.id;
              setSelected([targetId]);
              setContext(null);
              window.requestAnimationFrame(() => {
                const input = document.querySelector<HTMLInputElement>(`[data-node-id="${CSS.escape(targetId)}"] input[aria-label="素材名称"]`);
                if (input) { input.focus(); input.select(); }
              });
            }}><PencilLine size={15}/> 重命名</button>
            <button role="menuitem" onClick={() => { const node = { ...nextNode(contextNode, contextNode.kind, vertical), generator: contextNode.kind !== 'text' }; commit(d => ({ ...d, nodes: [...d.nodes, node] })); setSelected([node.id]); setContext(null); setPanel(node.kind !== 'text'); }}><Plus size={15}/> 克隆空节点</button>
            {contextNode.kind !== 'text' && <button role="menuitem" onClick={() => { setPanel(true); setContext(null); }}><Sparkles size={15}/> 打开创作面板</button>}
            {contextNode.src && <><hr/><button role="menuitem" onClick={() => { contextNode.kind === 'video' ? openVideo(contextNode) : setPreview(contextNode); setContext(null); }}><Maximize size={15}/> 预览素材</button><button role="menuitem" onClick={() => { void downloadNode(contextNode); setContext(null); }}><Download size={15}/> 下载素材</button></>}
            {!!contextNode.versions?.length && <button role="menuitem" onClick={() => { setNodeHistory(contextNode.id); setContext(null); }}><Layers3 size={15}/> 生成历史</button>}
            {doc.edges.some(e => e.from === contextNode.id || e.to === contextNode.id) && <button role="menuitem" onClick={() => { commit(d => ({ ...d, edges: d.edges.filter(e => e.from !== contextNode.id && e.to !== contextNode.id) })); setContext(null); }}><Link2 size={15}/> 断开连线</button>}
            <hr/><button role="menuitem" className="studio-context-danger" disabled={contextNode.job?.status === 'running'} onClick={() => { remove(); setContext(null); }}><Trash2 size={15}/> 删除节点</button>
          </> : <>
          {context.link && <p className="studio-context-title">{menuSources ? `将连接 ${menuSources.length} 项素材` : context.link.side === 'in' ? '添加上游节点' : '添加下游节点'}</p>}
          {editMenu}
          {!context.link && <button role="menuitem" disabled={importing} onClick={() => { importAt.current = screenToWorld(context, doc.view); setContext(null); fileInput.current?.click(); }}><Upload size={15}/> 上传素材</button>}
          {(context.link?.sourceIds ? generatorKinds : (['text', ...generatorKinds] as const)).map(kind => {
            const Icon = iconFor(kind), reason = disabledReason(kind);
            const label = kind === 'text' ? '添加文字' : `添加${kindNames[kind]}节点`;
            return <button role="menuitem" key={kind} aria-label={label} disabled={!!reason} title={reason || label}
              onClick={() => addLinkedNode(kind)}>
              <Icon size={15} /><span>{label}{reason && <small>{reason}</small>}</span>
            </button>;
          })}
          {!context.link && <><hr/><button role="menuitem" onClick={() => { const at = screenToWorld(context, doc.view); const nextIdx = (docRef.current.sections?.length || 0) + 1; const sec = newSection({ x: at.x - 40, y: at.y - 40 }, { width: 680, height: 460 }, nextIdx); commit(d => ({ ...d, sections: [...(d.sections || []), sec] })); setSelected([]); setSelectedSectionId(sec.id); setContext(null); }}><Frame size={15}/> 在此添加分区</button><button role="menuitem" onClick={() => { setAssetIntent(null); setAssetBrowser(true); setContext(null); }}><FolderOpen size={15}/> 生成资产库</button><button role="menuitem" onClick={() => { setBatch(true); setContext(null); }}><LayoutGrid size={15}/> 批量创建节点</button></>}
          {!context.link && <button role="menuitem" onClick={() => { fit(); setContext(null); }}><Maximize size={15} /> 查看全部素材</button>}<button role="menuitem" onClick={() => { setContext(null); setConnecting(null); }}><X size={15} /> 关闭菜单</button></>}</div>}
        <div className="studio-navigation">
          {(!!doc.nodes.length || !!sections.length) && <div className="studio-minimap" data-canvas-ui title="点击或拖动定位画布"
            onPointerDown={e => { if (e.button !== 0) return; e.stopPropagation(); minimapDrag.current = e.pointerId; e.currentTarget.setPointerCapture(e.pointerId); scrubMinimap(e); }}
            onPointerMove={e => { if (minimapDrag.current === e.pointerId) scrubMinimap(e); }}
            onPointerUp={e => { flushInteraction(); if (minimapDrag.current === e.pointerId) minimapDrag.current = null; }}
            onPointerCancel={() => { flushInteraction(); minimapDrag.current = null; }}
            onLostPointerCapture={() => { flushInteraction(); minimapDrag.current = null; }}
          ><svg viewBox="0 0 168 98" aria-label="画布缩略图">{sections.map(s => <rect key={s.id} x={10 + (s.x - miniBounds.x) * miniScale} y={10 + (s.y - miniBounds.y) * miniScale} width={s.width * miniScale} height={s.height * miniScale} rx="3" className={`section color-${s.color}`} />)}<CanvasMinimapNodes nodes={frames} selected={selected} origin={miniBounds} scale={miniScale} /><rect className="viewport" x={10 + (-doc.view.x / doc.view.zoom - miniBounds.x) * miniScale} y={10 + (-doc.view.y / doc.view.zoom - miniBounds.y) * miniScale} width={size.width / doc.view.zoom * miniScale} height={size.height / doc.view.zoom * miniScale} /></svg></div>}
        </div>
      {active && mjImages.length === 4 && <MjImagePicker key={active.id + ':' + mjImages[0].id} node={active} versions={mjImages} view={doc.view} viewport={size} onSelect={version => selectImageVersion(active.id, version)} />}
      {panel && <div ref={composerElement} className="studio-composer-anchor" data-canvas-ui style={composerStyle}><GeneratorPanel onPreviewReference={setPreview}
        onHighlightReference={setHighlightId} onLocateReference={id => {
          const target = docRef.current.nodes.find(n => n.id === id);
          if (target) focusNode(target);
        }} document={doc} projects={projects}
      takeManualLinks={takeManualLinks}
      onWaitingForUpload={(draft, limits) => {
        if (limits) waitingForUpload.set(draft, limits);
        else waitingForUpload.delete(draft);
      }}
      skipInitialMatch={undoneMatches.current.has(doc.drafts?.[active?.id || 'general']!)}
      onSmartReferences={(draft, result, limits) => {
        const current = docRef.current;
        const plan = planSmartReferences(current, active, references, draft, result, limits, center());
        const entry = record();
        smartEdits.current.set(entry, [{ id: plan.target.id, before: active?.id === plan.target.id ? draft : undefined, prompt: plan.draft.prompt }]);
        update(plan.next);
        if (active?.id !== plan.target.id) {
          setPromoted({id:plan.target.id,previousKey:composerKey});
          setSelected([plan.target.id]);
        }
        return plan.draft;
      }}
      onMentionReference={(source,draft,start,end) => {
        const intent = referenceIntent(draft.kind);
        const nodes = applyAssets([source], { ...intent, viaMention: true });
        const picked=nodes?.at(-1);
        if(!picked) return;
        const bindings=bindAdditionalReferences(draft.referenceBindings,references,nodes);
        const result=insertReference(draft.prompt,start,end,referenceLabel(bindings,picked.id)!,draft.unboundReferences,draft.namedReferences);
        update({...docRef.current,drafts:{...docRef.current.drafts,[intent.id]:{...draft,prompt:result.prompt,unboundReferences:result.unboundReferences,namedReferences:result.namedReferences,referenceBindings:bindings}}});
        return {...result,bindings,picked};
      }} onPickReferences={kind => openAssets(referenceIntent(kind))} onFocus={active ? () => focusActive() : undefined} onReorderReference={active ? (id, direction) => { const incoming = docRef.current.edges.filter(e => e.to === active.id); const index = incoming.findIndex(e => e.from === id); const next = index + direction; if (index < 0 || next < 0 || next >= incoming.length) return; [incoming[index], incoming[next]] = [incoming[next], incoming[index]]; commit(d => ({...d, edges:[...d.edges.filter(e => e.to !== active.id), ...incoming]})); } : undefined} importing={importing} onUploadReferences={kind => uploadReferences(kind)} onDropReferences={(kind, files) => uploadReferences(kind, files)} key={composerKey} draft={doc.drafts?.[active?.id || "general"]} onDraft={draft => { const key = active?.id || "general"; if (JSON.stringify(docRef.current.drafts?.[key]) !== JSON.stringify(draft)) update({ ...docRef.current, drafts: { ...docRef.current.drafts, [key]: draft } }); }} onRemoveReference={active && (active.generator || !active.src) ? id => { commit(d => ({ ...d, edges: d.edges.filter(e => !(e.from === id && e.to === active.id)) })); } : undefined} references={references} selected={active} busy={active?.job?.status === 'running'} onClose={closeComposer} onGenerate={options => void generate(options)} onConnect={() => { openLibrary(true); setNotice('选中一张图片即可作为参考；按 Shift 可选择多张。'); }} /></div>}
        {frameBusy && !preview ? <div className="studio-toast" role="status"><span>正在截取画面…</span>
          <button onClick={() => capturing.current?.abort()} aria-label="取消截帧">取消</button></div>
          : notice && <div className="studio-toast" role="status"><span>{notice}</span><button onClick={() => setNotice('')} aria-label="关闭提示"><X size={15} /></button></div>}
      </div>

    </div>
    <input ref={referenceInput} type="file" aria-label="上传节点参考素材" accept="image/*,video/mp4,video/webm,audio/mpeg,audio/wav,audio/x-wav,audio/ogg,audio/webm" multiple hidden onChange={e => { const intent = referenceUploadTarget.current; referenceUploadTarget.current = undefined; if (intent) void importFiles(Array.from(e.target.files ?? []), center(), intent); e.target.value = ''; }} />
    <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/heic,image/heif,video/mp4,video/webm,audio/mpeg,audio/wav,audio/ogg" multiple hidden onChange={e => { void importFiles(Array.from(e.target.files ?? []), importAt.current); importAt.current = undefined; e.target.value = ''; }} />
    <input ref={backupInput} type="file" accept=".json" hidden onChange={e => { void importBackup(e.target.files?.[0]); e.target.value = ''; }} />
    {assetBrowser && <div className="studio-overlay" onClick={() => {setAssetBrowser(false);setAssetIntent(null);}}><div onClick={e => e.stopPropagation()}><AssetPicker document={doc} projects={projects} target={assetIntent?.pending?.target ?? doc.nodes.find(n=>n.id === assetIntent?.id)} mode={assetIntent?.mode || 'add'} onClose={()=>{setAssetBrowser(false);setAssetIntent(null);}} onChoose={nodes=>applyAssets(nodes)} onFiles={files=>{const intent=assetIntent;setAssetBrowser(false);setAssetIntent(null);void importFiles(files,center(),intent);}}/></div></div>}
    {imageTools && <div className="studio-overlay"><ImageTools node={imageTools} onClose={() => setImageTools(null)} onApply={src => { const source = imageTools; const node = { ...newNode('image', { x: source.x + source.width + 100, y: source.y }), src, title: `${source.title} · 编辑`, origin: { projectId: doc.id, nodeId: source.id, title: source.title } }; commit(d => ({ ...d, nodes: [...d.nodes, node], edges: [...d.edges, { id: uid(), from: source.id, to: node.id }] })); setImageTools(null); setSelected([node.id]); }}/></div>}
    {batch && <div className="studio-overlay"><section className="studio-batch-dialog" role="dialog" aria-modal="true" aria-label="批量创建生成节点"><header><h2>批量创建生成节点</h2><button onClick={() => setBatch(false)} aria-label="关闭批量节点">✕</button></header><p>每行一个提示词，最多 20 个。先创建草稿，再按节点设置模型与参考图。</p><label>节点类型<select value={batchKind} onChange={e => setBatchKind(e.target.value as 'image' | 'video')}><option value="image">图片生成</option><option value="video">视频生成</option></select></label><textarea aria-label="批量节点提示词" value={batchText} onChange={e => setBatchText(e.target.value)} placeholder={'远景：晨雾中的山间湖泊\n近景：人物沿湖边小路前行\n特写：阳光透过树叶落在水面'} /><button className="studio-primary-action" onClick={createBatch}>创建节点 · 不产生生成费用</button></section></div>}
    {historyNode && <div className="studio-overlay"><section className="studio-node-history" role="dialog" aria-modal="true" aria-label="节点生成历史"><header><div><h2>{historyNode.title} · 生成历史</h2><p>每次生成的结果都保留在节点中</p></div><button onClick={() => setNodeHistory(null)} aria-label="关闭节点历史">✕</button></header><div className="studio-version-grid">{[...(historyNode.versions || [])].reverse().map(v => <article key={v.id}>{historyNode.kind === 'image' ? <img src={v.src} alt="历史生成结果"/> : historyNode.kind === 'audio' ? <audio src={v.src} controls/> : <video src={playable(v.src)} controls preload="metadata"/>}<small title="北京时间">{formatBeijingTime(new Date(v.createdAt))} · {zhiyingVideoDisplayName(v.model) || v.model || '生成结果'}</small><p>{v.prompt}</p><div><button disabled={historyNode.job?.status === 'running'} onClick={() => restoreVersion(historyNode, v)}>设为当前版本</button><button onClick={() => {
      addAssets([{ ...newNode(historyNode.kind, center()), src: v.src, text: v.prompt, promptDraft: v.promptDraft, model: v.model,
        settings: { resolution: v.resolution || '1K', seconds: 5, mjOptions: v.mjOptions }, title: `${historyNode.title} · 历史版本` }]);
      setNodeHistory(null);
    }}>复制到画布</button></div></article>)}</div>{!historyNode.versions?.length && <p>此节点还没有生成结果。生成后可以在这里比较、恢复或复制各个版本。</p>}</section></div>}
    {projectMenu && <div className="studio-overlay" onClick={() => setProjectMenu(false)}><section className="studio-project-menu" role="dialog" aria-modal="true" aria-label="画布项目" onClick={e => e.stopPropagation()}><header><h2>我的创作空间</h2><button className="studio-icon" onClick={() => setProjectMenu(false)} aria-label="关闭项目列表"><X size={18} /></button></header><label className="studio-field">当前画布名称<input value={doc.title} maxLength={80} onChange={e => update({ ...docRef.current, title: e.target.value })} /></label><div className="studio-project-list">{projects.map(p => <button key={p.id} onClick={() => { onSwitch(p.id); setProjectMenu(false); }}><Layers3 size={18} /><span><strong>{p.title || '未命名画布'}</strong><small>{p.nodes.length} 个素材</small></span>{p.id === doc.id && <Check size={15} />}</button>)}</div><div className="studio-project-actions"><button onClick={() => onCreate(newDocument(`新画布 ${projects.length + 1}`))}><Plus size={16} /> 新建画布</button><button onClick={() => backupInput.current?.click()}><Upload size={16} /> 导入备份</button></div><p>{status}</p>{onImportGuest && <button className="studio-import-guest" onClick={() => void onImportGuest()}>导入此浏览器的访客作品</button>}<p>访客保存在此浏览器；登录后自动同步到账户。云端暂不可用时可继续编辑，导出备份可独立保存作品。</p></section></div>}
    {help && <CanvasShortcutHelp phone={phone} close={() => setHelp(false)}/>}
    {compare && <div className="studio-overlay" onClick={() => setCompare(null)}><section className="studio-compare" role="dialog" aria-modal="true" aria-label="版本对比" onClick={e => e.stopPropagation()}><header><h2>并排对比 · 保留每次探索</h2><button onClick={() => setCompare(null)} aria-label="关闭对比"><X size={20} /></button></header><div>{compare.map(n => <figure key={n.id}><img src={n.src} alt={n.title} /><figcaption><strong>{n.title}</strong><small>{[n.model, n.ratio, n.settings?.resolution].filter(Boolean).join(' · ') || '原始素材'}</small><p>{n.text || '未填写提示词'}</p><button onClick={() => { focusNode(n); setCompare(null); setPanel(true); }}>使用这个版本继续创作</button></figcaption></figure>)}</div></section></div>}
    {preview?.kind === 'image' && <CanvasImagePreview key={preview.src} src={preview.src!} title={preview.title} onClose={closePreview}/>}
    {preview?.kind === 'video' && <VideoFramePreview node={preview} busy={frameBusy} initialTime={previewTime}
      error={frameError} onAction={(action,video) => void takeFrame(preview,action,video)} onClose={closePreview}/>}
    {preview?.kind === 'audio' && <div className="studio-overlay studio-preview" onClick={closePreview} role="dialog" aria-modal="true" aria-label="素材预览">
      <button className="studio-preview-close" aria-label="关闭预览"><X size={24}/></button>
      <audio src={preview.src} controls autoPlay onClick={e => e.stopPropagation()}/><span>{preview.title}</span>
    </div>}
  </main>;
}
