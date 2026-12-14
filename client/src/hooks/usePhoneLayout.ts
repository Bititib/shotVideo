import { useSyncExternalStore } from 'react';

const query = '(max-width: 767px)';
function subscribe(update: () => void) {
  const media = window.matchMedia?.(query);
  media?.addEventListener?.('change', update);
  return () => media?.removeEventListener?.('change', update);
}
export function usePhoneLayout() {
  return useSyncExternalStore(subscribe, () => Boolean(window.matchMedia?.(query)?.matches), () => false);
}
