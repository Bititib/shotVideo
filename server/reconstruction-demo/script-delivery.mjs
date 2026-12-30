import { checkedMarkers } from './director-rewrite.mjs';
import { checkPart } from './story.mjs';

const conflict = message => { throw Object.assign(Error(message), {status:409}); };
const changes = (before, after, keys) => keys.some(k => (before[k] || '') !== (after[k] || ''));
const byId = list => new Map(list.map(s => [s.id, s]));
const visualKeys = ['title','action','scene','framePrompt','angle','lighting','shotSize','camera','emotion','transition'];
const scriptKeys = [...visualKeys, 'caption','speaker','audio','videoPrompt'];
const sourceIds = shot => shot.productionSourceIds || [shot.id.replace(/_\d+$/, '')];
const own = (doc, id) => doc.lines.filter(l => l.shotIds?.[0] === id);
const source = cue => cue.sourceId || cue.id.replace(/[a-z]$/, '');

// Replace words by their owner and keep the original dialogue timing.
// A single line can continue through several shots and even part boundaries.
function editLines(doc, shot, previous, next) {
  const lines = own(doc, shot.id);
  const captionChanged = changes(previous, next, ['caption']);
  const speakerChanged = changes(previous, next, ['speaker']);
  if (!captionChanged && !speakerChanged) return [];
  const captions = captionChanged ? (next.caption || '').trim().split(/\r?\n/).filter(Boolean) : lines.map(l => l.text);
  if (captions.some(c => /[“”]/.test(c))) conflict('S' + shot.id + ' 的台词请去掉正文内的双引号');
  if (lines.length && captions.length && captions.length !== lines.length) {
    conflict('S' + shot.id + ' 有 ' + lines.length + ' 句对白，请按原有顺序每句一行，或在逐句对白中修改');
  }
  const touched = lines.flatMap(l => l.shotIds);
  if (!captions.length) {
    doc.lines = doc.lines.filter(l => !lines.includes(l));
    return touched;
  }
  if (!lines.length) {
    if (captions.length > 1) conflict('S' + shot.id + ' 没有对白时间码，新增时请先填写一句台词');
    const line = { id:'U_edit_' + shot.id, start:shot.start, end:shot.end, original:'', source:'剧本编辑', shotIds:[shot.id] };
    if (doc.lines.some(l => l.id === line.id)) conflict('S' + shot.id + ' 的对白编号冲突，请刷新后再试');
    doc.lines.push(line);
    lines.push(line);
  }
  lines.forEach((line, i) => {
    const speaker = (speakerChanged ? next.speaker : line.speaker) || next.speaker || '旁白';
    const kind = speaker === '旁白' ? '旁白' : speakerChanged || !line.kind ? '对白' : line.kind;
    Object.assign(line, {speaker, kind, text:captions[i], original:line.original ?? line.text, approved:true, review:false});
  });
  return touched;
}

// Preserve an unaffected cue byte-for-byte, including its beats and sound.
// Changed dialogue alone does not discard cinematography or visual edits.
function editCue(block, cue, change, lines, first, originalLines) {
  const {previous, next, written} = change;
  const id = source(cue);
  const timing = cue.start + '–' + cue.end + '｜S' + cue.id;
  const visual = changes(previous, next, visualKeys) || written;
  const sections = block.trimEnd().split('\n');
  const sound = /^(?:同期声|声音|音效|SFX|声画)/;
  const sounds = sections.filter(l => sound.test(l));
  const content = visual
    ? [timing, first ? written : '延续 S' + id + ' 的动作，保持方向、机位与人物一致，勿重复起势。']
    : sections.filter(l => !/“[^”]*”|^(?:延续|承接).*?(?:尾音|U[\w-]+)/.test(l) && !sound.test(l));
  for (const line of lines.filter(l => l.shotIds.includes(id))) {
    const speaker = line.kind === '旁白' ? '旁白（不对口型）' : line.speaker;
    const old = originalLines.find(l => l.id === line.id);
    const starts = line.targetShot ? line.targetShot === cue.id :
      old && change.split ? block.includes('“' + old.text + '”') : first;
    if (line.shotIds[0] === id && starts) content.push(speaker + ' “' + line.text + '”');
    else if (line.shotIds[0] !== id) content.push('延续 ' + line.id + ' ' + speaker + ' 尾音，不重复起句。');
  }
  if (visual || changes(previous, next, ['audio'])) {
    if (next.audio && !written?.includes(next.audio)) content.push('同期声与衔接　' + next.audio);
  } else content.push(...sounds);
  return content.filter(Boolean).join('\n');
}

function patchPart(doc, p, index, updates, originalLines, mode) {
  if (p.locked) conflict('第 ' + (index+1) + ' 段已手动锁定，请先解锁后再改写此段');
  let marks;
  try { marks = checkedMarkers(p); }
  catch { conflict('第 ' + (index+1) + ' 段的镜号或时间轴不一致，请先核对整段导演稿'); }
  const changed = [];
  let text = p.text;
  for (let i=marks.length-1; i>=0; i--) {
    const cue = p.timeline[i], id = source(cue);
    const change = updates.get(id);
    if (!change) continue;
    changed.push(cue.id);
    const start = marks[i].index;
    const boundary = marks[i+1]?.index ?? p.text.length;
    const rest = p.text.slice(start,boundary);
    const footer = rest.indexOf('\n【');
    const block = footer < 0 ? rest : rest.slice(0,footer);
    const stop = start + block.trimEnd().length;
    const first = !i || source(p.timeline[i-1]) !== id;
    const split = !first || (p.timeline[i+1] && source(p.timeline[i+1]) === id);
    const updated = editCue(block, cue, {...change, split}, doc.lines, first, originalLines);
    text = text.slice(0,start) + updated + text.slice(stop);
  }
  if (!changed.length) conflict('第 ' + (index+1) + ' 段找不到要修改的镜头');
  const scope = new Set(doc.shots.slice(p.first-1,p.last).map(s => s.id));
  p.lines = doc.lines.filter(l => scope.has(l.shotIds[0])).map(l => l.id);
  p.text = text;
  const errors = checkPart(p,doc);
  if (errors.length) conflict('第 ' + (index+1) + ' 段未保存，' + errors.join('、'));
  const writing = p.writing ||= {};
  const ids = new Set(changed);
  // A prior Gemini review does not attest to user-edited words.
  writing.shots = (writing.shots || []).filter(row => !ids.has(row.id));
  writing.geminiIds = (writing.geminiIds || []).filter(id => !ids.has(id));
  writing.localIds = (writing.localIds || []).filter(id => !ids.has(id));
  if (writing.origins) for (const id of ids) delete writing.origins[id];
  writing.editorIds = [...new Set([...(writing.editorIds || []), ...changed])];
  writing.editMethod = mode;
  delete p.directorGuide;
  delete p.directorReview;
}

function writtenPicture(next) {
  // Quoted dialogue is emitted once from the versioned dialogue track.
  let body = next.videoPrompt || next.action || next.framePrompt || next.title;
  const audio = next.audio && '\n同期声与衔接　' + next.audio;
  const dialogue = next.caption && '\n' + (next.speaker || '旁白') + ' “' + next.caption + '”';
  if (audio && body.endsWith(audio)) body = body.slice(0,-audio.length);
  if (dialogue && body.endsWith(dialogue)) body = body.slice(0,-dialogue.length);
  for (const text of (next.caption || '').split('\n').filter(Boolean)) {
    body = body.replaceAll('“' + text + '”','').replaceAll('"' + text + '"','');
  }
  return body.replaceAll('“','「').replaceAll('”','」').trim() || next.action || next.title;
}

export function syncScriptDelivery(doc, plan, next, mode) {
  const originalLines = structuredClone(doc.lines ||= []);
  const updates = new Map(), touched = new Set();
  const sources = byId(doc.shots), previousShots = byId(plan.shots);
  const counts = new Map();
  for (const shot of plan.shots) for (const id of sourceIds(shot)) counts.set(id, (counts.get(id) || 0) + 1);
  for (const shot of next.shots) {
    const before = previousShots.get(shot.id);
    if (!before) conflict('改写后的分镜编号已变化，请重新载入');
    if (!changes(before,shot,scriptKeys)) continue;
    const ids = sourceIds(before);
    const id = ids[0], current = sources.get(id);
    if (!current || ids.length !== 1 || counts.get(id) !== 1) conflict('S' + shot.id + ' 已合并或拆分，无法匹配唯一原镜，请在整段导演稿中编辑');
    if (current.manualPrompt) conflict('S' + id + ' 已有手动提示词，请在分镜中编辑该稿或先恢复原文');
    const rewrite = mode !== 'manual' || changes(before, shot, visualKeys) ||
      (before.videoPrompt !== shot.videoPrompt && !changes(before,shot,['caption','speaker','audio']));
    const written = rewrite ? writtenPicture(shot) : undefined;
    for (const owner of editLines(doc, current, before, shot)) touched.add(owner);
    updates.set(id, {previous:before, next:shot, written});
  }
  if (!updates.size && !changes(plan,next,['title','hook','continuity'])) return false;
  for (const id of touched) {
    if (updates.has(id)) continue;
    const shot = sources.get(id);
    if (shot) updates.set(id, {previous:shot,next:shot});
  }
  if (!doc.sourceEvidence) doc.sourceEvidence = {shots:structuredClone(doc.shots), lines:originalLines};
  doc.lines.sort((a,b) => a.start - b.start);
  for (const [id, update] of updates) {
    const shot = sources.get(id);
    shot.utteranceIds = doc.lines.filter(l => l.shotIds.includes(id)).map(l => l.id);
    for (const key of scriptKeys) if (update.previous[key] !== update.next[key]) shot[key] = update.next[key];
  }
  const covered = new Set();
  for (const [index, part] of doc.parts.entries()) {
    const ids = doc.shots.slice(part.first-1,part.last).filter(s => updates.has(s.id));
    if (!ids.length) continue;
    patchPart(doc, part, index, updates, originalLines, mode);
    for (const shot of ids) covered.add(shot.id);
  }
  if (covered.size !== updates.size) conflict('部分分镜无法匹配剧情段，已保留原版本');
  doc.version++;
  doc.scriptOrigin ||= {title:plan.title, hook:plan.hook, continuity:plan.continuity};
  doc.scriptMeta = {title:next.title, hook:next.hook, continuity:next.continuity, version:doc.version};
  return true;
}
