import { clamp, newNode, type CanvasNode, type NodeKind, type Point, type View } from './model';

type Size = {width: number; height: number};

export function cardViewport(view: View, size: Size, overview: boolean) {
  const pad = overview ? 32 : 128;
  // Round outwards, never dropping a card intersecting the viewport. At 15% a
  // tile corresponds to 38px, so the overscan is bounded even on small phones.
  const tile = 256;
  const start = (offset: number) => {
    const n = (-offset - pad) / view.zoom;
    return overview ? Math.floor(n / tile) * tile : n;
  };
  const end = (offset: number, length: number) => {
    const n = (length - offset + pad) / view.zoom;
    return overview ? Math.ceil(n / tile) * tile : n;
  };
  return { left: start(view.x), top: start(view.y), right: end(view.x, size.width), bottom: end(view.y, size.height) };
}

// The frame follows rendered media, but the handle keeps a constant screen hit area.
export function selectionOverlay(b: Point & Size, frames: CanvasNode[], view: View, overview: boolean, vertical: boolean) {
  const { zoom } = view;
  const title = overview ? 0 : 34;
  const frame = {
    left: b.x * zoom + view.x - 24,
    top: (b.y - title) * zoom + view.y - 12,
    width: b.width * zoom + 48,
    height: (b.height + title) * zoom + 32,
  };
  const right = frame.left + frame.width;
  const mid = frame.top + frame.height / 2;
  // A neighbouring card can start just where the handle would normally sit.
  // Dock it on the outline and leave both cards' individual ports accessible.
  const crowded = frames.some(n => n.x * zoom + view.x < right + 36
    && (n.x + n.width) * zoom + view.x > right
    && (n.y - title) * zoom + view.y < mid + 18 && (n.y + n.height) * zoom + view.y > mid - 18);
  const x = crowded ? right - 2 : right + 18;
  let y = mid;
  if (crowded) {
    const gap = 18 + 9 * zoom;
    const clear = (cy: number) => !frames.some(n => {
      const dx = Math.abs((n.x + n.width / 2) * zoom + view.x - x);
      const dy = Math.abs((n.y + n.height / 2) * zoom + view.y - cy);
      return Math.hypot(dx - (vertical ? 0 : n.width * zoom / 2), dy - (vertical ? n.height * zoom / 2 : 0)) < gap;
    });
    const step = Math.min(gap, frame.height / 2 - 12);
    y = [mid, mid - step, mid + step, frame.top + 14, frame.top + frame.height - 14].find(clear) ?? mid;
  }
  return { frame, handle: { left: x - frame.left, top: y - frame.top } };
}

// The title is above the node, in world units. The toolbar is 50 screen pixels tall.
// Falling back to the top of the screen would put actions over the editable title.
export function selectionToolbarTop(bounds: { y: number; height: number }, view: View, height: number, above = 0) {
  const top = bounds.y * view.zoom + view.y;
  const preferred = top - 34 * view.zoom - 62 - above;
  const ceiling = height <= 550 ? 68 : 84;
  const floor = Math.max(ceiling, height - (height <= 550 ? 118 : 140));
  if (preferred >= ceiling) return Math.min(preferred, floor);
  const below = top + (bounds.height + 36) * view.zoom + 12;
  return clamp(below, ceiling, floor);
}

// Presentation defaults apply only at creation. Never reshape nodes when loading a saved board.
export function studioNode(kind: NodeKind, at: Point, text = '') {
  const node = newNode(kind, at, text);
  if (kind === 'video') return { ...node, width: 416, height: 234 };
  if (kind === 'image') return { ...node, width: 288, height: 192 };
  return node;
}

export function nextNode(source: CanvasNode, kind: NodeKind, vertical: boolean) {
  const node = studioNode(kind, { x: source.x + source.width + 120, y: source.y });
  if (vertical) {
    node.x = source.x + (source.width - node.width) / 2;
    node.y = source.y + source.height + 140;
  }
  return node;
}

export function referencePosition(target: CanvasNode, media: Size, index: number, vertical: boolean, existing: CanvasNode[] = []) {
  const x = vertical ? target.x + target.width / 2 + (index % 2 ? 20 : -20 - media.width)
    : target.x - media.width - 100;
  let y = vertical ? target.y - 116 - media.height - Math.floor(index / 2) * 360 : target.y + index * 340;
  // Scan only this column and advance past collisions, including taller manually resized originals.
  const column = existing.filter(n => n.x < x + media.width && n.x + n.width > x);
  column.sort((a,b) => vertical ? b.y + b.height - a.y - a.height : a.y - b.y);
  for (const other of column) {
    if (y + media.height + 72 <= other.y || y >= other.y + other.height + 72) continue;
    y = vertical ? other.y - media.height - 72 : other.y + other.height + 72;
  }
  return {x, y};
}

function composerArea(size: Size, library: boolean, phone: boolean) {
  const left = phone ? 0 : library ? 412 : 92;
  const right = phone ? 0 : 24;
  const width = Math.max(240, size.width - left - right);
  return {left, width, panelWidth: phone ? size.width : Math.min(808, width)};
}

function footerGap(node: CanvasNode, zoom: number) {
  return node.src || node.job ? Math.max(16, 36 * zoom + 12) : 16;
}

export function composerPosition(size: Size, library: boolean, phone: boolean, node: CanvasNode | undefined, view: View, height: number) {
  const {left, width, panelWidth} = composerArea(size, library, phone);
  const center = node ? (node.x + node.width / 2) * view.zoom + view.x : size.width / 2;
  const bottom = Math.max(8, size.height - height - 20);
  const top = node ? (node.y + node.height) * view.zoom + view.y + footerGap(node, view.zoom) : size.height - height - 70;
  return {
    left: clamp(center - panelWidth / 2, left, left + width - panelWidth),
    top: clamp(top, Math.min(84, bottom), bottom),
    width: panelWidth,
  };
}

// Called only on open, selection changes or an explicit focus request, never during pan/zoom.
export function focusForComposer(size: Size, library: boolean, phone: boolean, node: CanvasNode, view: View, height: number, force = false, references: CanvasNode[] = []): View {
  const {left, width, panelWidth} = composerArea(size, library, phone);
  const bottom = size.height - height - (phone ? 0 : 20);
  const ceiling = phone ? 98 : 116;
  const margin = phone ? 24 : 0;
  const half = Math.max(phone ? 0 : panelWidth / 2, node.width * view.zoom / 2 + margin);
  const currentX = view.x + (node.x + node.width / 2) * view.zoom;
  const currentY = view.y + node.y * view.zoom;
  if (!force && currentX >= left + half && currentX <= left + width - half && currentY >= ceiling
    && currentY + node.height * view.zoom + footerGap(node, view.zoom) <= bottom) return view;
  // Keep nearby upstream thumbnails in view where possible, without fitting a whole distant graph.
  const above = references.reduce((distance, ref) => Math.max(distance, node.y - ref.y), 0);
  const available = Math.max(72, bottom - ceiling - 16);
  const maxHeightZoom = (node.src || node.job) ? (available + 4) / (node.height + 36) : available / node.height;
  const fit = clamp(Math.min(force ? 1 : view.zoom, maxHeightZoom, (width - 2 * margin) / node.width), .15, 2.5);
  const withRefs = available / (node.height + above + 36);
  const zoom = !force && above > 0 && withRefs >= fit * .68 ? Math.min(fit, withRefs) : fit;
  const extent = Math.max(panelWidth / 2, node.width * zoom / 2);
  const centerX = clamp(!force && references.length ? currentX : size.width / 2, left + extent, left + width - extent);
  const gap = footerGap(node, zoom);
  const spare = Math.max(0, bottom - ceiling - node.height * zoom - gap);
  const pad = Math.min(phone ? 0 : 36, Math.max(0, spare - above * zoom) / 2);
  return {
    zoom,
    x: centerX - (node.x + node.width / 2) * zoom,
    y: bottom - gap - pad - (node.y + node.height) * zoom,
  };
}
