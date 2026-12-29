import { ImageThumbnail, VideoPoster } from '../components/MediaPreview';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { canvasVideoSource, type CanvasDocument, type CanvasNode } from './model';
import { cyclicReferenceIds, insertionMarker, referenceKinds, referenceLabel, type ReferenceBindings } from './referenceMentions';
import { connectionError } from './videoInputs';
import { promptEditKind } from '../hooks/useDraftMatching';
import { MEDIA_REFERENCE_NAMES, mediaLiteralRanges, parseMediaReferences } from '../../../shared/mediaReferences';
import type { CSSProperties, ReactNode } from 'react';
import { AudioLines, Crosshair, Eye, Maximize2, Pencil, Video, X } from 'lucide-react';

type Props = {
  value: string; onChange: (value: string, event?: Event) => void; placeholder: string;
  references: CanvasNode[]; bindings: ReferenceBindings; document?: CanvasDocument; unbound?: number[];
  projects?: CanvasDocument[]; target?: CanvasNode; kind: 'image' | 'video' | 'audio';
  onPick: (node: CanvasNode, start: number, end: number, origin?: 'thumbnail') => number | {error: string} | undefined;
  toolbar?: ReactNode;
  attachments?: (insertMedia: (node: CanvasNode) => void) => ReactNode;
  expandedAction?: ReactNode;
  notices?: ReactNode;
  expandedNotices?: ReactNode;
  counter?: ReactNode;
  panelActions?: ReactNode;
  smartAction?: () => ReactNode;
  onManualStart?: (start: number | undefined) => void;
  remapManualStart?: (value: string, start: number) => number | undefined;
  onRepeatPaste?: () => void;
  onHighlightReference?: (id: string | null) => void;
  onLocateReference?: (id: string) => void;
  onPreviewReference?: (node: CanvasNode) => void;
};
function referenceArt(node: CanvasNode) {
  return node.kind === 'image' ? <ImageThumbnail src={node.src!} alt=""/> : node.kind === 'video'
    ? <span className="studio-clip-poster"><Video size={14} /><VideoPoster src={node.src!}/></span>
    : <AudioLines size={16}/>;
}

/** Never replace the real textarea value. The mirror follows the same text runs
 * and only the decoration above a valid binding is interactive. */
function promptMentions(value: string, bindings: ReferenceBindings, available: Map<string, CanvasNode>, unbound?: number[]) {
  if (!available.size || !/[@＠]/.test(value)) return null;
  const mentions = parseMediaReferences(value, 'canvas').filter(ref => ref.syntax === 'mention' || ref.syntax === 'canvas');
  if (!mentions.length) return null;
  const parts: ReactNode[] = [];
  const pending = new Set(unbound);
  let cursor = 0;
  for (const { kind, index, text, start } of mentions) {
    if (pending.has(start)) continue;
    const id = bindings[referenceKinds[kind] + index] || bindings[MEDIA_REFERENCE_NAMES[kind] + index];
    const node = available.get(id);
    if (!node || node.kind !== kind) continue;
    const label = '@' + MEDIA_REFERENCE_NAMES[kind] + index;
    // Only mask the marker. A preceding name may be the subject of the
    // sentence, even if the connected voice or portrait has the same name.
    parts.push(value.slice(cursor, start));
    parts.push(<span key={start} className="studio-prompt-mention" data-reference={label} data-node={id} data-kind={kind} data-start={start}>
      {text}<span className="studio-chip-bounds"><span className="studio-chip-mask"><span className="studio-prompt-chip" data-token={'@' + referenceKinds[kind] + index}>
        {referenceArt(node)}
      </span></span></span>
    </span>);
    cursor = start + text.length;
  }
  if (!cursor) return null;
  parts.push(value.slice(cursor), '\u200b');
  return {parts, mentions};
}

type Preview = { node: CanvasNode; anchor: HTMLElement; pinned: boolean; style: CSSProperties };

// Work in visible coordinates. A thumbnail never searches by name or assigns
// the other occurrences of an unresolved marker, even if the numbers match.
function mediaInsertionRange(area: HTMLTextAreaElement, kind: keyof typeof referenceKinds, unbound?: number[]) {
  const {value} = area;
  let {selectionStart: start, selectionEnd: end} = area;
  const collapsed = start === end;
  for (const ref of parseMediaReferences(value, 'canvas')) {
    const after = ref.start + ref.text.length;
    if (ref.start >= end) break;
    if (after <= start || ref.syntax === 'legacy') continue;
    // Preserve a bound chip as a unit. Inside an unresolved placeholder,
    // choosing a source completes just that occurrence.
    if (collapsed && !unbound?.includes(ref.start)) {
      const next = value[after] === ' ' ? after + 1 : after;
      return {start: next, end: next};
    }
    start = Math.min(start, ref.start);
    end = Math.max(end, after);
  }
  // The picker may already have closed on pointerdown. Reuse a pending @
  // without consuming a finished marker or the surrounding sentence.
  const prefix = /[@＠](图(?:片)?|视(?:频)?|音(?:频)?|image|video|audio)?$/i.exec(value.slice(Math.max(0, start - 6), start));
  if (prefix && (!prefix[1] || referenceKinds[kind].startsWith(prefix[1]) ||
    MEDIA_REFERENCE_NAMES[kind].toLowerCase() === prefix[1].toLowerCase())) start -= prefix[0].length;
  // insertReference supplies one trailing space. Reuse the existing separator.
  if (value[end] === ' ') end++;
  return {start, end};
}

function previewPosition(anchor: HTMLElement): CSSProperties {
  const rect = anchor.getBoundingClientRect(), viewport = window.visualViewport;
  const x = (viewport?.offsetLeft ?? 0) + 10, y = (viewport?.offsetTop ?? 0) + 10;
  const width = Math.min(270, (viewport?.width ?? window.innerWidth) - 20);
  const right = x + (viewport?.width ?? window.innerWidth) - 20;
  const bottom = y + (viewport?.height ?? window.innerHeight) - 20;
  const above = rect.top - y - 8, below = bottom - rect.bottom - 8;
  const up = above >= 238 || above >= below;
  return { position: 'fixed', width, maxHeight: Math.max(1, up ? above : below),
    left: Math.max(x, Math.min(right - width, rect.left + (rect.width - width) / 2)),
    top: up ? rect.top - 8 : rect.bottom + 8, transform: up ? 'translateY(-100%)' : undefined };
}

export default function ReferencePrompt(props: Props) {
  const input = useRef<HTMLTextAreaElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const mirror = useRef<HTMLDivElement>(null);
  const available = useMemo(() => new Map(props.references
    .filter(node => node.kind !== 'text' && node.src && node.job?.status !== 'running')
    .map(node => [node.id, node])), [props.references]);
  const marks = useMemo(() => props.kind === 'audio' ? null :
    promptMentions(props.value, props.bindings, available, props.unbound),
    [props.kind, props.value, props.bindings, available, props.unbound]);
  const composing = useRef(false);
  // Some browser/IME pairs dispatch key 229 around compositionend without
  // isComposing. Leave those keystrokes to the native candidate window.
  const composingKey = (key: KeyboardEvent) => composing.current || key.isComposing || key.keyCode === 229;
  const syncMirror = () => {
    const area = input.current, layer = mirror.current;
    if (!area || !layer) return;
    // Reveal raw text while selecting it or editing the inside of a token.
    const caret = area.selectionStart;
    const inside = composing.current || area.selectionEnd !== caret ||
      marks?.mentions.some(ref => ref.start < caret && ref.start + ref.text.length > caret);
    layer.hidden = document.activeElement === area && Boolean(inside);
    layer.scrollTop = area.scrollTop;
    layer.scrollLeft = area.scrollLeft;
  };
  const [fontSize, setFontSize] = useState(() => {
    try { const saved = Number(localStorage.getItem('canvas-prompt-font-size')); return [16,18,20].includes(saved) ? saved : 18; }
    catch { return 18; }
  });
  useLayoutEffect(syncMirror, [marks, expanded, fontSize]);
  const [findText, setFindText] = useState('');
  const [findMessage, setFindMessage] = useState('');
  const menuPointer = useRef(false);
  const [query, setQuery] = useState<{start: number; end: number; text: string; value: string} | null>(null);
  const [peek, setPeek] = useState<Preview>();
  const peekRef = useRef<HTMLDivElement>(null);
  const leave = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dismissPeek = () => { clearTimeout(leave.current); setPeek(undefined); };
  const delayDismiss = () => {
    if (!peek || peek.pinned) return;
    clearTimeout(leave.current);
    leave.current = setTimeout(() => setPeek(undefined), 160);
  };
  const inspectChip = (target: EventTarget, pinned: boolean) => {
    if (composing.current || query || (peek?.pinned && !pinned)) return;
    const anchor = (target as HTMLElement).closest<HTMLElement>('.studio-prompt-chip, .studio-prompt-source, .studio-source-preview');
    const node = anchor && available.get(anchor.closest<HTMLElement>('[data-node]')?.dataset.node ?? '');
    if (!anchor || !node) return;
    clearTimeout(leave.current);
    if (peek?.anchor === anchor && peek.pinned) return dismissPeek();
    if (peek?.anchor !== anchor || pinned) setPeek({node, anchor, pinned, style: previewPosition(anchor)});
  };
  const editToken = () => {
    const start = Number(peek?.anchor.closest<HTMLElement>('[data-start]')?.dataset.start);
    const marker = marks?.mentions.find(m => m.start === start);
    dismissPeek();
    if (!marker || !input.current) return;
    input.current.focus({preventScroll:true});
    input.current.setSelectionRange(start, start + marker.text.length);
    syncMirror();
  };
  const previewNode = peek && available.get(peek.node.id);
  useLayoutEffect(() => {
    if (!peek) return;
    if (query || !previewNode || !peek.anchor.isConnected || previewNode.src !== peek.node.src ||
        previewNode.job?.status === 'running' || peek.anchor.closest<HTMLElement>('[data-node]')?.dataset.node !== previewNode.id) {
      dismissPeek(); return;
    }
    const hide = (event: Event) => {
      if (event.target instanceof Node && (peekRef.current?.contains(event.target) || peek.anchor.contains(event.target))) return;
      dismissPeek();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || composingKey(event)) return;
      event.preventDefault(); event.stopPropagation(); dismissPeek();
    };
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('keydown', escape, true);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      clearTimeout(leave.current);
      document.removeEventListener('pointerdown', hide, true);
      document.removeEventListener('keydown', escape, true);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [peek, previewNode, marks, query, expanded]);
  useEffect(() => {
    if (!previewNode) return;
    props.onHighlightReference?.(previewNode.id);
    return () => props.onHighlightReference?.(null);
  }, [previewNode?.id, props.onHighlightReference]);
  const [scope, setScope] = useState('canvas');
  const [pickError, setPickError] = useState('');
  const [index, setIndex] = useState(0);
  const [position, setPosition] = useState({left: 12, top: 12, width: 340, maxHeight: 320, transform: 'none'});
  useLayoutEffect(() => {
    if (!expanded || !editor.current) return;
    // Keep the original textarea mounted, including its native undo stack and selection.
    const siblings: { element: HTMLElement; inert: boolean }[] = [];
    let child: HTMLElement = editor.current;
    while (child.parentElement) {
      for (const sibling of Array.from(child.parentElement.children)) {
        if (sibling !== child && sibling instanceof HTMLElement && !sibling.classList.contains('studio-mention-menu')) {
          siblings.push({element:sibling,inert:sibling.inert}); sibling.inert=true;
        }
      }
      child=child.parentElement;
      if (child === document.body) break;
    }
    input.current?.focus({preventScroll:true});
    return () => { for (const {element,inert} of siblings) element.inert=inert; };
  }, [expanded]);
  const collapse = () => { dismissPeek(); setExpanded(false); setQuery(null); requestAnimationFrame(()=>expandButton.current?.focus({preventScroll:true})); };
  const findNext = () => {
    if (!findText || !input.current) return;
    const from=input.current.selectionEnd;
    let match=props.value.indexOf(findText,from);
    if (match < 0) match=props.value.indexOf(findText);
    if (match < 0) {setFindMessage('未找到匹配内容');return;}
    input.current.focus(); input.current.setSelectionRange(match,match+findText.length);
    // setSelectionRange alone does not scroll a textarea to an off-screen match.
    const textarea=input.current, style=getComputedStyle(textarea), mirror=document.createElement('div');
    Object.assign(mirror.style,{position:'fixed',left:'-100000px',top:'0',visibility:'hidden',boxSizing:'border-box',width:`${textarea.clientWidth}px`,whiteSpace:'pre-wrap',overflowWrap:'break-word'});
    for(const property of ['fontFamily','fontSize','fontWeight','fontStyle','lineHeight','letterSpacing','wordSpacing','paddingTop','paddingRight','paddingBottom','paddingLeft','textIndent','tabSize','wordBreak'] as const) mirror.style[property]=style[property];
    mirror.textContent=props.value.slice(0,match);
    const marker=document.createElement('span');marker.textContent=findText[0];mirror.append(marker);document.body.append(mirror);
    textarea.scrollTop=Math.max(0,marker.offsetTop-textarea.clientHeight/3);mirror.remove();
    syncMirror();
    setFindMessage(`已选中第 ${match+1} 字起的匹配内容`);
  };
  useLayoutEffect(() => {
    if (!query || !input.current) return;
    const textarea = input.current;
    const ancestors: HTMLElement[] = [];
    for (let parent = textarea.parentElement; parent; parent = parent.parentElement) ancestors.push(parent);
    const place = () => {
      const viewport = window.visualViewport;
      const minX = (viewport?.offsetLeft ?? 0) + 12, minY = (viewport?.offsetTop ?? 0) + 12;
      const maxX = minX + (viewport?.width ?? window.innerWidth) - 24;
      const maxY = minY + (viewport?.height ?? window.innerHeight) - 24;
      const rect = textarea.getBoundingClientRect();
      let top = rect.top, bottom = rect.bottom;
      // Anchor to the part of a resized prompt that is visible inside its scroll panel.
      for (const parent of ancestors) {
        const style = getComputedStyle(parent);
        if (!/(auto|scroll|hidden|clip)/.test(style.overflowY || style.overflow)) continue;
        const clip = parent.getBoundingClientRect();
        top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom);
      }
      top = Math.max(minY, Math.min(top, maxY));
      bottom = Math.max(top, Math.min(bottom, maxY));
      const above = Math.max(0, top - minY - 8), below = Math.max(0, maxY - bottom - 8);
      const availableHeight = Math.max(1, maxY - minY);
      const preferredHeight = Math.min(320, availableHeight);
      const up = above > below;
      const room = up ? above : below;
      // In a short viewport use the viewport itself, rather than placing an unusable list off screen.
      const cramped = room < Math.min(160, preferredHeight);
      const maxHeight = cramped ? preferredHeight : Math.min(preferredHeight, room);
      const desiredTop = up ? top - 8 - maxHeight : bottom + 8;
      const width = Math.max(1, Math.min(380, maxX - minX));
      setPosition({left: Math.max(minX, Math.min(rect.left, maxX - width)), top: up && !cramped ? top - 8 : Math.max(minY, Math.min(desiredTop, maxY - maxHeight)), width, maxHeight, transform: up && !cramped ? 'translateY(-100%)' : 'none'});
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    window.visualViewport?.addEventListener('resize', place);
    window.visualViewport?.addEventListener('scroll', place);
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place);
    observer?.observe(textarea);
    ancestors.forEach(parent => observer?.observe(parent));
    return () => {
      window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true);
      window.visualViewport?.removeEventListener('resize', place); window.visualViewport?.removeEventListener('scroll', place);
      observer?.disconnect();
    };
  }, [Boolean(query)]);
  useEffect(() => {
    if (!query) return;
    const dismiss = (event: PointerEvent) => {
      const target = event.target as HTMLElement;
      menuPointer.current = false;
      if (target !== input.current && !target.closest('.studio-mention-menu')) setQuery(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || composingKey(event)) return;
      event.preventDefault(); event.stopPropagation(); setQuery(null); input.current?.focus();
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape, true);
    return () => {document.removeEventListener('pointerdown',dismiss);document.removeEventListener('keydown',escape,true);};
  }, [Boolean(query)]);
  const inspect = (value: string, caret: number) => {
    setPickError('');
    const match = /[@＠]([^@＠\s，。、：；！？,;:!?()（）[\]【】"“”'‘’<>《》|]{0,60})$/.exec(value.slice(Math.max(0, caret - 61), caret));
    if (!match || props.kind === 'audio') {setQuery(null); return;}
    const start = caret - match[0].length;
    // A pasted or completed @Image2 followed by Chinese prose is a bound
    // marker, not a still-open picker query consuming the rest of the line.
    const marker = parseMediaReferences(match[0], 'canvas')[0];
    if (marker?.start === 0 && marker.numbered) { setQuery(null); return; }
    if (mediaLiteralRanges(value).some(range => start >= range.start && start < range.end)) { setQuery(null); return; }
    if (!query || query.start !== start) setScope('canvas');
    // Selecting a candidate with the caret inside @图片|2 replaces the full
    // marker, including the digits to the right of the caret.
    const token = props.unbound?.includes(start) && parseMediaReferences(value.slice(start), 'canvas')[0];
    const end = token && token.start === 0 && token.numbered ? Math.max(caret, start + token.text.length) : caret;
    setQuery({start, end, text: match[1], value}); setIndex(0);
  };
  // Keep the menu anchored to its own occurrence when another mention
  // resolves. A different draft or any unrelated mutation closes it.
  useLayoutEffect(() => {
    if (!query || props.value === query.value) return;
    const start = props.remapManualStart?.(query.value, query.start);
    const token = query.value.slice(query.start, query.end);
    if (start == null || !props.value.startsWith(token, start)) { setQuery(null); return; }
    setQuery({...query, start, end:start + token.length, value:props.value});
    const caret = start + 1 + query.text.length;
    input.current?.setSelectionRange(caret, caret);
  }, [props.value]);
  useLayoutEffect(() => { props.onManualStart?.(query?.start); }, [query?.start,props.onManualStart]);
  const candidates = useMemo(() => {
    // Normal typing must not scan all projects or traverse the connection graph.
    if (!query) return [];
    const local = props.document?.nodes ?? props.references;
    // Existing media is an input to a NEW generation; only a generator/empty node is the actual target.
    const target = props.target && (props.target.generator || !props.target.src) ? props.target : undefined;
    const connected = new Set(props.references.map(node => node.id));
    const blocked = scope !== 'projects' && target && props.document
      ? cyclicReferenceIds(props.document.edges, target.id) : new Set<string>();
    const seen = new Set<string>();
    const canvasCandidates = [...props.references, ...local].filter(node => {
      if (seen.has(node.id)) return false;
      seen.add(node.id); return true;
    });
    const source = scope === 'upstream' ? props.references : scope === 'projects'
      ? (props.projects ?? []).filter(p => p.id !== props.document?.id).flatMap(p => p.nodes.map(n => ({...n, origin: {projectId:p.id, nodeId:n.id, title:p.title}})))
      : canvasCandidates.map(n => props.document ? {...n, origin: {projectId:props.document.id, nodeId:n.id, title:props.document.title}} : n);
    return source.filter(n => (scope === 'projects' || n.id !== target?.id) && n.kind !== 'text' && n.src && n.job?.status !== 'running'
      && !connectionError(n, {...target, kind:props.kind} as CanvasNode)
      && (scope === 'projects' || !target || !props.document || connected.has(n.id) || !blocked.has(n.id)));
  }, [Boolean(query), scope, props.references, props.document?.nodes, props.document?.edges, props.document?.id, props.document?.title, scope === 'projects' ? props.projects : undefined, props.target, props.kind]);
  const search = query?.text.toLowerCase() ?? '';
  const nodes = candidates.filter(n => ((referenceLabel(props.bindings,n.id) ?? '')+' '+referenceKinds[n.kind]+' '+n.title+' '+(n.origin?.title ?? '')).toLowerCase().includes(search));
  const activeIndex = Math.min(index, Math.max(0, nodes.length - 1));
  const activeNode = nodes[activeIndex];
  useLayoutEffect(() => {
    if (query && activeNode) document.getElementById(`reference-mention-${activeIndex}`)?.scrollIntoView?.({block:'nearest'});
  }, [Boolean(query), activeIndex, activeNode?.id, activeNode?.origin?.projectId, scope, search]);
  const [restore, setRestore] = useState<{caret: number}>();
  useLayoutEffect(() => {
    if (!restore || !input.current) return;
    input.current.focus({preventScroll: true});
    input.current.setSelectionRange(restore.caret, restore.caret);
    syncMirror();
  }, [restore]);
  const finishPick = (caret: ReturnType<Props['onPick']>) => {
    menuPointer.current = false;
    if (typeof caret !== 'number') {setPickError(caret?.error || '未能引用该素材，请检查素材状态后重试。'); return;}
    setPickError('');
    setQuery(null);
    setRestore({caret});
  };
  const pick = (node: CanvasNode) => {
    if (query) finishPick(props.onPick(node, query.start, query.end));
  };
  const insertMedia = (node: CanvasNode) => {
    const area = input.current;
    if (!area || area.value !== props.value || composing.current || node.kind === 'text' || !available.has(node.id)) return;
    dismissPeek();
    const {start, end} = mediaInsertionRange(area, node.kind, props.unbound);
    finishPick(props.onPick(node, start, end, 'thumbnail'));
  };
  const smartControl = props.smartAction?.();
  // Use the editor's visible bindings, including first/last frame order. The
  // strip stays usable when a selection or line break reveals a raw marker.
  const sources = expanded && props.kind !== 'audio' ? Object.entries(props.bindings).flatMap(([label, id]) => {
    const node = available.get(id);
    if (!node) return [];
    const marker = insertionMarker(node, label, props.kind);
    const preview = <button type="button" className={marker ? 'studio-source-preview' : 'studio-prompt-source'} data-node={id}
      title={(node.kind === 'audio' ? '试听 ' : '预览 ') + node.title} aria-label={'预览 @' + label + ' ' + node.title}
      aria-pressed={Boolean(peek?.pinned && previewNode?.id === id)}
      onPointerEnter={event => { if (event.pointerType === 'mouse' && !event.buttons) inspectChip(event.currentTarget, false); }}
      onPointerLeave={delayDismiss} onClick={event => inspectChip(event.currentTarget, true)}>
      {marker ? <Eye size={15}/> : <>{referenceArt(node)}@{label}</>}
    </button>;
    return [<span key={label} className="studio-source-group">
      {marker && <button type="button" className="studio-prompt-source" data-node={id}
        title={'插入 ' + marker + ' · ' + node.title} aria-label={'插入 ' + marker + ' ' + node.title}
        onMouseDown={event => { if (event.button === 0) event.preventDefault(); }}
        onPointerEnter={event => { if (event.pointerType === 'mouse' && !event.buttons) inspectChip(event.currentTarget, false); }}
        onPointerLeave={delayDismiss} onClick={() => insertMedia(node)}>
        {referenceArt(node)}{marker}
      </button>}
      {preview}
    </span>];
  }) : [];
  return <div ref={editor} className={`studio-prompt-editor${expanded ? ' is-expanded' : ''}`} role={expanded ? 'dialog' : undefined} aria-modal={expanded ? true : undefined} aria-label={expanded ? '长文提示词编辑器' : undefined}
    data-long-prompt={props.value.length >= 160 || props.value.split('\n', 4).length === 4 || undefined}
    style={{'--prompt-font-size':`${fontSize}px`} as CSSProperties}
    onKeyDown={event=>{
      if (composingKey(event.nativeEvent)) { event.stopPropagation(); return; }
      if (!expanded || (event.target as HTMLElement).closest('.smart-ref-overlay')) return;
      event.stopPropagation();
      if(event.key==='Escape') {event.preventDefault();collapse();}
      if(event.key==='Tab') {
        const elements: HTMLElement[]=Array.from(editor.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input,select,textarea')||[]);
        const first=elements[0],last=elements[elements.length-1];
        if(event.shiftKey && document.activeElement===first){event.preventDefault();last?.focus();}
        else if(!event.shiftKey && document.activeElement===last){event.preventDefault();first?.focus();}
      }
    }}>
    <div className="studio-prompt-editor-tools">
      {expanded ? <>
        <strong>编辑提示词</strong>
        <div className="studio-prompt-find">
          <input aria-label="查找提示词内容" placeholder="查找文字或镜头编号" value={findText}
            onChange={event=>{setFindText(event.target.value);setFindMessage('');}}
            onKeyDown={event=>{if(event.key==='Enter'&&!composingKey(event.nativeEvent)){event.preventDefault();findNext();}}}/>
          <button type="button" disabled={!findText} onClick={findNext}>查找下一处</button>
          <span role="status">{findMessage}</span>
        </div>
        <label>字号<select aria-label="提示词字号" value={fontSize} onChange={event=>{const size=Number(event.target.value);setFontSize(size);try{localStorage.setItem('canvas-prompt-font-size',String(size));}catch{}}}>{[16,18,20].map(size=><option key={size} value={size}>{size}px</option>)}</select></label>
        <button type="button" onClick={collapse}>完成编辑</button>
      </> : <>
        <div className="studio-prompt-mode-strip">{props.toolbar}</div>
        <button type="button" className="studio-prompt-expand" aria-label="展开编辑" title="展开长文编辑" ref={expandButton} onClick={()=>{dismissPeek();setQuery(null);setExpanded(true);}}><Maximize2 size={17}/></button>
        {props.panelActions}
      </>}
    </div>
    {!expanded && props.attachments && <div className="studio-top-attachments">{props.attachments(insertMedia)}</div>}
    <div className="studio-prompt-field">
    <textarea ref={input} id="canvas-prompt" className="studio-prompt" spellCheck={false} value={props.value}
      onScroll={syncMirror} onSelect={syncMirror} onFocus={syncMirror}
      onCompositionStart={() => { composing.current = true; if (mirror.current) mirror.current.hidden = true; }}
      aria-autocomplete="list" aria-controls={query ? 'reference-mention-list' : undefined}
      aria-activedescendant={query && nodes[activeIndex] ? `reference-mention-${activeIndex}` : undefined}
      onPaste={e => {
        const {value,selectionStart,selectionEnd} = e.currentTarget;
        const pasted = e.clipboardData?.getData('text/plain')?.replace(/\r\n?/g,'\n');
        // Replacing a selection with identical text doesn't fire React onChange.
        if (pasted && value.slice(selectionStart,selectionEnd) === pasted) {
          setQuery(null);
          props.onRepeatPaste?.();
        }
      }}
      onChange={e => {
        props.onChange(e.target.value, e.nativeEvent);
        // A pasted script may end with “@小红走路”. Only direct typing
        // starts the interactive @ picker and pauses automatic matching.
        if (promptEditKind(e.nativeEvent) === 'typing') inspect(e.target.value,e.target.selectionStart);
        else setQuery(null);
      }}
      onCompositionEnd={e => {composing.current = false; syncMirror(); inspect(e.currentTarget.value, e.currentTarget.selectionStart);}}
      onClick={e => inspect(e.currentTarget.value,e.currentTarget.selectionStart)}
      onBlur={e => {
        composing.current = false;
        syncMirror();
        if (!menuPointer.current && !(e.relatedTarget as HTMLElement | null)?.closest('.studio-mention-menu')) setQuery(null);
      }}
      onKeyDown={e => {
        if (!query || composingKey(e.nativeEvent)) return;
        if (['ArrowDown','ArrowUp','Enter','Escape'].includes(e.key)) {e.preventDefault();e.stopPropagation();}
        if (e.key === 'Escape') setQuery(null);
        if (e.key === 'ArrowDown') setIndex((activeIndex+1) % Math.max(1,nodes.length));
        if (e.key === 'ArrowUp') setIndex((activeIndex-1+nodes.length) % Math.max(1,nodes.length));
        if (e.key === 'Enter' && nodes[activeIndex]) pick(nodes[activeIndex]);
      }} placeholder={props.placeholder}/>
    {marks && <div aria-hidden="true" className="studio-prompt-mirror" ref={mirror}
      onPointerOver={event => { if (event.pointerType === 'mouse' && !event.buttons) inspectChip(event.target, false); }}
      onPointerLeave={delayDismiss}
      onClick={event => inspectChip(event.target, true)}
      onWheel={event => { if (input.current) input.current.scrollTop += event.deltaY; }}>{marks.parts}</div>}
    </div>
    {!query && pickError && <p role="alert" className="studio-inline-error">{pickError}</p>}
    {expanded && props.expandedNotices}
    <div className="studio-prompt-editor-bottom">
      {!expanded && props.notices}
      {!!sources.length && <div className="studio-prompt-sources" role="group" aria-label="提示词参考素材">{sources}</div>}
      {props.kind !== 'audio' && smartControl}
      {expanded && props.expandedAction}
      {expanded ? <span className="studio-prompt-editor-count">{props.value.length.toLocaleString('zh-CN')} 字符<span> · 编辑同步到画布草稿</span></span> : props.counter}
    </div>
    {peek && previewNode?.src && createPortal(<div className="studio-reference-peek" ref={peekRef} data-canvas-ui
      role="group" aria-label={'参考预览 ' + previewNode.title} style={peek.style}
      onPointerEnter={() => clearTimeout(leave.current)} onPointerLeave={delayDismiss}
      onPointerDown={event => {event.stopPropagation(); if (!peek.pinned) setPeek({...peek, pinned:true});}}>
      {previewNode.kind === 'image' ? <ImageThumbnail src={previewNode.src} alt={previewNode.title}/> :
       previewNode.kind === 'video' ? <video controls playsInline preload="none" aria-label={'预览 ' + previewNode.title}
        src={canvasVideoSource(previewNode.src)}/> :
       <audio controls preload="none" aria-label={'试听 ' + previewNode.title} src={previewNode.src}/>}
      <div><span title={previewNode.title}>{previewNode.title}</span>
        {peek.anchor.closest('[data-start]') && <button type="button" aria-label="编辑引用标记" title="编辑引用标记" onClick={editToken}><Pencil size={14}/></button>}
        {previewNode.kind === 'image' && props.onPreviewReference &&
          <button type="button" aria-label="放大图片" onClick={() => { dismissPeek(); props.onPreviewReference?.(previewNode); }}><Maximize2 size={15}/></button>}
        {props.onLocateReference && <button type="button" onClick={() => { if (expanded) collapse(); else dismissPeek(); props.onLocateReference?.(previewNode.id); }}><Crosshair size={15}/>定位节点</button>}
        <button type="button" aria-label="关闭素材预览" onClick={dismissPeek}><X size={15}/></button>
      </div>
    </div>, (expanded ? editor.current : input.current?.closest('.studio-shell')) ?? document.body)}
    {query && createPortal(<div className="studio-mention-menu" data-canvas-ui data-theme={input.current?.closest('[data-theme]')?.getAttribute('data-theme') || 'mood'} style={{position:'fixed',...position}}
      onPointerDown={e => {menuPointer.current=true; e.stopPropagation();}}
      onPointerUp={e => {menuPointer.current=false; e.stopPropagation();}}
      onPointerCancel={() => {menuPointer.current=false;}}
      onClick={e => e.stopPropagation()}>
      <header>引用素材 <small>↑↓ 选择 · Enter 插入 · Esc 关闭</small></header>
      <nav aria-label="引用来源">{[['upstream','上级节点'],['canvas','本项目 / 画布'],['projects','跨项目']].map(([id,label]) =>
        <button key={id} aria-pressed={scope===id} onClick={()=>{setScope(id);setIndex(0);}}>{label}</button>)}</nav>
      <div role="listbox" id="reference-mention-list" aria-label="可引用素材">{nodes.map((node,i) => <button key={(node.origin?.projectId ?? '')+node.id}
        role="option" id={`reference-mention-${i}`} aria-selected={i===activeIndex}
        onMouseDown={e => {if(e.button===0) {e.preventDefault(); pick(node);}}} onClick={()=>pick(node)}>
        {node.kind==='image' ? <ImageThumbnail src={node.src!} alt="" loading="lazy" decoding="async"/> : <span className="studio-mention-media">{node.kind==='video'?'▶':'♫'}</span>}
        <span><strong>{referenceLabel(props.bindings,node.id) ? '@'+referenceLabel(props.bindings,node.id)+' · ' : ''}{node.title}</strong><small>{node.origin?.title || '已连接到当前节点'}</small></span>
      </button>)}</div>
      {!nodes.length && <p>{query.text ? scope === 'canvas' ? '本项目未找到「' + query.text + '」，请添加素材或手动选择其他来源。' : '没有匹配素材，试试其他名称。' : '暂无可用素材，请切换来源或先上传素材。'}</p>}
      {pickError && <p role="alert">{pickError}</p>}
      <footer>选中后自动连接为参考；输入 @ 后可继续搜索名称。</footer>
    </div>, document.body)}
  </div>;
}
