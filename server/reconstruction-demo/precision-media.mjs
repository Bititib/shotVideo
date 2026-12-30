import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { probe } from './media.mjs';

const run = promisify(execFile);
const options = { windowsHide: true, timeout: 1800000, maxBuffer: 96 * 1024 * 1024 };
const ff = (args, cwd) => run('ffmpeg', ['-nostdin','-hide_banner','-loglevel','error','-y',...args], { ...options, cwd });
const sec = n => n.toFixed(9);
const video = info => info.streams.find(s => s.codec_type === 'video');
const audio = info => info.streams.find(s => s.codec_type === 'audio');
const ratio = value => { const [a,b] = value.split('/').map(Number); return a / b; };
const frames = async file => {
  const result = await run('ffprobe', ['-v','error','-select_streams','v:0','-show_frames',
    '-show_entries','frame=best_effort_timestamp,duration,pkt_duration','-of','csv=p=0',file], options);
  const rows = result.stdout.split(/\r?\n/).filter(s => /^-?\d+,/.test(s)).map(s => s.split(',').map(Number));
  if (!rows.length || rows.some(([t], i) => !Number.isSafeInteger(t) || i && t <= rows[i-1][0])) {
    throw Error('视频帧时间戳缺失或倒序，无法精确切片');
  }
  return rows;
};
export const at = (media, i) => (media.pts[i] - media.pts[0]) * media.tick;
export function nearest(media, t) {
  let lo = 0, hi = media.pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (at(media, mid) <= t) lo = mid; else hi = mid;
  }
  return Math.abs(t - at(media, lo)) <= Math.abs(at(media, hi) - t) ? lo : hi;
}

// Historical projects may retain the source and V1 without the analysis
// checkpoint. Reading presentation timestamps does not run shot detection.
export async function sourceTimeline(file) {
  const info = await probe(file);
  const v = video(info), a = audio(info);
  if (!v) throw Error('原片没有视频流');
  const rows = await frames(file), pts = rows.map(r => r[0]);
  const tick = ratio(v.time_base);
  const last = pts.at(-1);
  const streamTail = Number(v.duration_ts) - (last - pts[0]);
  const tail = streamTail > 0 && streamTail <= (rows.at(-1)[1] || Infinity) ? streamTail : rows.at(-1)[1] || last - pts.at(-2);
  if (!(tick > 0 && tail > 0)) throw Error('无法确认末帧终点');
  pts.push(last + tail);
  const origin = pts[0] * tick, duration = (pts.at(-1) - pts[0]) * tick;
  return {
    pts, tick, origin, duration, count: rows.length, timeBase: v.time_base, fps: v.avg_frame_rate,
    vfr: pts.slice(1).some((p,i) => Math.abs((p-pts[i]) - (pts[1]-pts[0])) > 1),
    width:v.width, height:v.height, rotation:v.side_data_list?.find(s => s.rotation != null)?.rotation || Number(v.tags?.rotate || 0),
    audio: !!a, audioOffset: a ? (Number(a.start_time) || 0) - origin : null,
    formatStart: Number(info.format.start_time) || 0, candidates: [], pauses: [],
  };
}

export async function inspectSource(file, cwd) {
  const m=await sourceTimeline(file);
  const a=m.audio;
  const args = ['-i',file,'-vf',"setpts=PTS-STARTPTS,scale=192:-2,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=luminance.log,select='gt(scene,0.065)',metadata=print:key=lavfi.scene_score:file=scenes.log"];
  if (a) args.push('-af','asetpts=PTS-STARTPTS,silencedetect=n=-38dB:d=0.28,ametadata=print:file=pauses.log');
  await ff([...args,'-f','null','-'],cwd);
  const raw = await fs.readFile(path.join(cwd,'scenes.log'),'utf8');
  for (const match of raw.matchAll(/pts_time:([\d.e+-]+)\s+lavfi.scene_score=([\d.]+)/g)) {
    const frame = nearest(m, Number(match[1]));
    if (frame && frame < m.count) m.candidates.push({ frame, time: at(m, frame), score: Number(match[2]) });
  }
  // Locate fades where there is no hard inter-frame jump. Cut at the first frame after the darkest plateau.
  const levels = await fs.readFile(path.join(cwd,'luminance.log'),'utf8');
  const y = Array.from(levels.matchAll(/YAVG=([\d.]+)/g), x=>Number(x[1]));
  const flank=Math.max(3,Math.round(ratio(m.fps)*0.4));
  for (let i=flank;i<Math.min(y.length,m.count)-flank;i++) {
    if (y[i]>24 || y[i]>y[i-1] || y[i]>=y[i+1] || y[i-flank]-y[i]<22 || y[i+flank]-y[i]<22) continue;
    const rise=Math.max(2,Math.round(flank/3));
    if (y[i+rise]-y[i]<6 || y[i-rise]-y[i]<6) continue;
    const frame=i+1;
    if (!m.candidates.some(c=>Math.abs(c.frame-frame)<=flank/2)) {
      m.candidates.push({frame,time:at(m,frame),score:0.25,transition:'淡出后淡入',luma:y[i]});
    }
  }
  m.candidates.sort((a,b)=>a.frame-b.frame);
  if (a) {
    const log = await fs.readFile(path.join(cwd,'pauses.log'),'utf8');
    m.pauses = Array.from(log.matchAll(/silence_start=([\d.]+)[\s\S]*?silence_end=([\d.]+)/g),
      x => [Number(x[1]) + m.audioOffset, Number(x[2]) + m.audioOffset]);
    m.silent = /silence_start=0(?:\D|$)/.test(log) && !log.includes('silence_end=');
  }
  return m;
}

const stamp = s => s.replace(',', '.').split(':').reduce((sum,n) => sum * 60 + Number(n), 0);
export async function transcribe(file, cwd, m, language='auto') {
  if (!m.audio) return { status:'无音轨', lines:[] };
  if (m.silent) return { status:'静音', lines:[] };
  const model = path.resolve(process.env.RECON_WHISPER_MODEL || '.runtime/whisper-base.bin');
  if (!existsSync(model)) return { status:'未配置本地转录', lines:[] };
  const link = path.join(cwd, 'speech.bin');
  try {
    if (!existsSync(link)) await fs.link(model, link).catch(() => fs.copyFile(model, link));
    await fs.rm(path.join(cwd,'speech.srt'),{force:true});
    await ff(['-i',file,'-vn','-af','aresample=16000,whisper=model=speech.bin:language='+language+':use_gpu=false:queue=25:destination=speech.srt:format=srt','-f','null','-'],cwd);
    const raw = await fs.readFile(path.join(cwd,'speech.srt'),'utf8');
    const lines = Array.from(raw.replaceAll('\r','').trim().split(/\n\n+/), block => {
      const [,timing,...body] = block.split('\n');
      if (!timing?.includes(' --> ')) return null;
      const [s,e] = timing.split(' --> ').map(stamp);
      return { start: Math.max(0,s+m.audioOffset), end: Math.min(m.duration,e+m.audioOffset),
        text:body.join(' ').trim(), speaker:'待辨认', kind:'待核', source:'Whisper', review:true };
    }).filter(l => l && l.text && l.end > l.start);
    const cue = l => /^(?:\([^)]*\)|\[[^\]]*\]|[♪♫]+)$/.test(l.text);
    const effects = lines.filter(cue);
    const words = lines.filter(l=>!cue(l));
    return { status:words.length ? 'Whisper 初稿' : '未识别到人声，待核', lines:words, effects };
  } catch { return { status:'本地转录失败，检查 FFmpeg whisper 滤镜与权重', lines:[] }; }
  finally { await fs.rm(link,{force:true}).catch(()=>{}); }
}

// Seek with a preroll. Preserve stream timestamps until the source PTS trim, then rebase both tracks together.
export async function cut(file, m, first, end, dest, proxy = false) {
  if (!Number.isInteger(first) || !Number.isInteger(end) || first < 0 || end <= first || end > m.count) throw Error('切片帧范围无效');
  const start = at(m,first), stop = at(m,end), duration = stop-start;
  const seek = Math.max(0, m.origin + start - m.formatStart - 2);
  const args = ['-copyts','-ss',sec(seek),'-i',file,'-map','0:v:0','-vf',
    'trim=start_pts='+m.pts[first]+':end_pts='+m.pts[end]+',setpts=PTS-STARTPTS,'+
    (proxy ? 'scale=480:-2' : 'pad=ceil(iw/2)*2:ceil(ih/2)*2'),
    '-fps_mode','passthrough','-enc_time_base',m.timeBase,'-c:v','libx264','-pix_fmt','yuv420p',
    ...(m.vfr ? ['-bf','0'] : []),
    '-threads','3','-preset','veryfast','-crf',proxy ? '26' : '17'];
  if (m.audio) args.push('-map','0:a:0','-af',
    'atrim=start='+sec(m.origin+start)+':end='+sec(m.origin+stop)+',asetpts=PTS-('+sec(m.origin+start)+')/TB,aresample=async=1:first_pts=0,apad=whole_dur='+sec(duration),
    '-c:a','aac','-b:a',proxy?'96k':'160k');
  const tmp = dest + '.tmp.mp4';
  try {
    await ff([...args,'-t',sec(duration),'-movflags','+faststart',tmp]);
    const info = await probe(tmp), v = video(info), a = audio(info);
    const rows = await frames(tmp);
    const tolerance = Math.max(0.002, m.tick, ratio(v.time_base));
    if (rows.length !== end-first || rows.some(([t],i) => Math.abs(t*ratio(v.time_base) - (at(m,first+i)-start)) > tolerance)
        || Math.abs(Number(v.duration)-duration) > Math.max(tolerance, at(m,end)-at(m,end-1)) + 0.001
        || m.audio && (!a || Math.abs(Number(a.duration)-duration) > 0.06 || Math.abs(Number(a.start_time)) > 0.04)) {
      const wrong=rows.findIndex(([t],i) => Math.abs(t*ratio(v.time_base) - (at(m,first+i)-start)) > tolerance);
      throw Error('导出校验失败，帧数 '+rows.length+'/'+(end-first)+'，首个异常帧 '+wrong+'，时长 '+v.duration+'/'+duration+'，音轨 '+(a?.duration||'无'));
    }
    await fs.rename(tmp,dest);
    return { frames:rows.length, videoDuration:Number(v.duration), audioDuration:a ? Number(a.duration) : null };
  } finally { await fs.rm(tmp,{force:true}); }
}

export async function still(file, m, frame, dest, width = 480) {
  await ff(['-ss',sec(Math.max(0,m.origin-m.formatStart + at(m,frame) - m.tick/3)),'-i',file,
    '-frames:v','1','-vf','scale='+width+':-2','-threads','1',dest]);
  await fs.access(dest);
}
