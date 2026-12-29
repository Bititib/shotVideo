import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assemble, ffmpeg, probe } from '../server/reconstruction-demo/media.mjs';

describe('reconstruction film assembly', () => {
  let dir: string;
  const file = (name: string) => path.join(dir, name + '.mp4');
  beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'reconstruction-film-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  async function clip(name: string, audio = false) {
    // H.264 with B-frames, and optionally a test tone. No model or network calls.
    await ffmpeg(['-f','lavfi','-i','testsrc2=s=96x64:r=24:d=2',
      ...(audio ? ['-f','lavfi','-i','sine=d=2'] : []),
      '-c:v','libx264','-c:a','aac',file(name)]);
    return file(name);
  }
  const plan = (n: number, span: number) => ({
    duration: n * span,
    shots: Array.from({length:n}, (_,i) => ({start:i*span, end:(i+1)*span, caption:''})),
  });
  function audible(from: string, start = 0) {
    const pcm = execFileSync('ffmpeg', ['-loglevel','error','-ss',String(start),'-i',from,
      '-t','0.2','-map','0:a:0','-ac','1','-f','s16le','pipe:1'], {windowsHide:true});
    expect(pcm.length).toBeGreaterThan(0);
    return pcm.some(n => n !== 0);
  }

  it('accepts a silent provider clip, empty captions and no original audio track', async () => {
    const silent = await clip('silent');
    await assemble([silent],file('film'),plan(1,2),{sourceFile:silent});
    const info = await probe(file('film'));
    expect(info.streams.map((s:any) => s.codec_name)).toEqual(['h264','aac']);
    expect(audible(file('film'))).toBe(false);
    expect((await readFile(path.join(dir,'captions.vtt'),'utf8')).trim()).toBe('WEBVTT');
  });

  it('cuts past B-frames without cumulative drift and honors mute for clips that have sound', async () => {
    const part = await clip('part',true);
    const p = plan(6,0.5);
    p.shots[1].caption = '对白';
    await assemble(Array(6).fill(part),file('film'),p,{audioMode:'mute',sourceFile:part});
    const info = await probe(file('film'));
    expect(info.streams[0].nb_frames).toBe('72');
    expect(Number(info.format.duration)).toBeCloseTo(3,2);
    expect(info.streams.some((s:any) => s.codec_name === 'mov_text')).toBe(true);
    expect(audible(file('film'))).toBe(false);
    expect(await readFile(path.join(dir,'captions.vtt'),'utf8')).toContain('00:00:00.500 --> 00:00:01.000\n对白');
    expect((await readdir(dir)).sort()).toEqual(['captions.vtt','film.mp4','part.mp4']);
  });

  it('keeps a short original soundtrack without truncating the last shot', async () => {
    const part = await clip('part');
    const source = await clip('source',true);
    const p = plan(3,1);
    p.shots[0].caption='第一镜';
    await assemble([part,part,part],file('film'),p,{sourceFile:source});
    const info = await probe(file('film'));
    expect(info.streams[0].nb_frames).toBe('72');
    expect(Number(info.format.duration)).toBeCloseTo(3,2);
    expect(audible(file('film'))).toBe(true);
    expect(audible(file('film'),2.5)).toBe(false);
  });

  it('preserves generated sound in a direct script project even when some clips have no audio', async () => {
    const part = await clip('part');
    const voiced = await clip('voiced',true);
    await assemble([part,voiced],file('film'),plan(2,1));
    expect(audible(file('film'))).toBe(false);
    expect(audible(file('film'),1.5)).toBe(true);
  });

  it('rounds fractional cuts on the full timeline and rejects genuinely short clips', async () => {
    const part = file('short');
    await ffmpeg(['-f','lavfi','-i','testsrc2=s=96x64:r=24','-frames:v','11','-c:v','libx264',part]);
    await assemble(Array(6).fill(part),file('film'),plan(6,0.475),{audioMode:'mute'});
    const info = await probe(file('film'));
    expect(Number(info.streams[0].nb_frames)).toBe(Math.round(6*0.475*24));
    await expect(assemble([part],file('invalid'),plan(1,2))).rejects.toThrow('画面时长不足');
    expect((await readdir(dir)).sort()).toEqual(['captions.vtt','film.mp4','short.mp4']);
  });
});
