const sourceId = cue => cue.sourceId || cue.id.replace(/[a-z]$/, '');
const label = id => 'S' + id;

// Identical projection for the editor and the server's render request. Keep
// the base draft immutable so each shot can be independently restored.
export function scriptWithShotEdits(part, shots) {
  const manual = new Map(shots.filter(s => s.manualPrompt?.trim()).map(s => [s.id, s.manualPrompt.trim()]));
  if (!manual.size) return part.text;
  const cues = new Map(part.timeline?.map(c => [c.id, sourceId(c)]));
  const seen = new Set();
  const body = part.text.split(/\n(?=[ \t]*(?:\d+(?:\.\d+)?\s*[–—-]\s*\d+(?:\.\d+)?秒?\s*[｜|]\s*S\d+|【))/).map(block => {
    const match = block.match(/^[ \t]*\d+(?:\.\d+)?\s*[–—-]\s*\d+(?:\.\d+)?秒?\s*[｜|]\s*S(\d+[a-z]?)/);
    if (!match) return block;
    const id = cues.get(match[1]) || sourceId({ id: match[1] });
    if (!manual.has(id)) return block;
    const edit = manual.get(id);
    const next = seen.has(id) ? '延续 ' + label(id) + ' 的手动提示词，动作不重复。' : edit;
    // A visual edit must not erase the locked speech or sound bridge.
    const audio = block.split('\n').slice(1).filter(line => {
      const quote = line.match(/“([^”]+)”/);
      if (quote) return !edit.includes(quote[1]);
      return /^(?:同期声|声画|SFX|声音|对白|旁白|音效|延续 U)/.test(line)
        && !/(?:同期声|声画|SFX|声音|音效|无声|静音)/.test(edit);
    });
    seen.add(id);
    return [match[0], next, ...audio, ''].join('\n');
  }).join('\n');
  const addenda = [...manual].filter(([id]) => !seen.has(id)).map(([id, text]) => label(id) + ' 手动替换\n' + text);
  return [body, ...addenda].join('\n\n');
}
