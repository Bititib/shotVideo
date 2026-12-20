import { useMemo, useSyncExternalStore } from 'react';

// Only this boolean belongs in persistent storage. Library entries stay in memory.
const fallback = new Map<string, boolean>();
const listeners = new Map<string, Set<(enabled:boolean) => void>>();
const decode = (value:string | null) => value !== 'false';

function read(key:string) {
  if (fallback.has(key)) return fallback.get(key)!;
  try { return decode(localStorage.getItem(key)); } catch { return true; }
}

function changed(event:StorageEvent) {
  if (event.key === null) {
    fallback.clear();
    listeners.forEach(group => group.forEach(update => update(true)));
  } else {
    fallback.delete(event.key);
    listeners.get(event.key)?.forEach(update => update(decode(event.newValue)));
  }
}

function preference(key:string) {
  // No synchronous storage reads while typing, dragging or panning the canvas.
  let value = read(key);
  return {
    get: () => value,
    subscribe(notify: () => void) {
      if (!listeners.size) window.addEventListener('storage', changed);
      const group = listeners.get(key) ?? new Set();
      listeners.set(key, group);
      const update = (next:boolean) => { value = next; notify(); };
      group.add(update);
      value = read(key);
      return () => {
        group.delete(update);
        if (!group.size) listeners.delete(key);
        if (!listeners.size) window.removeEventListener('storage', changed);
      };
    },
    set(next:boolean) {
      try {
        localStorage.setItem(key, String(next));
        fallback.delete(key);
      } catch {
        // A restricted browser can still keep the choice across SPA navigation.
        fallback.set(key, next);
      }
      listeners.get(key)?.forEach(update => update(next));
    },
  };
}

export function useSmartReferenceAuto(owner?:number) {
  const store = useMemo(() => preference('lx.smart-reference.auto.' + (owner ? 'user-' + owner : 'guest')), [owner]);
  return [useSyncExternalStore(store.subscribe, store.get, () => true), store.set] as const;
}
