import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import sharp from 'sharp';
import { localizeRecoveredImages } from '../server/services/pidoiImageStorage';
import { mirrorFileToR2InBackground } from '../server/services/r2StorageService';

vi.mock('../server/services/uploadAccess.js', () => ({ registerUpload: vi.fn() }));
vi.mock('../server/db/index.js',async ()=>(await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
vi.mock('../server/services/r2StorageService.js', () => ({ getR2Config:()=>({enabled:false}), mirrorFileToR2InBackground: vi.fn() }));
vi.mock('../server/services/pidoiImageResult.js', () => ({ downloadPidoiContent: vi.fn() }));
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

it.each(['jpeg', 'webp', 'png'] as const)('keeps recovered %s local without a late mirror when R2 is off', async format => {
  const bytes = await sharp({create:{width:40,height:30,channels:3,background:'white'}}).toFormat(format).toBuffer();
  vi.spyOn(fs, 'mkdir').mockResolvedValue(undefined);
  vi.spyOn(fs, 'writeFile').mockResolvedValue(undefined);
  const url = 'data:image/' + format + ';base64,' + bytes.toString('base64');
  const result = await localizeRecoveredImages([{url,channelId:1,channelApiKeyId:null}], 123, 1, 'https://site.invalid');
  expect(result.failures).toEqual([]);
  expect(fs.writeFile).toHaveBeenCalledWith(expect.stringContaining('recovered_image_123_'),bytes);
  expect(result.urls[0]).toMatch(/^\/api\/uploads\/recovered_image_123_/);
  expect(mirrorFileToR2InBackground).not.toHaveBeenCalled();
});
