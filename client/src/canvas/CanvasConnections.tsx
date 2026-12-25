import { memo, useMemo, useLayoutEffect, useRef, useState } from 'react';
import type { CanvasDocument, CanvasNode, Point, View } from './model';

// Infer the dominant direction when a board opens. Never move nodes or store a
// layout flag. A new or ambiguous phone canvas starts with top/bottom ports.
export function prefersVerticalPorts(board: Pick<CanvasDocument, 'nodes' | 'edges'>): boolean {
  if (!board.edges.length) return true;
  const byId = new Map(board.nodes.map(node => [node.id, node]));
  let balance = 0;
  for (const edge of board.edges) {
    const a = byId.get(edge.from), b = byId.get(edge.to);
    if (!a || !b || a === b) continue;
    const dx = Math.abs((a.x + a.width / 2) - (b.x + b.width / 2));
    const dy = Math.abs((a.y + a.height / 2) - (b.y + b.height / 2));
    const sameRow = dy < (a.height + b.height) / 2;
    const sameColumn = dx < (a.width + b.width) / 2;
    if (sameRow && sameColumn) continue;
    if (sameRow || (!sameColumn && dx > dy)) balance--;
    else if (sameColumn || dy > dx) balance++;
  }
  return balance >= 0;
}

// The preview, pointer hit test and both renderers share the same world coordinates.
export function connectionPort(node: CanvasNode, side: 'in' | 'out', vertical = false): Point {
  const offset = side === 'out' ? 1 : 0;
  return {x: node.x + node.width * (vertical ? .5 : offset), y: node.y + node.height * (vertical ? offset : .5)};
}

function controls(from: Point, to: Point, vertical: boolean) {
  const dx = vertical ? 0 : Math.max(80, Math.abs(to.x - from.x) * .5);
  const dy = vertical ? Math.max(24, Math.abs(to.y - from.y) * .5) : 0;
  return {cx: from.x + dx, cy: from.y + dy, cex: to.x - dx, cey: to.y - dy};
}

function path(from: Point, to: Point, curve: ReturnType<typeof controls>) {
  return `M${from.x},${from.y} C${curve.cx},${curve.cy} ${curve.cex},${curve.cey} ${to.x},${to.y}`;
}

export function connectionPath(from: Point, to: Point, vertical = false) {
  return path(from, to, controls(from, to, vertical));
}

// Hit-test only on a click, never on a move. The same test works on the SVG
// and dense canvas layers without intercepting a marquee started over a wire.
export function connectionAt(nodes: CanvasNode[], edges: CanvasDocument['edges'], point: Point, view: View, vertical: boolean) {
  if (!edges.length) return;
  const byId = new Map(nodes.map(node => [node.id, node]));
  let best = 6 / view.zoom, id: string | undefined;
  for (const edge of edges) {
    const a = byId.get(edge.from), b = byId.get(edge.to);
    if (!a || !b) continue;
    const p = connectionPort(a, 'out', vertical), q = connectionPort(b, 'in', vertical);
    const { cx, cy, cex, cey } = controls(p, q, vertical);
    if (point.x < Math.min(p.x, cex) - best || point.x > Math.max(q.x, cx) + best
      || point.y < Math.min(p.y, cey) - best || point.y > Math.max(q.y, cy) + best) continue;
    const steps = Math.min(256, Math.ceil(Math.sqrt(Math.hypot(q.x - p.x, q.y - p.y) * view.zoom)) + 12);
    let x = p.x, y = p.y;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps, u = 1 - t;
      const nextX = u ** 3 * p.x + 3 * u * t * (u * cx + t * cex) + t ** 3 * q.x;
      const nextY = u ** 3 * p.y + 3 * u * t * (u * cy + t * cey) + t ** 3 * q.y;
      const dx = nextX - x, dy = nextY - y;
      const along = Math.max(0, Math.min(1, ((point.x - x) * dx + (point.y - y) * dy) / (dx * dx + dy * dy || 1)));
      const distance = Math.hypot(point.x - x - along * dx, point.y - y - along * dy);
      if (distance <= best) { best = distance; id = edge.id; }
      x = nextX; y = nextY;
    }
  }
  return id;
}

// Panning and editing a prompt do not change any connection geometry.
export default memo(function CanvasConnections({ nodes, edges, view, viewport, visible = true, color = '#9bab91', vertical = false, activeTargetId }: {
  nodes: CanvasNode[]; edges: CanvasDocument['edges']; view: View; viewport: {width:number;height:number}; visible?: boolean; color?: string; vertical?: boolean; activeTargetId?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [canvasFailed, setCanvasFailed] = useState(false);
  const dense = edges.length > 300 && !canvasFailed;
  const curves = useMemo(() => {
    if (!visible) return [];
    const byId = new Map(nodes.map(node => [node.id, node]));
    return edges.flatMap(edge => {
      const a = byId.get(edge.from), b = byId.get(edge.to);
      if (!a || !b) return [];
      const from = connectionPort(a, 'out', vertical), to = connectionPort(b, 'in', vertical);
      const curve = controls(from, to, vertical);
      const dashed = (a.kind === 'video' && b.kind === 'video') || !(a.kind === 'text' ? a.text : a.src);
      const active = Boolean(activeTargetId && edge.to === activeTargetId);
      // A Bezier stays inside its control-point bounds, including backwards links.
      return [{id: edge.id, from, to, curve, dashed, active, d: dense ? '' : path(from, to, curve),
        left: Math.min(from.x, curve.cex), right: Math.max(curve.cx, to.x),
        top: Math.min(from.y, curve.cey), bottom: Math.max(curve.cy, to.y)}];
    });
  }, [nodes, edges, visible, vertical, dense, activeTargetId]);
  const left=(-128-view.x)/view.zoom, top=(-128-view.y)/view.zoom;
  const right=(viewport.width+128-view.x)/view.zoom, bottom=(viewport.height+128-view.y)/view.zoom;
  const shown=curves.filter(c=>c.right>=left&&c.left<=right&&c.bottom>=top&&c.top<=bottom);
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const ctx = element.getContext('2d');
    if (!ctx) {setCanvasFailed(true);return;}
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.ceil(viewport.width*ratio), height = Math.ceil(viewport.height*ratio);
    if (element.width !== width) element.width = width;
    if (element.height !== height) element.height = height;
    ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,width,height);
    ctx.setTransform(ratio*view.zoom,0,0,ratio*view.zoom,ratio*view.x,ratio*view.y);
    // Sub-pixel dashes in a zoomed-out dense graph cost far more than their visible detail.
    ctx.strokeStyle=color;ctx.lineWidth=vertical ? 1.4 : 1.7;
    let dashed: boolean | undefined;
    for (const c of shown) {
      const next = view.zoom >= .5 && c.dashed;
      if (next !== dashed) {
        if (dashed !== undefined) ctx.stroke();
        dashed = next;
        ctx.setLineDash(dashed ? [5,4] : []);
        ctx.beginPath();
      }
      ctx.moveTo(c.from.x,c.from.y);
      ctx.bezierCurveTo(c.curve.cx,c.curve.cy,c.curve.cex,c.curve.cey,c.to.x,c.to.y);
    }
    if (dashed !== undefined) ctx.stroke();
  }, [curves, view, viewport, visible, color, dense, vertical]);
  // Rasterize dense graphs in a viewport-sized layer, never a giant world-sized surface.
  // Small graphs retain SVG and the live connection preview stays SVG in either mode.
  if (dense) return <canvas ref={canvas} aria-label="素材关联线" style={{position:'absolute',pointerEvents:'none',
    left:0,top:0,width:viewport.width,height:viewport.height,transformOrigin:'0 0',willChange:'transform',
    transform:`scale(${1 / view.zoom}) translate(${-view.x}px,${-view.y}px)`}}/>;
  return <svg className="studio-connections" data-vertical={vertical || undefined} aria-label="素材关联线">
    {shown.map(c=><path key={c.id} d={c.d} className={(c.dashed ? 'is-dashed' : 'is-reference') + (c.active ? ' is-active-link' : '')}/>)}
  </svg>;
});
