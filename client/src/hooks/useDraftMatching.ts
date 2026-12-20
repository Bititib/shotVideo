import { useCallback, useReducer, useRef, useState } from 'react';

export function promptEditKind(event?: Event) {
  const type = (event as InputEvent | undefined)?.inputType;
  if (type === 'historyUndo' || type === 'historyRedo') return 'history';
  if (type === 'insertFromPaste' || type === 'insertFromDrop') return 'immediate';
  return 'typing';
}

// Signal direct user actions only. A restored draft or a programmatic
// renumbering must not start a scan and re-attach removed assets.
export function useDraftMatching() {
  const [{ autoEditKey, fastEdit }, change] = useReducer(
    (state: { autoEditKey: number; fastEdit: boolean }, fast: boolean) =>
      ({ autoEditKey: state.autoEditKey + 1, fastEdit: fast }), { autoEditKey: 0, fastEdit: false });
  const edited = useCallback((event?: Event) => {
    const kind = promptEditKind(event);
    if (kind !== 'history') change(kind === 'immediate');
  }, []);
  const [attachmentEditKey, attached] = useReducer((n: number) => n + 1, 0);
  const [pending, onPendingChange] = useState(false);
  const beforeSubmitRef = useRef<(() => Promise<boolean>) | null>(null);
  return { edited, attached, pending, props: { autoEditKey, fastEdit, attachmentEditKey, onPendingChange, beforeSubmitRef } };
}
