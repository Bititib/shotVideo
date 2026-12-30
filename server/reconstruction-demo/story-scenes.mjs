import { cleanAction, narrativeFor } from '../../shared/storyScenes.mjs';
import { mainLine } from '../../shared/storyLanguage.mjs';

const pad = n => String(n).padStart(2,'0');
const clock = n => pad(Math.floor(n / 60)) + ':' + pad(Math.floor(n % 60));
const generic = /^(?:镜头\s*S?\d+|未识别|未知|待核|暂无|无)$/iu;

// Rebuild structural metadata and dialogue order on every load. Only the
// scene's three editable text fields can differ from the shot projection.
export function sceneList(draft, parts, previous, edits) {
  const byShot = new Map();
  for (const line of draft.lines) {
    const owner = line.shotIds[0];
    if (!byShot.has(owner)) byShot.set(owner,[]);
    byShot.get(owner).push(line);
  }
  return parts.map(({first,last,title,start,end,sourceSummary}, index) => {
    const rows = draft.shots.slice(first-1,last);
    const shotIds = rows.map(s=>s.id);
    const prior = previous?.scenes?.[index];
    const changed = key => previous && rows.some((row,i)=>row[key] !== previous.shots[first-1+i]?.[key]);
    const saved = draft.scenes?.[index];
    const field = (name,hasChanged,derived) => {
      if (saved) return cleanAction(saved[name]);
      if (edits && edits[index][name] !== prior?.[name]) return edits[index][name];
      return prior && !hasChanged ? prior[name] : derived;
    };
    const label = cleanAction(changed('title') ? rows[0].title : title || rows[0].title);
    const places = rows.map(s=>cleanAction(s.scene)).filter(name=>name && !generic.test(name));
    const dialogues = shotIds.flatMap(id=>byShot.get(id)||[]).sort((a,b)=>a.start-b.start).map(l=>({
      ...l, timecode:clock(l.start),
      display:'【'+clock(l.start)+'】'+(l.speaker || '原声')+'：'+mainLine(l,draft.settings),
    }));
    const narrative = narrativeFor(rows) || (!previous ? cleanAction(sourceSummary) : '');
    return {
      index, start, end, timeRange:clock(start)+' – '+clock(end), shotIds,
      title:field('title',changed('title'),label && !generic.test(label) ? label : '第 '+pad(index+1)+' 场'),
      location:field('location',changed('scene'),[...new Set(places)].slice(0,3).join(' · ')),
      narrative:field('narrative',changed('action'),narrative),
      dialogues,
    };
  });
}
