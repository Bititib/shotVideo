// Keep the human-readable script, table and source shot IDs on one clock.
// A continuation line is indented so quoted descriptions containing e.g.
// "音效：" or another scene heading cannot become another shot/field.
export const rewriteBatchSize = 16;
const inline = value => String(value || '').replace(/[\r\n]+/g, ' ').replaceAll('｜', '|');
const multiline = value => String(value || '').replace(/\r?\n/g, '\n  ');
const cast = (plan, ids) => ids.map(id => plan.characters.find(c => c.id === id)?.name).filter(Boolean).join('、') || '空镜';
const captionSpeaker = shot => shot.speaker && shot.speaker !== '无对白' ? shot.speaker : '旁白';

const stripQuoteWrap = value => String(value || '').trim().replace(/^[“"「『]\s*([\s\S]*?)\s*[”"」』]$/, '$1').trim();
const formatDialogueLine = shot => {
  if (!shot.caption) return '对白：（无对白）';
  const spk = inline(captionSpeaker(shot));
  const raw = String(shot.caption).trim();
  const stripped = spk && raw.startsWith(spk + '：') ? stripQuoteWrap(raw.slice(spk.length + 1)) : stripQuoteWrap(raw);
  return spk + '：“' + multiline(stripped) + '”';
};

export function formatPlainScript(plan) {
  const list = plan.characters.map(c => c.name).join('、') || '无固定资产';
  const lines = [
    '《' + inline(plan.title) + '》',
    '时长：' + plan.duration.toFixed(1) + ' 秒 ｜ 镜头数：' + plan.shots.length + ' 场 ｜ 资产：' + inline(list),
  ];
  if (plan.hook) lines.push('故事梗概：' + multiline(plan.hook));
  if (plan.continuity) lines.push('场景氛围：' + multiline(plan.continuity));
  for (const [index, s] of plan.shots.entries()) {
    const clock = s.start + 's–' + s.end + 's';
    lines.push('', '【第 ' + (index + 1) + ' 场｜' + clock + '｜' + inline(s.title) + '｜' + inline(s.scene) + '】');
    lines.push('出镜：' + inline(cast(plan, s.characters || [])));
    lines.push('画面：' + multiline(s.action || s.framePrompt));
    lines.push(formatDialogueLine(s));
    lines.push('音效：' + multiline(s.audio));
  }
  return lines.join('\n');
}
