import sharp from 'sharp';
import { availableParallelism, freemem, tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

// The 500 MiB limit concerns compressed bytes. Keep libvips' pixel limit even for
// tiny files, and run just one large decode at a time on the shared web server.
export const REFERENCE_IMAGE_PIXEL_LIMIT = 268_402_689;
let decodeQueue = Promise.resolve();
let photoQueue = Promise.resolve();

type Format = 'jpeg' | 'webp' | 'png';
export async function compressReferenceImage(file: string | Buffer, maxDimension: number, maxBytes: number, format: Format = 'jpeg') {
  const source = sharp(file, { limitInputPixels: REFERENCE_IMAGE_PIXEL_LIMIT, failOn: 'error' });
  const meta = await source.metadata();
  if (!['jpeg', 'png', 'webp', 'heif', 'gif', 'tiff'].includes(meta.format)) {
    throw new Error('Unsupported raster format');
  }
  // A bounded second lane lets ordinary photos progress behind panoramas.
  const small = meta.format === 'jpeg' && meta.width * meta.height <= 16_000_000
    && (typeof file === 'string' ? (await stat(file)).size : file.length) <= 20 * 1024 ** 2 && availableParallelism() >= 2
    && (process.availableMemory?.() ?? freemem()) > 1024 ** 3;
  const work = (small ? photoQueue : decodeQueue).then(async () => {
    try {
      return await compress(source, maxDimension, maxBytes, format);
    } catch (error) {
      // Prebuilt sharp can parse HEIF metadata without an HEVC decoder.
      if (typeof file !== 'string' || meta.format !== 'heif' || meta.compression !== 'hevc'
          || meta.width * meta.height > 50_000_000 || (meta.pages ?? 1) > 1
          || !/heif|heic|hevc|codec/i.test(String(error))) throw error;
      const dir = await mkdtemp(join(tmpdir(), 'ref-heif-'));
      try {
        const output = join(dir, 'primary.png');
        await promisify(execFile)('heif-dec', [file, output], { timeout: 45000, killSignal: 'SIGKILL', maxBuffer: 65536 });
        return await compress(sharp(output, { limitInputPixels: 50_000_000 }), maxDimension, maxBytes, format);
      } catch { throw error; }
      finally { await rm(dir, { recursive: true, force: true }); }
    }
  });
  const done = work.then(() => {}, () => {});
  if (small) photoQueue = done;
  else decodeQueue = done;
  return work;
}

async function compress(source: sharp.Sharp, maxDimension: number, maxBytes: number, format: Format) {
  // Decode the input once. Subsequent quality trials use at most 4096² RGB
  // pixels, not the full input or a previously JPEG-compressed copy.
  const { data, info } = await source.rotate()
    .resize(maxDimension, maxDimension, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' }).toColourspace('srgb').raw()
    .timeout({ seconds: 45 }).toBuffer({ resolveWithObject: true });

  let edge = Math.max(info.width, info.height);
  for (let round = 0; round < 6; round++) {
    let size = 0;
    for (const quality of format === 'png' ? [100] : [93, 87, 80]) {
      const output = sharp(data, { raw: info }).resize(edge, edge, { fit: 'inside', withoutEnlargement: true });
      if (format === 'png') output.png();
      else if (format === 'webp') output.webp({ quality });
      else output.jpeg({ quality, chromaSubsampling: quality === 93 ? '4:4:4' : '4:2:0' });
      const result = await output.toBuffer({ resolveWithObject: true });
      size = result.data.length;
      if (size <= maxBytes) return result;
    }
    if (edge === 1) break;
    edge = Math.max(1, Math.floor(edge * 0.93 * Math.sqrt(maxBytes / size)));
  }
  throw new Error('Image output exceeds byte limit');
}
