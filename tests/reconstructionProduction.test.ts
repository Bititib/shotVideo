import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { prepareProductionPlan } from '../server/reconstruction-demo/production.mjs';
import { createStore } from '../server/reconstruction-demo/store.mjs';
import { matchingSources } from '../server/reconstruction-demo/asset-frame.mjs';

const material = () => ({
  delivery:true, characters:[{id:'a',kind:'person',name:'小林',appearance:'白衬衫'}],
  shots:[
    {id:'01',characters:['a'],title:'等待',scene:'街道',shotSize:'全景',camera:'无法识别'},
    {id:'02',characters:['a'],title:'微笑',scene:'街道',shotSize:'近景',action:'小林微笑'},
  ],
});
const delivery = () => ({
  version:6, shots:material().shots,
  parts:[{timeline:[{id:'01a',sourceId:'01'},{id:'01b',sourceId:'01'},{id:'02'}],
    text:'【连续分镜】\n0.0–1.1｜S01a 等待\n35mm，远景，逆光。\n0–1秒 小林背靠石墙。\n1.1–3｜S01b\n起身向前走。\n3-4秒|S02\n50mm 小林微笑。\n【声音与防穿帮】\n不要读我',
    writing:{shots:[{id:'01a',description:'已弃用的描述'}]}}],
});

describe('production inputs shared by assets, frames and video', () => {
  it('joins split cues by ID, keeps the opening paragraph after a heading, and ranks a clear close-up', () => {
    const plan=prepareProductionPlan(material(),delivery());
    expect(plan.shots[0].framePrompt).toBe('等待\n35mm，远景，逆光。');
    expect(plan.shots[0].videoPrompt).toContain('起身向前走。');
    expect(plan.shots[0].camera).toBe('auto');
    expect(plan.shots[1].videoPrompt).toBe('50mm 小林微笑。');
    expect(matchingSources(plan,'a')[0].id).toBe('02');
    plan.characters[0].referenceShotId='01';
    expect(matchingSources(plan,'a').map((s:any)=>s.id)).toEqual(['01']);
    plan.characters[0].referenceShotId='02';
    plan.shots[1].characters=[];
    expect(matchingSources(plan,'a').map((s:any)=>s.id)).toEqual(['01']);
  });

  it('refreshes only the edited source and honors manual text, split timing and existing user bindings', () => {
    const old=delivery(), plan=prepareProductionPlan(material(),old);
    plan.shots[1].videoPrompt='用户微调运镜';
    plan.shots[0].characters=[];
    plan.shots.push({...plan.shots[0],id:'01_2',videoPrompt:'连续镜头的第 2/2 段。\n旧稿'});
    const newer={...old,version:7,shots:[{...old.shots[0],manualPrompt:'手改逆光，保持手部动作'},old.shots[1]]};
    const next=prepareProductionPlan(plan,newer,old);
    expect(next.shots[0]).toMatchObject({framePrompt:'手改逆光，保持手部动作',videoPrompt:'手改逆光，保持手部动作',characters:[]});
    expect(next.shots[1].videoPrompt).toBe('用户微调运镜');
    expect(next.shots[2].videoPrompt).toBe('连续镜头的第 2/2 段。\n手改逆光，保持手部动作');
    expect(prepareProductionPlan(next,newer)).toBe(next);
  });

  it('opens old deliveries read-only, then retains user changes on version updates and long manual prompts',async()=>{
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'recon-production-'));
    const db=createStore(dir);
    try {
      const id=db.create('demo','');
      const raw=JSON.stringify(material());
      db.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(raw,id);
      const save=db.sql.prepare('INSERT INTO delivery_versions(project,version,body) VALUES(?,?,?)');
      save.run(id,6,JSON.stringify(delivery()));
      const p=db.project(id).plan;
      expect(db.sql.prepare('SELECT plan FROM projects WHERE id=?').get(id).plan).toBe(raw);
      const scene=p.characters.find((c:any)=>c.kind==='scene');
      db.removeCharacter(id,scene.id);
      const update={kind:'person',name:'阿林',appearance:'蓝外套',shotIds:['02']};
      expect(()=>db.updateCharacter(id,'a',{...update,referenceShotId:'01'})).toThrow('原片参考镜头');
      db.updateCharacter(id,'a',{...update,referenceShotId:'02'});
      expect(db.project(id).plan.characters[0].referenceShotId).toBe('02');
      const prompt='新提示词'.repeat(1400);
      save.run(id,7,JSON.stringify({...delivery(),version:7,shots:[{...material().shots[0],manualPrompt:prompt},material().shots[1]]}));
      const state=db.project(id);
      expect(state.plan.characters.map((r:any)=>r.name)).toEqual(['阿林']);
      expect(state.plan.shots[0]).toMatchObject({characters:[],videoPrompt:prompt,framePrompt:prompt});
      const task=db.enqueue(id,'frame','01',{prompt,requestKey:'new-prompt-text-0001'});
      expect(db.project(id).assets.frame['01'].id).toBe(task);
      expect(db.project(id).assets.frame['01'].input.prompt).toBe(prompt);
      expect(db.project(id).taskCount).toBe(1);
    } finally {
      db.sql.close();
      await fs.rm(dir,{recursive:true,force:true});
    }
  });

  it('uses category-specific image prompts and carries edited settings through a structured video prompt',async()=>{
    const {buildReconstructionImagePayload:image,buildReconstructionVideoPayload:video}=await import('../server/routes/videoReconstruction');
    for (const [assetKind,term] of [['scene','空镜'],['product','包装'],['prop','道具'],['person','定妆']]) {
      const p=image({modelId:'local',kind:'role',assetKind,prompt:'青色',roleName:'测试',referenceImages:['upload']});
      expect(p.prompt).toContain(term);
      expect(p.reference_images).toEqual(['upload']);
      expect(p.prompt).toContain('青色');
    }
    const linkedAssets=[{name:'站台',kind:'scene',appearance:'绿色顶棚'}];
    const f=image({modelId:'local',kind:'frame',prompt:'慢推',linkedAssets,referenceImages:['green','source'],attachedRoleNames:['站台'],hasOriginalFrame:true});
    expect(f.prompt).toContain('绿色顶棚');
    expect(f.reference_images).toEqual(['green','source']);
    const v=video({modelId:'local',prompt:'镜头1 ｜ 缓慢推近',frameDataUrl:'locked',linkedAssets});
    expect(v.prompt).toContain('绿色顶棚');
    expect(v.prompt).toContain('镜头1 ｜ 缓慢推近');
    expect(v.reference_images).toEqual(['locked']);
  });
});
