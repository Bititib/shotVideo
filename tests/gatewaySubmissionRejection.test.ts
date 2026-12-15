import { describe, expect, it } from 'vitest';
import '../server/services/channelService.js';
import {
  explicitVideoCreateError,
  isGatewayModelUnavailableRejection,
  videoErrorTaskId,
} from '../server/services/videoSubmissionErrors.js';
import { submissionFailure } from '../server/services/specificationAdapters.js';

describe('gateway hidden-model and missing-ID submission classification', () => {
  it.each(['openai', 'siyuetian', 'newtoken', 'mjnewapi', 'julun', 'snumom', 'longxia', 'miaowu', 'sudashui', 'megaby', 'pidoi', 'mingfei'])(
    '%s handles a structured 400 model_not_found on the shared video gateway only without an accepted task', type => {
      const error = { code: 'model_not_found', message: '模型不存在或未启用，请检查 model 是否为后台模型编码或接入模型名' };
      const classify = (extra: object) => submissionFailure(400, JSON.stringify({ error, ...extra }), { type }, true);
      expect(classify({})).toMatchObject({ confirmedFailure: true, uncertain: false, retrySafe: false });
      expect(classify({ task_id: 'already-accepted' })).toMatchObject({ confirmedFailure: false, uncertain: true });
    });
  it.each(['openai', 'siyuetian', 'newtoken', 'mjnewapi', 'julun', 'longxia', 'miaowu', 'megaby', 'snumom'] as const)(
    '%s classifies 503 hidden-model / no-available-channel routing errors as explicit rejection instead of pending review',
    (type) => {
      const hiddenBody = JSON.stringify({
        error: {
          type: 'new_api_error',
          message: 'No available channel for model seedance-2.5 under group default (request id: req_999)',
        },
      });
      expect(isGatewayModelUnavailableRejection(503, hiddenBody, { type })).toBe(true);
      const err = submissionFailure(503, hiddenBody, { type }, true);
      expect(err).toMatchObject({ uncertain: false, confirmedFailure: true, retrySafe: false, upstreamStatus: 503 });

      // Genuine 503 gateway outage without routing rejection remains uncertain (pending review)
      const outage = submissionFailure(503, JSON.stringify({ error: { message: 'upstream gateway temporarily overloaded' } }), { type }, true);
      expect(outage).toMatchObject({ uncertain: true, confirmedFailure: false, upstreamStatus: 503 });

      // Pure error envelope with trace `id` (not task_id) must not turn rejection into pending review
      const traceIdErr = submissionFailure(
        400,
        JSON.stringify({ id: 'trace_abc', error: { code: 'model_not_found', message: 'The model seedance-2.5 does not exist' } }),
        { type },
        true,
      );
      expect(traceIdErr).toMatchObject({ uncertain: false, confirmedFailure: true, upstreamStatus: 400 });
    },
  );

  it('does not apply gateway hidden-model 503 rejection rules to private-protocol channels', () => {
    const hiddenBody = JSON.stringify({
      error: { type: 'new_api_error', message: 'No available channel for model demo under group default' },
    });
    for (const type of ['haya', 'zongheng', 'zongheng-v6k', 'hmstudio', 'huss', 'mj', 'funai']) {
      expect(isGatewayModelUnavailableRejection(503, hiddenBody, { type })).toBe(false);
    }
    expect(isGatewayModelUnavailableRejection(503, hiddenBody, { type: 'openai', baseUrl: 'https://www.huss.top' })).toBe(false);
  });

  it('treats HTTP 200 business error envelopes without a task ID as explicit errors while keeping bare missing-ID responses uncertain', () => {
    expect(explicitVideoCreateError({ success: false, message: '模型已下架' })).toBe(true);
    expect(explicitVideoCreateError({ error_message: '渠道不可用', message: 'OK' })).toBe(true);
    expect(explicitVideoCreateError({ code: 404, message: 'model not found' })).toBe(true);
    // Pure error envelope with trace id is not treated as an accepted task receipt
    expect(videoErrorTaskId({ id: 'req_trace_1', error: { message: 'model not found' } })).toBe('');
    // Accepted status or explicit task_id must never be classified as explicit creation error
    expect(explicitVideoCreateError({ id: 'task_1', status: 'queued' })).toBe(false);
    expect(explicitVideoCreateError({ status: 'queued' })).toBe(false);
    expect(explicitVideoCreateError({ task_id: 'task_1', error: { message: 'partial warning' } })).toBe(false);
  });
});
