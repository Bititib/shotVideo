import { durationValues } from '../../shared/segmentGeneration.mjs';
import { schedule } from './story.mjs';

const round = seconds => Number(seconds.toFixed(3));

// Reuse a source-only part after selecting a longer model only if its
// dialogue and minimum action lengths also fit a supported slot.
export function directorRetryTarget(doc, part, rule) {
  if (!part.durationProblem || !rule) return;
  const floor=Math.max(part.target, (part.last-part.first+1)/30);
  return durationValues(rule).find(n=>n>=floor && n<=600 && !schedule(doc,part,n).conflict);
}

// The model proposes story boundaries, never a license to speed up a long
// scene. Choose supported slots before writing any acting beats or dialogue.
export function fitDirectorGroups(analysis, media, groups, settings) {
  const rule = settings.durationRule;
  if (!rule || !groups.length) return groups;
  const slots = durationValues(rule).filter(n => n <= settings.limit);
  if (!slots.length) throw Error('所选视频模型缺少有效的时长档位');
  const minimum = slots[0], max = slots.at(-1);
  const { shots, lines } = analysis;
  const span = (start, end) => round(shots[end-1].end - shots[start].start);
  const owner = [];
  groups.forEach((group, i) => {
    for (let s=group.first-1; s<group.last; s++) owner[s]=i;
  });

  // A sentence spanning several camera cuts is one indivisible interval.
  // Every candidate below is a half-open range of complete source shots.
  const cuts=[{ end:0 }];
  for (let end=1; end<=shots.length; end++) {
    const shot=shots[end-1], t=shot.end;
    const last=end===shots.length;
    if (!last && lines.some(line => line.start<t && line.end>t)) continue;
    const scene=shot.scene && shots[end]?.scene && shot.scene!==shots[end].scene;
    const pause=media.pauses.some(([a,b])=>a-0.12<=t && t<=b+0.12);
    const question=lines.some(line=>line.end<=t && t-line.end<0.6 && /[?？]$/.test(line.text));
    const group=groups[owner[end-1]];
    const natural=end===group.last;
    const reason=natural ? group.reason : pause ? '对白停顿' : scene ? '场景切换' : '完整镜头落点';
    // Penalize cutting a viable scene more heavily than an oversized one.
    const split=natural ? 0 : span(group.first-1,group.last)<=max ? 3 : 0.8;
    const penalty=last ? 0 : split + (question?1:0) - (pause?0.3:0) - (scene?0.3:0);
    cuts.push({ end, reason, penalty });
  }

  // Consider the entire remaining timeline instead of greedily filling each
  // clip and leaving an isolated short shot for another paid generation.
  const best=[];
  best[cuts.length-1]={cost:0};
  for (let i=cuts.length-2; i>=0; i--) {
    const start=cuts[i].end;
    const firstGroup=groups[owner[start]];
    for (let next=i+1; next<cuts.length; next++) {
      const {end,penalty}=cuts[next];
      const duration=span(start,end);
      if (duration>max) break;
      const floor=Math.max(duration,(end-start)/30);
      const same=start===firstGroup.first-1 && end===firstGroup.last;
      const desired=same && firstGroup.suggestedTarget>=floor && firstGroup.suggestedTarget<=max
        ? firstGroup.suggestedTarget : floor;
      const target=slots.find(n=>n>=desired-1e-7);
      if (!target) break;
      const joined=owner[end-1]-owner[start];
      const merge=joined*(duration>=minimum ? 1.2 : 0.6);
      const cost=best[next].cost+1+merge+penalty+((duration-settings.goal)/max)**2+2*(target-duration)/target;
      if (!best[i] || cost<best[i].cost) best[i]={next,cost,target};
    }
    if (!best[i]) {
      // Even the shortest interval is too large. Keep the evidence, avoid
      // charging for a draft that cannot be rendered, and plan its neighbours.
      const next=i+1, end=cuts[next].end;
      const what=end===start+1 ? '单镜 S'+shots[start].id : '跨镜对白 S'+shots[start].id+'–S'+shots[end-1].id;
      const durationProblem=what+' 需要 '+span(start,end)+' 秒，所选模型最长 '+max+' 秒，请调整剪辑或更换模型';
      best[i]={next,cost:best[next].cost+1,durationProblem};
    }
  }

  const parts=[];
  for (let i=0; i<cuts.length-1;) {
    const {next,durationProblem}=best[i];
    let {target}=best[i];
    const start=cuts[i].end, {end,reason}=cuts[next];
    const sourceDuration=span(start,end);
    const parents=groups.slice(owner[start],owner[end-1]+1);
    const same=start===parents[0].first-1 && end===parents[0].last;
    const group={...parents[0], first:start+1, last:end, sourceDuration,
      risks:[...new Set(parents.flatMap(parent=>parent.risks || []))]};
    if (!same) {
      group.title=shots[start].title || group.title;
      group.reason='按视频模型时长调整 · '+reason;
    }
    let problem=durationProblem || schedule(analysis,group,target).conflict;
    if (!durationProblem && problem && target<max) {
      // Overlapping voices can require more room than the source duration.
      // Find the shortest feasible slot before attempting any paid writing.
      let low=slots.indexOf(target)+1, high=slots.length;
      while(low<high) {
        const mid=Math.floor((low+high)/2);
        if (schedule(analysis,group,slots[mid]).conflict) low=mid+1;
        else high=mid;
      }
      if (low<slots.length) {
        target=slots[low];
        problem='';
      }
    }
    if (problem) {
      delete group.suggestedTarget;
      group.durationProblem=problem;
      group.sourceOnly=true;
      group.risks.push(problem);
    } else {
      group.suggestedTarget=target;
      if (target!==sourceDuration) group.reason+=' · 原片 '+sourceDuration+' 秒，导演稿按模型档位编排为 '+target+' 秒';
    }
    parts.push(group);
    i=next;
  }
  return parts;
}
