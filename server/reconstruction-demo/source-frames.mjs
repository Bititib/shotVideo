import fs from 'node:fs/promises';
import path from 'node:path';
import { sourceTimeline, at } from './precision-media.mjs';
import { reviewFrames } from './source-evidence.mjs';

// The authenticated route supplies the original shot from V1, never a file
// path, seek time or frame number from the browser. No model invocation.
const inFlight=new Map();
const timelines=new Map();
const problem=(message,status)=>Object.assign(Error(message),{status});

async function timeline(file,dir) {
  const stat=await fs.stat(file).catch(()=>null);
  if(!stat?.isFile())throw problem('原片文件不可用，仍可查看已有镜头记录',404);
  const key=JSON.stringify([file,stat.size,stat.mtimeMs]);
  if(timelines.has(key))return timelines.get(key);
  const read=async()=>{
    const checkpoint=await fs.readFile(path.join(dir,'media.json'),'utf8').catch(()=>null);
    const saved=checkpoint && JSON.parse(checkpoint);
    if(saved?.pts?.length===saved?.count+1 && saved.tick>0)return saved;
    return sourceTimeline(file);
  };
  // Bound memory for old projects that require a timestamp scan. Never cache
  // the resulting images or put them in a public static assets directory.
  if(timelines.size>=4)timelines.delete(timelines.keys().next().value);
  const result=read().catch(err=>{timelines.delete(key);throw err;});
  timelines.set(key,result);
  return result;
}

export async function sourceFrames(file,dir,shot,media){
  const key=JSON.stringify([file,shot.id]);
  if(inFlight.has(key))return inFlight.get(key);
  if(inFlight.size>=3)throw problem('其他镜头正在取帧，请稍后再查看',429);
  const load=async()=>{
    try{
      const m=await timeline(file,dir);
      const mismatch=(frame,time)=>Number.isInteger(frame) &&
        (!Number.isFinite(at(m,frame)) || Math.abs(at(m,frame)-time)>0.002);
      if ((media?.count && m.count!==media.count) || !Number.isFinite(shot.start) ||
        !Number.isFinite(shot.end) || shot.end<=shot.start || shot.start<0 || shot.end>m.duration+0.002 ||
        mismatch(shot.firstFrame,shot.start) || mismatch(shot.endFrame,shot.end)){
        throw problem('原片与首版镜头时间不匹配，未显示其他镜头的画面',409);
      }
      const {images,cells}=await reviewFrames(file,m,[shot],path.dirname(file));
      return {shotId:shot.id,frames:cells.map(({frame,time},i)=>({
        frame,time,src:images[i],cited:shot.hdReview?.frames?.includes(frame)===true,
      }))};
    }catch(err){
      if(err.status)throw err;
      throw problem('无法按原片时间戳读取关键帧，请使用片段播放器核对',422);
    }
  };
  const lookup=load().finally(()=>inFlight.delete(key));
  inFlight.set(key,lookup);
  return lookup;
}
