import { bounds, type CanvasNode, type Point } from './model';

// Move whole groups as a unit. Explicitly arranging just one group arranges its members.
export function arrangeSelection(nodes: CanvasNode[], ids: string[], mode: 'grid' | 'smart'): CanvasNode[] {
  const selected = new Set(ids);
  const chosen = nodes.filter(n => selected.has(n.id));
  if (chosen.length < 2) return nodes;
  const insideGroup = chosen.every(n => n.group === chosen[0].group);
  const groups = new Map<string | CanvasNode, CanvasNode[]>();
  for (const n of chosen) {
    const key = n.group && !insideGroup ? n.group : n;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(n);
  }
  const blocks = Array.from(groups.values(), members => ({ members, ...bounds(members) }));
  const anchor = bounds(chosen);
  const positions = new Map<string, Point>();
  const gapX = 48, gapY = 80;
  const columns = Math.ceil(Math.sqrt(blocks.length));
  const cellWidth = Math.max(...blocks.map(b => b.width)) + gapX;
  const cellHeight = Math.max(...blocks.map(b => b.height)) + gapY;
  // Pack mixed sizes into rows of natural width. Tall cards only add height to their own row.
  const area = blocks.reduce((sum, b) => sum + (b.width + gapX) * (b.height + gapY), 0);
  const rowWidth = Math.max(cellWidth, Math.sqrt(area * 1.5));
  let left = 0, top = 0, rowHeight = 0;
  for (const [index, block] of blocks.entries()) {
    if (mode === 'grid') {
      left = index % columns * cellWidth;
      top = Math.floor(index / columns) * cellHeight;
    } else if (left && left + block.width > rowWidth) {
      top += rowHeight + gapY;
      left = rowHeight = 0;
    }
    for (const n of block.members) {
      const dx = anchor.x + left - block.x, dy = anchor.y + top - block.y;
      if (dx || dy) positions.set(n.id, { x: n.x + dx, y: n.y + dy });
    }
    left += block.width + gapX;
    rowHeight = Math.max(rowHeight, block.height);
  }
  if (!positions.size) return nodes;
  return nodes.map(n => {
    const at = positions.get(n.id);
    return at ? { ...n, ...at } : n;
  });
}
