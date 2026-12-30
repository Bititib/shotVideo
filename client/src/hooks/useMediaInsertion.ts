import { useCallback, useLayoutEffect, useRef, type MouseEvent } from 'react';
import { MEDIA_REFERENCE_LABELS, MEDIA_REFERENCE_NAMES, parseMediaReferences, type MediaReferenceKind } from '../../../shared/mediaReferences';
import { draftMentions, type NamedReference } from '../../../shared/editorPrompt';

export function keepPromptSelection(event: MouseEvent) {
  if (event.button === 0) event.preventDefault();
}

// Work in visible coordinates. A thumbnail never searches by name or assigns
// the other occurrences of an unresolved marker, even if the numbers match.
export function mediaInsertionRange(area: HTMLTextAreaElement, kind: MediaReferenceKind, unbound?: number[],
  syntax: 'canvas' | 'editor' = 'editor', mentions?: readonly {start:number; text:string; syntax?:string}[]) {
  const {value} = area;
  let {selectionStart: start, selectionEnd: end} = area;
  const collapsed = start === end;
  for (const ref of mentions ?? parseMediaReferences(value, syntax)) {
    const after = ref.start + ref.text.length;
    if (ref.start >= end) break;
    if (after <= start || ref.syntax === 'legacy') continue;
    // Preserve a bound chip as a unit. Inside an unresolved placeholder,
    // choosing a source completes just that occurrence.
    if (collapsed && !unbound?.includes(ref.start)) {
      const next = value[after] === ' ' ? after + 1 : after;
      return {start: next, end: next};
    }
    start = Math.min(start, ref.start);
    end = Math.max(end, after);
  }
  // The picker may already have closed on pointerdown. Reuse a pending @
  // without consuming a finished marker or the surrounding sentence.
  const prefix = /[@＠](图(?:片)?|视(?:频)?|音(?:频)?|image|video|audio)?$/i.exec(value.slice(Math.max(0, start - 6), start));
  if (prefix && (!prefix[1] || MEDIA_REFERENCE_LABELS[kind].startsWith(prefix[1]) ||
    MEDIA_REFERENCE_NAMES[kind].toLowerCase() === prefix[1].toLowerCase())) start -= prefix[0].length;
  // Each marker includes one trailing space. Reuse the existing separator.
  if (value[end] === ' ') end++;
  return {start, end};
}

type Insertion = {area: HTMLTextAreaElement; value: string; caret: number; scroll: number};

function restoreSelection({area, value, caret, scroll}: Insertion) {
  if (!area.isConnected || area.value !== value) return;
  area.focus({preventScroll: true});
  area.setSelectionRange(caret, caret);
  area.scrollTop = scroll;
}

/** Read the actual selection at click time, including cursor moves without a
 * text edit. Restore it after React commits the controlled value, before the
 * next click. In a batch the textarea belongs to the clicked creative only. */
export function useMediaInsertion(named?: NamedReference[]) {
  const pending = useRef<Insertion>();
  useLayoutEffect(() => {
    const edit = pending.current;
    pending.current = undefined;
    if (edit) restoreSelection(edit);
  });
  return useCallback((area: HTMLTextAreaElement | null, kind: MediaReferenceKind, ordinal: number,
    onChange: (value: string, caret: number, replaced: {start:number; end:number}) => void, namedReferences = named) => {
    if (!area || area.disabled || area.readOnly || !Number.isInteger(ordinal) || ordinal < 1) return;
    const mentions = draftMentions({prompt:area.value,namedReferences});
    const {start, end} = mediaInsertionRange(area, kind, undefined, 'canvas', mentions);
    const original = area.value.slice(start,end).trimEnd();
    const prefix = /^[@＠]/.test(original) ? original.slice(1).replace(/\d+$/, '') : '';
    const name = prefix.toLowerCase() === MEDIA_REFERENCE_NAMES[kind].toLowerCase() ? prefix : MEDIA_REFERENCE_LABELS[kind];
    const token = (original.startsWith('＠') ? '＠':'@') + name + ordinal + ' ';
    const value = area.value.slice(0, start) + token + area.value.slice(end);
    const edit = {area, value, caret: start + token.length, scroll: area.scrollTop};
    // Even identical text can replace an alias with a different attachment.
    if (value === area.value) restoreSelection(edit);
    else pending.current = edit;
    onChange(value, edit.caret, {start, end});
  }, [named]);
}
