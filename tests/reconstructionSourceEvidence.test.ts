import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { ffmpeg } from '../server/reconstruction-demo/media.mjs';
import { at, inspectSource } from '../server/reconstruction-demo/precision-media.mjs';
import {
  evidenceFields, mergeReview, professionalPrompt, reviewCandidates, reviewFrames, reviewPrompt,
} from '../server/reconstruction-demo/source-evidence.mjs';

const base = {
  id:'01', action:'两人在窗边交谈', shotSize:'全景', camera:'固定机位', scene:'餐馆',
  angle:'平视', composition:'二人隔桌相对', lighting:'右侧来光', focus:'桌面', stateIn:'相对而坐', stateOut:'继续交谈',
  start:5, end:7, characters:['A'], caption:'你好', speaker:'A',
};
const cells = [
  {shotId:'01',frame:50,image:1,time:5,offset:0},
  {shotId:'01',frame:69,image:2,time:6.9,offset:1.9},
  {shotId:'02',frame:70,image:3,time:7,offset:0},
];
const row = {id:'01',frameRefs:[1],evidence:'左侧人物握着杯子',hand:'左侧人物右手握杯'};

describe('professional source evidence', () => {
  it('keeps photographic facts and monotone shot-relative beats, never model timing, audio, or invented measurements', () => {
    const valid = {composition:'  两人  对坐 ', cameraHeight:'与坐姿人眼齐平', beats:'0秒 起手；0.42秒 停住',propState:'桌边的纸杯仍在原处'};
    expect(evidenceFields({...valid,id:'02',start:1,scene:'街道',camera:'慢推',caption:'重写',audio:'配乐',
      angle:'仰拍 30°', lighting:'白光约5600K',focus:'50mm',stateIn:'未知',transition:null,
      hand:['右手'],gaze:'@图片1',emotion:'  ',continuityNote:'具体动作待核'},1.2))
      .toEqual({...valid,composition:'两人 对坐'});
    for (const beats of ['0.5秒 起手；0.1秒 放下','0.5秒 起手；0.5秒 放下','2.3秒 放下','-1秒 起手','未知',[],null]) {
      expect(evidenceFields({beats,cameraHeight:'离地约1.4m'},1.5)).toEqual({});
    }
    for (const field of ['n','angle','cameraHeight','lighting','hand','stateIn','propState','continuityNote','beats']) {
      expect(professionalPrompt).toContain(field);
    }
  });

  it('ranks complex actions and fine details, bounds standard review, and skips already checked or routine shots', () => {
    const actions = ['窗前有人说话','人物逆光','手指点击屏幕','手写商品名','递给同伴一张便签'];
    const shots = actions.map((action,i)=>({...base,id:String(i+1),action}));
    const missing = {...base,id:'6',composition:'',angle:''};
    const reviewed = {...base,id:'7',action:'手持商品包装',hdReview:{status:'reviewed'}};
    const all=[...shots,missing,reviewed];
    const standard = reviewCandidates(all,'standard');
    expect(standard).toEqual(shots.slice(2));
    expect(standard[0]).toBe(shots[2]);
    expect(reviewCandidates(all,'professional')).toEqual([...shots.slice(1),missing]);
    expect(reviewCandidates(all,'quick')).toEqual([]);
    expect(reviewCandidates([{...base,action:'按原片构图与动作复现，具体动作待核。'}],'standard')).toHaveLength(1);
  });

  it('sends only image references and missing field names, and fills only supported blanks', () => {
    const shot={...base,action:'人物举起旧品牌饮料',hand:''};
    const prompt = reviewPrompt([shot],cells.slice(0,2));
    expect(prompt).not.toContain('旧品牌');
    expect(prompt).not.toContain('你好');
    const payload=JSON.parse(prompt.split('\n输入数据\n')[1]);
    expect(payload.shots[0].missing).toContain('hand');
    expect(payload.shots[0].missing).not.toContain('lighting');
    expect(payload.cells).toEqual(cells.slice(0,2));
    mergeReview([shot],{shots:[{...row,characters:['B'],camera:'向前移动',start:42,end:43,caption:'改词',speaker:'B',
      lighting:'左侧来光', action:'修改动作',audio:'假声音',beats:'0秒 假拍',transition:'淡出',cameraHeight:'1.2米'}]},cells);
    expect(shot).toEqual({...base,action:'人物举起旧品牌饮料',hand:row.hand,
      hdReview:{status:'reviewed',fields:['hand'],evidence:row.evidence,frames:[50]}});
  });

  it('rejects missing, duplicate, mistyped and cross-shot image references without replacing source facts', () => {
    for (const shots of [[],[row,row],[{...row,id:1}],[{...row,id:'99'}],[{...row,evidence:'未知'}],
      [{...row,frameRefs:[1,1]}],[{...row,frameRefs:[1,3]}],[{...row,frameRefs:['1']}],[{...row,frameRefs:[]}]]) {
      const current={...base};
      mergeReview([current],{shots},cells);
      expect(current).toEqual({...base,hdReview:{status:'missing',reason:expect.any(String)}});
    }
    const pair=[{...base},{...base,id:'02'}];
    mergeReview(pair,{shots:[row]},cells);
    expect(pair[0]).toMatchObject({hdReview:{status:'reviewed'}});
    expect(pair[1]).toMatchObject({hdReview:{status:'missing'}});
  });

  it('samples original PTS within each shot, including non-zero VFR timestamps and a one-frame cut', async () => {
    const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'source-evidence-'));
    try {
      const file=path.join(cwd,'sample.mp4');
      await ffmpeg(['-f','lavfi','-i','color=blue:s=96x64:r=6:d=2',
        '-vf',"drawbox=color=red:t=fill:enable='between(n,3,5)',setpts='PTS+3/TB+gte(N,7)'",
        '-fps_mode','passthrough','-c:v','libx264','-threads','1',file]);
      const media=await inspectSource(file,cwd);
      expect(media.pts[0]).toBeGreaterThan(0);
      expect(media.vfr).toBe(true);
      const shots = [[3,6],[6,7],[7,11]].map(([firstFrame,endFrame],i)=>({
        id:String(i+1),firstFrame,endFrame,start:at(media,firstFrame),end:at(media,endFrame),
      }));
      const sample = await reviewFrames(file,media,shots,cwd);
      expect(sample.images).toHaveLength(7);
      expect(sample.cells.map(c=>c.frame)).toEqual([3,4,5,6,7,9,10]);
      for (const [i,c] of sample.cells.entries()) {
        const shot=shots[Number(c.shotId)-1];
        expect(c.image).toBe(i+1);
        expect(c.time).toBe(at(media,c.frame));
        expect(c.offset).toBeGreaterThanOrEqual(0);
        expect(c.time).toBeLessThan(shot.end);
        const src=sample.images[i];
        expect(src).toMatch(/^data:image\/jpeg;base64,/);
        const image=sharp(Buffer.from(src.split(',')[1],'base64'));
        expect(await image.metadata()).toMatchObject({width:96,height:64,format:'jpeg'});
        const {channels}=await image.stats();
        expect(channels[c.shotId==='1'?0:2].mean).toBeGreaterThan(230);
      }
      await expect(reviewFrames(file,media,[...shots,shots[0]],cwd)).rejects.toThrow(/1 至 3/);
      await expect(reviewFrames(file,media,[shots[1],shots[0]],cwd)).rejects.toThrow(/顺序/);
      expect((await fs.readdir(cwd)).filter(f=>f.startsWith('evidence-'))).toEqual([]);
    } finally {await fs.rm(cwd,{recursive:true,force:true})}
  },18000);
});
