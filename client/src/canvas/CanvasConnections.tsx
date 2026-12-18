import { memo, useMemo, useLayoutEffect, useRef, useState } from 'react';
import type { CanvasDocument, CanvasNode, Point, View } from './model';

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

// Panning and editing a prompt do not change any connection geometry.
export default memo(function CanvasConnections({ nodes, edges, view, viewport, visible = true, color = '#9bab91', vertical = false }: {
  nodes: CanvasNode[]; edges: CanvasDocument['edges']; view: View; viewport: {width:number;height:number}; visible?: boolean; color?: string; vertical?: boolean;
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
      // A Bezier stays inside its control-point bounds, including backwards links.
      return [{id: edge.id, from, to, curve, dashed, d: dense ? '' : path(from, to, curve),
        left: Math.min(from.x, curve.cex), right: Math.max(curve.cx, to.x),
        top: Math.min(from.y, curve.cey), bottom: Math.max(curve.cy, to.y)}];
    });
  }, [nodes, edges, visible, vertical, dense]);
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
      if (next !== dashed) {dashed = next;ctx.setLineDash(dashed ? [5,4] : []);}
      ctx.beginPath();ctx.moveTo(c.from.x,c.from.y);
      ctx.bezierCurveTo(c.curve.cx,c.curve.cy,c.curve.cex,c.curve.cey,c.to.x,c.to.y);
      ctx.stroke();
    }
  }, [curves, view, viewport, visible, color, dense, vertical]);
  // Rasterize dense graphs in a viewport-sized layer, never a giant world-sized surface.
  // Small graphs retain SVG and the live connection preview stays SVG in either mode.
  if (dense) return <canvas ref={canvas} aria-label="素材关联线" style={{position:'absolute',pointerEvents:'none',
    left:-view.x/view.zoom,top:-view.y/view.zoom,width:viewport.width/view.zoom,height:viewport.height/view.zoom}}/>;
  return <svg className="studio-connections" data-vertical={vertical || undefined} aria-label="素材关联线">
    {shown.map(c=><path key={c.id} d={c.d} className={c.dashed ? 'is-dashed' : 'is-reference'}/>)}
  </svg>;
});
