import { upstreamDiagnostic } from './upstreamDiagnostic.js';
import { classifyArunosChatError } from './arunosAdapter.js';

// Only for synchronous chat/completions and Gemini generateContent. A missing
// result or a gateway error alone says nothing about upstream acceptance.
export async function textSubmissionError(response: Response, protocol: 'Gemini' | 'OpenAI-compatible' | 'Arunos', key: string) {
  const body = await response.text().catch(() => '');
  if (protocol === 'Arunos') {
    const classified = classifyArunosChatError(response.status, body, response.headers, key);
    return Object.assign(new Error(classified.diagnostic), {
      httpStatus: response.status,
      confirmedRejection: classified.rejected,
      taskStatus: classified.rejected ? 'failed' : 'needs_review',
    });
  }
  let data: any;
  try { data = JSON.parse(body); } catch {}
  const noReceipt = !data?.id && !data?.task_id && !data?.taskId && !data?.data?.id && !data?.data?.task_id
    && !data?.data?.taskId && !data?.usage && !data?.usageMetadata && !data?.choices && !data?.candidates;
  const confirmedRejection = noReceipt && (protocol === 'Gemini'
    ? [400,401,403,413,429].includes(response.status) && Boolean(data?.error?.message)
    : [400,401,403,413,422,429].includes(response.status) && Boolean(data?.error?.message || data?.error?.code));
  const message = upstreamDiagnostic(protocol, '文本提交', body, key, response.status, response.headers.get('x-request-id') || undefined);
  return Object.assign(new Error(message), {
    httpStatus: response.status, confirmedRejection, taskStatus: confirmedRejection ? 'failed' : 'needs_review',
  });
}
