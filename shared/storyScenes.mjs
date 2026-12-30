// The local cut detector knows time boundaries but has no visual story.
// Strip its generated sentences at the boundary, without modifying V1.
const placeholder = /具体动作待核|构图与动作复现|未识别(?:到)?画面|未调用视觉模型|本机(?:免费)?(?:仅|只)?检测(?:到|了|出)?(?:镜头)?(?:切点|切换)|待补充本段剧情/;
const trim = value => typeof value === 'string' ? value.trim() : '';
export function cleanAction(value) {
  const content = trim(value);
  if (!placeholder.test(content)) return content;
  return content.split(/(?<=[。！？!?\n])/u).filter(sentence => !placeholder.test(sentence)).join('').trim();
}

const normalized = value => trim(value).replace(/[。.!！?？]+$/u, '');
const sentence = beat => /[。！？.!?；;]$/u.test(beat) ? beat : beat + '。';
function joinBeats(beats) {
  return beats.map((beat,i) => i===beats.length-1 ? beat : sentence(beat)).join('');
}

function sameBeat(first, second) {
  const a = normalized(first), b = normalized(second);
  if (a === b) return true;
  // A repeated cut often adds just one adverb. Keep both beats if the
  // pace actually changes or if any other detail (including a negation) differs.
  if (a.length < 12 || b.length < 12) return false;
  const pace = /(?:快速|迅速|缓慢|缓缓|慢慢)地?/u;
  return a.replace(pace,'') === b || b.replace(pace,'') === a;
}

function beatGroups(shots) {
  const beats = [];
  shots.forEach((shot,index)=>{
    const action = cleanAction(shot.action);
    if (!action) return;
    const last = beats.at(-1);
    if (last && sameBeat(last.action,action)) last.end=index+1;
    else beats.push({action,start:index,end:index+1});
  });
  return beats.map((beat,i)=>({...beat,text:i===beats.length-1 ? beat.action : sentence(beat.action)}));
}
export function narrativeFor(shots) {
  return beatGroups(shots).map(b=>b.text).join('');
}

// Match the complete unchanged passages, including multi-sentence beats
// and any cuts folded together for reading. Editing a line near the end
// must not shift all following shots or erase a second shot's own details.
function assignBeats(rows, narrative) {
  if (!narrative) return rows.map(()=>'');
  const actions = rows.map(s => cleanAction(s.action));
  const groups = beatGroups(rows);
  let start=0, end=rows.length, first=0, last=groups.length;
  while (first+1 < last && narrative.startsWith(groups[first].text)) {
    const beat=groups[first++];
    narrative=narrative.slice(beat.text.length).trimStart();
    start=beat.end;
  }
  while (first+1 < last && narrative.endsWith(groups[last-1].text)) {
    const beat=groups[--last];
    narrative=narrative.slice(0,-beat.text.length).trimEnd();
    end=beat.start;
  }
  // Deleting a beat joins its shots to the neighbouring action.
  if (!narrative) narrative=actions[start-1] || actions[end] || '';
  if (end-start===1) {
    actions[start]=narrative;
    return actions;
  }
  const beats = narrative.split(/(?<=[。！？!?；;\n])|(?<=\.)\s+/u).map(trim).filter(Boolean);
  const step = beats.length/(end-start);
  for (let i=start;i<end;i++) {
    const from = Math.floor((i-start)*step);
    const to = i === end-1 ? beats.length : Math.floor((i-start+1)*step);
    actions[i] = joinBeats(beats.slice(from,Math.max(from+1,to)));
  }
  return actions;
}

// The baseline comes from the saved draft, never from a submitted shot list.
// A client editing only the underlying shots must not lose those changes to
// the read-only projection returned alongside its draft.
export function projectScenes(shots, scenes, baseline) {
  const projected = new Map(shots.map(shot=>[shot.id,shot]));
  for (const previous of baseline) {
    const scene = scenes[previous.index];
    if (!scene) continue;
    const rows = previous.shotIds.map(id=>projected.get(id));
    const retitle = trim(scene.title) !== previous.title;
    const relocate = trim(scene.location) !== previous.location;
    const rewrite = cleanAction(scene.narrative) !== previous.narrative;
    if (!retitle && !relocate && !rewrite) continue;
    const actions = rewrite ? assignBeats(rows,cleanAction(scene.narrative)) : null;
    for (const [index,row] of rows.entries()) {
      projected.set(row.id,{
        ...row,
        ...(index === 0 && retitle ? {title:trim(scene.title)} : {}),
        ...(relocate ? {scene:trim(scene.location)} : {}),
        ...(actions ? {action:actions[index]} : {}),
      });
    }
  }
  return shots.map(shot=>projected.get(shot.id));
}
