import type { VideoModel } from '../api/video';
import { allowsDuration } from '../../../shared/modelRouting';
import { bounds, uid, type CanvasDocument, type CanvasNode, type GenerationDraft } from './model';
import { nextNode } from './studioLayout';
import { VIDEO_EDIT_MODEL } from './videoInputs';
import type { CapturedFrame, FramePosition } from './videoFrameCapture';

export type FrameAction = FramePosition | 'continue';

export function supportsContinuation(model: VideoModel) {
  if (!model.available || model.id === VIDEO_EDIT_MODEL) return false;
  const limits = model.routingLimits;
  return limits
    ? limits.firstFrame && (limits.minImages ?? 0) <= 1 && limits.maxImages >= 1 && (limits.maxReferences ?? 1) >= 1
    : /^(veo|wan3\.0)/i.test(model.id);
}

function nextShot(doc: CanvasDocument, source: CanvasNode, image: CanvasNode, models: VideoModel[]): GenerationDraft {
  const previous = doc.drafts?.[source.id];
  const candidates = models.filter(supportsContinuation);
  const model = candidates.find(m => m.id === source.model) ?? candidates.find(m => m.id === previous?.model) ?? candidates[0];
  const limits = model?.routingLimits;
  const ratios = limits?.ratios?.length ? limits.ratios : ['16:9', '9:16', '1:1', '4:3', '3:4'];
  const preferredRatio = source.ratio || previous?.ratio || image.ratio;
  const aspect = (ratio: string) => {
    const [w, h] = ratio.split(':').map(Number);
    return w / h;
  };
  const distance = (ratio: string) => Math.abs(Math.log(aspect(ratio) / aspect(image.ratio!)));
  const ratio = preferredRatio && ratios.includes(preferredRatio) ? preferredRatio
    : ratios.reduce((best, r) => distance(r) < distance(best) ? r : best);
  const resolutions = limits?.resolutions?.length ? limits.resolutions : Object.keys(model?.rates ?? {});
  const requested = source.settings?.resolution || previous?.resolution || '720p';
  const resolution = !resolutions.length || resolutions.includes(requested) ? requested : resolutions[0];
  const options = [source.settings?.seconds, previous?.seconds, limits?.defaultSeconds, ...(model?.allowedSeconds ?? []),
    5, 10, 15, limits?.duration?.min, ...(limits?.duration?.values ?? [])];
  const seconds = options.find(s => s && s > 0 && (!model?.maxSeconds || s <= model.maxSeconds)
    && (!model?.allowedSeconds?.length || model.allowedSeconds.includes(s))
    && (!limits?.duration || allowsDuration(limits.duration, s))) ?? 5;
  return { kind: 'video', videoMode: 'frames', prompt: '', model: model?.id ?? '', ratio, resolution, seconds,
    firstFrameId: image.id, lastFrameId: '', referenceBindings: { 图片1: image.id } };
}

// Move the new pair as one block, keeping its connection clear. Search along
// the other axis so repeated captures stay beside the same source video.
function place(nodes: CanvasNode[], additions: CanvasNode[], vertical: boolean) {
  const box = bounds(additions);
  const axis = vertical ? 'x' : 'y';
  const cross = vertical ? 'y' : 'x';
  const size = vertical ? 'width' : 'height';
  const span = vertical ? 'height' : 'width';
  const gap = 84;
  const occupied = nodes.filter(n => n[cross] < box[cross] + box[span] + gap && n[cross] + n[span] + gap > box[cross])
    .sort((a, b) => a[axis] - b[axis]);
  let position = box[axis];
  for (const n of occupied) {
    if (position + box[size] + gap <= n[axis]) break;
    position = Math.max(position, n[axis] + n[size] + gap);
  }
  for (const node of additions) node[axis] += position - box[axis];
}

function frameTitle(nodes: CanvasNode[], source: CanvasNode, suffix: string) {
  const base = (source.title.trim() || '视频').slice(0, 90) + ' · ' + suffix;
  const titles = new Set(nodes.map(n => n.title));
  let title = base;
  for (let i = 2; titles.has(title); i++) title = base + ' (' + i + ')';
  return title;
}

export function createFrameNodes(doc: CanvasDocument, source: CanvasNode, action: FrameAction, frame: CapturedFrame,
  vertical: boolean, models: VideoModel[]): { next: CanvasDocument; image: CanvasNode; target?: CanvasNode } {
  const extend = action === 'continue';
  if (doc.nodes.length + (extend ? 2 : 1) > 1000 || (extend && (doc.edges.length >= 5000 || Object.keys(doc.drafts ?? {}).length >= 1001)))
    throw new Error('画布容量不足，请清理节点或连线后再截帧。');
  if (!frame.src || !Number.isFinite(frame.time) || frame.time < 0 ||
      ![frame.width, frame.height].every(n => Number.isSafeInteger(n) && n > 0))
    throw new Error('无法读取有效的视频帧。');
  const suffix = action === 'current' ? '当前帧 ' + frame.time.toFixed(2) + 's' : action === 'first' ? '首帧' : '尾帧';
  let w = frame.width, h = frame.height;
  while (h) [w, h] = [h, w % h];
  const image = { ...nextNode(source, 'image', vertical), src: frame.src, generator: false,
    ratio: frame.width / w + ':' + frame.height / w, title: frameTitle(doc.nodes, source, suffix) };
  if (!extend) {
    place(doc.nodes, [image], vertical);
    return { next: { ...doc, nodes: [...doc.nodes, image] }, image };
  }
  const draft = nextShot(doc, source, image, models);
  const target = { ...nextNode(image, 'video', vertical), title: frameTitle(doc.nodes, source, '尾帧续拍'),
    generator: true, ratio: draft.ratio, model: draft.model, settings: { resolution: draft.resolution, seconds: draft.seconds } };
  place(doc.nodes, [image, target], vertical);
  const next = { ...doc, nodes: [...doc.nodes, image, target],
    edges: [...doc.edges, { id: uid(), from: image.id, to: target.id }],
    drafts: { ...doc.drafts, [target.id]: draft } };
  return { next, image, target };
}
