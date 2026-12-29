import { describe, expect, it } from 'vitest';
import { buildSegmentPlan } from '../server/reconstruction-demo/segment-plan.mjs';

function fixture() {
  const plan = {
    characters: [
      { id: 'a', kind: 'person', name: '陈叔', appearance: '新设定：棕色风衣', referenceShotId: '03' },
      { id: 'b', kind: 'scene', name: '诊室', appearance: '窗边', referenceShotIds: ['02', '01'] },
      { id: 'c', kind: 'product', name: '果汁', appearance: '橙色纸盒' },
      { id: 'd', kind: 'prop', name: '黑色SUV', appearance: '黑色车窗' },
      { id: 'e', kind: 'person', name: '护士', appearance: '白大褂' },
    ],
    shots: [
      { id: '01', characters: ['a','b','c'] },
      { id: '02', characters: ['b','d'] },
      { id: '03', characters: ['a','e'] },
    ],
  };
  const doc = {
    version: 5,
    characters: [{ id: 'a', name: 'Vincent' }],
    shots: [
      { id: '01', start: 0, end: 4, manualPrompt: '', videoPrompt: '抬头看向窗外' },
      { id: '02', start: 4, end: 6, videoPrompt: '落雨', audio: '雨声' },
      { id: '03', start: 6, end: 8, videoPrompt: '慢推' },
    ],
    lines: [{ shotIds: ['01','02'], speaker: '陈叔', text: '天亮了。' }],
    parts: [{
      title: '抵达', first: 1, last: 2, start: 0, end: 6, target: 6.5,
      timeline: [{ id: '01a', sourceId: '01' }, { id: '01b', sourceId: '01' }, { id: '02', sourceId: '02' }],
      text: [
        '【整体视觉】冷色调', '@图片9（C9_Vincent）戴帽。@场景1 诊室。@图片P 果汁。@车资产 黑色豪华 SUV。',
        '@网站1 商品页。@图片6 未知人物。', '【连续分镜】', '0–2｜S01a 旧标题', '旧动作',
        '陈叔 “天亮了。”', '2–4｜S01b', '旧运镜', '同期声与衔接　远处脚步', '4–6.5｜S02',
        '车驶离', '【声音与防穿帮】', '雨声延续到下一段',
      ].join('\n'),
    }, {
      title: '离开', first: 3, last: 3, start: 6, end: 8, target: 2,
      text: '0–2｜S03\n缓慢前移',
    }],
  };
  const assets = { role: {
    c: { id: 'uploaded', status: 'completed', confirmed: 1, data: 'data:image/png;base64,PRIVATE' },
    a: { id: 'preview', status: 'completed', confirmed: 0 },
  } };
  return { plan, doc, assets };
}

describe('one production input per story segment', () => {
  it('keeps the full script, rewrites local labels and numbers only the images actually sent', () => {
    const { plan, doc, assets } = fixture();
    const before = JSON.stringify({ plan, doc, assets });
    const parts = buildSegmentPlan(plan, doc, assets);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatchObject({
      id: 'part-01', index: 0, title: '抵达', start: 0, end: 6, target: 6.5, shotIds: ['01','02'], cueCount: 3,
      references: [
        { id: 'a', source: 'original', shotId: '03', shotIds: ['01'], number: 1 },
        { id: 'b', source: 'original', shotId: '01', shotIds: ['01','02'], number: 2 },
        { id: 'c', source: 'asset', taskId: 'uploaded', shotIds: ['01'], number: 3 },
        { id: 'd', source: 'original', shotId: '02', shotIds: ['02'], number: 4 },
      ],
    });
    expect(parts[0].prompt).toContain('@图片1 · 人物 · 陈叔 · 新设定：棕色风衣 · 用于 S01');
    expect(parts[0].prompt).toContain('@图片1（C9_Vincent）戴帽。@图片2 诊室。@图片3 果汁。@图片4 黑色豪华 SUV。');
    expect(parts[0].prompt).toContain('网站1 商品页。图片6 未知人物。');
    expect(parts[0].prompt).toContain(doc.parts[0].text.slice(doc.parts[0].text.indexOf('【连续分镜】')));
    expect(parts[1]).toMatchObject({ id: 'part-02', shotIds: ['03'], cueCount: 1 });
    expect(parts[1].references).toMatchObject([{ number: 1, shotId: '03' }, { number: 1, shotId: '03' }]);
    expect(JSON.stringify(parts)).not.toMatch(/PRIVATE|preview|base64/);
    expect(JSON.stringify({ plan, doc, assets })).toBe(before);
  });

  it('applies a source edit once across split cues without dropping timing, speech or the ending', () => {
    const { plan, doc, assets } = fixture();
    doc.shots[0].manualPrompt = '手动提示词：低角度跟拍';
    const { prompt } = buildSegmentPlan(plan, doc, assets)[0];
    expect(prompt.match(/低角度跟拍/g)).toHaveLength(1);
    expect(prompt).not.toMatch(/旧动作|旧运镜|旧标题/);
    for (const text of ['冷色调','0–2｜S01a','2–4｜S01b','陈叔 “天亮了。”','远处脚步','4–6.5｜S02','车驶离','雨声延续到下一段']) {
      expect(prompt).toContain(text);
    }
  });

  it('uses current bindings for both fitted and merged production shots while retaining source IDs', () => {
    const { plan, doc } = fixture();
    const fitted = { ...plan, shots: [
      { id: '01', characters: ['a'] },
      { id: '01_2', characters: ['a','b'] },
      { id: '02', characters: ['c'], productionSourceIds: ['02','03'] },
    ] };
    const [first, second] = buildSegmentPlan(fitted, doc, {});
    expect(first.shotIds).toEqual(['01','02']);
    expect(first.references).toMatchObject([
      { id: 'a', shotIds: ['01'], shotId: '01' },
      { id: 'b', shotIds: ['01'], shotId: '01_2' },
      { id: 'c', shotIds: ['02'], shotId: '02' },
    ]);
    expect(second.references).toMatchObject([{ id: 'c', shotIds: ['03'], shotId: '02' }]);
    expect(first.prompt).not.toContain('@车资产');
  });

  it('falls back to text for unconfirmed assets without a source, and retains the confirmed product', () => {
    const { plan, doc, assets } = fixture();
    const first = buildSegmentPlan(plan, doc, assets, { hasSource: false })[0];
    expect(first.references[0]).toMatchObject({ source: 'text' });
    expect(first.references[0]).not.toHaveProperty('number');
    expect(first.references[2]).toMatchObject({ source: 'asset', number: 1 });
    expect(first.prompt).toContain('@图片1 果汁');
    expect(first.prompt).not.toMatch(/@图片[2-9]|@车资产|@场景/);
  });

  it('builds analysis-only prompts from the relevant shots and speaks a cross-cut line only once', () => {
    const { plan, doc, assets } = fixture();
    doc.parts[0].text = '';
    const first = buildSegmentPlan(plan, doc, assets)[0];
    expect(first.prompt).toContain('0–4秒｜S01\n抬头看向窗外');
    expect(first.prompt).toContain('4–6秒｜S02\n落雨\n雨声');
    expect(first.prompt.match(/天亮了。/g)).toHaveLength(1);
    expect(first.prompt).not.toContain('慢推');
  });

  it('invalidates only inputs affected by an edit and never truncates a long draft', () => {
    const { plan, doc, assets } = fixture();
    const signatures = () => buildSegmentPlan(plan, doc, assets).map(p => p.signature);
    const original = signatures();
    doc.version++;
    assets.role.a.id = 'another-unconfirmed-task';
    expect(signatures()).toEqual(original);
    doc.parts[0].text += '\n' + '长段落'.repeat(10000) + '片尾';
    const longPrompt = buildSegmentPlan(plan, doc, assets)[0].prompt;
    expect(longPrompt).toContain(doc.parts[0].text.slice(-30002) + '\n\n【本段资产】');
    const edited = signatures();
    expect(edited[0]).not.toBe(original[0]);
    expect(edited[1]).toBe(original[1]);
    plan.characters[4].appearance = '蓝色护士服';
    const changedRole = signatures();
    expect(changedRole[0]).toBe(edited[0]);
    expect(changedRole[1]).not.toBe(edited[1]);
    assets.role.c.id = 'another-product-image';
    expect(signatures()[0]).not.toBe(changedRole[0]);
    expect(signatures()[1]).toBe(changedRole[1]);
  });
});
