import { mainLine, storyLanguages } from '../../shared/storyLanguage.mjs';
import { cleanAction } from '../../shared/storyScenes.mjs';
import { createHash } from 'node:crypto';
import { cameraMovements } from './fixtures.mjs';
import { fitDirectorPart } from './segment-fit.mjs';
import { storyAssetProblem } from './story-assets.mjs';
import { bannedHits } from './story-draft.mjs';
import { evidenceFields } from './source-evidence.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const round = seconds => Math.round(seconds * 1000) / 1000;
const clean = value => String(value ?? '').trim().replace(/\s+/g, ' ');
const kinds = { person: '人物', product: '商品', scene: '场景', vehicle: '载具', prop: '道具' };
const tag = ref => ref.number ? (ref.kind === 'scene' ? '@场景' : '@图片') + ref.number : '';
const pseudoMove = /微(?:进|移|推|拉|摇)|(?:推|进|移|拉|摇|前行|前挪|靠近|向前)[^。，\n]{0,9}(?:厘米|公分|毫米|cm\b)|(?:轻微|极慢|极缓|极轻).{0,6}(?:推|进|移|拉|摇)/iu;
const reservedTag = /[@＠](?:图片|场景|image)[ \t]*([0-9０-９]+)/iu;
const imageTags = new RegExp(reservedTag.source,'giu');
const imageNumber = value => Number(value.normalize('NFKC'));
const charLimit = 24000;

// Filter synthetic motion in source descriptions only. A genuine actor
// moving a prop a few centimetres is not a camera instruction.
function visualDescription(value) {
  const line = clean(cleanAction(value));
  if (!pseudoMove.test(line)) return line;
  return line.split(/(?<=[，。；;])/u).filter(clause =>
    !pseudoMove.test(clause) || !/镜头|机位|运镜|摄影机|每镜|特写|微进|微推|camera/i.test(clause))
    .join('').replace(/[，；;]$/u,'');
}

// A field labelled "shotSize" can contain "血压计大特写". Copy only the
// photographic terms, never the surrounding subject or an old prompt.
const sizes = /(?:胸上|腰上|过肩|侧面|侧|正面|面部|半身)?(?:大远景|远景|大全景|全景|中远景|中全景|中近景|中景|近景|大特写|特写|微距)|空镜|全黑|黑场|\b(?:ECU|CU|MCU|MS|MLS|LS|ELS)\b/gi;
const angles = /(?:超低|低|高|平|超高)机位|(?:轻微|微|略|大角度)?(?:平视|平拍|俯拍|仰拍|仰视|俯视|仰角|俯角|仰|俯|顶拍|鸟瞰|俯瞰)(?:约?\d+(?:\.\d+)?[°度])?|(?:近距离)?过肩(?:反打|视角)?|正面微偏|偏侧|微斜|正面|侧面|背面|反打|主观(?:视角)?|POV/gi;
const moves = /(?:缓慢|快速|匀速|向左|向右|向上|向下|左|右|上|下)?(?:跟拍|跟进|跟随|推近|推进|推镜|拉远|拉镜|摇镜|上摇|下摇|左摇|右摇|横移|平移|环绕|升降|变焦|手持)|机位稳定|景别稳定|(?:画幅|构图)(?:稍|缓慢|略微)?收紧|渐暗/gu;
const heightValue = /(?:机位高(?:度)?|镜头高(?:度)?|机高|距地|离地|机位)[约为：:\s]*(\d+(?:\.\d+)?\s*(?:厘米|米|cm\b|m\b))/i;
function terms(value, pattern) {
  const input = clean(value);
  let previous = 0;
  let result = '';
  for (const match of input.matchAll(pattern)) {
    const join = input.slice(previous, match.index);
    if (result) result += /^[转至切/、，]*$/.test(join) ? join : '、';
    result += match[0];
    previous = match.index + match[0].length;
  }
  return result;
}

// Distinguish actual camera motion from handheld drift and ambiguous
// "fixed + slight push" observations. Never infer height from the angle.
function cameraFacts(shot) {
  const camera = clean(shot.camera);
  let move = cameraMovements.find(c => c.id === camera && c.id !== 'auto')?.short;
  if (/固定|定镜|静止机位|静态机位|locked.off|static|fixed/i.test(camera)) {
    move = /近乎|近似/.test(camera) ? '近似固定机位' : '固定机位';
  } else if (!move) {
    move = pseudoMove.test(camera) ? terms(camera, /跟拍|跟随|机位稳定|景别稳定/g) : terms(camera, moves);
  }
  const height = shot.cameraHeight ?? shot.cameraHeightM;
  const level = typeof height === 'number' && height > 0 ? height + 'm' :
    clean(height).match(/^约?\d+(?:\.\d+)?\s*(?:厘米|米|cm|m)$/i)?.[0] ||
    [height, shot.angle, camera].map(value => clean(value).match(heightValue)?.[1]).find(Boolean);
  return [terms(shot.shotSize, sizes), terms(shot.angle, angles), level && '机位高度 ' + level, move]
    .filter(Boolean).join(' · ') || '无机位记录，保持构图稳定';
}

// Only opt-in analyses have validated fields. When a subject, product or
// action changes, retain optical terms, never copy the old subject description.
function sourceDetails(s, changed, banned) {
  const data=evidenceFields(s,s.end-s.start);
  const labels={cameraHeight:'机高',composition:'构图',lighting:'光影',focus:'焦点',
    gaze:'视线',emotion:'表情',hand:'手部',propState:'物件',beats:'镜内节拍',stateIn:'切入',stateOut:'切出'};
  const optical={
    cameraHeight:/(?:与)?(?:桌面|腰部|胸部|肩部|眼睛|视线|地面)(?:齐平|等高|高度)|贴地/gu,
    lighting:/(?:画面)?[左右]?(?:前方|后方|侧后方|上方|下方|侧方|侧)?(?:侧逆光|逆光|侧光|顶光|背光|暖光|冷光|自然光|柔光|硬光|顺光|主光)/gu,
    focus:/浅景深|深景深|前景虚化|背景虚化/gu,
  };
  const rows=[];
  for(const [key,label] of Object.entries(labels)){
    const value=key==='stateOut' ? clean(s.stateOut) : data[key];
    if(!value || value.length>160 || reservedTag.test(value) || pseudoMove.test(value) ||
      /极慢向前|摄影机.*(?:厘米|公分)|待核|不确定|未知|^无$/.test(value))continue;
    const detail=changed ? optical[key] && terms(value,optical[key]) : value;
    if(detail && !bannedHits(banned,detail).length)rows.push(label+' '+detail);
  }
  return rows.join('；');
}

function shotBindings(plan) {
  const bound = new Map();
  for (const shot of plan.shots) {
    const ids = shot.productionSourceIds?.length ? shot.productionSourceIds : [shot.id.replace(/_\d+$/, '')];
    for (const id of ids) {
      if (!bound.has(id)) bound.set(id, new Set());
      for (const role of shot.characters || []) bound.get(id).add(role);
    }
  }
  return bound;
}

// Number only locked images, in upload order. No fallback to an original frame.
// A model split receives a fresh contiguous sequence, scoped to its shots.
function referencesFor(plan, assets, bound, ids) {
  const refs = [], missing = [];
  let number = 0;
  for (const role of plan.characters || []) {
    const shotIds = ids.filter(id => bound.get(id)?.has(role.id));
    if (!shotIds.length) continue;
    const { id, name, kind, assetType = kind, appearance = '' } = role;
    const ref = { id, name, kind, assetType, appearance, shotIds, source: 'text' };
    const image = assets?.role?.[id];
    if (!role.textOnly || kind === 'product') {
      if (!image?.id || !image.confirmed || image.outdated || image.status !== 'completed') missing.push(name);
      else Object.assign(ref, { source: 'asset', number: ++number, taskId: image.id });
    }
    refs.push(ref);
  }
  return { refs, missing };
}

// Some original story boundaries fall mid-utterance. Keep each translated
// word once, on the appropriate side of the cut. Do not repeat a whole line
// across both videos or squash an entire sentence into a few frames.
const segmenters = new Map();
function wordBoundaries(language) {
  const locale = Object.hasOwn(storyLanguages,language) ? language : 'und';
  if (!segmenters.has(locale)) segmenters.set(locale,new Intl.Segmenter(locale,{granularity:'word'}));
  return segmenters.get(locale);
}
export function timedLines(story, start, end) {
  const result = [];
  for (const line of story.lines || []) {
    if (line.end <= start || line.start >= end) continue;
    let text = clean(mainLine(line,story.settings));
    if (!text) continue;
    if (line.start < start || line.end > end) {
      const tokens = [...wordBoundaries(story.settings.language).segment(text)].filter(t => t.isWordLike);
      const offset = time => {
        const fraction = Math.max(0, Math.min(1, (time - line.start) / (line.end - line.start)));
        const index = Math.round(fraction * Math.max(1, tokens.length));
        return index === 0 ? 0 : tokens[index]?.index ?? text.length;
      };
      text = text.slice(offset(start), offset(end)).trim();
    }
    if (text) result.push({ start: Math.max(line.start, start), end: Math.min(line.end, end),
      speaker: clean(line.speaker), text, shotIds: line.shotIds });
  }
  return result;
}

// Visuals follow their shot bindings. A named product may also appear as
// writing on a note or a screen earlier in its segment, before the pack shot.
// Spoken lines and the approved screenplay are never edited here.
function visualNames(roles, bound, id, text) {
  const renamed = roles.filter(role => (bound.get(id)?.has(role.id) ||
    (role.kind === 'product' && role.storyOriginalName.length > 1)));
  if (!renamed.length || !text) return text;
  const names = new Map();
  for (const role of renamed) {
    const previous = role.storyOriginalName;
    names.set(previous, role.name);
    if (role.kind === 'person') {
      const base = s => s.replace(/[（(](前期|后期|中期|before|after)[）)]$/i,'').trim();
      if (base(previous)!==base(role.name)) names.set(base(previous),base(role.name));
    }
  }
  const alternatives = [...names.keys()].filter(Boolean).sort((a,b)=>b.length-a.length)
    .map(name=>name.replace(/[.*+?^${}()|[\]\\]/g,'\\...'));
  if (!alternatives.length) return text;
  return text.replace(new RegExp(alternatives.join('|'),'gu'),(match,offset)=>{
    if ((/^[A-Za-z0-9]/.test(match)&&/[A-Za-z0-9]/.test(text[offset-1]||'')) ||
        (/[A-Za-z0-9]$/.test(match)&&/[A-Za-z0-9]/.test(text[offset+match.length]||''))) return match;
    return names.get(match);
  });
}

// The signature deliberately excludes project-wide version numbers. An edit
// in part 9 must not invalidate a human-approved part 1.
function contexts(plan, doc, assets) {
  const story = plan.screenplay;
  const final = new Map(story.shots.map(s => [s.id, s]));
  const bound = shotBindings(plan);
  const parts = doc.parts?.length ? doc.parts : [{first:1,last:doc.shots.length}];
  return parts.map(({ first, last }, index) => {
    const source = doc.shots.slice(first - 1, last);
    const raw = source.map(s => ({
      id: s.id, start: s.start, end: s.end, camera: cameraFacts(s),
      scene: visualDescription(final.get(s.id)?.scene), action: visualDescription(final.get(s.id)?.action),
    }));
    const start = raw[0].start, end = raw.at(-1).end, target = round(end - start);
    const lines = timedLines(story, start, end);
    const timeline = raw.map(s => ({ id: s.id, start: round(s.start - start), end: round(s.end - start) }));
    const ids = raw.map(s => s.id);
    const { refs, missing } = referencesFor(plan, assets, bound, ids);
    const saved = plan.directions?.[index];
    const renamed = plan.characters.filter(role => role.storyOriginalName &&
      role.storyOriginalName !== role.name && refs.some(r=>r.id===role.id));
    const visual = (id,text) => visualNames(renamed,bound,id,text);
    const enhanced=['standard','professional'].includes(doc.settings?.depth);
    const shots = raw.map((shot,i)=>{
      const scene=visual(shot.id,shot.scene),action=visual(shot.id,shot.action);
      const original=source[i];
      const changed=enhanced && (action!==visualDescription(original.action) || scene!==visualDescription(original.scene) ||
        renamed.length>0 || plan.characters.some(role=>bound.get(shot.id)?.has(role.id) &&
          (role.kind==='product' || role.storyDefault && role.appearance!==role.storyDefault || assets?.role?.[role.id]?.confirmed)));
      const detail=enhanced && sourceDetails(original,changed,story.settings?.banned);
      return {...shot,scene,action,...(detail?{detail}:{})};
    });
    // Actual spoken text already belongs to lines. Keep the old signature
    // salt for existing drafts, even when changing market leaves this scene
    // untouched (including silent scenes and original-to-same-language edits).
    const salt = saved?.salt ?? (saved && [story.settings.language,'original',...Object.keys(storyLanguages)]
      .find(code=>saved.basis===hash([shots,lines,refs,code]) || saved.scriptBasis===hash([raw,lines,code]))) ?? 'original';
    const scriptBasis = hash([raw,lines,salt]);
    const title = visual(ids[0],visualDescription(final.get(ids[0])?.title)) || '第 ' + (index + 1) + ' 段';
    const basis = hash([shots, lines, refs, salt]);
    const unboundTag = shots.some(s => reservedTag.test([s.scene, s.action, s.camera].join(' '))) ||
      lines.some(l => reservedTag.test(l.speaker + ' ' + l.text));
    const assetTag = refs.some(r => reservedTag.test(r.name + ' ' + r.appearance));
    const problem = !story.confirmed ? '请先确认剧本定稿' :
      missing.length ? '请先在资产制作中锁定「' + missing[0] + '」' :
      assetTag ? '请删除资产说明中的手写图片编号，锁定图片后会按分段自动编号' : '';
    const autoProblem = unboundTag ? '剧本中含手写图片编号，请在本段导演稿里核对后保存' :
      !shots.some(s => s.action) && !lines.length ? '本段暂无画面剧情或对白，请直接编辑本段导演稿' : '';
    return { index, title, shots, timeline, start, end, target, ids, lines, refs, missing, basis, scriptBasis,
      salt, visual, problem, autoProblem };
  });
}

function composeText(part) {
  return part.shots.map(({ id, start, end, scene, action, camera, detail }, i) => {
    const cue = part.timeline[i];
    const refs = part.refs.filter(ref => ref.shotIds.includes(id));
    const lines = part.lines.filter(line => line.start >= start && line.start < end);
    return [
      cue.start + '–' + cue.end + '秒｜S' + id,
      '机位｜' + camera,
      scene && '场景｜' + scene,
      refs.length && '资产｜' + refs.map(ref => [tag(ref), ref.name].filter(Boolean).join(' ')).join('、'),
      action && '动作｜' + action,
      detail && '细节｜' + detail,
      ...lines.map(line => round(line.start - part.start) + '–' + round(line.end - part.start) + '秒　' +
        (line.speaker || '原声') + ' “' + line.text + '”'),
    ].filter(Boolean).join('\n');
  }).join('\n\n');
}

// Free drafts keep the user's original text. Only untouched generated visual
// rows can follow a renamed asset. Never infer a new action from a later
// screenplay, nor reassign a hand-written @图片N to a different subject.
const visualRow = /^(资产|场景|动作|细节)｜/;
function generatedRows(part) {
  const blocks = composeText(part).split('\n\n');
  return new Map(blocks.map((block,i) => {
    const [header,...rows] = block.split('\n');
    return [part.ids[i], { header, rows:new Map(rows.filter(row=>visualRow.test(row)).map(row=>[row.slice(0,2),row])) }];
  }));
}
function captureDraft(part,text) {
  const blocks = generatedRows(part);
  const headers = new Map([...blocks].map(([id,row])=>[row.header,id]));
  const anchors = {};
  let id;
  for (const [i,row] of text.split('\n').entries()) {
    if (headers.has(row)) id = headers.get(row);
    else if (!row.trim() || /[｜|]\s*S\d+/.test(row)) id = undefined;
    const kind = row.slice(0,2);
    if (id && blocks.get(id).rows.get(kind) === row) anchors[i] = [id,kind];
  }
  const bindings = part.refs.filter(ref=>ref.number).map(({id,number,name})=>({id,number,name}));
  return { edited:true, text, anchors, bindings };
}

function projectDraft(part,saved) {
  if (!saved?.edited) return { text:saved?.basis === part.basis ? saved.text : composeText(part) };
  const sameScript = saved.scriptBasis === part.scriptBasis;
  if (!saved.bindings) {
    // Earlier editors allowed only added notes. Rebind their generated rows
    // after a visual change, keeping every note, including a trailing note.
    if ((saved.authoredBasis || saved.basis) === part.basis) return {text:saved.text};
    if (!sameScript || !saved.notes?.length) {
      // V1 of the director editor stored only {text, edited, basis}. In this
      // format shot headers and visual rows were fixed. Preserve every
      // handwritten note and line of dialogue, even after a second rename.
      const blocks = generatedRows(part);
      const headers = new Map([...blocks].map(([id,row])=>[row.header,id]));
      let id;
      const text=saved.text.split('\n').map(row=>{
        if (headers.has(row)) id=headers.get(row);
        if (!id || !visualRow.test(row)) return row;
        if (row.startsWith('资产｜')) return blocks.get(id).rows.get('资产') || '';
        return part.visual(id,row);
      }).join('\n');
      return {text};
    }
    const rows = composeText(part).split('\n');
    const result = [];
    let slot = 0;
    const notes = saved.notes.slice();
    for (const row of rows) {
      while (notes.length && notes[0].after <= slot) result.push(notes.shift().line);
      result.push(row);
      if (row) slot++;
    }
    return { text:[...result,...notes.map(n=>n.line)].join('\n') };
  }
  const bindings = new Map(saved.bindings.map(ref=>[ref.number,ref]));
  const current = new Map(part.refs.map(ref=>[ref.id,ref]));
  const blocks = generatedRows(part);
  let issue = '';
  const text = saved.text.split('\n').map((row,i)=>{
    const anchor = saved.anchors?.[i];
    if (anchor && (anchor[1] === '资产' || sameScript)) {
      return blocks.get(anchor[0])?.rows.get(anchor[1]) ?? (['资产','细节'].includes(anchor[1]) ? '' : row);
    }
    return row.replace(imageTags,(token,digits)=>{
      const old = bindings.get(imageNumber(digits));
      const ref = old && current.get(old.id);
      if (!ref?.number) {
        issue = '手改稿中的「' + (old?.name || token) + '」已取消关联或缺少锁定图，请修改引用后保存';
        return token;
      }
      return old.number === ref.number ? token : tag(ref);
    });
  }).join('\n');
  return {text,issue};
}

function legend(refs) {
  return refs.map(ref => [
    tag(ref) || '文字设定', kinds[ref.assetType], ref.name, ref.appearance,
    '用于 ' + ref.shotIds.map(id => 'S' + id).join('、'),
  ].filter(Boolean).join(' · ')).join('\n');
}

// Free editing never changes the source timeline or the approved screenplay.
// Only validate content that can actually go into this segment request.
function validateText(story, part, text) {
  if (typeof text !== 'string' || !text.trim() || text.length > charLimit) return '请输入 24000 字以内的导演稿';
  const locked = new Set(part.refs.filter(r=>r.source==='asset' && r.number).map(r=>r.number));
  for (const [token,digits] of text.matchAll(imageTags)) {
    if (!locked.has(imageNumber(digits))) return token+' 未关联本段已锁定的参考图，请核对图片编号';
  }
  const hits = bannedHits(story.settings?.banned || '', text + '\n' + legend(part.refs));
  if (hits.length) return '本段导演稿或资产仍含禁词「' + hits[0] + '」，请修改后再生成';
  return '';
}

function videoPrompt(text, refs, target, styleName, free) {
  return [
    free ? '生成一条 ' + target + ' 秒视频。遵照下方导演稿的动作、机位、场景和对白，保持人物、道具与动作衔接。' :
      '生成一条 ' + target + ' 秒视频。按时间码切镜，保持人物身份、道具位置和动作衔接。仅按已记录的机位拍摄，缺少记录时保持稳定。',
    free ? '按导演稿标明的台词同步口型，不朗读动作和提示词。' : '只朗读引号内的台词，按时间同步口型，不添加字幕。',
    styleName && '全段画风为「' + styleName + '」。',
    refs.length && '【本段资产】\n' + legend(refs),
    '【连续分镜】\n' + text,
  ].filter(Boolean).join('\n\n').replace(imageTags,(_,digits) => '@图片' + imageNumber(digits));
}

// A freely written note may mention an asset used in another shot of this
// parent. Keep that locked reference in this piece and renumber contiguously.
function pieceInput(refs,shotIds,text) {
  const mentioned = new Set([...text.matchAll(imageTags)].map(match=>imageNumber(match[1])));
  const mapped = new Map();
  const references = [];
  let number = 0;
  for (const ref of refs) {
    const used = ref.shotIds.filter(id=>shotIds.includes(id));
    if (!used.length && !mentioned.has(ref.number)) continue;
    const local = {...ref, shotIds:used.length ? used : shotIds};
    if (ref.number) {
      local.number = ++number;
      mapped.set(ref.number,tag(local));
    }
    references.push(local);
  }
  return { references, body:text.replace(imageTags,(_,digits)=>mapped.get(imageNumber(digits))) };
}

// Dialogue lines in the existing editor format can drive final subtitles.
// Untimed prose is a valid prompt, but cannot provide subtitle times. Never
// restore deleted lines from the old script or invent a timing for them.
function editedCaptions(part, text) {
  const captions = [];
  for (const row of text.split('\n')) {
    const match = row.match(/^\s*(\d+(?:\.\d+)?)\s*[–—-]\s*(\d+(?:\.\d+)?)\s*秒\s*(.+)$/);
    if (!match || /^[｜|]\s*S/.test(match[3])) continue;
    const [,a,b,body] = match;
    const caption = clean(body.match(/(?:“(.*)”|"(.*)")\s*$/)?.slice(1).find(Boolean) ??
      body.match(/^[^：:]{1,120}[：:]\s*(.+)$/)?.[1]);
    const start = round(part.start + Number(a));
    const end = round(Math.min(part.end, part.start + Number(b)));
    if (caption && end > start) captions.push({start,end,caption});
  }
  const original = part.lines.map(l=>({start:round(l.start),end:round(l.end),caption:l.text}));
  return JSON.stringify(captions) === JSON.stringify(original) ? undefined : captions;
}

export function buildStorySegments(plan, doc, assets, styleName) {
  return contexts(plan, doc, assets).flatMap(part => {
    const { index, shots, start, end, target, lines, ids, refs, title, basis } = part;
    const saved = plan.directions?.[index];
    const stale = !!saved && saved.basis !== basis;
    const projected = projectDraft(part,saved);
    const edited = !!saved?.edited;
    const free = !!saved?.bindings;
    const contentProblem = projected.issue || (!edited && part.autoProblem) ||
      validateText(plan.screenplay,part,projected.text);
    const qualityProblem = part.problem || contentProblem || (stale ? '剧本或资产已更新，请确认本段导演稿' : '');
    const text = qualityProblem ? '' : projected.text;
    const captions = free && text ? editedCaptions(part,text) : undefined;
    const id = 'part-' + String(index + 1).padStart(2, '0');
    const status = { parentIndex:index, directionText:projected.text, directionReady:Boolean(text),
      edited, outdated:stale, directionPreview:stale && !part.problem && !contentProblem,
      directionNeedsEdit:!!contentProblem,
      draftLabel: stale ? '待更新' : edited ? '手动修订' : !saved && plan.screenplay.sourceDefault ? '原片底稿' :
        text ? '定稿合成' : '待合成',
      qualityProblem, missingAssets: part.missing };
    const sign = input => hash([basis, text || projected.text, input]);
    const fit = text && !plan.segmentFit?.skip?.includes(index) ?
      fitDirectorPart(part, shots, text, captions ?? lines, plan.segmentFit?.rule) : {};
    if (!fit.groups) {
      const input = { start, end, target, shotIds: ids, references: refs,
        prompt: text && videoPrompt(text, refs, target, styleName, free) };
      const fitIssue = free && fit.issue?.includes('镜号和时间码') ?
        '手改稿没有保留原分镜时间码，无法自动切分。可选用支持整段时长的模型，或恢复镜号与时间码后再适配。' : fit.issue;
      return [{ id, title, ...status, ...input, cueCount: ids.length, signature: sign(input),
        ...(captions ? {directionCaptions:captions} : {}),
        ...(fitIssue ? { fitIssue } : {}) }];
    }
    return fit.groups.map((group, piece) => {
      const shotIds = ids.slice(group.from, group.to + 1);
      const {references,body} = pieceInput(refs,shotIds,group.text);
      const input = { start: shots[group.from].start, end: shots[group.to].end, target: group.target,
        shotIds, references, prompt: videoPrompt(body, references, group.target, styleName, free) };
      return { id: id + '-' + shotIds[0] + '-' + shotIds.at(-1),
        title: title + ' · ' + (piece + 1) + '/' + fit.groups.length, piece: piece + 1, pieces: fit.groups.length,
        offset:group.offset, ...status, ...input, directionReferences:refs,
        ...(captions ? {directionCaptions:captions.filter(c=>c.start>=input.start && c.start<input.end)} : {}),
        cueCount: group.cueCount, signature: sign(input) };
    });
  }).map((part, index) => ({ ...part, index }));
}

// The only write path. Keep the source V1 immutable and never import an older
// rendition. Explicit bulk composition fills gaps without losing hand edits.
export function saveDirection(store, id, body = {}) {
  return store.sql.transaction(() => {
    const state = store.project(id);
    const { plan, assets } = state;
    const story = plan?.screenplay;
    if (!story?.confirmed || body.version !== story.version) throw store.error('请先确认最新剧本定稿', 409);
    if (!['compose', 'edit', 'reset'].includes(body.action)) throw store.error('请选择编排、修改或重置导演稿', 422);
    if (store.directorBusy(id)) throw store.error('仍有导演稿任务正在运行', 409);
    store.assertRenderIdle(id);
    const origin = store.sql.prepare('SELECT body FROM delivery_versions WHERE project=? AND version=1').get(id);
    if (!origin) throw store.error('未找到原片拉片记录', 409);
    const parts = contexts(plan, JSON.parse(origin.body), assets);
    const { action, index, signature } = body;
    if (index !== undefined || action !== 'compose') {
      if (!Number.isSafeInteger(index) || !parts[index]) throw store.error('请选择有效的剧情段', 422);
      if ((action !== 'compose' || signature !== undefined) &&
          !state.segments.some(s => s.parentIndex === index && s.signature === signature)) {
        throw store.error('导演稿或资产已更新，请刷新核对', 409);
      }
    } else {
      const problem = storyAssetProblem(state);
      if (problem) throw store.error(problem, 422);
    }
    const directions = { ...plan.directions };
    for (const part of index === undefined ? parts : [parts[index]]) {
      const saved = directions[part.index];
      if (action === 'compose' && part.problem) throw store.error(part.problem, 422);
      const protect = action === 'compose' && saved?.edited;
      const projected = protect ? projectDraft(part,saved) : null;
      const text = action === 'edit' ? typeof body.text === 'string' && body.text.trim().replace(/\r\n?/g,'\n') :
        projected?.text ?? composeText(part);
      const issue = projected?.issue || (action !== 'edit' && !protect && part.autoProblem) || validateText(story,part,text);
      if (issue) throw store.error('第 ' + (part.index + 1) + ' 段 · ' + issue, 422);
      if (action === 'compose' && saved?.basis === part.basis) continue;
      // Reconfirm bindings without replacing the original hand-written text.
      // Only an explicit, signature-checked single reset discards a manual edit.
      directions[part.index] = protect ? { ...saved, authoredBasis:saved.authoredBasis || saved.basis, basis:part.basis } : {
        basis:part.basis, scriptBasis:part.scriptBasis, salt:part.salt,
        ...(action==='edit' ? captureDraft(part,text) : {edited:false,text}),
      };
    }
    store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify({ ...plan, directions }), id);
    return store.project(id);
  }).immediate();
}
