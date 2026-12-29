import fs from 'node:fs';
import path from 'node:path';

// Resolve exactly the image recorded when this video was queued. A retry must
// never choose a different file, shot, or project based on current UI state.
export function videoFrameFile(store, task, input) {
  const source = input.frameSource ?? 'generated';
  const directory = path.join(store.root, task.project);
  if (source === 'original') {
    if (!task.slot || /[\\/\0]/.test(task.slot)) throw store.error('无效的原片镜号', 422);
    const file = path.join(directory, 'original-' + task.slot + '.png');
    if (!fs.statSync(path.join(directory, 'source.mp4'), { throwIfNoEntry: false })?.isFile() ||
        !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      throw store.error('该镜头没有可用的原片首帧，请选择已确认的首帧或资产图');
    }
    return file;
  }
  if (!['asset', 'generated'].includes(source)) throw store.error('无效的视频起始画面来源', 422);
  const kind = source === 'asset' ? 'role' : 'frame';
  const slot = source === 'asset' ? input.assetId : input.frameShotId || task.slot;
  const version = store.sql.prepare("SELECT id FROM tasks WHERE id=? AND project=? AND kind=? AND slot=? AND status='completed' AND confirmed=1")
    .get(input.firstFrameTask, task.project, kind, slot);
  const file = version && path.join(directory, version.id + '.png');
  if (!file || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw store.error(source === 'asset' ? '找不到已确认的资产图，请检查资产制作' : '找不到已确认的分镜首帧，请检查首帧版本');
  }
  return file;
}
