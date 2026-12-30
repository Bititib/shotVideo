import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createStore} from '../server/reconstruction-demo/store.mjs';
import {getStoryDraft,saveStoryDraft,bannedHits} from '../server/reconstruction-demo/story-draft.mjs';
import {randomUUID} from 'node:crypto';
import {saveDirection} from '../server/reconstruction-demo/story-direction.mjs';
import {buildStoryAssets} from '../server/reconstruction-demo/story-assets.mjs';

let dir:string, id:string, store:ReturnType<typeof createStore>;
const read=()=>getStoryDraft(store,id);
const buildAssets=vi.fn(buildStoryAssets);
const save=(draft:any,action='save',runModel?:any)=>
  saveStoryDraft(store,id,{action,draft,modelId:'example-model'},{runModel,buildAssets});
const deliveries=()=>store.sql.prepare('SELECT body FROM delivery_versions WHERE project=? ORDER BY version').all(id);
const key=(n:number)=>String(n).padStart(2,'0');

function seed(n=2) {
  const characters=[{id:'a',name:'林',kind:'person'},{id:'b',name:'黑色SUV',kind:'product'},
    {id:'c',name:'Garlic',kind:'product'}];
  const shots=Array.from({length:n},(_,i)=>({
    id:key(i+1),title:'开盖',scene:'街角',action:'林取出蒜片',characters:['a','b','c'],props:['钥匙'],
    start:i*2,end:i*2+2,camera:'固定微推',manualPrompt:'不要读原片里的提示词',videoPrompt:'不要读这个',
  }));
  // One utterance spans both the batch boundary and a source cut.
  const at=n>16?16:1;
  const lines=[{id:'U1',shotIds:[key(at),key(at+1)],start:at*2-1,end:at*2+1,
    speaker:'林',language:'en',original:'Blood pressure?',text:'Blood pressure?'}];
  const parts=[{first:1,last:n,title:'原片剧情',start:0,end:n*2,text:'不要读原片导演稿'}];
  const write=store.sql.prepare('INSERT INTO delivery_versions(project,version,body) VALUES(?,?,?)');
  write.run(id,1,JSON.stringify({version:1,shots,lines,characters,parts}));
  const current=shots.map(s=>({...s,action:'旧版改编动作',videoPrompt:'旧版导演稿',caption:'旧对白'}));
  write.run(id,2,JSON.stringify({version:2,shots:current,lines:[],characters,parts:[]}));
  const plan={title:'本地测试',duration:n*2,delivery:true,assetSchema:1,deliveryVersion:2,shots:current,characters};
  store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan),id);
}

function response({shots,lines}:any) {
  return {shots:shots.map((s:any)=>({...s,start:0,end:999,people:['林（前期）'],title:'分享',products:['样品'],
    action:'林取出样品',scene:'餐馆',videoPrompt:'禁止回写'})),
    lines:lines.map((l:any)=>({...l,zh:'试试吗？',en:'Try it?',speaker:'店员',shotIds:['999'],start:0,end:999}))};
}

beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),'reconstruction-story-draft-'));
  store=createStore(dir);
  id=store.create('测试剧本');
  buildAssets.mockClear();
});
afterEach(()=>{store.sql.close();rmSync(dir,{recursive:true,force:true});});

function seedScenes() {
  seed(4);
  const source=JSON.parse(deliveries()[0].body);
  source.parts=[{first:1,last:2,start:0,end:4,title:'赴约'},{first:3,last:4,start:4,end:8,title:'离开'}];
  source.shots.forEach((s:any,i:number)=>{
    s.action=['林打开信封','他把信纸摊开','朋友挥手','车子驶远'][i];
    s.scene=i<2 ? '街角' : '车站';
  });
  source.lines=[
    {id:'U3',speaker:'赵',shotIds:['03','04'],start:5.1,end:7.6,text:'Bye.',language:'en'},
    {id:'U2',speaker:'林',shotIds:['02','03'],start:3.5,end:4.4,text:'Here!',language:'en'},
    {id:'U1',speaker:'赵',shotIds:['01'],start:.5,end:1.3,text:'Hi!',language:'en'},
  ];
  source.summary='两位老友相约，读信后道别。';
  store.sql.prepare('UPDATE delivery_versions SET body=? WHERE project=? AND version=1').run(JSON.stringify(source),id);
  return source;
}

describe('分场剧情剧本与可选的原片路径',()=>{
  it('原片场次包含人、物、地点与按时码排序的完整对白；镜头间的同一句不重复',()=>{
    const source=seedScenes();
    const r=read();
    expect(r.synopsis).toBe(source.summary);
    expect(r.cast).toEqual(['林']);
    expect(r.keyObjects).toEqual(expect.arrayContaining(['钥匙','黑色SUV']));
    expect(r.scenes).toEqual(r.source.scenes);
    expect(r.scenes).toEqual(r.draft.scenes);
    expect(r.scenes[0]).toMatchObject({index:0,timeRange:'00:00 – 00:04',title:'赴约',location:'街角',
      narrative:'林打开信封。他把信纸摊开',shotIds:['01','02']});
    expect(r.scenes[0].dialogues.map((l:any)=>l.display)).toEqual(['【00:00】赵：Hi!','【00:03】林：Here!']);
    expect(r.scenes[1].dialogues.map((l:any)=>l.id)).toEqual(['U3']);
  });

  it('阅读时合并相邻近重复动作，改一行不覆盖其余镜头的原始细节',async()=>{
    seed(5);
    const v1=JSON.parse(deliveries()[0].body);
    const actions=['林在笔记本键盘上快速敲击，前方放着餐巾纸','林在笔记本键盘上敲击，前方放着餐巾纸',
      '屏幕显示 Order Confirmed! 订单已确认','林将纸条放下','林离开座椅'];
    v1.shots.forEach((s:any,i:number)=>{s.action=actions[i];});
    store.sql.prepare('UPDATE delivery_versions SET body=? WHERE project=? AND version=1').run(JSON.stringify(v1),id);
    const {draft}=read();
    expect(draft.scenes[0].narrative.match(/笔记本键盘/g)).toHaveLength(1);
    draft.scenes[0].narrative=draft.scenes[0].narrative.replace('林将纸条放下','林拿起纸条');
    draft.settings.banned='纸条放下';
    const approved=await save(draft,'confirm');
    expect(approved.draft.shots.map((s:any)=>s.action)).toEqual([...actions.slice(0,3),'林拿起纸条。',actions[4]]);
    expect(approved.source.shots.map((s:any)=>s.action)).toEqual(actions);
  });

  it('original 局部追改以原片与当前台词同时入模，未选场保留手改原声',async()=>{
    seedScenes();
    const {draft}=read();
    draft.settings.language='original';
    draft.lines[0].original='Farewell.';
    draft.lines[1].original='Come here.';
    const saved=await save(draft);
    const revised=await saveStoryDraft(store,id,{action:'adapt',modelId:'m',draft:saved.draft,index:1},{
      buildAssets,runModel:async({shots,lines,markSending}:any)=>{
        expect(lines[0]).toMatchObject({original:'Bye.',current:'Farewell.'});
        markSending();
        return {shots,lines:[{id:'U3',speaker:'赵',original:'See you later.'}]};
      },
    });
    const approved=await save(revised.draft,'confirm');
    expect(approved.draft.scenes[0].dialogues[1].display).toContain('Come here.');
    expect(approved.draft.scenes[1].dialogues[0].display).toContain('See you later.');
    expect(store.project(id).plan.shots.map((s:any)=>s.caption)).toEqual(['Hi!','Come here.','See you later.','']);
  });

  it('未补说话人和动作也可幂等跳过，原稿、本机切点和未定稿草稿彼此独立',async()=>{
    const source=seedScenes();
    source.mode='local';
    source.summary='按原片 1–3 秒的构图与动作复现，具体动作待核。';
    source.shots.forEach((s:any,i:number)=>{s.action=i%2 ? '未识别画面' : source.summary;});
    source.parts[0].event=source.summary;
    source.lines[0].speaker='';
    store.sql.prepare('UPDATE delivery_versions SET body=? WHERE project=? AND version=1').run(JSON.stringify(source),id);
    const original=deliveries();
    const r=read();
    expect(r.reference.localOnly).toBe(true);
    expect(r.synopsis).toBe('');
    expect(r.source.scenes.every((s:any)=>s.narrative==='')).toBe(true);
    expect(JSON.stringify(r)).not.toMatch(/具体动作待核|构图与动作复现|未识别画面/);
    r.draft.scenes[0].narrative='在屋顶交换一封信。';
    const pending=await save(r.draft);
    const model=vi.fn();
    const skip=()=>saveStoryDraft(store,id,{action:'initialize'},{runModel:model,buildAssets});
    await skip();
    const first=store.project(id);
    expect(first.plan.screenplay).toMatchObject({version:0,confirmed:true,sourceDefault:true,settings:{language:'original'}});
    expect(first.plan.screenplay.lines[0].speaker).toBe('');
    expect(first.plan.screenplay.scenes[0].narrative).toBe('');
    expect(first.plan.shots[0].action).toBe('');
    expect(first.plan.characters.length).toBeGreaterThan(0);
    expect(read().draft).toEqual(pending.draft);
    expect(read().draft.scenes[0].narrative).toBe('在屋顶交换一封信。');
    await skip();
    expect(store.project(id).plan).toEqual(first.plan);
    expect(buildAssets).toHaveBeenCalledOnce();
    expect(model).not.toHaveBeenCalled();
    expect(deliveries()).toEqual(original);
  });

  it('仅回映改过的场次，台词时间不变，再保存草稿和直接进入制作均不改变正在使用的底稿',async()=>{
    seedScenes();
    const before=deliveries();
    const {draft}=read();
    Object.assign(draft.scenes[0],{title:'新约定',location:'车库',narrative:'林打开信封。他把信收好'});
    draft.lines[1].translations.en='Wait!';
    const approved=await save(draft,'confirm');
    const production=store.project(id).plan;
    expect(production.shots[0]).toMatchObject({title:'新约定',scene:'车库',action:'林打开信封'});
    expect(production.shots[1]).toMatchObject({scene:'车库',action:'他把信收好',caption:'Wait!',captionEnd:4.4});
    expect(production.screenplay.shots.slice(2)).toEqual(draft.shots.slice(2));
    expect(production.screenplay.scenes[1]).toEqual(draft.scenes[1]);
    expect(production.screenplay.scenes[0].dialogues[1].display).toBe('【00:03】林：Wait!');
    const working=approved.draft;
    working.scenes[1].narrative='两人并肩走进候车厅。';
    const saved=await save(working);
    await saveStoryDraft(store,id,{action:'initialize'},{buildAssets});
    const plan=store.project(id).plan;
    expect(plan.screenplay).toEqual(production.screenplay);
    expect(plan.shots).toEqual(production.shots);
    expect(read().draft).toEqual(saved.draft);
    expect(read().draft.scenes[1].narrative).toBe(working.scenes[1].narrative);
    expect(deliveries()).toEqual(before);
  });

  it('仅改当前场时模型同时看到原片与当前右稿，合并不覆盖另一场，不重发待核实回执',async()=>{
    seedScenes();
    const {draft}=read();
    draft.scenes[1].narrative='朋友低头。闸门合上。';
    draft.lines[0].translations.en='See you.';
    const runModel=vi.fn(async(args:any)=>{
      const payload=JSON.parse(args.prompt.split('\n').at(-1));
      expect(payload.source.scenes[0]).toMatchObject({index:1,narrative:'朋友挥手。车子驶远'});
      expect(payload.currentScenes[0].narrative).toBe('朋友低头。闸门合上。');
      expect(payload.lines[0]).toMatchObject({id:'U3',original:'Bye.',current:'See you.'});
      expect(args.shots.map((s:any)=>s.id)).toEqual(['03','04']);
      expect(args.lines.map((s:any)=>s.id)).toEqual(['U3']);
      args.markSending();
      return response(args);
    });
    const rewrite=(index:number,draft:any,runModel:any)=>saveStoryDraft(store,id,{action:'adapt',modelId:'m',index,draft},{runModel,buildAssets});
    const revised=await rewrite(1,draft,runModel);
    expect(runModel).toHaveBeenCalledOnce();
    expect(revised.draft.lines.slice(1)).toEqual(draft.lines.slice(1));
    expect(revised.draft.scenes[0]).toEqual(draft.scenes[0]);
    expect(revised.draft.scenes[1].narrative).toBe('林取出样品');
    const lost=vi.fn(async(args:any)=>{args.markSending();throw Error('掉线');});
    await expect(rewrite(0,revised.draft,lost)).rejects.toThrow('待核实');
    await expect(rewrite(0,revised.draft,lost)).rejects.toThrow('未发起重复请求');
    expect(lost).toHaveBeenCalledOnce();
    await expect(rewrite(2,revised.draft,runModel)).rejects.toThrow('有效场次');
    expect(runModel).toHaveBeenCalledOnce();
  });

  it('只改第二场草稿时不动生产稿，确认后只有第二场的视频需要重新生成',async()=>{
    seedScenes();
    const original=deliveries();
    const first=await save(read().draft,'confirm');
    for (const role of store.project(id).plan.characters) {
      if (role.textOnly) continue;
      const taskId=randomUUID();
      store.attachReference(id,role.id,{taskId,imageHash:taskId,version:store.referenceVersion(store.project(id),role.id)});
    }
    const base=saveDirection(store,id,{version:first.draft.version,action:'compose'});
    expect(base.segments).toHaveLength(2);
    for (const part of base.segments) {
      const task=randomUUID();
      store.sql.prepare("INSERT INTO tasks(id,project,kind,slot,status,request_key,input,confirmed) VALUES (?,?,'video',?,'completed',?,?,1)")
        .run(task,id,part.id,task,JSON.stringify({...part,segment:true}));
    }
    const revised=await saveStoryDraft(store,id,{action:'adapt',modelId:'m',index:1,draft:first.draft},{
      buildAssets,runModel:async({shots,lines,markSending}:any)=>{
        markSending();
        return {shots:shots.map((s:any)=>({...s,action:'坐下休息'})),
          lines:lines.map((l:any)=>({id:l.id,speaker:l.speaker,translations:{en:'Rest here.'}}))};
      },
    });
    const flags=()=>{
      const state=store.project(id);
      return state.segments.map((s:any)=>!!state.assets.video[s.id].outdated);
    };
    expect(flags()).toEqual([false,false]);
    await save(revised.draft,'confirm');
    expect(flags()).toEqual([false,true]);
    const updated=store.project(id);
    expect(updated.segments[0].signature).toBe(base.segments[0].signature);
    expect(updated.plan.shots[2].caption).toBe('Rest here.');
    expect(deliveries()).toEqual(original);
  });

  it('旧单语稿只存中文和对白编号时可恢复原声与时钟，不因缺少资产分类崩溃',async()=>{
    seed();
    const prior=read().draft;
    const draft=getStoryDraft(store,id,{version:5,confirmed:true,settings:{},
      shots:prior.shots.map(({id,title,action,start,end}:any)=>({id,title,action,start,end})),
      lines:[{id:'U1',zh:'要一起走吗？'}]}).draft;
    expect(draft.settings.language).toBe('zh');
    expect(draft.lines[0]).toMatchObject({id:'U1',speaker:'林',start:1,end:3,original:'Blood pressure?',shotIds:['01','02']});
    expect(draft.scenes[0].dialogues[0].display).toBe('【00:01】林：要一起走吗？');
    expect(draft.shots[0].vehicles).toEqual([]);
  });

  it('旧稿还原后追改保留原版镜头对应关系与另场细节，拒绝篡改索引和时钟',async()=>{
    seedScenes();
    const first=await save(read().draft,'confirm');
    const before=structuredClone(first.draft);
    first.draft.scenes[0].narrative='林决定离开。';
    first.draft.scenes[0].title='离别';
    const second=await save(first.draft,'confirm');
    const row=store.sql.prepare('SELECT body FROM story_draft_versions WHERE project=? AND version=1').get(id);
    const restored=getStoryDraft(store,id,JSON.parse(row.body)).draft;
    restored.restoreVersion=restored.version;
    restored.version=second.draft.version;
    restored.scenes[1].location='码头';
    const current=await save(restored,'confirm');
    expect(current.draft.version).toBe(3);
    expect(current.draft.shots.slice(0,2)).toEqual(before.shots.slice(0,2));
    expect(current.draft.shots[3].scene).toBe('码头');
    expect(current.draft.restoreVersion).toBeUndefined();
    current.draft.scenes[1].shotIds=['01'];
    await expect(save(current.draft)).rejects.toThrow('所属分镜');
    expect(read().draft.version).toBe(3);
  });
});

describe('独立剧情改编',()=>{
  it('旧版复刻项目暂存改稿不会迁移在制内容，也不清除已有的时长适配方案',async()=>{
    seed();
    const plan={...store.project(id).plan,workflow:'replicate',segmentFit:{rule:{max:15}}};
    store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan),id);
    const draft=read().draft;
    draft.settings.brief='先保留这个想法';
    await save(draft);
    const {storyDraft,...production}=store.project(id).plan;
    expect(production).toEqual(plan);
    expect(storyDraft.settings.brief).toBe('先保留这个想法');
    expect(read().draft.version).toBe(1);
  });
  it('新拉片在首份草稿保存前就阻止旧剧本、资产和导演稿写入',async()=>{
    seed();
    const plan={...store.project(id).plan,storyWorkflow:true};
    store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan),id);
    expect(store.project(id).segments).toEqual([]);
    expect(()=>store.assertScriptWritable(id,plan,2)).toThrow(/剧情改编/);
    expect(()=>store.addCharacter(id,{name:'陈',appearance:'蓝外套'})).toThrow(/定稿/);
    expect(()=>store.enqueueDirector(id,{},()=>{})).toThrow(/定稿/);
    expect(()=>store.mergeShotsForDuration(id,{})).toThrow(/时码/);
    const result=await save(read().draft);
    expect(result.draft.version).toBe(1);
    expect(store.project(id).segments).toEqual([]);
  });

  it('始终读 V1，保留完整原片动作、对白、时钟和车辆分类，保存不触发资产或导演',async()=>{
    seed();
    const history=deliveries();
    const {source,draft,parts}=read();
    expect(parts).toEqual([{first:1,last:2,title:'原片剧情',start:0,end:4,sourceSummary:'林取出蒜片',summary:'林取出蒜片'}]);
    expect(draft.shots[0]).toMatchObject({action:'林取出蒜片',vehicles:['黑色SUV'],products:['Garlic'],props:['钥匙']});
    expect(JSON.stringify(draft)).not.toMatch(/不要读|旧版|固定微推/);
    expect(draft.lines[0]).toMatchObject({zh:'',en:'Blood pressure?',shotIds:['01','02'],start:1,end:3});
    draft.shots[0].action='换成样品';
    draft.settings.banned='蒜片，血压；雪茄';
    const saved=await save(draft);
    expect(saved.draft).toMatchObject({version:1,confirmed:false});
    expect(saved.source).toEqual(source);
    expect(saved.issues.map((e:any)=>e.term)).toEqual(['蒜片','血压','蒜片']);
    expect(read()).toEqual(saved);
    expect(buildAssets).not.toHaveBeenCalled();
    expect(store.project(id).plan.shots[0].action).toBe('旧版改编动作');
    expect(store.project(id).taskCount).toBe(0);
    expect(deliveries()).toEqual(history);
    await expect(save(saved.draft,'confirm')).rejects.toThrow('仍含禁词');
    saved.draft.settings.banned='';
    await expect(save(saved.draft,'confirm')).resolves.toMatchObject({issues:[],draft:{confirmed:true}});
    expect(read().draft.version).toBe(2);
  });

  it('146 镜分 10 批，从未送达批次继续，跨镜对白只发送一次，定稿才落地并提取资产',async()=>{
    seed(146);
    const history=deliveries();
    const {draft}=read();
    draft.settings={product:'样品',sellingPoints:'便携',backstory:'林是店主',banned:'蒜片、血压',brief:'保留动作顺序',language:'zh'};
    let interrupted=true;
    const submissions:number[]=[], spoken:number[]=[];
    const runModel=async(args:any)=>{
      const {index,count,modelId,markSending,prompt,shots,lines}=args;
      expect(modelId).toBe('example-model');
      expect(count).toBe(10);
      expect(shots.length).toBeLessThanOrEqual(16);
      const payload=JSON.parse(prompt.split('\n').at(-1));
      expect(payload.settings).toMatchObject({language:'zh',showChinese:false,banned:'蒜片、血压'});
      expect(payload.settings.brief).toMatch(/保留动作顺序[\s\S]*样品[\s\S]*便携[\s\S]*林是店主/);
      expect(payload.shots).toEqual(shots);
      expect(prompt).not.toMatch(/旧版|不要读|固定微推/);
      if (index>0) expect(payload.context).toContain('林取出样品');
      if (index===1) expect(payload.context).toContain('试试吗？');
      if (index>=3) expect(payload.context).toContain('林（后期）');
      if (interrupted && index===3) { interrupted=false;throw Error('提交前中断'); }
      markSending();
      submissions.push(index);
      if (lines.length) spoken.push(index);
      const data=response(args);
      if(index===2)data.shots[0].people=['林（后期）'];
      return data;
    };
    await expect(save(draft,'adapt',runModel)).rejects.toThrow(/第 4\/10 批.*提交前中断.*从本批继续/);
    store.sql.close();
    store=createStore(dir);
    expect(read().draft.version).toBe(0);
    const edited=await save(draft,'adapt',runModel);
    expect(edited.issues).toEqual([]);
    expect(edited.parts[0].title).toBe('分享');
    expect(submissions).toEqual([0,1,2,3,4,5,6,7,8,9]);
    expect(spoken).toEqual([0]);
    expect(edited.draft.shots[145]).toMatchObject({start:290,end:292,id:'146'});
    expect(edited.draft.shots[145]).not.toHaveProperty('videoPrompt');
    expect(edited.draft.lines[0]).toMatchObject({id:'U1',start:31,end:33,shotIds:['16','17']});
    expect(buildAssets).not.toHaveBeenCalled();
    const final=await save(edited.draft,'confirm');
    expect(final.draft).toMatchObject({version:2,confirmed:true});
    expect(buildAssets).toHaveBeenCalledOnce();
    const plan=store.project(id).plan;
    expect(plan.shots[15]).toMatchObject({action:'林取出样品',scene:'餐馆',caption:'试试吗？',speaker:'店员',captionEnd:33});
    expect(plan.shots[16].caption).toBe('');
    expect(plan.characters.map((r:any)=>r.name)).toContain('样品');
    expect(plan.characters.map((r:any)=>r.name)).not.toContain('Garlic');
    expect(store.project(id).taskCount).toBe(0);
    final.draft.lines[0].zh='尝尝吗？';
    const updated=await save(final.draft);
    expect(updated.draft).toMatchObject({version:3,confirmed:false});
    expect(store.project(id).plan.shots[15].caption).toBe('试试吗？');
    expect(deliveries()).toEqual(history);
    expect(store.sql.prepare('SELECT version FROM story_draft_versions WHERE project=? ORDER BY version')
      .all(id)).toEqual([{version:1},{version:2},{version:3}]);
  });

  it('客户端不能改时码、改对白所属镜头或覆盖并发保存',async()=>{
    seed();
    const {draft}=read();
    draft.shots[0].end=99;
    await expect(save(draft)).rejects.toThrow('时码');
    const {draft:stale}=read();
    stale.lines[0].shotIds=['02'];
    await expect(save(stale)).rejects.toThrow('所属分镜');
    const before=read().draft;
    await expect(save(before,'adapt',async(args:any)=>{
      args.markSending();
      await save({...before,settings:{...before.settings,brief:'保留并发编辑'}});
      return response(args);
    })).rejects.toThrow('未覆盖');
    expect(read().draft.settings.brief).toBe('保留并发编辑');
    await expect(save(before)).rejects.toThrow('剧本版本已变化');
  });

  it('旧工程拆镜后由对白实际开始的位置承接台词，首次定稿清除旧时长适配',async()=>{
    seed();
    const {plan}=store.project(id);
    const [first,second]=plan.shots;
    plan.shots=[{...first,id:'01_1',end:1},{...first,id:'01_2',start:1},second];
    plan.segmentFit={model:'old-video',rule:{max:15}};
    store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan),id);
    const {draft}=read();
    draft.lines[0].zh='原来的话。';
    await save(draft,'confirm');
    const result=store.project(id).plan;
    expect(result.shots.map((s:any)=>s.caption)).toEqual(['','Blood pressure?','']);
    expect(result.shots[1].captionEnd).toBe(3);
    expect(result.segmentFit).toBeUndefined();
  });

  it('已发送但未获得回执时拒绝隐式重发',async()=>{
    seed();
    const {draft}=read();
    const model=vi.fn(async({markSending}:any)=>{markSending();throw Error('超时');});
    await expect(save(draft,'adapt',model)).rejects.toThrow(/超时.*待核实/);
    await expect(save(draft,'adapt',model)).rejects.toThrow('未发起重复请求');
    expect(model).toHaveBeenCalledOnce();
    expect(read().draft.version).toBe(0);
  });

  it('保留原片已有描述，拒绝手填伪运镜，正常人物动作不误拦',async()=>{
    seed();
    const source=JSON.parse(deliveries()[0].body);
    source.shots[0].action='原片镜头推近，林转身';
    store.sql.prepare('UPDATE delivery_versions SET body=? WHERE project=? AND version=1').run(JSON.stringify(source),id);
    const {draft}=read();
    draft.shots[1].action='每镜微进一两厘米';
    await expect(save(draft)).rejects.toThrow('S02 含导演指令');
    draft.shots[1].action='林将钥匙往前推了两厘米';
    draft.lines[0].zh='镜头缓慢靠近两厘米';
    await expect(save(draft)).rejects.toThrow('U1 含导演指令');
    draft.lines[0].zh='想试试吗？';
    const saved=await save(draft,'confirm');
    expect(saved.draft.shots[0].action).toBe(source.shots[0].action);
    expect(saved.draft.confirmed).toBe(true);
  });

  it('回执缺少对白、夹带导演指令或漏镜不保存，明确拒绝时允许再次发起',async()=>{
    seed();
    const {draft}=read();
    await expect(save(draft,'adapt',async({markSending}:any)=>{
      markSending();
      throw Object.assign(Error('明确拒绝'),{confirmedRejection:true});
    })).rejects.toThrow('明确拒绝');
    await expect(save(draft,'adapt',async(args:any)=>{
      args.markSending();
      return {...response(args),lines:[]};
    })).rejects.toThrow('对白缺失');
    draft.settings.brief='仅改编剧情';
    await expect(save(draft,'adapt',async(args:any)=>{
      args.markSending();
      const data=response(args);
      data.shots[1].action='镜头微进两厘米';
      return data;
    })).rejects.toThrow('导演指令');
    draft.settings.brief='保留原有分镜';
    await expect(save(draft,'adapt',async(args:any)=>{
      args.markSending();
      return {...response(args),shots:[]};
    })).rejects.toThrow('分镜缺失');
    expect(read().draft.version).toBe(0);
  });

  it.each([
    ['en','Go now.'],['zh','现在走吧。'],['ja','今すぐ行こう。'],['es','Vámonos ya.'],
    ['id','Ayo pergi.'],['th','ไปกันเถอะ'],['vi','Đi thôi.'],['ms','Jom pergi.'],
  ])('单语 %s 定稿保留对白编号，不要求中文对照',async(language,primary)=>{
    seed();
    const {draft}=read();
    draft.settings={language,brief:'只翻译',showChinese:true,banned:'血压'};
    const adapted=await save(draft,'adapt',async({shots,lines,markSending,prompt}:any)=>{
      markSending();
      expect(prompt).toContain('translations.'+language);
      return {shots,lines:lines.map((l:any)=>({id:l.id,speaker:'林',translations:{[language]:primary}}))};
    });
    expect(adapted.draft.lines[0].id).toBe('U1');
    expect(adapted.draft.settings.showChinese).toBe(language!=='zh');
    expect(adapted.draft.lines[0].translations[language]).toBe(primary);
    if(language!=='zh')expect(adapted.draft.lines[0].zh).toBe('');
    expect(adapted.issues).toEqual([]);
    const confirmed=await save(adapted.draft,'confirm');
    expect(confirmed.draft.confirmed).toBe(true);
    expect(store.project(id).plan.shots[0].caption).toBe(primary);
    expect(read().draft).toEqual(confirmed.draft);
  });

  it('印尼语不能把对白编号视为台词，关闭译文时不扫描隐藏的旧语言',async()=>{
    seed();
    const {draft}=read();
    draft.settings={language:'id',showChinese:false,brief:'',banned:'血压'};
    draft.lines[0].zh='血压';
    await expect(save(draft,'confirm')).rejects.toThrow(/印尼语主台词/);
    draft.lines[0].translations.id='Jangan pergi.';
    draft.lines[0].speaker='';
    await expect(save(draft,'confirm')).rejects.toThrow(/说话人/);
    draft.lines[0].speaker='林';
    draft.shots[0].action=' ';
    await expect(save(draft,'confirm')).rejects.toThrow(/核心动作/);
    draft.shots[0].action='林转身';
    draft.settings.showChinese=true;
    await expect(save(draft,'confirm')).rejects.toThrow(/禁词/);
    draft.settings.showChinese=false;
    const result=await save(draft,'confirm');
    expect(result.issues).toEqual([]);
    expect(result.draft.lines[0]).toMatchObject({id:'U1',zh:'血压',translations:{id:'Jangan pergi.'}});
  });

  it('沿用只从 V1 构建资产与主台词，跳过模型且不采用客户端草稿或改变原语言',async()=>{
    seed();
    const {draft,reference}=read();
    expect(reference).toMatchObject({people:['林'],localOnly:false});
    expect(reference.objects).toEqual(expect.arrayContaining(['黑色SUV','钥匙','Garlic']));
    const history=deliveries();
    const model=vi.fn();
    draft.shots[0].action='客户端改写动作';
    draft.lines[0].original='改写的对白';
    draft.settings.language='es';
    draft.settings.banned='血压';
    await expect(save(draft,'reuse',model)).rejects.toThrow('禁词');
    draft.settings.banned='';
    const r=await save(draft,'reuse',model);
    expect(model).not.toHaveBeenCalled();
    expect(buildAssets).toHaveBeenCalledOnce();
    expect(r.draft.confirmed).toBe(true);
    expect(r.draft.settings.language).toBe('en');
    expect(r.draft.shots).toEqual(r.source.shots);
    expect(r.draft.lines).toEqual(r.source.lines);
    expect(store.project(id).plan.shots[0]).toMatchObject({action:'林取出蒜片',caption:'Blood pressure?'});
    expect(store.project(id).plan.characters.map((c:any)=>c.assetType)).toContain('vehicle');
    expect(deliveries()).toEqual(history);
  });

  it('沿用日语和西语混合原声，提供原片和改稿两组梗概，未提供台词的静音片不要求翻译',async()=>{
    seed();
    const v1=JSON.parse(deliveries()[0].body);
    v1.summary='两位朋友在车旁告别。';
    v1.parts[0].event='两人道别';
    v1.lines=[{id:'U1',start:0,end:1,shotIds:['01'],text:'またね',language:'ja-JP',speaker:'林'},
      {id:'U2',start:2,end:3,shotIds:['02'],text:'Adiós',language:'es-MX',speaker:'李'}];
    store.sql.prepare('UPDATE delivery_versions SET body=? WHERE project=? AND version=1').run(JSON.stringify(v1),id);
    const replay=await save(read().draft,'reuse');
    expect(replay.reference.summary).toBe(v1.summary);
    expect(replay.draft.settings.language).toBe('original');
    expect(store.project(id).plan.shots.map((s:any)=>s.caption)).toEqual(['またね','Adiós']);
    replay.draft.shots[0].action='林把钥匙交给朋友。';
    const edited=await save(replay.draft);
    expect(edited.parts[0].sourceSummary).toBe('两人道别');
    expect(edited.parts[0].summary).toContain('林把钥匙交给朋友');
  });

  it('本机切点不生成虚构的剧情介绍，静音片可沿用而无需填台词',async()=>{
    seed();
    const v1=JSON.parse(deliveries()[0].body);
    v1.mode='local';
    v1.lines=[];
    v1.characters=[];
    v1.shots=v1.shots.map((s:any)=>({...s,title:'镜头 S'+s.id,characters:[],props:[],action:'具体动作待核。'}));
    store.sql.prepare('UPDATE delivery_versions SET body=? WHERE project=? AND version=1').run(JSON.stringify(v1),id);
    const r=await save(read().draft,'reuse');
    expect(r.reference).toMatchObject({summary:'',localOnly:true});
    expect(r.parts[0].sourceSummary).toBe('');
    expect(r.draft.lines).toEqual([]);
    expect(r.draft.confirmed).toBe(true);
  });

  it('旧剧本 zh/en 保留两种正文，五个旧设定只迁移一次，移除中文对照不影响英文定稿',async()=>{
    seed();
    const {plan}=store.project(id);
    const {draft}=read();
    draft.settings={language:'en',brief:'轻松',product:'地方特产',sellingPoints:'便携',backstory:'老同学',banned:''};
    draft.lines[0]={id:'U1',start:1,end:3,shotIds:['01','02'],en:'Take it.',zh:'拿着吧。',speaker:'林'};
    store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify({...plan,screenplay:draft}),id);
    const old=read().draft;
    expect(old.settings.brief).toMatch(/轻松[\s\S]*地方特产[\s\S]*便携[\s\S]*老同学/);
    expect(old.settings.showChinese).toBe(true);
    expect(old.lines[0]).toMatchObject({en:'Take it.',zh:'拿着吧。'});
    delete old.lines[0].zh;
    const r=await save(old,'confirm');
    expect(r.issues).toEqual([]);
    expect(store.project(id).plan.shots[0].caption).toEqual('Take it.');
    expect(read().draft.settings.brief).toBe(old.settings.brief);
  });

  it('按项目的禁词清单扫描中英文，忽略大小写、全角、换行，保留自定义标点',()=>{
    expect(bannedHits('蒜片，血压；雪茄、a+b','ＧＡＲＬＩＣ Blood\nPressure cigars A+B')).toEqual(['蒜片','血压','雪茄','a+b']);
    expect(bannedHits('', '黑蒜')).toEqual([]);
    expect(bannedHits('血压','纸巾')).toEqual([]);
  });
});
