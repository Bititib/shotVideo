import { mainLine } from '../../shared/storyLanguage.mjs';
import { timedLines } from './story-direction.mjs';

// Preserve a single subtitle over cuts whenever both sides still use the
// screenplay. Only cut a spoken line where the director replaced its text.
export function captionLines(story, timeline = []) {
  const overrides = timeline.filter(s => Array.isArray(s.directionCaptions));
  const lines = [];
  for (const line of story.lines) {
    const overlaps = overrides.filter(s => line.start < s.end && line.end > s.start);
    if (!overlaps.length) {
      lines.push({id:line.id, start:line.start, end:line.end, caption:mainLine(line,story.settings)});
      continue;
    }
    let start = line.start;
    function until(end) {
      if (end <= start) return;
      for (const cue of timedLines({settings:story.settings,lines:[line]},start,end)) {
        lines.push({id:line.id, start:cue.start, end:cue.end, caption:cue.text});
      }
    }
    for (const span of overlaps) {
      until(span.start);
      start = span.end;
    }
    until(line.end);
  }
  if (!overrides.length) return lines;
  for (const part of overrides) {
    for (const [i, cue] of part.directionCaptions.entries()) {
      if (cue.caption?.trim() && cue.end > cue.start) lines.push({...cue,id:part.id + ':' + i});
    }
  }
  return lines.sort((a,b)=>a.start-b.start);
}
