import { describe, it, expect } from 'vitest';
import {
  EXPERT_CHAT_SKILLS,
  VIDEO_PROMPT_MODES,
  getExpertChatSkill,
  sanitizeVideoPromptWords,
} from '../shared/studioSkills.js';
import {
  auditReconstructionStoryboard,
  buildVideoPromptOptimizerInstructions,
  optimizeVideoPromptWithSkill,
} from '../server/services/studioSkillService.js';
import { storyboardDirectorPrompt, visualBiblePrompt } from '../server/prompts/comicDrama.js';

describe('studioSkills shared definitions & sanitizer', () => {
  it('exposes 7 expert chat skills and 4 video prompt optimizer modes', () => {
    expect(EXPERT_CHAT_SKILLS).toHaveLength(7);
    expect(VIDEO_PROMPT_MODES).toHaveLength(4);
    expect(getExpertChatSkill('seedance25-director')?.name).toContain('Seedance');
    expect(getExpertChatSkill('nonexistent')).toBeUndefined();
  });

  it('softens high-risk sensitive words into safe visual expressions', () => {
    const res = sanitizeVideoPromptWords('鲜血四溅，反派被斩首后倒在血泊中');
    expect(res.replacedCount).toBeGreaterThanOrEqual(3);
    expect(res.text).not.toContain('鲜血');
    expect(res.text).not.toContain('斩首');
    expect(res.text).not.toContain('血泊');
  });
});

describe('video prompt optimizer & storyboard auditor', () => {
  it('builds Seedance 2.5 instructions honoring reference images and duration', () => {
    const prompt = buildVideoPromptOptimizerInstructions({
      duration: 12,
      aspectRatio: '9:16',
      referenceImageCount: 2,
      mode: 'tvc_ad',
    });
    expect(prompt).toContain('12');
    expect(prompt).toContain('9:16');
    expect(prompt).toContain('@图片1');
    expect(prompt).toContain('@图片2');
    expect(prompt).toContain('带货 TVC');
  });

  it('produces structured rule-based fallback prompt and sanitizes sensitive terms when no modelId is given', async () => {
    const out = await optimizeVideoPromptWithSkill({
      prompt: '侠客挥刀，鲜血染红衣袖',
      duration: 8,
      aspectRatio: '16:9',
      referenceImageCount: 1,
      mode: 'fight_action',
    });
    expect(out.usedModel).toBe('rule-based');
    expect(out.replacedSensitiveWords).toBeGreaterThan(0);
    expect(out.optimizedPrompt).toContain('参考：@图片1');
    expect(out.optimizedPrompt).toContain('0.0-8.0s');
    expect(out.optimizedPrompt).not.toContain('鲜血');
  });

  it('audits storyboard shots and flags short duration, thin/static prompts, missing dialogue sync, and sensitive words', () => {
    const report = auditReconstructionStoryboard(
      {
        shots: [
          {
            id: 's1',
            title: '过短且静态',
            start: 0,
            end: 2,
            caption: '快跑，别回头！',
            framePrompt: '男孩站在街角',
            videoPrompt: '男孩看着远处，鲜血滴落',
          },
          {
            id: 's2',
            title: '合格镜头',
            start: 2,
            end: 8,
            caption: '这就是真相。',
            framePrompt: '电影写实风格，中近景平拍，红发女孩站在雨夜霓虹街角，雨水反光照亮她的侧脸与米色风衣，构图三分法，浅景深冷暖对比。',
            videoPrompt: '主体：红发女孩。镜头1 ｜ 0.0-6.0s ｜ 中近景缓慢推近，红发女孩缓缓抬头直视镜头说出“这就是真相。”（对白口型同步），风吹起她的发丝与衣角，背后霓虹灯光在湿润路面流转闪烁。',
          },
        ],
      },
      [4, 5, 8, 10, 15],
    );

    expect(report.totalShots).toBe(2);
    expect(report.lowScoreShotIds).toContain('s1');
    expect(report.lowScoreShotIds).not.toContain('s2');
    const s1 = report.shots.find(s => s.shotId === 's1')!;
    const codes = s1.issues.map(i => i.code);
    expect(codes).toContain('too_short');
    expect(codes).toContain('missing_dialogue_sync');
    expect(codes).toContain('sensitive_word');
    const s2 = report.shots.find(s => s.shotId === 's2')!;
    expect(s2.score).toBeGreaterThanOrEqual(88);
  });

  it('injects character guard, prop consistency, and voice director rules into comic drama prompts', () => {
    const vb = visualBiblePrompt('测试剧本');
    expect(vb).toContain('视觉锚点');
    expect(vb).toContain('年代一致性');
    const sb = storyboardDirectorPrompt('测试剧本', { title: '测试' });
    expect(sb).toContain('Seedance 2.5');
    expect(sb).toContain('对白口型同步');
  });
});
