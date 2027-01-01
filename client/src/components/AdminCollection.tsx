import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAuthStore } from '../stores/authStore';

export interface CollectionColumn<T> { title: string; width?: string; align?: 'left' | 'right' | 'center'; render: (item: T) => ReactNode; sort?: (item: T) => string | number; }
export default function AdminCollection<T>({
  name, items, id, columns, children, listItem, listHeader,
  selected = [], onSelect, selectable = () => true,
  toolbarStart, emptyState, rowHeight = 62, minTableWidth = 960,
}: {
  name: string; items: T[]; id: (item: T) => string; columns: CollectionColumn<T>[];
  children?: (items: T[]) => ReactNode; listItem?: (item: T) => ReactNode; listHeader?: ReactNode;
  selected?: string[]; onSelect?: (ids: string[]) => void; selectable?: (item: T) => boolean;
  toolbarStart?: ReactNode; emptyState?: ReactNode; rowHeight?: number; minTableWidth?: number;
}) {
  const user = useAuthStore(state => state.user?.id);
  const key = `collection:${user}:${name}`;
  const [view, setView] = useState(() => { try { return JSON.parse(sessionStorage.getItem(key) || '{}'); } catch { return {}; } });
  const [top, setTop] = useState(Number(view.top) || 0);
  const viewport = useRef<HTMLDivElement>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const mode = view.mode === 'cards' ? 'cards' : 'table';
  useLayoutEffect(() => { if (viewport.current) viewport.current.scrollTop = Number(view.top) || 0; }, [mode]);
  const sort = columns[view.sort || 0]?.sort;
  const sorted = useMemo(() => [...items].sort((a, b) => {
    if (!sort) return 0;
    const x = sort(a), y = sort(b);
    return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'zh-CN', { numeric: true })) * (view.desc ? -1 : 1);
  }), [items, sort, view.desc]);
  useEffect(() => { try { sessionStorage.setItem(key, JSON.stringify(view)); } catch {} }, [key, view]);
  const pages = Math.max(1, Math.ceil(sorted.length / 24));
  const page = Math.min(Math.max(1, Number(view.page) || 1), pages);
  const start = Math.max(0, Math.min(Math.floor(top / rowHeight) - 4, Math.max(0, sorted.length - 16)));
  const visible = sorted.slice(start, start + 22);
  const candidates = useMemo(() => items.filter(selectable).map(id), [items, selectable, id]);
  const selectedInView = useMemo(() => candidates.filter(cid => selected.includes(cid)), [candidates, selected]);
  const allSelected = candidates.length > 0 && selectedInView.length === candidates.length;
  const someSelected = selectedInView.length > 0 && !allSelected;
  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected;
  }, [someSelected]);
  const toggleAll = () => onSelect?.(allSelected ? [] : candidates);
  const toggle = (item: T) => onSelect?.(selected.includes(id(item)) ? selected.filter(key => key !== id(item)) : [...selected, id(item)]);
  const updateView = (patch: any) => { setView((old: any) => ({ ...old, top: 0, ...(listItem ? { page: 1 } : {}), ...patch })); setTop(0); if (viewport.current) viewport.current.scrollTop = 0; };
  const colSpan = columns.length + (onSelect ? 1 : 0);
  const sortableCols = columns.map((column, index) => ({ column, index })).filter(entry => Boolean(entry.column.sort));

  const toolbar = (
    <div className={`admin-list-tools flex flex-wrap items-center justify-between gap-2 px-3 sm:px-3.5 py-2.5 ${mode === 'table' && !listItem ? 'border-b border-[var(--lx-border)] bg-transparent' : 'admin-panel mb-3'}`}>
      <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0 sm:min-w-[220px]">
        {toolbarStart ? toolbarStart : <span className="text-xs text-[var(--lx-muted)] tabular-nums">共 {items.length} 条</span>}
      </div>
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        {toolbarStart && <span className="text-[11px] text-[var(--lx-muted)] tabular-nums pr-0.5">{items.length} 条</span>}
        {onSelect && (mode === 'cards' || Boolean(listItem)) && (
          <button type="button" onClick={toggleAll} className="admin-btn-ghost admin-compact-btn px-2.5 py-1 text-xs">
            {allSelected ? '取消全选' : `全选 (${candidates.length})`}
          </button>
        )}
        {sortableCols.length > 0 && (
          <div className="inline-flex items-center gap-1">
            <select aria-label="排序字段" value={view.sort || 0} onChange={e => updateView({ sort: Number(e.target.value) })} className="admin-input admin-compact-btn px-2 py-1 text-xs">
              {sortableCols.map(({ column, index }) => <option key={index} value={index}>{column.title}</option>)}
            </select>
            <button type="button" title={view.desc ? '当前降序，点击切换升序' : '当前升序，点击切换降序'} onClick={() => updateView({ desc: !view.desc })} className="admin-btn-ghost admin-compact-btn px-2 py-1 text-xs">
              <span aria-hidden="true">{view.desc ? '↓' : '↑'}</span> {view.desc ? '降序' : '升序'}
            </button>
          </div>
        )}
        {!listItem && (
          <div className="inline-flex items-center p-0.5 rounded-lg border border-[var(--lx-border)] bg-[var(--lx-pill)]">
            <button type="button" aria-pressed={mode === 'table'} onClick={() => updateView({ mode: 'table' })} className={`admin-compact-btn px-2.5 py-0.5 rounded-md text-xs font-medium transition-colors ${mode === 'table' ? 'bg-[var(--lx-surface)] text-[var(--lx-text)] shadow-sm' : 'text-[var(--lx-muted)] hover:text-[var(--lx-text)]'}`}>表格</button>
            <button type="button" aria-pressed={mode === 'cards'} onClick={() => updateView({ mode: 'cards' })} className={`admin-compact-btn px-2.5 py-0.5 rounded-md text-xs font-medium transition-colors ${mode === 'cards' ? 'bg-[var(--lx-surface)] text-[var(--lx-text)] shadow-sm' : 'text-[var(--lx-muted)] hover:text-[var(--lx-text)]'}`}>卡片</button>
          </div>
        )}
      </div>
    </div>
  );

  if (mode === 'table' && !listItem) {
    return (
      <section className="admin-collection admin-panel overflow-hidden">
        {toolbar}
        {items.length === 0 ? (
          emptyState || <div className="text-center py-12 text-xs text-[var(--lx-muted)]">暂无数据</div>
        ) : (
          <div ref={viewport} className="admin-table-viewport overflow-auto" style={{ maxHeight: 620 }} onScroll={e => { const next = e.currentTarget.scrollTop; setTop(next); setView((old: any) => ({ ...old, top: next })); }}>
            <table className="w-full text-sm border-collapse" style={{ minWidth: minTableWidth, tableLayout: 'fixed' }} aria-label={name} aria-rowcount={items.length + 1}>
              <thead className="sticky top-0 z-10 admin-table-head">
                <tr>
                  {onSelect && (
                    <th className="w-10 px-3 py-2.5 text-center">
                      <input
                        ref={selectAllRef}
                        type="checkbox"
                        className="h-3.5 w-3.5 rounded accent-[var(--earth-primary)] align-middle"
                        aria-label={allSelected ? '取消全选' : '全选当前筛选结果'}
                        disabled={candidates.length === 0}
                        checked={allSelected}
                        onChange={toggleAll}
                      />
                    </th>
                  )}
                  {columns.map((column, index) => (
                    <th
                      key={index}
                      style={column.width ? { width: column.width } : undefined}
                      className={`px-3.5 py-2.5 text-xs font-semibold tracking-wide whitespace-nowrap ${column.align === 'right' ? 'text-right' : column.align === 'center' ? 'text-center' : 'text-left'}`}
                    >
                      {column.title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {start > 0 && <tr aria-hidden="true"><td colSpan={colSpan} style={{ height: start * rowHeight, padding: 0 }} /></tr>}
                {visible.map((item, index) => (
                  <tr key={id(item)} aria-rowindex={start + index + 2} className="admin-table-row" style={{ height: rowHeight }}>
                    {onSelect && (
                      <td className="px-3 text-center">
                        <input
                          type="checkbox"
                          className="h-3.5 w-3.5 rounded accent-[var(--earth-primary)] align-middle"
                          aria-label={`选择 ${id(item)}`}
                          disabled={!selectable(item)}
                          checked={selected.includes(id(item))}
                          onChange={() => toggle(item)}
                        />
                      </td>
                    )}
                    {columns.map((column, columnIndex) => (
                      <td key={columnIndex} className={`px-3.5 py-2 align-middle overflow-hidden ${column.align === 'right' ? 'text-right' : column.align === 'center' ? 'text-center' : 'text-left'}`}>
                        {column.render(item)}
                      </td>
                    ))}
                  </tr>
                ))}
                {start + visible.length < sorted.length && <tr aria-hidden="true"><td colSpan={colSpan} style={{ height: (sorted.length - start - visible.length) * rowHeight, padding: 0 }} /></tr>}
              </tbody>
            </table>
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="admin-collection">
      {toolbar}
      {items.length === 0 ? (
        emptyState || <div className="admin-panel text-center py-12 text-xs text-[var(--lx-muted)]">暂无数据</div>
      ) : listItem ? (
        <>
          <div className="admin-list-view">{listHeader}<ul aria-label={name}>{sorted.slice((page - 1) * 24, page * 24).map(item => <li key={id(item)}>{listItem(item)}</li>)}</ul></div>
          {pages > 1 && <div className="admin-list-pagination flex items-center justify-center gap-3 p-4 text-xs text-[var(--lx-muted)]"><button type="button" className="admin-btn-ghost admin-compact-btn px-3 py-1" disabled={page === 1} onClick={() => updateView({ page: page - 1 })}>上一页</button><span className="tabular-nums">{page} / {pages}</span><button type="button" className="admin-btn-ghost admin-compact-btn px-3 py-1" disabled={page === pages} onClick={() => updateView({ page: page + 1 })}>下一页</button></div>}
        </>
      ) : (
        <>
          {children?.(sorted.slice((page - 1) * 24, page * 24))}
          {pages > 1 && <div className="flex items-center justify-center gap-3 p-4 text-xs text-[var(--lx-muted)]"><button type="button" className="admin-btn-ghost admin-compact-btn px-3 py-1" disabled={page === 1} onClick={() => updateView({ page: page - 1 })}>上一页</button><span className="tabular-nums">{page} / {pages}</span><button type="button" className="admin-btn-ghost admin-compact-btn px-3 py-1" disabled={page === pages} onClick={() => updateView({ page: page + 1 })}>下一页</button></div>}
        </>
      )}
    </section>
  );
}
