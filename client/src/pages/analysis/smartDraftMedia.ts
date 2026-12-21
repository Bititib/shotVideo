import type { SmartAsset } from '../../utils/smartReferences';
import { generatedImageReference } from '../../api/imageGen';
import { getHayaVideoSpec } from '../../../../shared/hayaVideo';
import { isLongxiaModel } from '../../../../shared/longxiaVideo';
import type { DraftMedia } from './generationDraftReferences';

export function draftAssets(media: DraftMedia): SmartAsset[] {
  return (['image', 'video', 'audio'] as const).flatMap(kind =>
    media[kind].map((item, index) => ({
      id: kind + '-' + index, kind, title: item.title || '', src: item.src || item.value,
    })));
}

// Resolve in parallel, but retain the selection order even when a later
// download finishes first. mergeDraftMedia assigns indices after resolution.
export function resolveDraftReferences(additions: SmartAsset[], selectedModel: string) {
  return Promise.all(additions.map(async asset => {
    // Private audio/video IDs are resolved and ownership-checked by privateReferences.
    const value = asset.kind === 'image' ? await generatedImageReference(asset.src, selectedModel) : asset.src;
    if (asset.kind === 'image' && !value.startsWith('data:image/')) throw new Error('参考图无效，请更换图片');
    const mb = asset.kind === 'video' && !getHayaVideoSpec(selectedModel) ? 100
      : asset.kind === 'audio' && isLongxiaModel(selectedModel) ? 15 : 20;
    if (value.startsWith('data:')) {
      if (!value.startsWith('data:' + asset.kind + '/')) throw new Error(`素材「${asset.title}」格式不符`);
      if (value.length - value.indexOf(',') - 1 > Math.ceil(mb * 1024 * 1024 / 3) * 4)
        throw new Error(`素材「${asset.title}」超过单个文件 ${mb} MB 的上限`);
      if (asset.kind === 'audio' && isLongxiaModel(selectedModel) && !/^data:audio\/(mpeg|mp3);/i.test(value))
        throw new Error('当前模型的参考音频仅支持 MP3');
      if (asset.kind === 'audio' && selectedModel === 'wan3.0th' && !/^data:audio\/(x-)?wav;/i.test(value))
        throw new Error('当前模型的参考音频仅支持 WAV');
    }
    return value;
  }));
}
