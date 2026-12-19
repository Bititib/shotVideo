import { useEffect, useRef, type ReactNode } from 'react';

export default function AdminDrawer({ title, blocked, onClose, children, wide = false, compact = false, modal = false, panelClassName = '' }: {
  title: string; blocked: boolean; onClose: () => void; children: ReactNode; wide?: boolean; compact?: boolean; modal?: boolean; panelClassName?: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panel.current?.focus();
    return () => { document.body.style.overflow = overflow; previous?.focus({ preventScroll: true }); };
  }, []);
  return (
    <div className={`fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex ${compact || modal ? 'items-center justify-center p-4' : 'justify-end'}`} onMouseDown={e => {
      if (e.target === e.currentTarget && !blocked) onClose();
    }}>
      <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}
        className={`w-full ${modal ? 'max-w-5xl max-h-[92vh] rounded-2xl flex flex-col border border-[var(--lx-border)]' : compact ? 'max-w-md max-h-[90vh] rounded-2xl border border-[var(--lx-border)]' : `h-full ${wide ? 'max-w-6xl' : 'max-w-3xl'} border-l border-[var(--lx-border)]`} overflow-y-auto bg-[var(--lx-surface)] text-[var(--lx-text)] shadow-2xl ${panelClassName}`}
        onKeyDown={e => {
          if (e.key === 'Escape' && !blocked) { e.stopPropagation(); onClose(); }
          if (e.key !== 'Tab') return;
          const scope = panel.current?.querySelector('[aria-modal="true"]') || panel.current;
          const nodes = (Array.from(scope?.querySelectorAll('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]') || []) as HTMLElement[]).filter(node => node.getClientRects().length);
          const first = nodes[0], last = nodes[nodes.length - 1];
          if (!first) { e.preventDefault(); return; }
          if (e.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }}>
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-[var(--lx-border)] bg-[var(--lx-surface)]/95 backdrop-blur px-5 py-3.5">
          <h2 className="text-sm font-semibold text-[var(--lx-text)] truncate">{title}</h2>
          <button type="button" aria-label="关闭" disabled={blocked} title={blocked ? '请先完成当前编辑或批量操作' : '关闭详情'} onClick={onClose} className="admin-btn-ghost admin-compact-btn px-3 py-1 text-xs shrink-0 disabled:opacity-50">{modal ? '×' : '关闭'}</button>
        </div>
        {children}
      </div>
    </div>
  );
}
