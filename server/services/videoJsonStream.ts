import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { MAX_SOURCE_VIDEO_BYTES } from '../../shared/videoUpload.js';

// Preserve the exact data URL wire format without a file-sized JS string.
// A stream read can end on any byte, so delay padding until the final block.
export async function videoJsonStream(file: string, payload: (base64: string) => unknown) {
  const { size } = await stat(file);
  if (!size || size > MAX_SOURCE_VIDEO_BYTES) throw new Error('视频为空或超过 5 GB');
  const marker = randomUUID();
  const parts = JSON.stringify(payload(marker)).split(marker);
  if (parts.length !== 2) throw new Error('视频请求格式错误');
  const [prefix, suffix] = parts.map(s => Buffer.from(s));
  async function* encode() {
    yield prefix;
    let tail: Buffer = Buffer.alloc(0);
    for await (const chunk of createReadStream(file)) {
      const bytes = tail.length ? Buffer.concat([tail, chunk]) : chunk;
      const end = bytes.length - bytes.length % 3;
      if (end) yield Buffer.from(bytes.toString('base64', 0, end), 'ascii');
      tail = bytes.subarray(end);
    }
    if (tail.length) yield Buffer.from(tail.toString('base64'), 'ascii');
    yield suffix;
  }
  const stream = Readable.from(encode(), { objectMode: false });
  return {
    stream,
    contentLength: String(prefix.length + 4 * Math.ceil(size / 3) + suffix.length),
    request: { body: stream as unknown as BodyInit, duplex: 'half' as const },
  };
}
