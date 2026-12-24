import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { clamp, type CanvasNode } from './model';

// The saved rectangle is the layout slot. Only the visible media, ports and
// pointer targets use the fitted rectangle. Never write it back on load.
export function mediaFrame(node: CanvasNode, ratio?: number): CanvasNode {
  if (!node.src || (node.kind !== 'image' && node.kind !== 'video')) return node;
  if (!ratio && node.ratio) {
    const [w, h] = node.ratio.split(':').map(Number);
    ratio = w / h;
  }
  if (!(ratio > 0) || !Number.isFinite(ratio)) return node;
  const width = Math.min(node.width, node.height * ratio);
  const height = Math.min(node.height, node.width / ratio);
  return { ...node, width, height, x: node.x + (node.width - width) / 2, y: node.y + (node.height - height) / 2 };
}

// Keep the visible top-left corner fixed even for a narrow portrait in a wide slot.
export function resizeMedia(slot: CanvasNode, frame: CanvasNode, dx: number, dy: number) {
  const { width: w, height: h } = frame;
  const scale = clamp(1 + (dx * w + dy * h) / (w * w + h * h),
    Math.min(220 / w, 160 / h), 1000 / Math.max(w, h));
  const width = clamp(slot.width * scale, 220, 1000);
  const height = clamp(slot.height * scale, 160, 1000);
  return { x: frame.x - (width - w * scale) / 2, y: frame.y - (height - h * scale) / 2, width, height };
}

type Measurement = { ratio: number; poster: boolean };
export type ReportMediaSize = (src: string, width: number, height: number, poster?: boolean) => void;

export function useMediaFrames(nodes: CanvasNode[]) {
  const [sizes, setSizes] = useState(() => new Map<string, Measurement>());
  const pending = useRef(new Map<string, Measurement>());
  const raf = useRef<number | null>(null);
  useEffect(() => () => {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    raf.current = null;
  }, []);
  // Many thumbnails may finish together on a large board. Publish once per frame.
  const report = useCallback<ReportMediaSize>((src, width, height, poster = false) => {
    if (!width || !height || (poster && pending.current.get(src)?.poster === false)) return;
    pending.current.set(src, { ratio: width / height, poster });
    if (raf.current !== null) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = null;
      const batch = pending.current;
      pending.current = new Map();
      setSizes(prev => {
        let next = prev;
        for (const [key, size] of batch) {
          const old = prev.get(key);
          if (old && (!old.poster && size.poster || old.poster === size.poster && old.ratio === size.ratio)) continue;
          if (next === prev) next = new Map(prev);
          next.set(key, size);
        }
        return next;
      });
    });
  }, []);
  // Drop removed sources (including large inline uploads), but keep offscreen cards.
  useEffect(() => {
    if (!sizes.size) return;
    const live = new Set(nodes.map(n => n.src));
    if ([...sizes.keys()].some(src => !live.has(src))) {
      setSizes(prev => new Map([...prev].filter(([src]) => live.has(src))));
    }
  }, [nodes, sizes]);
  const frameFor = useCallback((node: CanvasNode) => mediaFrame(node, sizes.get(node.src)?.ratio), [sizes]);
  const frames = useMemo(() => nodes.map(frameFor), [nodes, frameFor]);
  return { frames, frameFor, sizes, report };
}
