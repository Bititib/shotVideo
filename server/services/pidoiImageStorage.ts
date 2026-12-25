import { localResultImage, transferMedia, edgeEnabled } from './r2Edge.js';
import { mediaFetch } from './mediaTransport.js';
import { pidoiContentUrl } from './pidoiImageResult.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readValidatedImage } from './wxHaidiYueImageService.js';
import { registerUpload } from './uploadAccess.js';
import { downloadPidoiContent, type PidoiResultAuth } from './pidoiImageResult.js';

/** CDN/signed links receive no credentials; only a validated provider content endpoint may use auth. */
export async function localizeRecoveredImages(sources: { url: string; channelId: number; channelApiKeyId: number | null; auth?: PidoiResultAuth }[], contentId: number, ownerId: number, publicBaseUrl: string) {
  const urls: string[] = [], issues: string[] = [], failures: unknown[] = [];
  const uploadsRoot = path.resolve('data/uploads');
  for (const source of sources) {
    try {
      if (edgeEnabled()) {
        const auth=source.auth;
        const url=auth?pidoiContentUrl(source.url,auth.baseUrl,auth.taskId):source.url;
        if (!url || (auth && !auth.apiKey)) throw Error('Pidoi 图片鉴权下载地址与原任务不匹配');
        const identity=JSON.stringify([contentId,ownerId,source.channelId,auth?.taskId || url]);
        const key=await transferMedia({kind:'image',identity,prefix:'uploads/recovered_image_'+contentId,max:20*1024**2,
          fallback:async()=>{
            const bytes=auth?await downloadPidoiContent(source.url,auth):
              (await readValidatedImage(url,{uploadsRoot,publicBaseUrl,timeoutMs:60000})).buffer;
            return localResultImage('recovered_image_'+contentId,bytes);
          }},
          url.startsWith('data:image/')?Buffer.from(url.split(',')[1],'base64'):async()=>{
            const response=await mediaFetch(url,{redirect:auth?'error':'follow',headers:auth?{Authorization:'Bearer '+auth.apiKey}:{}});
            if (!response.ok) throw Error('Pidoi 原图片下载 HTTP '+response.status);
          });
        registerUpload('/'+key,ownerId);
        urls.push('/api/'+key);
        continue;
      }
      const input = source.auth ? 'data:image/png;base64,' + (await downloadPidoiContent(source.url, source.auth)).toString('base64') : source.url;
      const image = await readValidatedImage(input, { uploadsRoot, publicBaseUrl, timeoutMs: 60_000 });
      const hash = createHash('sha256').update(image.buffer).digest('hex').slice(0, 32);
      const filename = `recovered_image_${contentId}_${hash}.${image.extension}`;
      await fs.mkdir(uploadsRoot, { recursive: true });
      const dest = path.join(uploadsRoot, filename);
      await fs.writeFile(dest, image.buffer);
      registerUpload('/uploads/' + filename, ownerId);
      urls.push('/api/uploads/' + filename);
    } catch (error) { failures.push(error); issues.push('图片保存暂不可用'); }
  }
  return { urls, issues, failures };
}
