import { describe, expect, it } from 'vitest';
import { parseMediaReferences, prepareMediaSubmission, renderMediaReferences } from '../shared/mediaReferences';

describe('shared media submission references', () => {
  it('separates Latin words after numbered Chinese canvas markers without changing English or API identifiers', () => {
    const value = '@图片2Charles ＠视频14Intro @音频1Voice @图3Action @Image2Charles https://example.com/@图片7abc';
    expect(parseMediaReferences(value,'canvas').map(ref=>ref.text)).toEqual(['@图片2','＠视频14','@音频1','@图3']);
    expect(parseMediaReferences('@Image2Charles','api')).toEqual([]);
    for (const syntax of ['editor','api'] as const)
      expect(parseMediaReferences('@视频14Intro',syntax)).toEqual([]);
  });
  it('normalizes mixed historical spellings without changing roles or dialogue', () => {
    const prompt = '@参考图片1 是张三，张三使用 ＠音频1。@图片2 是小红，参考 @video1 的动作。@Image3 是李四，使用 @audio2。三人说：欢迎。';
    expect(renderMediaReferences(prompt)).toBe('@Image1 是张三，张三使用 @Audio1。@Image2 是小红，参考 @Video1 的动作。@Image3 是李四，使用 @Audio2。三人说：欢迎。');
  });
  it('keeps 1 and 10 separate and normalization is idempotent', () => {
    const result = renderMediaReferences('@图10 @图1 @[ref_0.jpg] @[ref_video_2] @[ref_audio]');
    expect(result).toBe('@Image10 @Image1 @Image1 @Video2 @Audio1');
    expect(renderMediaReferences(result)).toBe(result);
  });
  it('does not interpret English names, emails or longer identifiers as media tokens', () => {
    const text = '@ImageSomething @Audio @VideoPlayer user@Image1.com @Image1abc @Audio2_suffix';
    expect(parseMediaReferences(text)).toEqual([]);
    expect(renderMediaReferences(text)).toBe(text);
  });
  it.each(['@Image0', '@Audio3', '@Video1', '@Image9007199254740992'])('rejects missing reference %s without dropping assets', token => {
    expect(() => prepareMediaSubmission(token, { images:['i'], videos:[], audios:['a','b'] })).toThrow('没有对应素材');
  });
  it('preserves media order, duplicates and inputs while copying arrays', () => {
    const assets = { images:['i2','i1','i1'], videos:['v2','v1'], audios:['a2','a1'] };
    const result = prepareMediaSubmission('@参考图片3使用@音频2，参考@视频1', assets);
    expect(result.prompt).toBe('@Image3使用@Audio2，参考@Video1');
    expect(result.images).toEqual(assets.images);
    expect(result.videos).toEqual(assets.videos);
    expect(result.audios).toEqual(assets.audios);
    expect(result.images).not.toBe(assets.images);
    expect(result.audios).not.toBe(assets.audios);
    expect(assets.audios).toEqual(['a2','a1']);
  });
  it('leaves legacy placeholders for channel-specific numbering and supports separate frames', () => {
    expect(prepareMediaSubmission('@[ref_1] @Image2', {images:[],videos:[],audios:[]}, 2).prompt).toBe('@[ref_1] @Image2');
    expect(renderMediaReferences('@[ref_1]', { index: ref => Number(ref.rawIndex) || 1 })).toBe('@Image1');
    expect(renderMediaReferences('@[ref_1]')).toBe('@Image2');
  });
});

describe('editor submission vs channel rendering', () => {
  const media = {images:['portrait','background'],videos:['move'],audios:['voice']};
  it('protects URLs, email and filenames during both passes', () => {
    const text = 'https://example.org/@Image99?x=参考音频2 user@Audio2.org 图片2.png 视频3.mp4 音频1.wav';
    const result = prepareMediaSubmission(text+' 图A@IMAGE2 ＠1 @参考音频1 @vIdEo1',media,0,true);
    expect(result.prompt).toBe(text+' 图A@Image2 @Image1 @Audio1 @Video1');
    expect(renderMediaReferences(result.prompt)).toBe(result.prompt);
  });
  it('does not introduce unvalidated aliases on a second pass for API clients', () => {
    const prompt = 'A@IMAGE99 B@图片9 @VIDEO77';
    expect(renderMediaReferences(prepareMediaSubmission(prompt,media).prompt)).toBe(prompt);
    expect(()=>prepareMediaSubmission(prompt,media,0,true)).toThrow('没有对应素材');
  });
  it('does not turn an explicitly labelled numbered title into another reference', () => {
    expect(renderMediaReferences('图片2 @Image1 与音频2 @Audio1')).toBe('图片2 @Image1 与音频2 @Audio1');
    expect(renderMediaReferences('音频2的音色')).toBe('音频2的音色');
  });
  it.each(['canvas','editor','adapter','api'] as const)('only parses explicit markers in %s headings', syntax => {
    const title = '【参考视频2】参考图片3 参考音频1 [ref_0] [ref_video_2]\n视频 2：图片1 和音频3，图片0 视频10 音频 12。';
    expect(parseMediaReferences(title,syntax)).toEqual([]);
    const markers = '@图片1 ＠视频2 @音频3 @参考图片1 @参考视频2 @参考音频3 @[ref_0.jpg] @2';
    expect(parseMediaReferences(title + markers,syntax).map(ref=>ref.text)).toEqual(markers.split(' '));
    expect(renderMediaReferences(title + markers)).toBe(title + '@Image1 @Video2 @Audio3 @Image1 @Video2 @Audio3 @Image1 @Image2');
  });
});
