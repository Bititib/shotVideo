import { MEDIA_REFERENCE_LABELS, MEDIA_REFERENCE_NAMES, mediaFilenameSuffix, parseMediaReferences, type MediaReferenceKind } from './mediaReferences.js';

export type NamedReference = { start: number; text: string; labels: string[] };

export function parseNamedReferences(prompt: string, value: unknown, maxNameLength = 128): NamedReference[] | undefined {
  if (!Array.isArray(value)) return;
  const names: NamedReference[] = [];
  let end = 0;
  for (const item of value) {
    if (!item || !Number.isSafeInteger(item.start) || item.start < end || typeof item.text !== 'string' ||
        item.text.length > maxNameLength || !/^[@＠][^@＠\r\n]+$/u.test(item.text) || !prompt.startsWith(item.text, item.start) ||
        !Array.isArray(item.labels) || !item.labels.length || item.labels.length > 3 ||
        !item.labels.every((label: unknown) => typeof label === 'string' && /^(图片|视频|音频)[1-9]\d{0,4}$/.test(label))) continue;
    names.push({start: item.start, text: item.text, labels: [...new Set<string>(item.labels)]});
    end = item.start + item.text.length;
  }
  return names.length ? names : undefined;
}

export type PromptDraft = { prompt: string; namedReferences?: NamedReference[] };

export function moveNames(names: NamedReference[] | undefined, from: number, to: number, delta: number) {
  if (!names) return;
  const next = names.flatMap(ref => ref.start >= to ? [{...ref,start:ref.start+delta}]
    : ref.start + ref.text.length <= from ? [ref] : []);
  return next.length ? next : undefined;
}

export function editRange(previous: string, value: string, caret?: number) {
  const delta = value.length - previous.length;
  let left = 0, right = value.length;
  if (caret != null && caret >= delta && previous.slice(caret - delta) === value.slice(caret)) right = caret;
  while (left < Math.min(right, right - delta) && previous[left] === value[left]) left++;
  while (right > left && right - delta > left && previous[right - delta - 1] === value[right - 1]) right--;
  return {left,right,delta};
}

export function namesAfterEdit(previous: string, named: NamedReference[] | undefined, value: string, caret?: number) {
  if (!named?.length) return;
  const {left,right,delta} = editRange(previous,value,caret);
  const moved = moveNames(named,left,right-delta,delta)?.filter(ref => {
    const end = ref.start + ref.text.length;
    if (mediaFilenameSuffix(value,end)) return false;
    if (end !== left) return true;
    // Appending a digit or extension starts a different name. Never let a
    // previous @图片2 binding consume the prefix of @图片23 or @图片2.png.
    if (/[0-9_]/.test(value[end] ?? '')) return false;
    return !/[a-z]/i.test(value[end] ?? '') || /^[@＠](?:参考)?(?:图片|图|视频|音频)\d+$/.test(ref.text);
  });
  return moved?.length ? moved : undefined;
}

export function readEditorPrompt(value: unknown): PromptDraft | undefined {
  if (!value || typeof value !== 'object') return;
  const {prompt, namedReferences: raw} = value as Partial<PromptDraft>;
  if (typeof prompt !== 'string') return;
  if (raw == null) return {prompt};
  if (!Array.isArray(raw) || raw.length > prompt.length) return;
  // Uploaded filenames may be longer than a canvas node title.
  const namedReferences = parseNamedReferences(prompt,raw,prompt.length);
  if (raw.length !== (namedReferences?.length ?? 0)) return;
  return {prompt,namedReferences};
}

export function slotLabel(kind: MediaReferenceKind, index: number) {
  return MEDIA_REFERENCE_LABELS[kind] + index;
}

export function slotParts(label: string) {
  const kind: MediaReferenceKind = label.startsWith('图片') ? 'image' : label.startsWith('视频') ? 'video' : 'audio';
  return {kind,index:Number(label.slice(2))};
}

type DraftMention = {start:number; text:string; labels:string[]; named:boolean; legacy?:boolean};
/** An exact @filename covers its entire span, including a possible numbered prefix. */
export function draftMentions({prompt, namedReferences}: PromptDraft) {
  const names=namedReferences ?? [];
  const refs: DraftMention[]=[];
  let next=0, end=0;
  const addName = (name: NamedReference) => {
    refs.push({...name,named:true});
    end=name.start+name.text.length;
  };
  for (const ref of parseMediaReferences(prompt,'canvas')) {
    while (next < names.length && names[next].start <= ref.start) addName(names[next++]);
    if (ref.start < end || mediaFilenameSuffix(prompt, ref.start + ref.text.length)) continue;
    refs.push({start:ref.start,text:ref.text,labels:[slotLabel(ref.kind,ref.index)],named:false,legacy:ref.syntax==='legacy'});
  }
  while (next < names.length) addName(names[next++]);
  return refs;
}

/** Only the request uses transport names. Never edit the draft or its media arrays. */
export function submissionPrompt(draft: PromptDraft) {
  let result='', cursor=0;
  for (const ref of draftMentions(draft)) {
    result+=draft.prompt.slice(cursor,ref.start);
    cursor=ref.start+ref.text.length;
    result+=ref.labels.map(label=>{
      const {kind,index}=slotParts(label);
      return '@'+MEDIA_REFERENCE_NAMES[kind]+index;
    }).join(' ');
    if (/[A-Za-z]/.test(draft.prompt[cursor] ?? '')) result+=' ';
  }
  return result+draft.prompt.slice(cursor);
}

/** A display-only snapshot must describe the actual request. Discard mismatched
 * or malformed metadata without changing the request, cost or queue state. */
export function verifiedEditorPrompt(value: unknown, prompt: unknown) {
  if (typeof prompt !== 'string') return;
  const draft=readEditorPrompt(value);
  if (draft && submissionPrompt(draft).trim()===prompt.trim()) return draft;
}

/** Remove the editor-only property before model-specific parameter validation
 * and before any adapter can copy the request to an upstream service. */
export function takeEditorPrompt(body: Record<string,unknown> | undefined) {
  if (!body || !Object.prototype.hasOwnProperty.call(body,'editorPrompt')) return;
  const value=body.editorPrompt;
  delete body.editorPrompt;
  return verifiedEditorPrompt(value, body.prompt);
}
