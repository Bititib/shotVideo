import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { aspectRatios } from './fixtures.mjs';

const run = promisify(execFile);
export async function ffmpeg(args, cwd) {
  await run('ffmpeg', ['-nostdin', '-y', '-hide_banner', '-v', 'error', ...args], {
    cwd, timeout: 180_000, maxBuffer: 1_048_576, windowsHide: true,
  });
}

export async function probe(file) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], {
    timeout: 15_000, windowsHide: true, maxBuffer: 1_048_576,
  });
  return JSON.parse(stdout);
}

export function resolveDimensions(ratioId = '9:16') {
  const found = aspectRatios.find(r => r.id === ratioId) || aspectRatios[0];
  return { width: found.width, height: found.height, id: found.id };
}

export function detectAspectRatio(info) {
  const v = info?.streams?.find(s => s.codec_type === 'video');
  const w = Number(v?.width || 0);
  const h = Number(v?.height || 0);
  if (!w || !h) return '9:16';
  if (w > h * 1.15) return '16:9';
  if (Math.abs(w - h) <= Math.max(w, h) * 0.15) return '1:1';
  return '9:16';
}

export async function fixtureFrame(input, output, crop, ratioId = '9:16') {
  const { width, height } = resolveDimensions(ratioId);
  let image = sharp(input);
  if (crop) image = image.extract(crop);
  await image.resize(width, height, { fit: 'cover', position: 'centre' }).png().toFile(output);
}

export async function animateFrame(input, output, seconds, variant = 0, camera = 'auto', ratioId = '9:16') {
  // Local mock motion only. Every video opens on the exact confirmed frame; camera & variants vary pan/zoom.
  const { width, height } = resolveDimensions(ratioId);
  const count = Math.max(1, Math.round(seconds * 24));
  const speed = [0.00035, 0.0006, 0.0002, 0.00048][(variant || 0) % 4];
  let expr = `z='min(1+on*${speed},1.12)':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2'`;
  if (camera === 'static') {
    expr = `z='1':x='0':y='0'`;
  } else if (camera === 'pull_out') {
    expr = `z='max(1.12-on*${speed},1)':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2'`;
  } else if (camera === 'pan_left') {
    expr = `z='1.10':x='max((iw-iw/zoom)*(1-on/${count}),0)':y='ih/2-ih/zoom/2'`;
  } else if (camera === 'pan_right') {
    expr = `z='1.10':x='min((iw-iw/zoom)*(on/${count}),iw-iw/zoom)':y='ih/2-ih/zoom/2'`;
  } else if (camera === 'tilt_up') {
    expr = `z='1.10':x='iw/2-iw/zoom/2':y='max((ih-ih/zoom)*(1-on/${count}),0)'`;
  } else if (camera === 'tilt_down') {
    expr = `z='1.10':x='iw/2-iw/zoom/2':y='min((ih-ih/zoom)*(on/${count}),ih-ih/zoom)'`;
  } else if (camera === 'handheld') {
    expr = `z='1.06':x='iw/2-iw/zoom/2+sin(on/4)*8':y='ih/2-ih/zoom/2+cos(on/5)*6'`;
  } else if (camera === 'dolly_zoom') {
    expr = `z='min(1+on*0.0012,1.22)':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2'`;
  }
  const filter = `zoompan=${expr}:d=${count}:s=${width}x${height}:fps=24,format=yuv420p`;
  await ffmpeg(['-i', input, '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
    '-vf', filter, '-t', String(seconds), '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'libx264',
    '-threads', '2', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-movflags', '+faststart', output]);
}

export function captions(plan, vtt = false) {
  const stamp = seconds => new Date(seconds * 1000).toISOString().slice(11, 23).replace('.', vtt ? '.' : ',');
  return (vtt ? 'WEBVTT\n\n' : '') + (plan.captionShots ?? plan.shots).filter(shot => shot.caption?.trim()).map((shot, i) =>
    `${i + 1}\n${stamp(shot.start)} --> ${stamp(shot.captionEnd ?? shot.end)}\n${shot.caption.replace(/[<>\r\n]/g, ' ')}\n`).join('\n');
}

const silence = ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo'];
const hasAudio = info => info.streams.some(stream => stream.codec_type === 'audio');

export function retimedAudio({ start, end, target }) {
  let speed = (end - start) / target;
  if (!Number.isFinite(speed) || !(speed > 0)) throw new Error('剧情段音轨变速比例无效');
  const filters = ['asetpts=PTS-STARTPTS'];
  // Chaining atempo preserves pitch and avoids skipping samples above 2x.
  while (speed > 2) { filters.push('atempo=2'); speed /= 2; }
  while (speed < 0.5) { filters.push('atempo=0.5'); speed *= 2; }
  if (Math.abs(speed - 1) > 1e-6) filters.push('atempo=' + speed);
  return [...filters, 'apad'].join(',');
}

// Round absolute cut points rather than each span independently. Copying -t
// slices of H.264 keeps extra B-frames at every cut and displaces later shots.
async function normalizeClip(input, destination, shot, info, rate, keepSound, sourceAudio) {
  const video = info.streams.find(s => s.codec_type === 'video');
  const [num, den] = rate.split('/').map(Number);
  const frames = Math.round(shot.end * num / den) - Math.round(shot.start * num / den);
  const span = frames * den / num;
  // ffprobe reports durations rounded to microseconds. Allow one frame of
  // rounding at a boundary, never conceal a shorter provider result.
  if (!video || !(frames > 0) || Number(video.duration) + den / num + 1e-6 < span) {
    throw new Error('分镜 ' + (shot.id || shot.start) + ' 的画面时长不足，请核对视频和切点');
  }
  const exact = video.codec_name === 'h264' && video.avg_frame_rate === rate &&
    Number(video.nb_frames) === frames && Math.abs(Number(video.duration) - span) < 0.001;
  const useSound = keepSound && !sourceAudio && hasAudio(info);
  const audioInput = sourceAudio
    ? ['-ss', String(sourceAudio.start), '-t', String(sourceAudio.end - sourceAudio.start), '-i', sourceAudio.file]
    : keepSound && !useSound ? silence : [];
  await ffmpeg([
    '-i', input, ...audioInput,
    '-t', String(span), '-map', '0:v:0',
    ...(exact ? ['-c:v','copy'] : [
      '-vf', 'setpts=PTS-STARTPTS,fps=' + rate + ',tpad=stop_mode=clone:stop=1',
      '-c:v','libx264','-preset','veryfast','-crf','18','-threads','2','-pix_fmt','yuv420p',
    ]),
    '-video_track_timescale', String(num),
    // PCM avoids inserting one AAC encoder delay at every join.
    ...(keepSound ? ['-map', useSound ? '0:a:0' : '1:a:0', '-af', sourceAudio ? retimedAudio(sourceAudio) : 'apad',
      '-ar','48000','-ac','2','-c:a','pcm_s16le'] : ['-an']),
    destination,
  ]);
}

export async function assemble(files, output, plan, options = {}) {
  const folder = path.dirname(output);
  const normalized = [];
  const concatFile = path.join(folder, 'concat.txt');
  const srtFile = path.join(folder, 'captions.srt');
  try {
    const sourceFile = options.sourceFile || path.join(folder, 'source.mp4');
    const mute = options.audioMode === 'mute';
    const sourceHasAudio = !mute && existsSync(sourceFile) && hasAudio(await probe(sourceFile));
    // Shot-based films keep the original full track. A segment film may
    // change length at each cut, so sync the corresponding source audio per cut.
    const original = sourceHasAudio && !options.timeline;
    const keepSound = !mute && !original;
    let rate;
    for (let i = 0; i < files.length; i++) {
      // Every input is a server-controlled local path, never an upstream URL.
      const info = await probe(files[i]);
      if (!rate) {
        const fps = info.streams.find(s => s.codec_type === 'video')?.avg_frame_rate;
        rate = /^[1-9]\d*\/[1-9]\d*$/.test(fps) ? fps : '30/1';
      }
      const destination = path.join(folder, 'assemble-' + i + '.mov');
      normalized.push(destination);
      const sourceAudio = sourceHasAudio && options.timeline ? { ...options.timeline[i], file: sourceFile } : null;
      await normalizeClip(files[i], destination, plan.shots[i], info, rate, keepSound, sourceAudio);
    }
    await fs.writeFile(concatFile, normalized.map(file => "file '" + path.basename(file) + "'").join('\n'));
    const srt = captions(plan);
    if (srt) await fs.writeFile(srtFile, srt, 'utf8');
    await fs.writeFile(path.join(folder, 'captions.vtt'), captions(plan, true), 'utf8');

    // A silent shot, an early final caption, or a short original audio track
    // must not truncate the movie. The project timeline owns the end point.
    await ffmpeg([
      '-f', 'concat', '-safe', '1', '-i', 'concat.txt',
      ...(srt ? ['-f', 'srt', '-i', 'captions.srt'] : []),
      ...(original ? ['-i', path.resolve(sourceFile)] : mute ? silence : []),
      '-t', String(plan.duration), '-map', '0:v:0', '-map', keepSound ? '0:a:0' : srt ? '2:a:0' : '1:a:0',
      '-c:v', 'copy', '-c:a', 'aac', '-af', 'apad',
      ...(srt ? ['-map', '1:s:0', '-c:s', 'mov_text', '-disposition:s:0', 'default'] : []),
      '-movflags', '+faststart', path.resolve(output),
    ], folder);

    const info = await probe(output);
    if (!info.streams.some(stream => stream.codec_name === 'h264') || Math.abs(Number(info.format.duration) - plan.duration) > .2) {
      throw new Error('合成结果的格式或时长验证失败');
    }
  } finally {
    // Always clean up intermediate slice files and temporary concat/srt manifests (captions.vtt is kept for web preview).
    await Promise.all([
      ...normalized.map(f => fs.rm(f, { force: true }).catch(() => {})),
      fs.rm(concatFile, { force: true }).catch(() => {}),
      fs.rm(srtFile, { force: true }).catch(() => {}),
    ]);
  }
}
