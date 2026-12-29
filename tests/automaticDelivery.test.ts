import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createWorker } from '../server/reconstruction-demo/worker.mjs';
import { createStore } from '../server/reconstruction-demo/store.mjs';
import { ffmpeg } from '../server/reconstruction-demo/media.mjs';
import { inspectSource, cut, nearest, at, transcribe } from '../server/reconstruction-demo/precision-media.mjs';
import { windows, assembleAnalysis, validateBatch, storyGroups, draftPart, checkPart } from '../server/reconstruction-demo/story.mjs';

const media=(n:number)=>({count:n,pts:Array.from({length:n+1},(_,i)=>i*1001+90),tick:1/30000,
  origin:90/30000,duration:n*1001/30000,audio:true,pauses:[],candidates:[] as any[]});
const range=(n:number)=>({start:0,end:n,left:0,right:n});
describe('automatic delivery',()=>{
  it('keeps all 246 shots, accepts overlapping context and does not fill holes',()=>{
    const m=media(2460);
    m.candidates=Array.from({length:245},(_,i)=>({frame:(i+1)*10,time:at(m,(i+1)*10),score:0.45}));
    const ranges=windows(m);
    expect(ranges.length).toBeGreaterThan(10);
    expect(ranges[1].left).toBeLessThan(ranges[0].end);
    const a=assembleAnalysis(m,ranges.map(range=>({range,transport:'local'})),{status:'无音轨',lines:[]});
    expect(a.shots.length).toBe(246);
    expect(a.shots.at(-1).endFrame).toBe(m.count);
    const r=ranges[0];
    expect(validateBatch(m,r,{shots:a.shots.slice(0,21)})).toContain('批次末端');
    expect(validateBatch(m,r,{shots:a.shots.slice(0,22)})).toBe('');
    expect(validateBatch(m,r,{shots:[a.shots[0],a.shots[2]]})).toContain('缺口');
    expect(validateBatch(m,r,{shots:[a.shots[0],a.shots[0]]})).toContain('重复');
    expect(validateBatch(m,r,{shots:[{start:0,end:at(m,r.end)}]})).toContain('强切点');
  });
  it('keeps audio separate from OCR, maps one utterance across shots, preserves tags and original spans',()=>{
    const m=media(120);
    const raw={shots:[{start:0,end:at(m,60)},{start:at(m,60),end:m.duration}],
      utterances:[{start:0.3,end:3.5,text:'invented'}],screenText:[{start:1,text:'NOT SPEECH'}]};
    const a=assembleAnalysis(m,[{range:range(120),data:raw,transport:'keyframes'}],
      {status:'Whisper 初稿', lines:[{start:0.3,end:3.5,text:'One sentence.',speaker:'A'}]});
    expect(a.lines.map((l:any)=>l.shotIds)).toEqual([['01','02']]);
    expect(a.lines[0].text).toBe('One sentence.');
    const group={first:1,last:2,bindings:'@图片1 A\n@网站1 B'};
    const p=draftPart(a,group,2,{limit:30,aspectRatio:'16:9'});
    expect(p.conflict).toContain('至少需要');
    expect(p.text.split('One sentence.')).toHaveLength(2);
    expect(p.text).not.toContain('NOT SPEECH');
    expect(p.text).toContain('延续');
    expect(checkPart(p,a)).toEqual([]);
    expect(checkPart({...p,text:p.text.replace('@图片1','@图片2')},a).join()).toContain('绑定表');
    expect(checkPart({...p,text:p.text.replace('One sentence.','New')},a).join()).toContain('锁定对白');
    const moved=p.text.replace('“One sentence.”','')+'\nA “One sentence.”';
    expect(checkPart({...p,text:moved},a).join()).toContain('起始原镜');
    expect(p.firstFrame).toBe(0);expect(p.endFrame).toBe(120);
    const changed={...p,text:p.text.replace(/0\.000–([\d.]+)｜S01/,'0.000–0.300｜S01a\n0.300–0.700｜S01b\n0.700–$1｜S01c')};
    expect(checkPart(changed,a)).toEqual([]);
    expect(changed.timeline.filter((s:any)=>s.sourceId==='01')).toHaveLength(3);
    expect(storyGroups(a,m,4,[{firstShot:2,lastShot:2,cutReason:'invalid'}])[0].first).toBe(1);
    const long={...a,shots:[{...a.shots[0],end:120,endFrame:3600}]};
    expect(storyGroups(long,{...m,duration:120},30,null)).toHaveLength(1);
  });
  it('keeps two speakers in a shot and discards context only transcripts from adjacent batches',()=>{
    const m=media(120), middle=at(m,60);
    const first={start:0.2,end:0.9,speaker:'甲',text:'你好。',review:false};
    const second={start:1.1,end:2.6,speaker:'乙',text:'请进。',review:false};
    const batches=[{...range(120),end:60},{...range(120),start:60}].map(r=>({
      range:r,transport:'音视频与切点前后帧',
      data:{shots:[{start:at(m,r.start),end:at(m,r.end)}],utterances:[first,second],
        screenText:[{start:0.2,end:middle,text:'字幕改写'}]}
    }));
    const a=assembleAnalysis(m,batches,{status:'未配置本地转录',lines:[]});
    expect(a.lines.map((l:any)=>l.speaker)).toEqual(['甲','乙']);
    expect(a.shots[0].utteranceIds).toEqual(['U01','U02']);
    expect(a.shots[1].utteranceIds).toEqual(['U02']);
    expect(a.screenText).toHaveLength(1);
  });
  it('requires the original and resumes failed steps with the same task id',async()=>{
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'delivery-retry-'));
    const db=createStore(dir);
    try {
      const id=db.create('retry');
      const input={automatic:true,analysisModel:'mock-local',requestKey:'original-required-test'};
      expect(()=>db.enqueue(id,'analysis','main',input)).toThrow(/原片/);
      await fs.writeFile(path.join(dir,id,'source.mp4'),'test');
      const task=db.enqueue(id,'analysis','main',input);
      db.sql.prepare("UPDATE tasks SET status='failed' WHERE id=?").run(task);
      const retry={...input,requestKey:'restart-existing-job'};
      expect(()=>db.enqueue(id,'analysis','main',{...retry,goal:55})).toThrow(/原分析设置/);
      expect(db.enqueue(id,'analysis','main',retry)).toBe(task);
      expect(db.project(id).analysis.status).toBe('queued');
    } finally {db.sql.close();await fs.rm(dir,{recursive:true,force:true});}
  });
  it('verifies PTS on VFR and handles a silent track independently',async()=>{
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'delivery-vfr-'));
    try {
      const source=path.join(dir,'source.mp4');
      await ffmpeg(['-f','lavfi','-i','testsrc2=size=128x128:rate=30:duration=3','-f','lavfi','-i','anullsrc=r=48000:cl=stereo',
        '-vf',"select='if(lt(t,1),1,not(mod(n,3)))'",'-fps_mode','vfr','-t','3','-c:a','aac',source]);
      const m=await inspectSource(source,dir);
      expect(m.vfr).toBe(true);
      expect((await transcribe(source,dir,m)).status).toBe('静音');
      const end=nearest(m,2.5);
      const r=await cut(source,m,8,end,path.join(dir,'sample.mp4'));
      expect(r.frames).toBe(end-8);
      expect(r.audioDuration).toBeCloseTo(at(m,end)-at(m,8),1);
    } finally {await fs.rm(dir,{recursive:true,force:true});}
  });
  it('does not replay an uncertain automatic model submission after restart',async()=>{
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'delivery-resume-'));
    const db=createStore(dir), requestModel=vi.fn();
    const worker=createWorker(db,{requestModel});
    try {
      const id=db.create('resume');
      await fs.writeFile(path.join(dir,id,'source.mp4'),'test');
      const task=db.enqueue(id,'analysis','main',{automatic:true,analysisModel:'mock-local',requestKey:'resume-automatic-submit'});
      db.sql.prepare("UPDATE tasks SET status='running' WHERE id=?").run(task);
      db.sql.prepare("INSERT INTO precision_steps(task,phase,status) VALUES(?,?,'sending')").run(task,'B1');
      worker.start();
      expect(db.project(id).analysis.status).toBe('needs_review');
      expect(requestModel).not.toHaveBeenCalled();
      expect(()=>db.enqueue(id,'analysis','main',{automatic:true,analysisModel:'mock-local',requestKey:'new-automatic-submit'})).toThrow(/回执/);
    } finally {worker.stop();await worker.idle();db.sql.close();await fs.rm(dir,{recursive:true,force:true});}
  });
});
