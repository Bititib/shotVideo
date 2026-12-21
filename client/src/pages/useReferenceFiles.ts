import { useEffect, useRef } from 'react';
import { getAuthSession, isCurrentAuthSession } from '../api/authSession';
import { normalizeImageFile, referenceImageOptions, REFERENCE_IMAGE_MAX_BYTES, type NormalizedImage } from '../utils/imageNormalization';

/** Keep one selection in order, without queueing any more files after failure,
 * unmount or a change of account. Publish only the complete set. */
export function useReferenceFiles() {
  const revision = useRef(0);
  useEffect(() => () => { revision.current++; }, []);
  return async function readSelection<T>(
    files: File[], model: string, take: (image: NormalizedImage, file: File) => T, maxBytes?: number,
  ): Promise<T[]> {
    const oversized = files.find(file => file.size > REFERENCE_IMAGE_MAX_BYTES);
    if (oversized) throw new Error(`参考图「${oversized.name}」超过 500 MB 上限`);
    const id = revision.current;
    const session = getAuthSession();
    const options = referenceImageOptions(model, maxBytes);
    const results: T[] = [];
    for (const file of files) {
      const image = await normalizeImageFile(file, options);
      if (revision.current !== id || !isCurrentAuthSession(session)) throw new Error('页面或登录状态已改变，请重新选择图片');
      results.push(take(image, file));
    }
    return results;
  };
}
