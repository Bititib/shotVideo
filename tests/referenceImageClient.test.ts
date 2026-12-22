import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { normalizeImageFile, REFERENCE_IMAGE_MAX_BYTES, referenceImageOptions } from '../client/src/utils/imageNormalization';
import { cancelImageUpload, imageUploadProgress } from '../client/src/api/referenceImageUpload';
import { HUSS_MJ_MODEL } from '../shared/hussMidjourney';
import { REFERENCE_IMAGE_CHUNK_BYTES } from '../shared/referenceImage';

const MiB = 1024 ** 2;
const jpeg = await sharp({ create: { width: 50, height: 30, channels: 3, background: '#136789' } }).jpeg().toBuffer();
let token: string;
beforeEach(() => {
  token = 'account-a';
  vi.stubGlobal('localStorage', { getItem: () => token });
  vi.stubGlobal('FileReader', class {
    onload!: () => void;
    result = '';
    async readAsDataURL(blob: Blob) {
      expect(blob.size).toBeLessThanOrEqual(3 * MiB);
      this.result = 'data:' + blob.type + ';base64,' + Buffer.from(await blob.arrayBuffer()).toString('base64');
      this.onload();
    }
  });
});
afterEach(() => vi.unstubAllGlobals());

function photo(size: number) {
  const block = new Blob([new Uint8Array(4 * REFERENCE_IMAGE_CHUNK_BYTES)]);
  return { type: 'image/jpeg', name: 'raw.jpg', size,
    slice: (start: number, end: number) => block.slice(0, end - start) } as File;
}
const reply = () => new Response(jpeg, { headers: {
  'content-type': 'image/jpeg', 'X-Image-Width': '50', 'X-Image-Height': '30',
} });

describe('website picture picker', () => {
  it('rejects over 500 MiB before reading and keeps two selections strictly sequential', async () => {
    const ids: string[] = [];
    let next = 0;
    const send = vi.fn(async (url: string, options: RequestInit) => {
      const query = new URL(url, 'https://site.invalid').searchParams;
      const id = query.get('uploadId')!;
      const offset = Number(query.get('offset'));
      if (!offset) ids.push(id);
      expect(id).toBe(ids.at(-1));
      expect(offset).toBe(next);
      expect(Number(query.get('maxBytes'))).toBe(3 * MiB);
      expect((options.body as Blob).size).toBeLessThanOrEqual(4 * MiB);
      next += (options.body as Blob).size;
      if (next < Number(query.get('total'))) return Response.json({ offset: next });
      next = 0;
      return reply();
    });
    vi.stubGlobal('fetch', send);
    await expect(normalizeImageFile(photo(REFERENCE_IMAGE_MAX_BYTES + 1))).rejects.toThrow(/500MB/);
    expect(send).not.toHaveBeenCalled();
    const results = await Promise.all([500 * MiB, 21 * MiB + 42].map(size => normalizeImageFile(photo(size))));
    expect(send).toHaveBeenCalledTimes(147);
    expect(new Set(ids).size).toBe(2);
    expect(results.map(r => r.blob.size)).toEqual([jpeg.length, jpeg.length]);
    expect(imageUploadProgress()).toBeNull();
  });

  it('offloads a small compressed file with a huge pixel count and respects smaller mixed request caps', async () => {
    const png = await sharp({create:{width:9000,height:200,channels:3,background:'#fff'}}).png().toBuffer();
    const send = vi.fn(async () => reply());
    vi.stubGlobal('fetch', send);
    await normalizeImageFile(new File([png], 'wide.png', { type:'image/png' }), referenceImageOptions(HUSS_MJ_MODEL, MiB));
    expect(send).toHaveBeenCalledWith(expect.stringContaining('maxBytes=' + MiB), expect.anything());
    expect(referenceImageOptions(HUSS_MJ_MODEL).maxOutputBytes).toBe(10 * MiB);
  });

  it('stops on a failed offset or change of account without attaching the next user’s credentials', async () => {
    const send = vi.fn().mockResolvedValueOnce(Response.json({ offset: 1 })).mockImplementationOnce(() => {
      token = 'account-b'; return Response.json({ offset: MiB });
    });
    vi.stubGlobal('fetch', send);
    await expect(normalizeImageFile(photo(21 * MiB))).rejects.toThrow(/分片/);
    await expect(normalizeImageFile(photo(21 * MiB))).rejects.toThrow(/登录状态/);
    expect(send).toHaveBeenCalledTimes(2);
    expect(imageUploadProgress()).toBeNull();
  });

  it('recovers a lost acknowledgement without advancing past a missing chunk', async () => {
    const send = vi.fn().mockRejectedValueOnce(new TypeError('connection lost'))
      .mockResolvedValueOnce(Response.json({ offset: MiB }, { status: 409 }))
      .mockImplementation(async (url: string) => {
        const end = Number(new URL(url, 'https://site.invalid').searchParams.get('offset')) + MiB;
        return end === 21 * MiB ? reply() : Response.json({ offset: end });
      });
    vi.stubGlobal('fetch', send);
    expect((await normalizeImageFile(photo(21 * MiB))).width).toBe(50);
    expect(send.mock.calls[0][0]).toBe(send.mock.calls[1][0]);
    expect(send).toHaveBeenCalledTimes(22);
  });
});

it('retries a lost final response with the identical upload id and offset', async () => {
  const send = vi.fn().mockRejectedValueOnce(new TypeError('lost')).mockResolvedValueOnce(reply());
  vi.stubGlobal('fetch', send);
  const png = await sharp({create:{width:9000,height:200,channels:3,background:'#fff'}}).png().toBuffer();
  await normalizeImageFile(new File([png], 'wide.png', { type:'image/png' }));
  expect(send.mock.calls[0][0]).toBe(send.mock.calls[1][0]);
});

it('falls back to 1 MiB on proxy rejection and cancels the current upload', async () => {
  const send = vi.fn().mockResolvedValueOnce(new Response('', {status:413}))
    .mockImplementationOnce((_url: string, init: RequestInit) => {
      expect((init.body as Blob).size).toBe(MiB);
      cancelImageUpload();
      return Response.json({ offset: MiB });
    }).mockResolvedValueOnce(new Response(null,{status:204}));
  vi.stubGlobal('fetch', send);
  await expect(normalizeImageFile(photo(500 * MiB))).rejects.toMatchObject({ name:'AbortError' });
  expect(send.mock.calls[2][1].method).toBe('DELETE');
  expect(send.mock.calls[2][0]).toBe(send.mock.calls[1][0]);
  expect(imageUploadProgress()).toBeNull();
});

it('discards a deleted partial upload after 507 even when retrying the same File', async () => {
  const send = vi.fn().mockResolvedValueOnce(Response.json({offset:MiB}))
    .mockResolvedValueOnce(Response.json({error:'空间不足'},{status:507}))
    .mockResolvedValueOnce(Response.json({error:'stop'},{status:400}));
  vi.stubGlobal('fetch', send);
  const file = photo(21*MiB);
  await expect(normalizeImageFile(file)).rejects.toThrow('空间不足');
  await expect(normalizeImageFile(file)).rejects.toThrow('stop');
  const queries = send.mock.calls.map(([url]) => new URL(url,'https://site.invalid').searchParams);
  expect(queries[2].get('offset')).toBe('0');
  expect(queries[2].get('uploadId')).not.toBe(queries[0].get('uploadId'));
});
