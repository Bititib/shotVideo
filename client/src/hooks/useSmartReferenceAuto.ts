import { useMemo, useSyncExternalStore } from 'react';

// Only this boolean belongs in persistent storage. Library entries stay in memory.
const fallback = new Map<string, boolean>();
const listeners = new Map<string, Set<(enabled:boolean | null) => void>>();
const decode = (value:string | null) => value === 'true' ? true : value === 'false' ? false : null;

function read(key:string, initial:boolean) {
  if (fallback.has(key)) return fallback.get(key)!;
  try { return decode(localStorage.getItem(key)) ?? initial; } catch { return initial; }
}

function changed(event:StorageEvent) {
  if (event.key === null) {
    fallback.clear();
    listeners.forEach(group => group.forEach(update => update(null)));
  } else {
    fallback.delete(event.key);
    listeners.get(event.key)?.forEach(update => update(decode(event.newValue)));
  }
}

function preference(key:string, initial:boolean) {
  // No synchronous storage reads while typing, dragging or panning the canvas.
  let value = read(key, initial);
  return {
    get: () => value,
    subscribe(notify: () => void) {
      if (!listeners.size) window.addEventListener('storage', changed);
      const group = listeners.get(key) ?? new Set();
      listeners.set(key, group);
      const update = (next:boolean | null) => { value = next ?? initial; notify(); };
      group.add(update);
      value = read(key, initial);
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

export function useSmartReferenceAuto(owner?:number, scope: 'generation' | 'canvas' = 'generation') {
  const initial = scope !== 'canvas';
  const key = (scope === 'canvas' ? 'lx.canvas.smart-reference.auto.' : 'lx.smart-reference.auto.') + (owner ? 'user-' + owner : 'guest');
  const store = useMemo(() => preference(key, initial), [key, initial]);
  return [useSyncExternalStore(store.subscribe, store.get, () => initial), store.set] as const;
}
