import { fitReferenceBlob, fitReferenceDataUrl, referenceImageOptions } from '../../utils/imageNormalization';
import { referenceImageBudget } from '../../utils/referenceImageBudget';
import { getAuthSession, isCurrentAuthSession } from '../../api/authSession';

/** Public covers from legacy Skill and community handoffs are ordinary URLs. */
export async function loadHandoffImage(url: string, model: string) {
  const session = getAuthSession();
  const response = await fetch(url);
  if (!response.ok) throw new Error(`参考图片读取失败（HTTP ${response.status}）`);
  const blob = await response.blob();
  if (!isCurrentAuthSession(session)) throw new Error('登录状态已改变，请重新选择图片');
  return fitReferenceBlob(blob, model);
}

// Recheck at submission: the user may have switched models, restored an older
// draft, or added inline video/audio after choosing photos. Leave saved sources
// untouched so that undo and subsequent edits retain their original quality.
export async function prepareVideoImages(
  model: string, images: string[], first?: string | null, last?: string | null, other: string[] = [],
) {
  const slots = [...images, first || '', last || ''];
  const count = slots.filter(src => src.startsWith('data:image/')).length;
  if (!count) return { images, first, last };
  const bytes = referenceImageBudget(count, other.reduce((sum, src) => sum + src.length, 0));
  const prepared: string[] = [];
  for (const src of slots) {
    prepared.push(src.startsWith('data:image/') ? await fitReferenceDataUrl(src, model, bytes) : src);
  }
  return {
    images: prepared.slice(0, images.length),
    first: prepared[images.length],
    last: prepared[images.length + 1],
  };
}

// Small inline references need no asynchronous import. This also avoids
// disabling the composer for a turn on every ordinary submission.
export function imageImportPlan(images: string[], model: string) {
  const { maxOutputBytes } = referenceImageOptions(model, referenceImageBudget(images.length));
  const needsImport = (src: string) => /^(?:https?:\/\/[^/]+)?\/(?:api\/)?(?:uploads|media)\//i.test(src)
    || (src.startsWith('data:image/') && src.length - src.indexOf(',') - 1 > Math.floor(maxOutputBytes / 3) * 4);
  return { maxOutputBytes, needsImport };
}
