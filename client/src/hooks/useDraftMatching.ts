import { useReducer, useRef, useState } from 'react';

// Only the text input calls edited(). A restored draft or a programmatic
// renumbering must not start an automatic scan and re-attach removed assets.
export function useDraftMatching() {
  const [autoEditKey, edited] = useReducer((n: number) => n + 1, 0);
  const [pending, onPendingChange] = useState(false);
  const beforeSubmitRef = useRef<(() => Promise<boolean>) | null>(null);
  return { edited, pending, props: { autoEditKey, onPendingChange, beforeSubmitRef } };
}
