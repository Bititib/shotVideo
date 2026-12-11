import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildReconstructionAnalysisPrompt,
  buildScriptRewritePrompt,
  extractJsonObjectFromText,
  mergeRewrittenPlan,
  normalizeAnalysisPlan,
} from '../server/services/reconstructionTextAnalysisService.js';
// @ts-ignore
import { createStore } from '../server/reconstruction-demo/store.mjs';

describe('reconstructionTextAnalysisService', () => {
  it('extracts JSON from markdown fences, trailing commas, prose-wrapped, or truncated long-video output', () => {
    expect(extractJsonObjectFromText('```json\n{"title":"玉米人科普",}\n```\n说明：花括号 {演示}')).toEqual({ title: '玉米人科普' });
    expect(extractJsonObjectFromText('好的，以下是拆解结果：\n{"title":"玉米人科普","shots":[]}\n希望对你有帮助')).toEqual({
      title: '玉米人科普',
      shots: [],
    });
    const truncated = '```json\n{"title":"长视频","characters":[],"shots":[{"id":"01","start":0,"end":5,"title":"开场"},{"id":"02","start":5,"end":10,"title":"被截断';
    expect(extractJsonObjectFromText(truncated)).toEqual({
      title: '长视频',
      characters: [],
      shots: [{ id: '01', start: 0, end: 5, title: '开场' }],
    });
    expect(() => extractJsonObjectFromText('not json at all')).toThrow(/合法 JSON/);
  });

  it('normalizes LLM shot timestamps, character refs, and camera names to pass strict validatePlan', () => {
    const plan = normalizeAnalysisPlan(
      {
        title: '玉米人健康科普',
        hook: '肌肉玉米人端着薯条站在煎锅前提出反常识问题',
        continuity: '暖色美式厨房、3D卡通写实质感',
        characters: [
          { id: '玉米人', kind: 'person', name: '肌肉玉米人', appearance: '拟人化玉米头、健硕手臂，双手捧着一碗薯条' },
          { id: 'pan_1', kind: 'product', name: '平底煎锅', appearance: '黑色铸铁煎锅，油面微沸' },
        ],
        shots: [
          {
            id: 'shot_a',
            start: 0.4,
            end: 10.2,
            title: '厨房开场提问',
            characters: ['肌肉玉米人', 'pan_1', 'unknown_ref'],
            scene: '日间 · 美式厨房灶台',
            action: '肌肉玉米人端着薯条碗面向镜头说话',
            camera: 'zoom_in',
            framePrompt: '中景，拟人化玉米人双手端着白碗薯条站在灶台前',
            videoPrompt: '镜头缓缓推近，玉米人开口讲述，锅内热油微动',
            caption: '一百年来我们都搞错了',
          },
          {
            id: 'shot_b',
            start: 10.8,
            end: 288.5,
            title: '原理拆解收尾',
            characters: ['pan_1'],
            camera: 'pull_out',
            framePrompt: '平底锅与厨房背景特写',
            videoPrompt: '镜头平稳拉远收尾',
            caption: '',
          },
        ],
      },
      289,
      'fallback',
    );

    expect(plan.title).toBe('玉米人健康科普');
    expect(plan.duration).toBe(289);
    expect(plan.characters).toHaveLength(2);
    expect(plan.shots).toHaveLength(2);
    expect(plan.shots[0].start).toBe(0);
    expect(plan.shots[0].end).toBe(10.2);
    expect(plan.shots[1].start).toBe(10.2);
    expect(plan.shots[1].end).toBe(289);
    expect(plan.shots[0].camera).toBe('push_in');
    expect(plan.shots[0].characters).toEqual(['role_1', 'pan_1']);
  });

  it('includes keyframe timestamps in prompt when analyzing via keyframe fallback', () => {
    const prompt = buildReconstructionAnalysisPrompt(289, '玉米人视频', [0, 30, 60]);
    expect(prompt).toContain('289 秒');
    expect(prompt).toContain('第1格=0s、第2格=30s、第3格=60s');
    expect(prompt).toContain('玉米人视频');
  });

  it('allows store.enqueue to select a real website text model or mock-local and rejects unknown models', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-text-model-'));
    const store = createStore(dir);
    try {
      store.configureModels(() => ({
        text: [
          { id: 'gemini-4-neon', name: 'Gemini 4 Neon', real: true },
          { id: 'mock-local', name: '本地模拟拆解（演示用）', real: false },
        ],
        image: [{ id: 'mock-img', name: '模拟图', counts: [1], real: false }],
        video: [{ id: 'mock-vid', name: '模拟视频', counts: [1], resolutions: ['720p'], real: false }],
      }));

      const pid = store.create('TikTok 测试视频');
      const taskId = store.enqueue(pid, 'analysis', 'main', {
        requestKey: 'analysis-test-' + pid.slice(0, 12),
        analysisModel: 'gemini-4-neon',
      });
      const row = store.sql.prepare('SELECT input FROM tasks WHERE id=?').get(taskId) as any;
      const input = JSON.parse(row.input);
      expect(input.mode).toBe('website-text');
      expect(input.modelId).toBe('gemini-4-neon');
      expect(input.real).toBe(true);

      const pid2 = store.create('无效模型测试');
      expect(() =>
        store.enqueue(pid2, 'analysis', 'main', {
          requestKey: 'analysis-bad-' + pid2.slice(0, 12),
          analysisModel: 'non-existent-model',
        }),
      ).toThrow(/不可用/);
    } finally {
      store.sql.close();
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('merges LLM script rewrite while strictly preserving shot timestamps, IDs, and character bindings', () => {
    const basePlan = {
      title: '原片标题',
      duration: 15,
      hook: '旧钩子',
      continuity: '旧连续性',
      characters: [{ id: 'role_1', kind: 'person', name: '林夏', appearance: '黑长直、风衣' }],
      shots: [
        {
          id: '01', start: 0, end: 5, title: '旧开场', characters: ['role_1'],
          scene: '雨夜街口', action: '旧动作', speaker: '旁白', audio: '雨声',
          camera: 'push_in', framePrompt: '旧首帧', videoPrompt: '旧视频', caption: '旧台词',
        },
        {
          id: '02', start: 5, end: 15, title: '旧收尾', characters: ['role_1'],
          scene: '室内', action: '旧动作2', speaker: '林夏', audio: '钢琴',
          camera: 'pull_out', framePrompt: '旧首帧2', videoPrompt: '旧视频2', caption: '旧台词2',
        },
      ],
    };

    const prompt = buildScriptRewritePrompt(basePlan, '科技感智能手表新品发布');
    expect(prompt).toContain('科技感智能手表新品发布');
    expect(prompt).toContain('共 2 镜');

    const rewritten = mergeRewrittenPlan(
      basePlan,
      {
        title: '腕上未来 · 智能手表发布',
        hook: '暗光中抬腕亮屏，蓝色光环瞬间点亮画面',
        continuity: '冷色调极简科技棚拍，金属拉丝与冷蓝光贯穿全片',
        shots: [
          {
            id: '01',
            title: '抬腕亮屏特写',
            scene: '暗调科技棚 · 聚光灯',
            action: '林夏抬起手腕，表盘蓝光亮起并映照面部轮廓',
            speaker: '旁白',
            audio: '低频电子脉冲音效',
            camera: 'push_in',
            framePrompt: '微距特写，林夏抬腕展示金属智能手表，冷蓝屏幕微光',
            videoPrompt: '镜头缓缓推近表盘，界面数据流动态点亮',
            caption: '下一代健康监测，从这一秒开始',
          },
          {
            id: '02',
            title: '全景品牌定格',
            scene: '极简落地窗展厅 · 晨光',
            action: '林夏从容迈步向前，抬手查看运动心率卡片',
            speaker: '林夏',
            audio: '轻快未来感合成器配乐',
            camera: 'pull_out',
            framePrompt: '中景，林夏站在落地窗前抬手看表，干净通透自然光',
            videoPrompt: '镜头平稳拉远，人物自然行走，晨光掠过金属表圈',
            caption: '轻装上阵，掌控每一刻状态',
          },
        ],
      },
      '科技感智能手表新品发布',
    );

    expect(rewritten.title).toBe('腕上未来 · 智能手表发布');
    expect(rewritten.duration).toBe(15);
    expect(rewritten.shots.map((s: any) => [s.id, s.start, s.end])).toEqual([
      ['01', 0, 5],
      ['02', 5, 15],
    ]);
    expect(rewritten.shots[0].caption).toBe('下一代健康监测，从这一秒开始');
    expect(rewritten.shots[1].characters).toEqual(['role_1']);
  });

  it('supports structured product selling points, storyline brief, character rebuild, and originalPlan snapshot', () => {
    const basePlan = {
      title: '原片：番茄妈妈逆袭',
      duration: 10,
      hook: '原片钩子',
      continuity: '原片画风',
      characters: [{ id: 'corn', kind: 'person', name: '玉米爸爸', appearance: '肌肉玉米人' }],
      shots: [
        {
          id: '01', start: 0, end: 5, title: '旧开场', characters: ['corn'],
          scene: '厨房', action: '炸薯条', speaker: '旁白', audio: '油锅声',
          camera: 'push_in', framePrompt: '旧首帧', videoPrompt: '旧视频', caption: '',
        },
        {
          id: '02', start: 5, end: 10, title: '旧结尾', characters: ['corn'],
          scene: '客厅', action: '相拥', speaker: '旁白', audio: '钢琴',
          camera: 'pull_out', framePrompt: '旧首帧2', videoPrompt: '旧视频2', caption: '',
        },
      ],
    };

    const brief = {
      productName: 'Monbrizz 五宝茶',
      sellingPoints: '0糖0脂、真材实料、熬夜回血、独立三角茶包',
      storyline: '加班疲惫痛点开场 → 泡一包五宝茶瞬间焕活 → 同事追问种草下单',
      audienceTone: '职场打工人、轻喜剧反差',
      language: '中文',
      rebuildCharacters: true,
    };

    const prompt = buildScriptRewritePrompt(basePlan, brief);
    expect(prompt).toContain('Monbrizz 五宝茶');
    expect(prompt).toContain('0糖0脂');
    expect(prompt).toContain('加班疲惫痛点开场');
    expect(prompt).toContain('同步重构全新的 characters');

    const rewritten = mergeRewrittenPlan(
      basePlan,
      {
        title: '熬夜打工人回血秘籍 · 五宝茶',
        hook: '深夜工位黑眼圈特写，一杯热茶蒸汽升腾',
        continuity: '暖光都市写实质感',
        characters: [
          { id: 'worker_1', kind: 'person', name: '熬夜小陈', appearance: '28岁职场男性，略带黑眼圈，穿米灰色卫衣，桌前堆满文件' },
          { id: 'tea_prod', kind: 'product', name: 'Monbrizz 五宝茶', appearance: '墨绿色国风礼盒包装，内含透明独立三角茶包，冲泡后呈琥珀色茶汤' },
        ],
        shots: [
          {
            id: '01',
            characters: ['worker_1', 'tea_prod'],
            title: '深夜痛点与冲泡特写',
            shotSize: '中近景',
            angle: '平拍',
            lighting: '桌面暖台灯侧光',
            emotion: '疲惫转惊喜',
            transition: '硬切',
            scene: '深夜办公室工位',
            action: '小陈揉着太阳穴撕开三角茶包放入玻璃杯，倒入热水茶汤瞬间舒展。',
            speaker: '旁白',
            audio: '键盘敲击声转热水冲泡滋润声',
            camera: 'push_in',
            framePrompt: '写实中近景，熬夜小陈手持Monbrizz五宝茶包准备冲泡，桌面暖光柔和。',
            videoPrompt: '镜头缓缓推近玻璃杯，热水注入琥珀色茶汤翻涌升腾热气，小陈闻香展露舒展笑容。',
            caption: '天天熬夜垮成这样？试下这杯0糖0脂五宝茶！',
          },
          {
            id: '02',
            characters: ['worker_1', 'tea_prod'],
            title: '元气焕新与产品定格',
            shotSize: '近景',
            angle: '微仰拍',
            lighting: '清晨通透日光',
            emotion: '精神饱满自信',
            transition: '淡出',
            scene: '明亮办公区',
            action: '次日清晨小陈精神饱满举杯微笑，前景清晰展示墨绿色五宝茶礼盒。',
            speaker: '熬夜小陈',
            audio: '轻快节拍背景音',
            camera: 'pull_out',
            framePrompt: '清晨明亮办公区，小陈元气微笑举杯，前景五宝茶礼盒细节清晰。',
            videoPrompt: '镜头平稳拉远，阳光掠过茶杯与礼盒包装，小陈自然点头推荐。',
            caption: '真材实料独立茶包，打工人闭眼冲！',
          },
        ],
      },
      brief,
    );

    expect(rewritten.characters.map((c: any) => c.id)).toEqual(['worker_1', 'tea_prod']);
    expect(rewritten.characters[1].kind).toBe('product');
    expect(rewritten.shots[0].characters).toEqual(['worker_1', 'tea_prod']);
    expect(rewritten.shots[0].shotSize).toBe('中近景');
    expect(rewritten.originalPlan.title).toBe('原片：番茄妈妈逆袭');
    expect(rewritten.originalPlan.characters[0].id).toBe('corn');
  });
});
