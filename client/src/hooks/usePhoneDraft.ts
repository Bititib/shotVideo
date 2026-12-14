import { useLayoutEffect, useState } from 'react';

// Only keep the two active editors in this tab. Never persist uploaded files,
// task IDs, quotes or submission state in browser storage.
const values = new Map<string, unknown>();
export function clearPhoneDrafts() { values.clear(); }

export function usePhoneDraft<T>(
  key: string | null, initial: T | (() => T), fresh = false,
) {
  const state = useState<T>(() => {
    if (key && !fresh && values.has(key)) return values.get(key) as T;
    return typeof initial === 'function' ? (initial as () => T)() : initial;
  });
  const value = state[0];
  useLayoutEffect(() => {
    if (key) values.set(key, value);
  }, [key, value]);
  return state;
}
