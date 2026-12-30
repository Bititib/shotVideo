import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { createStore, directorSettings, readDirector } from '../server/reconstruction-demo/store.mjs';
import { createWorker } from '../server/reconstruction-demo/worker.mjs';
import { ffmpeg } from '../server/reconstruction-demo/media.mjs';
import { applyReplacements } from '../server/reconstruction-demo/replacements.mjs';
import { decodeReplacementImages, publishReplacementImages } from '../server/reconstruction-demo/asset-reference.mjs';
import { matchingSources } from '../server/reconstruction-demo/asset-frame.mjs';

const model='offline-film-test';
const requestKey='local-replacement-test-01';
const cast=[
  {name:'Milo',kind:'person',id:'actor',appearance:'戴帽子的乘客',aliases:['乘客']},
  {name:'老牌',kind:'product',id:'gift',appearance:'红盒'},
  {name:'站台',kind:'scene',id:'platform',appearance:'玻璃顶的站台'},
];
const makePlan=()=>({characters:structuredClone(cast),shots:[
  {id:'01',characters:['actor','gift','platform']},{id:'02',characters:['platform']},
]});
const change={from:'Milo',to:'戴蓝帽的车手',kind:'person',tag:'@人物1'};
const product={from:'',to:'小熊饼干',kind:'product',tag:''};
let root:string,id:string,store:ReturnType<typeof createStore>,director:any;
beforeEach(async()=>{
  root=mkdtempSync(join(tmpdir(),'reconstruction-replace-'));
  store=createStore(root);
  store.configureModels(()=>({text:[{id:model,name:'测试',real:true}]}));
  id=store.create('短片');
  const bytes=await sharp({create:{width:16,height:16,channels:3,background:'blue'}}).jpeg().toBuffer();
  director={quality:true,brief:'将 Milo 改成戴蓝帽的车手，老牌换成小熊饼干。',replacements:[change,product],
    images:[{tag:change.tag,description:'戴蓝帽的车手',dataUrl:'data:image/jpeg;base64,'+bytes.toString('base64')}]};
});
afterEach(()=>{store.sql.close();rmSync(root,{force:true,recursive:true})});
describe('从原片创建的资产替换',()=>{
  it('只保留提交结构中的允许字段，严格验证参考图标签、种类与数量',()=>{
    const value={...director,replacements:[{...change,dataUrl:director.images[0].dataUrl}]};
    const input=JSON.stringify(value);
    expect(readDirector({director0:input.slice(0,51),director1:input.slice(51)}).replacements).toEqual([change]);
    for(const invalid of [[change,change],[{...change,tag:'@另一张'}],[{...product,to:''}],
      [{...change,kind:'scene'}],[{...change,to:'data:image/jpeg;base64,xx'}],Array(17).fill(product)]){
      expect(()=>directorSettings({...director,replacements:invalid})).toThrow();
    }
  });
  it('支持别名与原片描述精确匹配，不向其他资产重新引用显示旧人物的画格',()=>{
    for(const from of ['milo','乘客','戴帽子的乘客','']){
      const plan=makePlan();
      const linked=applyReplacements(plan,[{...change,from},product]);
      expect(linked.get(change.tag)).toBe('actor');
      expect(plan.characters[0]).toMatchObject({name:change.to,replacement:true});
      expect(plan.characters[1]).toMatchObject({name:product.to,replacement:true});
      expect(matchingSources(plan,'actor')).toEqual([]);
      expect(matchingSources(plan,'gift')).toEqual([]);
      expect(matchingSources(plan,'platform').map((s:any)=>s.id)).toEqual(['02']);
      expect(cast[0].name).toBe('Milo');
    }
  });
  it('不会通过一个笼统描述或两项冲突指令覆盖原有人物',()=>{
    const plan=makePlan();
    const other={...cast[0],id:'driver',name:'司机'};
    plan.characters.push(other);plan.shots[0].characters.push('driver');
    applyReplacements(plan,[{...change,tag:'',from:''},change,{...change,tag:'',from:'milo'}]);
    expect(plan.characters.slice(0,4)).toEqual([...cast,other]);
    for(const pending of plan.characters.slice(4))expect(pending).toMatchObject({replacementPending:true});
  });
  it('仅图片替换沿用商品镜号，不继承原商品名或包装',()=>{
    const plan=makePlan();
    const tagged=applyReplacements(plan,[{...product,to:'',tag:'@商品1'}]);
    expect(tagged.get('@商品1')).toBe('gift');
    expect(plan.characters[1].name).not.toBe('老牌');
    expect(plan.characters[1].appearance).not.toContain('红盒');
    expect(plan.shots[0].characters).toContain('gift');
    expect(matchingSources(plan,'gift')).toEqual([]);
  });
  it('损坏的替换图片在发往模型前即停止，不能静默改用免费模式',async()=>{
    writeFileSync(join(root,id,'source.mp4'),'fixture');
    const dataUrl='data:image/jpeg;base64,'+Buffer.from([255,216,255,...Array(25).fill(0),255,217]).toString('base64');
    const value={...director,images:[{...director.images[0],dataUrl}]};
    const request={workflow:'replicate',analysisModel:model,automatic:true,requestKey,director:JSON.stringify(value)};
    expect(()=>store.enqueue(id,'analysis','main',{...request,analysisModel:'mock-local'})).toThrow('替换人物或商品');
    store.enqueue(id,'analysis','main',request);
    let calls=0;
    const worker=createWorker(store,{requestModel:async()=>{calls++;throw Error('不应发送')}});
    try{await worker.tick();await worker.idle()}finally{worker.stop()}
    expect(calls).toBe(0);
    expect(store.project(id).analysis.error).toContain('单张有效');
    expect(store.project(id).plan).toBeFalsy();
  });
  it('同批第二张图片写入失败时，回滚资产、项目及文件',async()=>{
    const plan=makePlan();
    const pngs=await decodeReplacementImages(store,director);
    pngs.set('@商品1',pngs.get(change.tag));
    const tags=new Map([[change.tag,'actor'],['@商品1','missing']]);
    await expect(publishReplacementImages(store,id,pngs,tags,()=>{
      store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan),id);
    })).rejects.toThrow('资产不存在');
    expect(store.project(id).plan).toBeFalsy();
    expect(store.sql.prepare('SELECT count(*) n FROM tasks').get().n).toBe(0);
    expect(readdirSync(join(root,id))).toEqual([]);
  });

  async function run(workflow:string,rows:any[]){
    await ffmpeg(['-f','lavfi','-i','color=blue:s=96x64:r=10:d=2','-c:v','libx264',join(root,id,'source.mp4')]);
    const value={...director,replacements:rows};
    const request={workflow,analysisModel:model,automatic:true,requestKey,goal:8,limit:8,director:JSON.stringify(value)};
    const phases:string[]=[];
    const transport=async(_ctx:any,r:any,mark:()=>void)=>{
      mark();phases.push(r.phase);
      const data=JSON.parse(r.prompt.split('\n输入数据\n').at(-1));
      if(r.video)return JSON.stringify({characters:cast,shots:[
        {start:0,end:2,title:'乘客',scene:'站台',action:'乘客拿起红盒',characters:['actor','gift','platform']}]});
      if(r.phase.startsWith('人物归一'))return JSON.stringify({identities:[]});
      if(r.phase.startsWith('剧情窗口'))return JSON.stringify({parts:[{lastShot:data.last,title:'乘客',cutReason:'乘客离开'}]});
      if(r.phase.startsWith('全片统筹'))return JSON.stringify({continuity:'乘客拿起饼干。',scenes:['乘客离开']});
      if(r.phase.startsWith('导演编排')){
        expect(data.replacements).toEqual(rows);
        expect(r.images).toEqual([director.images[0].dataUrl]);
        expect(r.prompt).not.toContain('base64,');
        return JSON.stringify({visual:'站台玻璃窗透光。',continuity:'乘客离站。',shots:data.batch.map((s:any)=>({
          id:s.id,description:'50mm 固定机位，平视中近景。',sound:'脚步声渐弱。',beats:[{end:s.end,action:'抬眼望向车门。'}]}))});
      }
      if(r.phase.startsWith('导演审校'))return JSON.stringify({checked:data.ids,issues:[]});
      throw Error(r.phase);
    };
    const first=store.enqueue(id,'analysis','main',request);
    const worker=createWorker(store,{requestModel:transport});
    try{await worker.tick();await worker.idle()}finally{worker.stop()}
    const project=store.project(id);
    expect(project.analysis.status,project.analysis.error).toBe('completed');
    expect(store.enqueue(id,'analysis','main',request)).toBe(first);
    const record=store.sql.prepare('SELECT body FROM delivery_versions WHERE project=?').get(id).body;
    expect(record).not.toContain('data:image');
    expect(JSON.stringify(project)).not.toContain('base64,');
    return {project,doc:JSON.parse(record),phases};
  }
  it.each(['adapt','replicate'])('%s 用真实队列保存已确认的替换参考图，原片证据不变',async workflow=>{
    const {project,doc}=await run(workflow,[change,product]);
    const actor=project.plan.characters.find((c:any)=>c.name===change.to);
    const gift=project.plan.characters.find((c:any)=>c.name===product.to);
    expect(doc.characters.find((c:any)=>c.id===actor.id).name).toBe('Milo');
    expect(doc.director.replacements).toEqual([change,product]);
    const image=project.assets.role[actor.id];
    expect(image).toMatchObject({confirmed:true,status:'completed',input:{uploaded:true,modelId:'uploaded-subject'}});
    expect(project.versions.role[actor.id]).toHaveLength(1);
    const file=join(root,id,image.id+'.png');
    expect(existsSync(file)).toBe(true);
    expect(await sharp(file).metadata()).toMatchObject({format:'png',width:576,height:720});
    const part=project.segments[0];
    expect(part.references.find((c:any)=>c.id===actor.id)).toMatchObject({source:'asset',taskId:image.id,number:1});
    expect(part.references.find((c:any)=>c.id===gift.id)).toMatchObject({source:'text'});
    expect(part.prompt).toContain(product.to);
    expect(part.prompt).not.toContain('红盒');
  });
  it('无法确定原对象时可在资产制作绑定分镜并沿用已上传的图',async()=>{
    const {project}=await run('adapt',[{...change,from:'某位导演'}]);
    const pending=project.plan.characters.find((c:any)=>c.replacementPending);
    expect(pending.replacementReason).toContain('请在资产制作');
    expect(project.segments[0].qualityProblem).toBe(pending.replacementReason);
    expect(()=>store.prepare(id,'video',project.segments[0].id,{segment:true,signature:project.segments[0].signature})).toThrow('请在资产制作');
    const image=project.assets.role[pending.id];
    const next=store.updateCharacter(id,pending.id,{name:pending.name,appearance:pending.appearance,shotIds:['01']});
    expect(next.plan.characters.find((c:any)=>c.id===pending.id).replacementPending).toBeUndefined();
    expect(next.segments[0].references.find((c:any)=>c.id===pending.id)).toMatchObject({source:'asset',taskId:image.id});
    expect(next.segments[0].qualityProblem).toBe('');
  });
  it('选择原人物后一次替换全部镜头，保留新旧资产和原始记录，分段只引用新图',async()=>{
    const {project}=await run('adapt',[{...change,from:'某位导演'}]);
    const pending=project.plan.characters.find((c:any)=>c.replacementPending);
    const original=project.plan.characters.find((c:any)=>c.name==='Milo');
    const version=store.referenceVersion(project,original.id);
    store.attachReference(id,original.id,{taskId:'old',version,imageHash:'old'});
    const previous=store.sql.prepare('SELECT body FROM delivery_versions WHERE project=?').get(id);
    const body={...pending,name:'新车手',replaceRoleId:original.id,shotIds:['01']};
    const next=store.updateCharacter(id,pending.id,body);
    expect(next.plan.shots[0].characters).toContain(pending.id);
    expect(next.plan.shots[0].characters).not.toContain(original.id);
    const role=next.plan.characters.find((c:any)=>c.id===pending.id);
    expect(role.aliases).toContain('Milo');
    expect(role.replacementPending).toBeUndefined();
    expect(next.assets.role[original.id].id).toBe('old');
    expect(next.segments[0].references.filter((c:any)=>c.kind==='person')).toMatchObject([
      {id:pending.id,source:'asset',taskId:project.assets.role[pending.id].id}]);
    expect(next.segments[0].references.some((c:any)=>c.source==='original')).toBe(false);
    expect(store.sql.prepare('SELECT body FROM delivery_versions WHERE project=?').get(id)).toEqual(previous);
    expect(()=>store.updateCharacter(id,pending.id,body)).toThrow('待确认');
  });
  it('拒绝跨项目、类型错误、重复替换、不完整或锁定的绑定及未完成任务',()=>{
    const plan=makePlan();
    plan.shots[1].characters.push('actor');
    plan.characters.push({...cast[0],id:'unbound'});
    applyReplacements(plan,[{...change,from:'未知'},{...change,from:'其他'}]);
    store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan),id);
    const role=plan.characters[4];
    const other=store.create('其他项目');
    store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify({...plan,characters:[{...cast[0],id:'foreign'}]}),other);
    const edit=(replaceRoleId:string,shotIds=['01','02'])=>store.updateCharacter(id,role.id,{...role,replaceRoleId,shotIds});
    for(const target of ['foreign','gift','unbound',role.id,plan.characters[5].id]) expect(()=>edit(target)).toThrow();
    for(const ids of [['01'],['01','01'],['01','02','01']]) expect(()=>edit('actor',ids)).toThrow('关联镜头');
    const task=store.sql.prepare("INSERT INTO tasks(id,project,kind,slot,status,request_key,input) VALUES('lock',?,?,?,'queued','lock','{}')");
    task.run(id,'role','actor');
    expect(()=>edit('actor')).toThrow('正在生成');
    store.sql.prepare("UPDATE tasks SET kind='frame',slot='02' WHERE id='lock'").run();
    expect(()=>edit('actor')).toThrow('首帧');
    expect(store.project(id).plan).toEqual(plan);
  });
  it('仅拉片时即使客户端残留替换内容，也不会送图、生成导演稿或写入替换资产',async()=>{
    const {project,phases,doc}=await run('analysis',[change]);
    expect(phases.some(p=>p.startsWith('导演'))).toBe(false);
    expect(doc.director).toBeUndefined();
    expect(project.plan.characters.some((c:any)=>c.replacement)).toBe(false);
    expect(project.versions.role).toEqual({});
  });
});
