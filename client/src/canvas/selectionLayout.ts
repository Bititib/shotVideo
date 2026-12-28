import { bounds, nodesInSection, type CanvasDocument, type CanvasNode, type CanvasSection, type Point } from './model';

const gapX = 48, gapY = 80;

// Move whole groups as a unit. Explicitly arranging just one group arranges its members.
function layoutBlocks(chosen: CanvasNode[]) {
  const insideGroup = chosen.every(n => n.group === chosen[0].group);
  const groups = new Map<string | CanvasNode, CanvasNode[]>();
  for (const n of chosen) {
    const key = n.group && !insideGroup ? n.group : n;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(n);
  }
  return Array.from(groups.values(), members => {
    const { x, y, width, height } = members.length === 1 ? members[0] : bounds(members);
    return { members, x, y, width, height };
  });
}

type Blocks = ReturnType<typeof layoutBlocks>;

function gridPositions(blocks: Blocks) {
  const columns = Math.ceil(Math.sqrt(blocks.length));
  const cellWidth = Math.max(...blocks.map(b => b.width)) + gapX;
  const cellHeight = Math.max(...blocks.map(b => b.height)) + gapY;
  return blocks.map((_, index) => ({x:index % columns * cellWidth, y:Math.floor(index / columns) * cellHeight}));
}

// Tall cards only add height to their own row. nextWidth is the first
// wider layout at which a block could move up to the preceding row.
function packRows(blocks: Blocks, width: number) {
  let left = 0, top = 0, rowHeight = 0, nextWidth = Infinity;
  const offsets = blocks.map(block => {
    if (left && left + block.width > width) {
      nextWidth = Math.min(nextWidth, left + block.width);
      top += rowHeight + gapY;
      left = rowHeight = 0;
    }
    const point = {x:left, y:top};
    left += block.width + gapX;
    rowHeight = Math.max(rowHeight, block.height);
    return point;
  });
  return {offsets, height: top + rowHeight, nextWidth};
}

function placeBlocks(nodes: CanvasNode[], blocks: Blocks, anchor: Point, offsets: Point[]) {
  const positions = new Map<string, Point>();
  blocks.forEach((block, i) => {
    const x = anchor.x + offsets[i].x, y = anchor.y + offsets[i].y;
    if (x === block.x && y === block.y) return;
    // Keep the origin exact even after a drag at fractional zoom.
    for (const n of block.members) positions.set(n.id, {x:x + (n.x - block.x), y:y + (n.y - block.y)});
  });
  if (!positions.size) return nodes;
  return nodes.map(n => {
    const at = positions.get(n.id);
    return at ? { ...n, ...at } : n;
  });
}

export function arrangeSelection(nodes: CanvasNode[], ids: string[], mode: 'grid' | 'smart'): CanvasNode[] {
  const selected = new Set(ids);
  const chosen = nodes.filter(n => selected.has(n.id));
  if (chosen.length < 2) return nodes;
  const blocks = layoutBlocks(chosen);
  const anchor = bounds(chosen);
  if (mode === 'grid') return placeBlocks(nodes, blocks, anchor, gridPositions(blocks));
  const area = blocks.reduce((sum, b) => sum + (b.width + gapX) * (b.height + gapY), 0);
  const rowWidth = Math.max(...blocks.map(b => b.width + gapX), Math.sqrt(area * 1.5));
  return placeBlocks(nodes, blocks, anchor, packRows(blocks, rowWidth).offsets);
}

// Use the same margins as “贴合内容”. Keep the frame's top left fixed and
// prefer the original dimensions; widen only if this avoids excessive height.
export function arrangeSection(doc: CanvasDocument, section: CanvasSection): CanvasDocument | undefined {
  const inside = nodesInSection(section, doc.nodes);
  if (inside.length < 2) return doc;
  const blocks = layoutBlocks(inside);
  const ids = new Set(inside.map(n => n.id));
  const outside = doc.nodes.filter(n => !ids.has(n.id));
  const anchor = { x: section.x + 36, y: section.y + 48 };
  let best: {frame: CanvasSection; offsets: Point[]; scale: number} | undefined;
  const widest = Math.ceil(Math.max(...blocks.map(block => block.width)));
  let width = Math.max(section.width - 72, widest);
  while (width <= 12000 - 72) {
    const rows = packRows(blocks, width);
    const w = width + 72;
    const h = Math.max(section.height, Math.ceil(rows.height + 84));
    const scale = Math.max(w / section.width, h / section.height);
    // Section membership is geometric. Never swallow a neighbouring node
    // when expanding, or a second click would move it as well.
    if (h <= 12000 && (!best || scale < best.scale) &&
        !nodesInSection({...section, width:w, height:h}, outside).length) {
      best = {frame:{...section, width:w, height:h}, offsets:rows.offsets, scale};
    }
    width = Math.ceil(rows.nextWidth);
    if (best && (width + 72) / section.width >= best.scale) break;
  }
  if (!best) return;
  const {frame, offsets} = best;
  const nodes = placeBlocks(doc.nodes, blocks, anchor, offsets);
  if (frame.width === section.width && frame.height === section.height)
    return nodes === doc.nodes ? doc : {...doc, nodes};
  return {...doc, nodes, sections: doc.sections?.map(s => s.id === section.id ? frame : s)};
}
