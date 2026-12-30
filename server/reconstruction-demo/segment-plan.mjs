import { createHash } from 'node:crypto';
import { directorRetryTarget } from './director-duration.mjs';
import { shotOrigin } from './director-rewrite.mjs';
import { fitDirectorPart } from './segment-fit.mjs';
import { matchingSources } from './asset-frame.mjs';

const kinds = { person: '人物', scene: '场景', product: '商品', prop: '道具' };
const sourceId = cue => cue.sourceId || cue.id.replace(/[a-z]$/, '');
const sourceIds = shot => shot.productionSourceIds?.length ? shot.productionSourceIds : [shot.id.replace(/_\d+$/, '')];
const label = id => 'S' + id;
const unique = values => [...new Set(values)];

// A production shot may have been split to fit a model, or packed with its
// neighbours. Keep source shot IDs for the script, production IDs for stills.
function bindings(plan) {
  const bySource = new Map();
  for (const shot of plan.shots) {
    for (const id of sourceIds(shot)) {
      if (!bySource.has(id)) bySource.set(id, []);
      bySource.get(id).push(shot);
    }
  }
  return bySource;
}

function referencesFor(shotIds, bySource, roles, assets, candidates) {
  const links = new Map();
  for (const id of shotIds) {
    for (const shot of bySource.get(id) || []) {
      for (const role of shot.characters || []) {
        if (!links.has(role)) links.set(role, new Set());
        links.get(role).add(id);
      }
    }
  }
  const originals = [];
  const refs = [];
  for (const role of roles) {
    const { id, kind = 'person', name, appearance = '' } = role;
    if (!links.has(id)) continue;
    const ref = { id, kind, name, appearance, shotIds: [...links.get(id)], source: 'text' };
    refs.push(ref);
    const asset = assets?.role?.[id];
    if (asset?.id && asset.confirmed && asset.status === 'completed') {
      ref.source = 'asset';
      ref.taskId = asset.id;
    } else {
      const choices = candidates(id);
      if (choices.length) originals.push({ ref, choices });
    }
  }
  // Reserve explicit selections and single-shot objects first. Two objects
  // locked to the same image must share the same provider reference number.
  const used = new Set();
  for (const { ref, choices } of originals.sort((a,b) => a.choices.length - b.choices.length)) {
    ref.source = 'original';
    ref.shotId = choices.find(id => !used.has(id)) || choices[0];
    used.add(ref.shotId);
  }
  const numbers = new Map();
  for (const ref of refs) {
    if (ref.source === 'text') continue;
    const key = ref.source + ':' + (ref.taskId || ref.shotId);
    if (!numbers.has(key)) numbers.set(key, numbers.size + 1);
    ref.number = numbers.get(key);
  }
  return refs;
}

function analysisBody(shots, part, bySource, lines) {
  return shots.map(shot => {
    const cue = part.timeline?.filter(t => sourceId(t) === shot.id);
    const start = cue?.[0]?.start ?? shot.start - part.start;
    const end = cue?.at(-1)?.end ?? shot.end - part.start;
    const times = Number.isFinite(start) && Number.isFinite(end)
      ? Number(start.toFixed(3)) + '–' + Number(end.toFixed(3)) + '秒｜' : '';
    const production = bySource.get(shot.id)?.find(s => sourceIds(s).length === 1);
    const visual = shot.manualPrompt?.trim() || shot.videoPrompt || production?.videoPrompt
      || [shot.framePrompt || shot.scene, shot.action || shot.title].filter(Boolean).join('\n');
    const dialogue = lines.filter(line => line.shotIds?.[0] === shot.id);
    if (!dialogue.length && !shot.utteranceIds?.length && shot.caption) {
      dialogue.push({ speaker: shot.speaker, text: shot.caption });
    }
    const body = [visual,
      ...dialogue.filter(l => l.text && !visual.includes(l.text)).map(l => (l.speaker || '原声') + ' “' + l.text + '”'),
      shot.audio && !visual.includes(shot.audio) && shot.audio].filter(Boolean).join('\n');
    return times + label(shot.id) + '\n' + body;
  }).join('\n\n');
}

// Keep the saved introduction, timecodes and closing notes verbatim. A manual
// edit is scoped to one source shot, even if its timing has several beats.
function script(part, shots, bySource, lines) {
  if (!part.text?.trim() || part.sourceOnly) return analysisBody(shots, part, bySource, lines);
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

const normalize = text => text.normalize('NFKC').toLowerCase().replace(/\s+|豪华/g, '');
const sceneAliases = { 街道: ['street','街边','石墙'], 餐馆: ['diner','餐厅'], 纪念品店: ['souvenir_shop'] };
const marker = /@(?:图片[\dA-Za-z_-]*|场景[\dA-Za-z_-]*|网站[\dA-Za-z_-]*|车资产|product|[\p{L}\d_-]+)/gu;

// Tags in an imported draft are local labels, not provider image indexes.
// Only bind a tag with evidence for one of this part's *current* assets.
function resolveTags(text, part, refs, aliases) {
  const names = refs.map(ref => ({
    ref, keys: unique([ref.name, ...aliases.get(ref.id), ...(sceneAliases[ref.name] || [])]
      .flatMap(name => name.split(/[/、]/)).filter(Boolean).map(normalize)),
  }));
  const resolved = new Map();
  const source = text + '\n' + (part.bindings || '');
  for (const match of source.matchAll(marker)) {
    const tag = match[0];
    if (resolved.has(tag)) continue;
    const kind = /^@场景/.test(tag) ? 'scene' : /^@(?:图片P|product)$/.test(tag) ? 'product'
      : tag === '@车资产' ? 'prop' : undefined;
    const literal = normalize(tag.slice(1));
    const scope = names.filter(n => !kind || n.ref.kind === kind);
    const exact = scope.filter(n => n.keys.includes(literal));
    if (exact.length === 1) { resolved.set(tag, exact[0].ref); continue; }
    if (!kind && !/^@图片/.test(tag)) continue;
    const offset = match.index + tag.length;
    const words = normalize(source.slice(offset, offset + 120).split(/[@\n。；]/)[0]);
    const matches = scope.flatMap(n => n.keys.map(key => ({ ref: n.ref, at: words.indexOf(key), key })))
      .filter(m => m.at >= 0).sort((a,b) => a.at - b.at || b.key.length - a.key.length);
    const first = matches[0];
    if (first && !matches.some(m => m.ref !== first.ref && m.at === first.at && m.key === first.key)) {
      resolved.set(tag, first.ref);
    } else if (!first && kind === 'product' && scope.length === 1) {
      resolved.set(tag, scope[0].ref);
    }
  }
  return text.replace(marker, tag => {
    const ref = resolved.get(tag);
    return ref?.number ? '@图片' + ref.number : ref?.name || tag.slice(1);
  });
}

function compose(part, refs, body, aliases, target, styleName, resolved = false) {
  const legend = refs.map(ref => [
    ref.number ? '@图片' + ref.number : '文字设定', kinds[ref.kind], ref.name, ref.appearance,
    '用于 ' + ref.shotIds.map(label).join('、'),
  ].filter(Boolean).join(' · '));
  return [
    '按以下导演稿生成一条连续的 ' + target + ' 秒视频，按时间轴完成全部分镜。',
    ...(styleName ? ['全段画风以用户选择的「' + styleName + '」为准。'] : []),
    '', resolved ? body : resolveTags(body, part, refs, aliases),
    ...(legend.length ? ['', '【本段资产】', ...legend,
      '参考图的数量、编号、对象和用户修改后的设定以本清单为准。原片帧仅参考指定对象，服饰、动作和场景变化遵循分镜。'] : []),
  ].join('\n');
}

function draftStatus(part, doc) {
  const writing=part.writing;
  const total=part.timeline?.length || 0;
  const sources=(part.timeline||[]).map(c=>shotOrigin(part,c.id));
  const composed=sources.filter(origin=>origin==='compose').length;
  const supplemented=sources.filter(origin=>origin==='supplement').length;
  const complete=composed+supplemented;
  const reviewed=part.directorReview?.checkedIds?.length || 0;
  const manual=part.locked && !writing?.mode && !part.sourceOnly;
  const model = writing?.modelId || doc.directorRun?.model || doc.settings?.analysisModel;
  const risk=(part.risks || []).find(msg=>/^(导演编排待核|分段、对白或素材已调整|导演稿缺镜|精修中断)/.test(msg));
  const qualityProblem = part.errors?.[0] || (part.sourceOnly || doc.workflow==='analysis'
    ? '仅有拉片记录，请先进行改编精修' : manual ? '' :
    risk || (writing?.mode==='director' && total && complete<total ? '导演稿还有未完成的镜头，请先补齐或人工确认' :
    doc.mode==='website' && !complete ? '导演稿尚未完成，请先精修本段' :
    doc.mode==='local' ? '本机检测尚未完成模型精修，请先核对导演稿' : ''));
  const origin=[composed && '独立编写 '+composed+' 镜', supplemented && '底稿补写 '+supplemented+' 镜',
    complete<total && '待补 '+(total-complete)+' 镜'].filter(Boolean).join(' · ');
  const label = part.sourceOnly ? '仅拉片记录' : manual ? '人工锁定稿' :
    writing?.mode==='director' ? origin || '导演稿' : '分镜草稿';
  return {qualityProblem, draftLabel:label+(reviewed?' · 二审 '+reviewed+' 镜':''),
    ...(model ? {draftModel:model} : {}), ...(part.durationProblem ? {durationProblem:part.durationProblem} : {})};
}

export function buildSegmentPlan(plan, doc, assets, { hasSource = true, styleName } = {}) {
  if (!plan?.shots?.length || !doc?.shots?.length || !doc.parts?.length) return [];
  const bySource = bindings(plan);
  const roles = plan.characters || [];
  const pending = roles.find(role => role.replacementPending);
  const names = new Map(doc.characters?.map(c => [c.id, c.name]));
  const aliases = new Map(roles.map(r => [r.id, [names.get(r.id), ...(r.aliases || [])].filter(Boolean)]));
  const cache = new Map();
  const candidates = id => {
    if (!cache.has(id)) cache.set(id, hasSource ? matchingSources(plan, id).map(s => s.id) : []);
    return cache.get(id);
  };
  return doc.parts.flatMap((part, index) => {
    const shots = doc.shots.slice(part.first - 1, part.last);
    const shotIds = shots.map(s => s.id);
    const start = part.start ?? shots[0].start;
    const end = part.end ?? shots.at(-1).end;
    const target = part.target || Number((end - start).toFixed(3));
    const references = referencesFor(shotIds, bySource, roles, assets, candidates);
    const body=script(part, shots, bySource, doc.lines || []);
    const baseId='part-' + String(index + 1).padStart(2,'0');
    const status=draftStatus(part,doc);
    if (part.durationProblem && plan.segmentFit?.rule?.mode==='options' && !plan.segmentFit.skip?.includes(index)) {
      const slot=directorRetryTarget(doc,part,plan.segmentFit.rule);
      if(slot)status.qualityProblem=status.durationProblem='已匹配 '+slot+' 秒档，请先在拉片分析中精修本段';
    }
    const sign = input=>createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const fit=fitDirectorPart(part,shots,body,doc.lines||[],plan.segmentFit?.rule);
    const {groups,issue}=plan.segmentFit?.skip?.includes(index) ?
      {issue:fit.issue || '此段尚未适配，请重新试算'} : fit;
    if(!groups) {
      const prompt=compose(part,references,body,aliases,target,styleName);
      const input={start,end,target,shotIds,prompt,references};
      return [{ id:baseId, parentIndex:index, title:part.title,
        ...status, ...input, cueCount:part.timeline?.length||shots.length, signature:sign(input),
        ...(issue?{fitIssue:issue}:{}) }];
    }
    return groups.map(({text,from,to,target,offset,cueCount},piece)=>{
      const selected=shotIds.slice(from,to+1);
      const refs=referencesFor(selected,bySource,roles,assets,candidates);
      const localized=resolveTags(text,part,references,aliases).replace(/@图片(\d+)/g,(_,number)=>{
        const original=references.filter(ref=>ref.number===Number(number));
        const match=refs.find(r=>r.number && original.some(o=>o.id===r.id));
        return match?'@图片'+match.number:original.map(r=>r.name).join('、')||'原稿设定';
      });
      const prompt=compose(part,refs,localized,aliases,target,styleName,true);
      const input={start:shots[from].start,end:shots[to].end,target,shotIds:selected,prompt,references:refs};
      return {id:baseId+'-'+selected[0]+'-'+selected.at(-1), parentIndex:index, piece:piece+1, pieces:groups.length,
        title:part.title+' · '+(piece+1)+'/'+groups.length, offset, ...status, ...input,cueCount,signature:sign(input)};
    });
  }).map((item,index)=>({...item,index,...(pending ? {
    qualityProblem: pending.replacementReason, fitIssue: pending.replacementReason,
  } : {})}));
}
