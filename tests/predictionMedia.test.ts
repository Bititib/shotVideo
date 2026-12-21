import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { extract, timeline } from '../server/services/prediction.js'

it('bounds prediction windows before allocating them',()=>{
  expect(timeline(180)).toHaveLength(37)
  expect(timeline(180).at(-1)).toBe(180)
  expect(()=>timeline(180.001)).toThrow(/180/)
  expect(()=>timeline(Number.MAX_VALUE)).toThrow(/180/)
  expect(()=>timeline(4.999)).toThrow()
})

const mediaTools=['ffmpeg','ffprobe'].every(tool=>{
  try{execFileSync(tool,['-version'],{stdio:'ignore'});return true}
  catch{return false}
})

describe.skipIf(!mediaTools)('prediction media decoding',()=>{
  let dir:string
  beforeAll(()=>{dir=mkdtempSync(join(tmpdir(),'prediction-media-'))})
  afterAll(()=>{rmSync(dir,{recursive:true,force:true})})
  function clip(seconds:number,audio?:'silent'|'noise'){
    const file=join(dir,seconds+'-'+(audio||'video')+'.mp4')
    const signal=audio==='silent'?'anullsrc=r=16000:cl=mono':'anoisesrc=r=16000:a=0.2:seed=42'
    execFileSync('ffmpeg',[
      '-nostdin','-v','error','-f','lavfi','-i','color=c=blue:s=64x64:r=10:d='+seconds,
      ...(audio?['-f','lavfi','-i',signal,'-c:a','aac','-t',String(seconds)]:[]),
      '-c:v','libx264','-pix_fmt','yuv420p','-threads','1',file
    ],{timeout:15000})
    return file
  }

  it('rejects long, highly compressible input rather than truncating it',async()=>{
    await expect(extract(clip(180.1))).rejects.toThrow(/180 秒/)
  })

  it('accepts exactly five seconds with or without a silent audio stream',async()=>{
    for(const audio of [undefined,'silent'] as const){
      const {stages}=await extract(clip(5,audio))
      expect(stages.map(s=>[s.end,s.sound,s.media.length])).toEqual([[2,false,4],[5,false,10]])
    }
  })

  it('preserves real audio samples and a fractional final interval',async()=>{
    const {duration,stages}=await extract(clip(12.4,'noise'))
    expect(duration).toBeCloseTo(12.4)
    expect(stages.map(s=>[s.end,s.frameHashes.length])).toEqual([[2,4],[5,10],[10,10],[12.4,5]])
    for(const stage of stages){
      expect(stage.sound).toBe(true)
      expect(stage.media[0].type).toBe('input_audio')
      const wav=Buffer.from(stage.media[0].input_audio.data,'base64')
      expect(wav.subarray(0,4).toString()).toBe('RIFF')
      expect(wav.readUInt32LE(24)).toBe(16000)
      expect(wav.length).toBeLessThanOrEqual(44+32000*(stage.end>5?stage.end-stage.from:stage.end))
    }
  })
})
