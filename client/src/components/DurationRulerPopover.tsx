import React, { useEffect, useRef } from 'react';

interface DurationRulerPopoverProps {
  durations: number[];
  value: number;
  onChange: (sec: number) => void;
}

const TICK_STEP = 14;
const PAD_TICKS = 6;

export default function DurationRulerPopover({
  durations,
  value,
  onChange,
}: DurationRulerPopoverProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ active: boolean; startX: number; startScroll: number; moved: boolean }>({
    active: false,
    startX: 0,
    startScroll: 0,
    moved: false,
  });
  const isProgrammaticRef = useRef(false);

  const scrollToIndex = (index: number, smooth = true) => {
    const el = trackRef.current;
    if (!el) return;
    isProgrammaticRef.current = true;
    el.scrollTo({ left: (PAD_TICKS + index) * TICK_STEP, behavior: smooth ? 'smooth' : 'auto' });
    window.setTimeout(() => {
      isProgrammaticRef.current = false;
    }, smooth ? 180 : 24);
  };

  useEffect(() => {
    const idx = Math.max(0, durations.indexOf(value));
    scrollToIndex(idx, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const syncFromScroll = () => {
    const el = trackRef.current;
    if (!el || isProgrammaticRef.current) return;
    const rawIdx = Math.round(el.scrollLeft / TICK_STEP) - PAD_TICKS;
    const idx = Math.max(0, Math.min(durations.length - 1, rawIdx));
    const nextSec = durations[idx];
    if (nextSec !== undefined && nextSec !== value) onChange(nextSec);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = trackRef.current;
    if (!el) return;
    dragRef.current = { active: true, startX: e.clientX, startScroll: el.scrollLeft, moved: false };
    el.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = trackRef.current;
    if (!el || !dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.startX;
    if (Math.abs(dx) > 2) dragRef.current.moved = true;
    el.scrollLeft = dragRef.current.startScroll - dx;
    syncFromScroll();
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = trackRef.current;
    if (!el || !dragRef.current.active) return;
    const wasMoved = dragRef.current.moved;
    dragRef.current.active = false;
    try {
      el.releasePointerCapture(e.pointerId);
    } catch {}
    if (wasMoved) {
      const rawIdx = Math.round(el.scrollLeft / TICK_STEP) - PAD_TICKS;
      const idx = Math.max(0, Math.min(durations.length - 1, rawIdx));
      onChange(durations[idx]);
      scrollToIndex(idx, true);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const delta = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    const curIdx = Math.max(0, durations.indexOf(value));
    const nextIdx = Math.max(0, Math.min(durations.length - 1, curIdx + (delta > 0 ? 1 : -1)));
    if (nextIdx !== curIdx) {
      onChange(durations[nextIdx]);
      scrollToIndex(nextIdx, true);
    }
  };

  return (
    <div className="absolute left-0 sm:left-1/2 sm:-translate-x-1/2 top-full mt-1.5 w-[160px] max-w-[calc(100vw-2rem)] h-[34px] rounded-lg lx-composer z-40 overflow-hidden select-none flex items-center">
      {/* Scrollable ruler window */}
      <div className="relative flex-1 h-full overflow-hidden">
        {/* Center fixed indigo needle */}
        <span className="pointer-events-none absolute left-1/2 top-1.5 bottom-1.5 -translate-x-1/2 w-[2px] rounded-full bg-indigo-500 z-20" />

        {/* Subtle left/right fade masks */}
        <div
          className="pointer-events-none absolute inset-y-0 left-0 w-5 z-10"
          style={{ background: 'linear-gradient(90deg, var(--lx-surface) 0%, transparent 100%)' }}
        />
        <div
          className="pointer-events-none absolute inset-y-0 right-0 w-5 z-10"
          style={{ background: 'linear-gradient(270deg, var(--lx-surface) 0%, transparent 100%)' }}
        />

        <div
          ref={trackRef}
          onScroll={syncFromScroll}
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className="w-full h-full overflow-x-auto flex items-center cursor-grab active:cursor-grabbing [&::-webkit-scrollbar]:hidden"
          style={{
            scrollbarWidth: 'none',
            paddingLeft: `calc(50% - ${TICK_STEP / 2}px)`,
            paddingRight: `calc(50% - ${TICK_STEP / 2}px)`,
          }}
        >
          {/* Decorative lead-in ticks so left edge is never empty */}
          {Array.from({ length: PAD_TICKS }).map((_, i) => (
            <span
              key={`pre-${i}`}
              style={{ width: TICK_STEP }}
              className="shrink-0 h-full flex items-center justify-center pointer-events-none"
            >
              <span className="block w-[1px] h-1.5 rounded-full bg-current opacity-15" />
            </span>
          ))}

          {durations.map((sec, idx) => {
            const active = sec === value;
            const isMajor = sec % 5 === 0 || idx === 0 || idx === durations.length - 1;
            return (
              <button
                key={sec}
                type="button"
                onClick={() => {
                  if (dragRef.current.moved) return;
                  onChange(sec);
                  scrollToIndex(idx, true);
                }}
                aria-label={`${sec}秒`}
                style={{ width: TICK_STEP }}
                className="shrink-0 h-full flex items-center justify-center cursor-pointer"
              >
                <span
                  className={`block rounded-full transition-opacity ${
                    active
                      ? 'w-[2px] h-4 bg-transparent'
                      : isMajor
                        ? 'w-[1.5px] h-3.5 bg-current opacity-60'
                        : 'w-[1px] h-2 bg-current opacity-28'
                  }`}
                />
              </button>
            );
          })}

          {/* Decorative lead-out ticks so right edge is never empty */}
          {Array.from({ length: PAD_TICKS }).map((_, i) => (
            <span
              key={`post-${i}`}
              style={{ width: TICK_STEP }}
              className="shrink-0 h-full flex items-center justify-center pointer-events-none"
            >
              <span className="block w-[1px] h-1.5 rounded-full bg-current opacity-15" />
            </span>
          ))}
        </div>
      </div>

      {/* Compact right readout */}
      <div className="h-full px-2 border-l lx-border flex items-center justify-center shrink-0 min-w-[36px]">
        <span className="text-[11px] font-semibold tabular-nums text-indigo-500">{value}s</span>
      </div>
    </div>
  );
}
