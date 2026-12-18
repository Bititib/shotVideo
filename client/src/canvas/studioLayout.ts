import { clamp, newNode, type CanvasNode, type NodeKind, type Point, type View } from './model';

type Size = {width: number; height: number};

// Presentation defaults apply only at creation. Never reshape nodes when loading a saved board.
export function studioNode(kind: NodeKind, at: Point, text = '') {
  const node = newNode(kind, at, text);
  if (kind === 'video') return { ...node, width: 416, height: 234 };
  if (kind === 'image') return { ...node, width: 288, height: 192 };
  return node;
}

export function nextNode(source: CanvasNode, kind: NodeKind, phone: boolean) {
  const node = studioNode(kind, { x: source.x + source.width + 120, y: source.y });
  if (phone) {
    node.x = source.x + (source.width - node.width) / 2;
    node.y = source.y + source.height + 140;
  }
  return node;
}

export function referencePosition(target: CanvasNode, media: Size, index: number, phone: boolean, existing: CanvasNode[] = []) {
  const x = phone ? target.x + target.width / 2 + (index % 2 ? 20 : -20 - media.width)
    : target.x - media.width - 100;
  let y = phone ? target.y - 116 - media.height - Math.floor(index / 2) * 360 : target.y + index * 340;
  // Scan only this column and advance past collisions, including taller manually resized originals.
  const column = existing.filter(n => n.x < x + media.width && n.x + n.width > x);
  column.sort((a,b) => phone ? b.y + b.height - a.y - a.height : a.y - b.y);
  for (const other of column) {
    if (y + media.height + 72 <= other.y || y >= other.y + other.height + 72) continue;
    y = phone ? other.y - media.height - 72 : other.y + other.height + 72;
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
