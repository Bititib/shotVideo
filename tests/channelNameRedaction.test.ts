import { describe, expect, it } from 'vitest';
import { publicGenerationReason } from '../shared/generationErrorPrivacy.js';
import { generationProblemSummary, publicGenerationError } from '../shared/generationMessages.js';

describe('generation error channel-name redaction', () => {
  const cases: [string, string][] = [
    ['[上游诊断 银河 提交] HTTP 402 银河账户积分不足', '银河'],
    ['[上游诊断 Pokoo 提交视频任务] HTTP 402 Pokoo 余额不足', 'Pokoo'],
    ['[上游诊断 MaxForAI 生成图片] HTTP 403 迈柯斯余额不足', 'MaxForAI'],
    ['[上游诊断 MaxForAI 生成图片] HTTP 403 迈柯斯余额不足', '迈柯斯'],
    ['[上游诊断 Xdeal 提交任务] HTTP 422 Xdeal 豆包模型参数无效', 'Xdeal'],
    ['[通联 提交] HTTP 400 code=BAD；原因：通联参数错误', '通联'],
    ['Image2Pro 图片不接受视频音频或独立首尾帧', 'Image2Pro'],
    ['晚风 API 暂不支持该比例', '晚风'],
  ];

  it.each(cases)('redacts channel name "%s" -> hides "%s"', (raw, forbidden) => {
    const reason = publicGenerationReason(raw);
    const pub = publicGenerationError(raw);
    const summary = generationProblemSummary(raw);
    for (const out of [reason, pub, summary]) {
      expect(out.toLowerCase()).not.toContain(forbidden.toLowerCase());
      expect(out).not.toContain('[上游诊断');
      expect(out).not.toContain('[通联');
    }
  });
});
