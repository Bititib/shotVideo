import { defaultRoutingLimits, type ModelInputLimits } from './modelRouting.js';

// https://snumom.com/docs/wan-3.0.html — only documented native image models.
const profiles = new Map<string, [number, string[], string]>([
  ['midjourney-mj-v8.2',[5,['1080p'],'wide']],
  ['Image-nano-banana-2',[5,['1080p'],'standard']],
  ['GPT-image-2',[5,['1080p'],'standard']],
  ['Image-nano-banana-pro',[5,['1080p'],'standard']],
  ['seedream_5.5',[9,['1080p','2K'],'wide']],
  ['seedream-5-0-pro',[5,['1080p'],'wide']],
  ['GPT Image 2.6 Sunburst',[10,['2K'],'wide']],
  ['gpt-image-2.5-flare',[5,['2K'],'standard']],
  ['gpt-image-2.5-sunburst',[5,['2K'],'portrait']],
  ['gpt-image-2.6-flare-xhigh',[15,['2K'],'wide']],
]);
export function snumomImageLimits(model:string): ModelInputLimits | undefined {
  const p = profiles.get(model);
  if (!p) return;
  const [maxImages,resolutions,format] = p;
  const ratios = ['16:9','9:16','4:3','3:4'];
  if (format !== 'portrait') ratios.unshift('1:1');
  if (format === 'wide') ratios.push('21:9');
  return {...defaultRoutingLimits(),maxImages,resolutions:[...resolutions],ratios};
}
export function validateSnumomImage(model:string,l:ModelInputLimits) {
  const profile=snumomImageLimits(model);
  if (!profile || !l.resolutions.length || !l.ratios.length || l.maxImages>profile.maxImages ||
      l.maxOutputs!==1 || l.outputsPerTask || l.qualities.length || l.firstFrame || l.lastFrame ||
      l.maxVideos || l.maxAudios || l.ratios.some(r=>!profile.ratios.includes(r)) ||
      l.resolutions.some(r=>!profile.resolutions.includes(r))) throw new Error('snumom 图片规格超出该型号支持范围，每次仅一张，不支持视频、音频、首尾帧或质量参数');
}
export function snumomImagePayload(model:string,prompt:string,ratio:string,resolution:string,images:string[]) {
  const limits=snumomImageLimits(model);
  if (!limits || !limits.ratios.includes(ratio) || !limits.resolutions.includes(resolution) || images.length>limits.maxImages)
    throw new Error('snumom 图片型号、画幅、分辨率或参考图数量不符合规格');
  return {model,prompt,ratio,resolution,...(images.length ? {image_urls:images} : {})};
}
