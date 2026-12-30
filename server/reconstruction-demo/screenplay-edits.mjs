import { formatPlainScript } from '../../shared/screenplay.mjs';

const invalid = message => { throw Object.assign(Error(message), {status:422}); };
const limits = {
  title:150, scene:2400, action:20000, speaker:100, caption:12000, audio:2400,
  framePrompt:20000, videoPrompt:20000,
};
const clean = text => text?.trim() || '';
const metadata = { title:150, hook:2400, continuity:2400 };

function readScript(text, plan) {
  const lines = text.replace(/\r\n?/g, '\n').trim().split('\n').reduce((all, line) => {
    if (line.startsWith('  ') && all.length) all[all.length-1] += '\n' + line.slice(2);
    else if (line.trim()) all.push(line.trim());
    return all;
  }, []);
  const title = lines[0]?.match(/^《(.*)》$/)?.[1];
  if (!title || !lines[1]?.startsWith('时长：')) invalid('请保留剧本标题、场号和原片时码，或改用分镜表逐镜编辑');
  let i = 2;
  const hook = lines[i]?.startsWith('故事梗概：') ? lines[i++].slice(5) : '';
  const continuity = lines[i]?.startsWith('场景氛围：') ? lines[i++].slice(5) : '';
  const shots = plan.shots.map((s, index) => {
    const row = lines[i++]?.match(/^【第\s*(\d+)\s*场｜([\d.]+)s[–—-]([\d.]+)s｜([^｜]*)｜(.*)】$/);
    if (!row || +row[1] !== index+1 || +row[2] !== s.start || +row[3] !== s.end) {
      invalid('第 ' + (index + 1) + ' 场与原片时码不匹配，请保留全部场号和时码，或在分镜表修改 S' + s.id);
    }
    const cast = lines[i++], action = lines[i++], words = lines[i++], audio = lines[i++];
    const quote = words?.match(/^([^：\n]+)：[“"]([\s\S]*)[”"]$/);
    if (!cast?.startsWith('出镜：') || !action?.startsWith('画面：') || !audio?.startsWith('音效：') ||
        (!quote && words !== '对白：（无对白）')) {
      invalid('S' + s.id + ' 请保留出镜、画面、说话人：“台词”和音效各行。多行内容的续行需缩进两格');
    }
    return { id:s.id, title:row[4], scene:row[5], cast, action:action.slice(3),
      speaker:quote?.[1] || '无对白', caption:quote?.[2] || '', audio:audio.slice(3) };
  });
  if (i !== lines.length) invalid('存在未匹配的文字，请保留原片场数并将改动写入对应分镜');
  return {title, hook, continuity, info:lines[1], shots};
}

// UI fallbacks are not edits. Only changes against the same render of the
// current version may be applied. Never let a stale form win by array order.
function combine(before, fromTable, plainBefore, plainNext, keys, label) {
  const changes = {};
  for (const [key, max] of Object.entries(keys)) {
    const raw = fromTable?.[key];
    if (raw !== undefined && typeof raw !== 'string') invalid(label + ' 的字段类型不正确');
    const table = raw !== undefined && clean(raw) !== clean(before[key]) && clean(raw) !== clean(plainBefore[key]);
    const plain = plainNext && clean(plainNext[key]) !== clean(plainBefore[key]);
    if (plain && table && clean(raw) !== clean(plainNext[key])) {
      invalid(label + ' 在纯文本和分镜表中的改动不一致，请统一后再保存');
    }
    if (!plain && !table) continue;
    const value = clean(plain ? plainNext[key] : raw);
    if (value.length > max || /data:image\//i.test(value)) invalid(label + ' 的内容过长或含图片数据，请使用参考图上传功能并检查字数');
    if (!value && ['title','framePrompt','videoPrompt'].includes(key)) invalid(label + ' 的标题或提示词不能为空');
    changes[key] = value;
  }
  return changes;
}

function videoText(shot, visual) {
  return [visual, shot.caption && (shot.speaker || '旁白') + ' “' + shot.caption + '”',
    shot.audio && '同期声与衔接　' + shot.audio].filter(Boolean).join('\n');
}

export function patchScript(plan, body) {
  const table = new Map();
  if (!body || typeof body !== 'object' || (body.shots !== undefined && !Array.isArray(body.shots))) invalid('剧本内容无效');
  const ids = new Set(plan.shots.map(s => s.id));
  for (const row of body.shots || []) {
    if (!ids.has(row?.id) || table.has(row.id)) invalid('分镜编号重复或不存在，请核对当前剧本');
    table.set(row.id, row);
  }
  const rendered = formatPlainScript(plan);
  const original = readScript(rendered, plan);
  let edited;
  if (body.scriptText !== undefined && body.scriptText !== rendered) {
    if (typeof body.scriptText !== 'string') invalid('纯文本剧本格式无效');
    edited = readScript(body.scriptText, plan);
    if (original.info !== edited.info) invalid('原片时长、场数和资产列表不可在剧本中编辑，请到资产制作修改');
  }
  const fields = combine(plan, body, original, edited, metadata, '剧本');
  const shots = plan.shots.map((s,i) => {
    const base = original.shots[i];
    const current = edited?.shots[i];
    if (current && current.cast !== base.cast) invalid('S' + s.id + ' 的出镜资产请到资产制作中修改');
    const patch = combine(s, table.get(s.id), base, current, limits, 'S' + s.id);
    if (!Object.keys(patch).length) return s;
    const next = {...s, ...patch};
    if (next.caption && (!next.speaker || next.speaker === '无对白')) next.speaker = '旁白';
    const visual = [next.scene, next.shotSize, next.angle, next.lighting, next.action || next.title].filter(Boolean).join('，');
    const visualEdit = ['scene','action','title'].some(key => key in patch);
    if (!patch.framePrompt && visualEdit) next.framePrompt = visual;
    if (!patch.videoPrompt && (visualEdit || ['caption','speaker','audio'].some(key => key in patch))) {
      next.videoPrompt = videoText(next, visual);
    }
    return next;
  });
  return {...plan, ...fields, shots};
}
