import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readValidatedImage } from './wxHaidiYueImageService.js';
import { registerUpload } from './uploadAccess.js';
import { mirrorFileToR2InBackground } from './r2StorageService.js';
import { downloadPidoiContent, type PidoiResultAuth } from './pidoiImageResult.js';

/** CDN/signed links receive no credentials; only a validated provider content endpoint may use auth. */
export async function localizeRecoveredImages(sources: { url: string; channelId: number; channelApiKeyId: number | null; auth?: PidoiResultAuth }[], contentId: number, ownerId: number, publicBaseUrl: string) {
  const urls: string[] = [], issues: string[] = [], failures: unknown[] = [];
  const uploadsRoot = path.resolve('data/uploads');
  for (const source of sources) {
    try {
      const input = source.auth ? 'data:image/png;base64,' + (await downloadPidoiContent(source.url, source.auth)).toString('base64') : source.url;
      const image = await readValidatedImage(input, { uploadsRoot, publicBaseUrl, timeoutMs: 60_000 });
      const hash = createHash('sha256').update(image.buffer).digest('hex').slice(0, 32);
      const filename = `recovered_image_${contentId}_${hash}.${image.extension}`;
      await fs.mkdir(uploadsRoot, { recursive: true });
      const dest = path.join(uploadsRoot, filename);
      await fs.writeFile(dest, image.buffer);
      mirrorFileToR2InBackground(dest, `uploads/${filename}`, image.mime || 'image/png');
      registerUpload('/uploads/' + filename, ownerId);
      urls.push('/api/uploads/' + filename);
    } catch (error) { failures.push(error); issues.push('图片保存暂不可用'); }
  }
  return { urls, issues, failures };
}
