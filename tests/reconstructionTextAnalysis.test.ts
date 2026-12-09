import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildReconstructionAnalysisPrompt,
  extractJsonObjectFromText,
  normalizeAnalysisPlan,
} from '../server/services/reconstructionTextAnalysisService.js';
// @ts-ignore
import { createStore } from '../server/reconstruction-demo/store.mjs';

describe('reconstructionTextAnalysisService', () => {
  it('extracts JSON from markdown fences or prose-wrapped LLM output', () => {
    expect(extractJsonObjectFromText('```json\n{"title":"玉米人科普"}\n```')).toEqual({ title: '玉米人科普' });
    expect(extractJsonObjectFromText('好的，以下是拆解结果：\n{"title":"玉米人科普","shots":[]}\n希望对你有帮助')).toEqual({
      title: '玉米人科普',
      shots: [],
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
    expect(prompt).toContain('0s、30s、60s');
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
});
