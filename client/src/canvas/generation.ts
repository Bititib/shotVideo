import { notifyUndo } from '../api/generationUndo';
import { generatedImageReference } from '../api/imageGen';
import { HUSS_MJ_MODEL, hussMjOptions, type HussMjOptions } from '../../../shared/hussMidjourney';
import { publicGenerationEvent, publicGenerationError } from '../../../shared/generationMessages';
import { uid, type CanvasNode, type CanvasVersion } from './model';
export type GenerationEvent = { type: string; undone?: boolean; position?: number; message?: string; contentId?: number; progress?: number; imageUrl?: string; imageUrls?: string[]; videoUrl?: string };
export function parseEvent(line: string): GenerationEvent | null {
  if (!line.startsWith('data:')) return null;
  try { const event = JSON.parse(line.slice(5).trim()); return typeof event.type === 'string' ? publicGenerationEvent(event) : null; } catch { return null; }
}
export async function streamGeneration(kind: 'image' | 'video', params: Record<string, unknown>, signal: AbortSignal, onEvent: (event: GenerationEvent) => void) {
  const response = await fetch(`/api/${kind === 'image' ? 'image-gen' : 'video'}/generate`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('token') || ''}` }, body: JSON.stringify(params), signal,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    const message = publicGenerationError(error.error || `请求失败 (${response.status})`);
    // Site authentication runs before the generation handler. Network failures
    // and ambiguous server responses still require request reconciliation.
    throw Object.assign(new Error(message), { beforeSubmission: response.status === 401 || response.status === 403 });
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('没有收到生成响应，请在生成记录中核实任务');
  const decoder = new TextDecoder(); let buffer = '';
  try {
    while (true) {
      const chunk = await reader.read(); buffer += decoder.decode(chunk.value, { stream: !chunk.done });
      const lines = buffer.split('\n'); buffer = lines.pop() || '';
      for (const line of lines) { const event = parseEvent(line); if (event) {notifyUndo(event);onEvent(event);} }
      if (chunk.done) { const event = parseEvent(buffer); if (event) {notifyUndo(event);onEvent(event);} break; }
    }
  } finally { reader.releaseLock(); }
}
/** Keep the prompt and its bindings as captured at submit time. The active
 * draft may have been edited while the job was running. */
export function canvasVersion(node: CanvasNode, src: string): CanvasVersion {
  return {
    id: uid(), src, createdAt: Date.now(), prompt: node.text, promptDraft: node.promptDraft,
    model: node.model, ratio: node.ratio, resolution: node.settings?.resolution, mjOptions: node.settings?.mjOptions,
  };
}

export function applyGenerationEvent(node: CanvasNode, event: GenerationEvent): CanvasNode {
  if (!node.job) return node;
  event = publicGenerationEvent(event);
  const job = { ...node.job, contentId: event.contentId ?? node.job.contentId };
  if(event.undone)return {...node,job:{...job,status:'error',message:'已撤销，预扣费用已全额退回'}};
  const urls = [...new Set([event.imageUrl, ...(event.imageUrls || []), event.videoUrl].filter(Boolean))] as string[];
  if (urls.length) {
    const versions = (node.versions || []).map(v => v.requestId === job.requestId && job.contentId ? { ...v, contentId: job.contentId } : v);
    for (const src of urls) if (!versions.some(v => v.src === src && v.requestId === job.requestId))
      versions.push({ ...canvasVersion(node, src), requestId: job.requestId, contentId: job.contentId });
    const received = versions.filter(v => v.requestId === job.requestId).length;
    const complete = event.type === 'complete' || node.model !== HUSS_MJ_MODEL && received >= (job.expectedCount || 1);
    return { ...node, src: node.src || urls[0], versions: versions.slice(-100), job: { ...job, status: complete ? 'done' : 'running', message: complete ? '已完成' : node.model === HUSS_MJ_MODEL ? `已保存 ${received} 张，等待整批完成` : `已生成 ${received} / ${job.expectedCount} 张`, progress: complete ? 100 : job.progress } };
  }
  if (node.job.status === 'done') return node;
  if (node.model !== HUSS_MJ_MODEL && node.src && (event.type === 'complete' || event.type === 'error')) return { ...node, job: { ...job, status: 'done', message: event.type === 'error' ? `部分结果已保留：${event.message || '生成中断'}` : '已完成', progress: 100 } };
  if (event.type === 'error' || event.type === 'image_error') return { ...node, job: { ...job,
    status: job.contentId || job.requestId ? 'running' : 'error',
    message: job.contentId || job.requestId ? '生成通道中断，正在核实后台结果，请勿重复提交。' : event.message || '生成失败，请检查参数后重试' } };
  if (event.type === 'complete') return { ...node, job: { ...job, status: job.contentId ? 'running' : 'interrupted', message: '正在核实生成结果，请勿重复提交' } };
  return { ...node, job: { ...job, message: event.type === 'queue' && event.position != null ? (event.position > 0 ? `排队中 · 前方 ${event.position} 个任务` : '任务已就绪，正在开始生成') : event.message || job.message, progress: event.progress ?? job.progress } };
}

/** Polling must refresh in-flight progress too, especially after the event stream disconnects. */
export function applyPendingGeneration(node: CanvasNode, data: { status?: string; metadata?: any }): CanvasNode {
  if (!node.job || node.job.status==='done') return node;
  let meta: any = {};
  try { meta = typeof data.metadata === 'string' ? JSON.parse(data.metadata) : data.metadata || {}; } catch {}
  const raw = meta.progress ?? (Array.isArray(meta.progresses) && meta.progresses.length ? Math.max(...meta.progresses) : undefined);
  const progress = typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : node.job.progress;
  const review = data.status==='review' || meta.requiresReview || meta.hayaNeedsReview;
  const mj=review && node.model===HUSS_MJ_MODEL;
  const syncing=meta.upstreamGenerated || meta.resultSaveError || meta.upstreamDeliveryPending ||
    meta.reviewKind==='query' || meta.upstreamQueryError;
  const status=review && (mj || !syncing || meta.reviewKind==='settlement' || meta.videoDeliveryUnavailable)
    ? 'interrupted' : 'running';
  const message = meta.videoDeliveryUnavailable ? '成品暂不可用，请在生成记录核实原任务'
    : meta.reviewKind==='settlement' ? '费用结算待核实，请勿重复提交'
    : mj && meta.upstreamGenerated ? '图片已生成，结果保存待核实，将继续查询原任务。'
    : meta.upstreamDeliveryPending ? '已生成，正在等待上游交付作品'
    : meta.resultSaveError || (meta.upstreamGenerated && (review || meta.upstreamQueryError)) ? '已生成，正在同步保存结果，请勿重复提交'
    : meta.reviewKind==='query' || meta.upstreamQueryError ? '正在同步原任务结果，请勿重复提交'
    : review && meta.reviewKind==='local' ? '本地处理待核实，请勿重复提交'
    : review ? publicGenerationError('提交结果待核实，请勿重复提交')
    : typeof meta.progressText === 'string' && meta.progressText ? meta.progressText
    : data.status === 'queued' ? '任务排队中，正在等待上游处理'
    : progress === 100 ? '上游已处理完成，正在等待结果保存'
    : progress != null ? `上游仍在处理 · ${Math.round(progress)}%，正在持续查询结果` : '正在查询上游生成结果';
  if (node.job.status === status && node.job.progress === progress && node.job.message === message) return node;
  return { ...node, job: { ...node.job, status, progress, message } };
}
export function referenceDataUrl(src: string, modelId?: string, maxBytes?: number): Promise<string> {
  return generatedImageReference(src, modelId, maxBytes);
}

export function canvasImageParameters(options: {model:string;count?:number;resolution:string;mjOptions?:HussMjOptions;routingLimits?:{qualities:string[]}}) {
  if (options.model === HUSS_MJ_MODEL) return {n:1,...hussMjOptions(options.mjOptions || {})};
  return {n:options.count || 1,...(options.routingLimits && !options.routingLimits.qualities.length ? {} : {quality:options.resolution === '4K' ? 'high' : options.resolution === '2K' ? 'medium' : 'low'})};
}
