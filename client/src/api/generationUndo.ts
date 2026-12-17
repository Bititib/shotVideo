export const undoEvent = 'generation-undo-window';
export function notifyUndo(event:unknown) {
  const data=event as {contentId?:number;undoUntil?:number;serverNow?:number};
  if(data.contentId && data.undoUntil && data.serverNow)
    window.dispatchEvent(new CustomEvent(undoEvent,{detail:data}));
}
