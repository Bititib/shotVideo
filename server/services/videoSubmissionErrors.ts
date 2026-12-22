const ACCEPTED_VIDEO_STATES = new Set([
  'queued', 'pending', 'processing', 'in_progress', 'running', 'completed', 'succeeded', 'success', 'done',
]);

const GATEWAY_CHANNEL_TYPES = new Set([
  'openai', 'siyuetian', 'newtoken', 'mjnewapi', 'julun', 'snumom', 'longxia', 'miaowu', 'sudashui', 'megaby', 'pidoi', 'mingfei',
]);

const NON_GATEWAY_HOSTS = new Set([
  'hayaai.fun', 'www.v6k.top', 'v6k.top', 'huss.top', 'www.huss.top', 'ztyunjuan.com', 'kmai.us.ci',
]);

const REQUEST_NOT_SENT_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ERR_INVALID_URL',
  'UND_ERR_CONNECT_TIMEOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EADDRNOTAVAIL',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_SSL_WRONG_VERSION_NUMBER',
]);

/** These connection/TLS handshake failures prove that the paid HTTP request was not delivered. */
export function videoRequestNotSent(error: any): boolean {
  const code = String(error?.cause?.code || error?.code || '').trim();
  return REQUEST_NOT_SENT_CODES.has(code);
}

/** Trace/request IDs in error envelopes are not generation task receipts. */
export function videoErrorTaskId(payload: any, headers?: Pick<Headers, 'get'>): string {
  const topState = String(payload?.status ?? payload?.state ?? payload?.task_status ?? payload?.data?.status ?? '').toLowerCase();
  const isPureErrorEnvelope = Boolean(payload?.error) && !ACCEPTED_VIDEO_STATES.has(topState);
  const idKeys = isPureErrorEnvelope
    ? ['task_id', 'taskId', 'videoId', 'upstreamTaskId']
    : ['task_id', 'taskId', 'videoId', 'upstreamTaskId', 'id'];
  const scopes = [payload, Array.isArray(payload?.data) ? payload.data[0] : payload?.data, payload?.task, payload?.result, payload?.output, payload?.response?.data];
  for (const scope of scopes) {
    if (!scope || typeof scope !== 'object') continue;
    for (const key of idKeys) {
      if (['string', 'number'].includes(typeof scope[key]) && String(scope[key]).trim()) return String(scope[key]);
    }
  }
  return headers?.get('x-task-id') || headers?.get('task-id') || headers?.get('location') || '';
}

export function explicitVideoCreateError(payload: any, headers?: Pick<Headers, 'get'>): boolean {
  if (!payload || typeof payload !== 'object' || videoErrorTaskId(payload, headers)) return false;
  const topState = String(payload.status ?? payload.state ?? payload.task_status ?? payload.data?.status ?? '').toLowerCase();
  if (ACCEPTED_VIDEO_STATES.has(topState)) return false;
  if (typeof payload.error === 'string' && Boolean(payload.error.trim())) return true;
  if (Boolean(payload.error && typeof payload.error.message === 'string' && payload.error.message.trim())) return true;
  if (payload.success === false) return true;
  if (typeof payload.error_message === 'string' && Boolean(payload.error_message.trim())) return true;
  if (payload.error_code !== undefined && ![0, '0', ''].includes(payload.error_code)) return true;
  if (payload.code !== undefined && ![0, 200, '0', '200', 'success', 'SUCCESS', 'ok', 'OK'].includes(payload.code)
    && (typeof payload.message === 'string' && Boolean(payload.message.trim()) || typeof payload.msg === 'string' && Boolean(payload.msg.trim()))) {
    return true;
  }
  return false;
}

/**
 * Explicit pre-dispatch hidden-model / no-available-channel rejection returned by OpenAI / NewAPI / OneAPI gateways.
 * Scoped strictly to gateway channel types; never applied to private protocols (HUSS, Haya, Zongheng, HM Studio, MJ, etc.).
 */
export function isGatewayModelUnavailableRejection(
  status: number,
  textOrPayload: unknown,
  channel?: { type?: string | null; baseUrl?: string | null },
  headers?: Pick<Headers, 'get'>,
): boolean {
  if (![200, 400, 403, 404, 500, 503].includes(status)) return false;
  const channelType = String(channel?.type || '').trim().toLowerCase();
  if (!GATEWAY_CHANNEL_TYPES.has(channelType)) return false;
  if (channel?.baseUrl) {
    try {
      if (NON_GATEWAY_HOSTS.has(new URL(channel.baseUrl).hostname.toLowerCase())) return false;
    } catch {}
  }

  let body: any = textOrPayload;
  if (typeof textOrPayload === 'string') {
    try { body = JSON.parse(textOrPayload); } catch { return false; }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  if (videoErrorTaskId(body, headers)) return false;

  const state = String(body.status ?? body.state ?? body.task_status ?? body.data?.status ?? '').toLowerCase();
  if (ACCEPTED_VIDEO_STATES.has(state)) return false;

  const code = String(body.error?.code ?? body.error_code ?? '').trim().toLowerCase();
  if (['model_not_found', 'channel_not_found', 'no_available_channel', 'model_disabled', 'model_not_available'].includes(code)) {
    return true;
  }

  const message = typeof body.error === 'string'
    ? body.error.trim()
    : typeof body.error?.message === 'string'
      ? body.error.message.trim()
      : typeof body.error_message === 'string'
        ? body.error_message.trim()
        : '';
  if (!message) return false;

  return /^No available channel for model \S+(?: under group \S+)?(?: \(distributor\))?(?: \(request id: [\w-]+\))?\s*$/i.test(message)
    || /^(?:The )?model [`'"]?\S+[`'"]? (?:does not exist|is not available|has been disabled|not found)/i.test(message)
    || /^(?:当前)?(?:模型|渠道)\s*\S{0,80}\s*(?:不存在|未开放|已下架|已禁用|不可用|无可用渠道)/.test(message);
}
