import sharp from 'sharp';

// The 500 MiB limit concerns compressed bytes. Keep libvips' pixel limit even for
// tiny files, and run just one large decode at a time on the shared web server.
export const REFERENCE_IMAGE_PIXEL_LIMIT = 268_402_689;
let decodeQueue = Promise.resolve();

type Format = 'jpeg' | 'webp' | 'png';
export function compressReferenceImage(file: string | Buffer, maxDimension: number, maxBytes: number, format: Format = 'jpeg') {
  const work = decodeQueue.then(() => compress(file, maxDimension, maxBytes, format));
  decodeQueue = work.then(() => {}, () => {});
  return work;
}

async function compress(file: string | Buffer, maxDimension: number, maxBytes: number, format: Format) {
  const source = sharp(file, { limitInputPixels: REFERENCE_IMAGE_PIXEL_LIMIT, failOn: 'error' });
  const meta = await source.metadata();
  if (!['jpeg', 'png', 'webp', 'heif', 'gif', 'tiff'].includes(meta.format)) {
    throw new Error('Unsupported raster format');
  }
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
