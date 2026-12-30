import { captionLines } from './story-captions.mjs';
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { assetFrame } from './asset-frame.mjs';
import { canReuseSource } from '../../shared/reconstructionSource.mjs';
import { ffmpeg, probe, retimedAudio } from './media.mjs';

const safeId = id => typeof id === 'string' && /^[\w-]+$/.test(id);
function isFile(file) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  return stat?.isFile() && stat.size > 0;
}

// Keep the image numbers embedded in the director prompt stable. Several
// assets may refer to the same original frame. Resolve that image only once.
export async function segmentReferenceFiles(store, task, input) {
  if (!safeId(task.project) || !Array.isArray(input.references)) throw store.error('剧情段参考图清单无效', 422);
  const state = store.project(task.project);
  if (state.plan?.screenplay) {
    // Recheck at execution as well as at quote time. Old queued inputs may
    // refer to a previous director delivery or a now-unlocked picture.
    const part = state.segments.find(s => s.id === input.id);
    if (!part?.directionReady || input.signature !== part.signature || input.prompt !== part.prompt ||
        JSON.stringify(input.references) !== JSON.stringify(part.references)) {
      throw store.error('定稿、导演稿或锁定资产已更新，请重新核对本段', 409);
    }
  }
  const directory = path.resolve(store.root, task.project);
  const numbers = new Map();
  const files = [];
  for (const ref of input.references) {
    if (ref?.source === 'text' && ref.number == null) continue;
    if (!Number.isSafeInteger(ref?.number) || ref.number < 1) throw store.error('剧情段参考图编号无效', 422);
    const role = state.plan?.characters?.find(c => c.id === ref.id);
    if (!role) throw store.error('剧情段关联的资产已删除或不属于当前项目');
    const asset = ref.source === 'asset';
    const id = asset ? ref.taskId : ref.shotId;
    if (!safeId(id) || (!asset && ref.source !== 'original')) throw store.error('剧情段参考图来源无效', 422);
    const shot = !asset && state.plan.shots.find(s => s.id === id && s.characters?.includes(role.id));
    if (asset) {
      // project() scopes role versions to this project and invalidates old asset revisions.
      const selected = state.assets.role[role.id];
      if (!selected?.confirmed || selected.outdated || selected.status !== 'completed' || selected.id !== id) {
        throw store.error('资产「' + role.name + '」的参考图未确认或已更改，请重新选择');
      }
    } else if (!shot || !isFile(path.join(directory, 'source.mp4'))) {
      throw store.error('资产「' + role.name + '」缺少关联的原片镜头');
    } else if (!canReuseSource(state.plan, shot)) {
      throw store.error('资产「' + role.name + '」的原片参考包含已替换的人物或商品，请更换参考图');
    }
    const key = ref.source + ':' + id;
    if (numbers.has(key)) {
      if (numbers.get(key) !== ref.number) throw store.error('剧情段参考图重复编号', 422);
      continue;
    }
    if (ref.number !== files.length + 1) throw store.error('剧情段参考图编号错位或不连续', 422);
    const file = asset ? path.join(directory, id + '.png') : await assetFrame(directory, shot);
    if (!isFile(file)) throw store.error('资产「' + role.name + '」缺少第 ' + ref.number + ' 张参考图');
    numbers.set(key, ref.number);
    files.push(file);
  }
  return files;
}

function checkRange({ start, end, target }) {
  if (![start, end, target].every(Number.isFinite) || start < 0 || end <= start || target <= 0) {
    throw new Error('剧情段的原片范围或目标时长无效');
  }
}

// Local preview only. One continuous source cut per story segment, with the
// same playback speed for the picture and the soundtrack.
export async function previewSegment(source, output, input) {
  checkRange(input);
  const { start, end, target } = input;
  if (!isFile(source)) throw new Error('找不到本地原片，无法预览剧情段');
  const info = await probe(source);
  const video = info.streams.find(s => s.codec_type === 'video');
  if (!video || end > Number(video.duration || info.format.duration) + 0.1) throw new Error('剧情段超出原片画面范围');
  const audio = info.streams.some(s => s.codec_type === 'audio');
  const frames = Math.ceil(target * 30 - 1e-6);
  const span = end - start;
  await ffmpeg([
    '-ss', String(start), '-t', String(span), '-threads', '2', '-i', source,
    ...(!audio ? ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo'] : []),
    '-map', '0:v:0', '-map', audio ? '0:a:0' : '1:a:0',
    '-vf', 'settb=AVTB,setpts=(PTS-STARTPTS)*' + target / span +
      ',fps=30,tpad=stop_mode=clone:stop=' + frames + ',trim=end_frame=' + frames + ',format=yuv420p',
    '-af', audio ? retimedAudio(input) : 'anull', '-t', String(frames / 30),
    '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-crf', '21',
    '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', output,
  ]);
  const rendered = (await probe(output)).streams.find(s => s.codec_type === 'video');
  if (Number(rendered?.nb_frames) !== frames) throw new Error('剧情段预览帧数不足，请核对原片范围');
}

// A single shot can contain several lines, and a single line can span two
// render jobs. Map both endpoints independently, retaining one cue per line.
export function storyCaptions(story, timeline) {
  let offset = 0;
  const spans = timeline.map(entry => {
    const start = offset;
    offset += entry.target;
    return { ...entry, offset:start };
  });
  const at = time => {
    const span = spans.find(s => s.end >= time);
    if (!span) return Number(offset.toFixed(3));
    const progress = Math.max(0, (time - span.start) / (span.end - span.start));
    return Number((span.offset + progress * span.target).toFixed(3));
  };
  return captionLines(story,timeline).map(line => ({
    start:at(line.start), end:at(line.end), caption:line.caption,
  })).filter(line => line.end > line.start).sort((a,b)=>a.start-b.start);
}

export function segmentFilm(store, task, input, sourceShots = [], story) {
  const { timeline, clips } = input;
  if (!Array.isArray(timeline) || !timeline.length || !Array.isArray(clips) || clips.length !== timeline.length) {
    throw store.error('剧情段合成清单不完整');
  }
  const read = store.sql.prepare("SELECT * FROM tasks WHERE project=? AND id=? AND kind='video' AND status='completed' AND confirmed=1");
  let duration = 0;
  const files = [];
  const captionShots = [];
  const shots = timeline.map((entry, index) => {
    checkRange(entry);
    const id = clips[index];
    const row = safeId(id) && read.get(task.project, id);
    const clip = row && JSON.parse(row.input);
    if (clip?.segment !== true || row.slot !== entry.id || clip.start !== entry.start || clip.end !== entry.end || clip.target !== entry.target) {
      throw store.error('第 ' + (index + 1) + ' 段视频未确认或与合成时间轴不符');
    }
    const file = path.resolve(store.root, task.project, id + '.mp4');
    if (!isFile(file)) throw store.error('第 ' + (index + 1) + ' 段视频文件缺失');
    files.push(file);
    const start = duration;
    duration = Number((duration + entry.target).toFixed(6));
    if (story?.confirmed) return { id:entry.id, start, end:duration };
    if (entry.caption != null) {
      captionShots.push({ start, end: duration, caption: entry.caption });
    } else {
      // Re-time individual lines, including a caption that spans a cut. Keep
      // these separate from video clips so captions never cause extra renders.
      const mapTime = t => start + (t - entry.start) * entry.target / (entry.end - entry.start);
      for (const shot of sourceShots) {
        if (!shot.caption?.trim()) continue;
        const a = Math.max(entry.start, shot.start);
        const b = Math.min(entry.end, shot.captionEnd ?? shot.end);
        if (b > a) captionShots.push({ start: mapTime(a), end: mapTime(b), caption: shot.caption });
      }
    }
    return { id: entry.id, start, end: duration, caption: entry.caption };
  });
  return { files, plan: { shots, duration, captionShots:story?.confirmed ? storyCaptions(story, timeline) : captionShots } };
}
