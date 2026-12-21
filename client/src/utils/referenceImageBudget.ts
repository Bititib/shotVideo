/**
 * The website's JSON parser accepts 150 MiB. Reserve 10 MiB for prompts,
 * JSON and metadata, then account for the actual inline video/audio strings.
 * A data URL needs a short header plus four characters per three bytes.
 * Callers still apply the selected model's smaller per-image limit.
 */
export function referenceImageBudget(imageCount: number, otherChars = 0): number {
  const available = 140 * 1024 * 1024 - otherChars;
  const bytes = Math.floor((available / Math.max(1, imageCount) - 64) / 4) * 3;
  if (bytes < 1 && imageCount > 0) {
    throw new Error('参考视频和音频占用过多空间，无法加入图片，请减少素材或分批提交。');
  }
  return Math.max(0, bytes);
}
