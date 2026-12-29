import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ffmpeg, probe } from './media.mjs';

let active = 0;
const seconds = value => typeof value === 'string' && /^\d+(?:\.\d{1,6})?$/.test(value) ? Number(value) : NaN;
const videoStream = info => info.streams.find(s => s.codec_type === 'video');
const hasAudio = info => info.streams.some(s => s.codec_type === 'audio');

// Both routes resolve the source from the project. Never accept a client file path.
export async function sendPart(input, query, res) {
  const start = seconds(query.start);
  const end = seconds(query.end);
  const length = end - start;
  if (!Number.isFinite(length) || length < 0.02 || length > 600) {
    return res.status(400).json({ error: '请选择有效的原片区间，单段最长 600 秒' });
  }
  if (active >= 2) return res.status(429).json({ error: '正在处理其他片段，请稍后再试' });
  active++;
  let directory;
  try {
    const info = await probe(input);
    const video = videoStream(info);
    const duration = Number(video?.duration) || Number(info.format.duration);
    if (!video || !Number.isFinite(duration) || end > duration + 0.04 || start >= duration) {
      return res.status(400).json({ error: '片段超出原片时长，请核对分镜时间' });
    }
    if (res.destroyed) return;
    directory = await mkdtemp(path.join(tmpdir(), 'recon-part-'));
    const file = path.join(directory, 'reference.mp4');
    await ffmpeg([
      '-ss', String(start), '-i', input, '-t', length.toFixed(6), '-map', '0:v:0', '-map', '0:a:0?',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p',
      '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', file,
    ]);
    if (res.destroyed) return;
    const clip = await probe(file);
    const [n, d] = video.avg_frame_rate.split('/').map(Number);
    const tolerance = Math.max(0.045, n > 0 ? d / n : 0.1) + 0.002;
    const actual = Number(videoStream(clip)?.duration);
    if (!actual || Math.abs(actual - length) > tolerance || (hasAudio(info) && !hasAudio(clip))) {
      return res.status(422).json({ error: '片段时长或音轨校验未通过，请调整原片区间' });
    }
    await new Promise((resolve, reject) => {
      res.download(file, 'reference.mp4', { cacheControl: false }, err => err ? reject(err) : resolve());
    });
  } catch (error) {
    if (res.headersSent) { res.destroy(); return; }
    if (!res.destroyed) res.status(500).json({ error: error.code === 'ENOENT'
      ? '无法读取原片或调用 FFmpeg，请检查服务配置' : '原片截取失败，请检查视频格式与时间区间' });
  } finally {
    active--;
    if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 2 });
  }
}
