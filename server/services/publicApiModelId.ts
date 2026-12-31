import { publicApiModelId as defaultId } from '../../shared/publicApiModelId.js';
import { isZhiyingVideoModel, ZHIYING_CHANNEL_TYPE } from '../../shared/zhiyingVideo.js';
import { ZHIYING_PUBLIC_NAME } from '../../shared/zhiyingModelConfiguration.js';
import { sqlite } from '../db/index.js';

type Identity = { provider?: string; displayName?: string | null };

/** Keep the original routing and pricing keys. Only Zhiying's public Lx- name is editable. */
export function publicApiModelId(modelId: string, known?: Identity): string {
  if (!isZhiyingVideoModel(modelId) && !modelId.startsWith('Lx-')) return defaultId(modelId);
  const model = known?.displayName !== undefined && known.provider !== undefined ? known
    : sqlite.prepare('SELECT provider, display_name AS displayName FROM models WHERE model_id=?').get(modelId) as Identity | undefined;
  return model?.provider === ZHIYING_CHANNEL_TYPE && model.displayName && ZHIYING_PUBLIC_NAME.test(model.displayName)
    ? model.displayName : defaultId(modelId);
}
