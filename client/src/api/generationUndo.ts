export const undoEvent = 'generation-undo-window';
// Generated once for each user action. Proxies may replay the same HTTP
// request, but a deliberate second generation gets its own identity.
export function generationRequestId() {
  return crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('');
}
export function notifyUndo(event:unknown) {
  const data=event as {contentId?:number;undoUntil?:number;serverNow?:number};
  if(data.contentId && data.undoUntil && data.serverNow)
    window.dispatchEvent(new CustomEvent(undoEvent,{detail:data}));
}
