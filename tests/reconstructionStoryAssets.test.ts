import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { buildStoryAssets, setAssetMode, storyAssetProblem } from '../server/reconstruction-demo/story-assets.mjs';
import { createStore } from '../server/reconstruction-demo/store.mjs';
import { uploadAssetReference } from '../server/reconstruction-demo/asset-reference.mjs';
import { matchingSources } from '../server/reconstruction-demo/asset-frame.mjs';
import { saveDirection } from '../server/reconstruction-demo/story-direction.mjs';

function fixture() {
  const shots = [
    {id:'01', people:['Vincent（前期）','路人甲'],scene:'餐馆卡座',props:['钢笔'],vehicles:['黑色SUV'],products:[]},
    {id:'02', people:['Vincent（后期）'],scene:'餐馆卡座内',props:['钢笔'],vehicles:[],products:['新商品']},
    {id:'03', people:['Vincent'],scene:'黑屏',props:[],vehicles:[],products:[]},
  ];
  return {
    screenplay: { confirmed:true, settings:{banned:'雪茄、血压'}, shots },
    characters:[
      {id:'old',kind:'product',name:'旧商品',appearance:'旧包装'},
      {id:'vincent',kind:'person',name:'Vincent',appearance:'嘴里叼着 cigar'},
      {id:'pen',kind:'prop',name:'钢笔',appearance:'蓝色钢笔'},
    ],
    shots: shots.map(s => ({id:s.id,characters:['old','vincent']})),
  };
}

describe('剧本定稿与资产绑定', () => {
  it('只按定稿内容建立资产，合并同一地点与人物的阶段，不沿用旧商品或禁词', () => {
    const plan = fixture();
    const next = buildStoryAssets(plan, {role:{pen:{status:'completed',confirmed:true}}});
    expect(plan.shots[0].characters).toContain('old');
    expect(next.characters).toHaveLength(7);
    expect(next.characters.map((r:any) => r.assetType)).toEqual(['person','person','scene','vehicle','prop','person','product']);
    const [first, extra, scene, car, pen, after, product] = next.characters;
    expect(extra.textOnly).toBe(true);
    expect(pen.textOnly).toBe(false);
    expect(first.id).toBe('vincent');
    expect(first.appearance).not.toContain('cigar');
    expect(after.faceFrom).toBe(first.id);
    expect(after.identityId).toBe(first.identityId);
    expect(product.id).not.toBe('old');
    expect(next.shots[0].characters).toEqual([first.id,extra.id,scene.id,car.id,pen.id]);
    expect(next.shots[1].characters).toEqual([after.id,scene.id,product.id,pen.id]);
    expect(next.shots[2].characters).toEqual([after.id]);
    expect(matchingSources(next,car.id)).toEqual([]);
    expect(buildStoryAssets(next)).toEqual(next);
  });

  it('保留用户已改的关联镜头，拆合镜继承原镜号', () => {
    const original = fixture();
    const next = buildStoryAssets({...original,shots:[{id:'01_1'},{id:'02_1',productionSourceIds:['02','03']}]});
    expect(next.shots[0].characters).toContain('vincent');
    expect(next.shots[1].characters).not.toContain('vincent');
    next.shots[1].characters = next.shots[1].characters.filter((id:string) => id !== 'pen');
    next.characters.find((r:any)=>r.id==='pen').appearance = '黑色金属笔杆';
    expect(buildStoryAssets(next)).toEqual(next);
    expect(() => buildStoryAssets({screenplay:{confirmed:false}})).toThrow(/定稿/);
  });

  it('定稿的人物新造型、场景空镜及载具不继承旧角色动作与旧场景的人物', () => {
    const initial = fixture();
    initial.characters[1].appearance = '深色棒球帽，坐在路边墙根';
    initial.characters.push(
      {id:'v',kind:'prop',name:'黑色SUV',appearance:'Vincent 在车内喝水'},
      {id:'s',kind:'scene',name:'餐馆',appearance:'站在柜台前的老板'},
    );
    const before = buildStoryAssets({...initial,screenplay:{...initial.screenplay,
      settings:{backstory:'Vincent（前期）戴眼镜；Vincent（后期）白色西装'}}});
    const [early,,scene,vehicle,,late] = before.characters;
    expect(early.appearance).toContain('眼镜');
    expect(early.appearance).not.toMatch(/坐在|白色西装/);
    expect(late.appearance).toContain('白色西装');
    expect(late.appearance).not.toMatch(/眼镜|棒球帽/);
    expect(scene.appearance).toContain('无人空镜');
    expect(scene.appearance).not.toContain('老板');
    expect(vehicle.appearance).not.toContain('Vincent');
    before.screenplay.settings.backstory = 'Vincent（后期）浅色衬衫';
    expect(buildStoryAssets(before).characters[5].appearance).toContain('浅色衬衫');
  });
});

describe('资产版本与同脸生成', () => {
  let dir:string, id:string, store:any, plan:any;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(),'story-asset-test-'));
    store = createStore(dir);
    id = store.create('test', '', {userId:11});
    plan = buildStoryAssets(fixture());
    store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan), id);
  });
  afterEach(async () => {
    store.sql.close();
    await fs.rm(dir, {recursive:true,force:true});
  });
  const queue = (role:any) => store.enqueue(id, 'role', role.id, {prompt:role.appearance,requestKey:randomUUID(),referenceRoleId:'other'});
  async function upload(role:any,color:string) {
    const filename = path.join(dir, randomUUID());
    await sharp({create:{width:960,height:320,channels:4,background:color}}).png().toFile(filename);
    const result = await uploadAssetReference(store, {params:{id,roleId:role.id},file:{path:filename}});
    return result.assets.role[role.id];
  }
  it('视觉禁词可在资产中处理，命中项不会进入生图或批量编排', () => {
    const [actor] = plan.characters;
    expect(() => queue({...actor, appearance:'黑色礼服，手握雪茄'})).toThrow(/禁词/);
    actor.textOnly = true;
    actor.appearance = '拿着一支 cigar';
    expect(storyAssetProblem({plan,assets:{role:{}}})).toContain('禁词');
    actor.appearance = '黑色礼服';
    expect(storyAssetProblem({plan,assets:{role:{}}})).not.toContain('禁词');
    expect(store.project(id).plan.screenplay.confirmed).toBe(true);
  });
  it('只引用本人已锁定前态，换版后仅相关后态标记过期', async () => {
    const [before,,,,,after] = plan.characters;
    expect(() => queue(after)).toThrow(/先锁定/);
    const first = await upload(before,'red');
    const task = queue(after);
    expect(store.project(id).assets.role[after.id].input).toMatchObject({
      referenceTask:first.id,referenceRoleId:before.id,sourceShots:[],
    });
    expect(() => store.referenceVersion(store.project(id),before.id)).toThrow(/后续造型/);
    store.sql.prepare("UPDATE tasks SET status='completed' WHERE id=?").run(task);
    store.confirm(id,'role',after.id,task);
    await upload(before,'blue');
    expect(store.project(id).assets.role[after.id]).toMatchObject({outdated:true,confirmed:false});
    store.confirm(id,'role',before.id,first.id);
    expect(store.project(id).assets.role[after.id].confirmed).toBe(true);
  });
  it('商品既能上传实拍图也可生成后采用，保留原图比例和分辨率', async () => {
    const product = plan.characters.at(-1);
    for (const role of plan.characters.slice(0,-1)) setAssetMode(store,id,{roleId:role.id,textOnly:true});
    expect(storyAssetProblem(store.project(id))).toMatch(/实拍/);
    expect(() => queue(plan.characters[0])).toThrow(/使用图片/);
    expect(() => setAssetMode(store,id,{roleId:product.id,textOnly:true})).toThrow(/实拍/);
    const locked = await upload(product,'blue');
    expect(await sharp(path.join(dir,id,locked.id + '.png')).metadata()).toMatchObject({width:960,height:320});
    expect(storyAssetProblem(store.project(id))).toBe('');
    const generation = queue(product);
    expect(store.project(id).versions.role[product.id].at(-1).input).toMatchObject({
      referenceTask:locked.id, assetType:'product', sourceShots:[],
    });
    store.sql.prepare("UPDATE tasks SET status='completed' WHERE id=?").run(generation);
    const adopted = store.confirm(id,'role',product.id,generation);
    expect(adopted.assets.role[product.id]).toMatchObject({confirmed:true,id:generation});
    expect(storyAssetProblem(adopted)).toBe('');
    expect(storyAssetProblem(setAssetMode(store,id,{roleId:'vincent',textOnly:false}))).toContain('Vincent');
  });

  it('上传定稿图后自动启用图片，保留超宽原始分辨率、透明像素和已采用图片', async()=>{
    const role = plan.characters.find((r:any)=>r.id==='pen');
    expect(role.textOnly).toBe(true);
    const filename = path.join(dir, randomUUID());
    await sharp({create:{width:4800,height:128,channels:4,background:'#12345600'}}).png().toFile(filename);
    const state = await uploadAssetReference(store,{params:{id,roleId:role.id},file:{path:filename}});
    const original=state.assets.role.pen;
    expect(state.plan.characters.find((r:any)=>r.id==='pen').textOnly).toBe(false);
    const saved=sharp(path.join(dir,id,original.id+'.png'));
    expect(await saved.metadata()).toMatchObject({width:4800,height:128,hasAlpha:true});
    expect((await saved.raw().toBuffer())[3]).toBe(0);
    setAssetMode(store,id,{roleId:'pen',textOnly:true});
    await fs.copyFile(path.join(dir,id,original.id+'.png'),filename);
    const again=await uploadAssetReference(store,{params:{id,roleId:role.id},file:{path:filename}});
    expect(again.plan.characters.find((r:any)=>r.id==='pen').textOnly).toBe(false);
    expect(again.assets.role.pen.id).toBe(original.id);
    expect(again.versions.role.pen.length).toBe(1);
  });

  it('道具就地转为商品，二次定稿保留名称、类别、镜头调整与独立新增主体', async()=>{
    const item={kind:'product',assetType:'product',name:'旅行杯',appearance:'薄荷绿，哑光杯身',shotIds:['02','03']};
    let p=store.updateCharacter(id,'pen',item);
    const role=p.plan.characters.find((r:any)=>r.id==='pen');
    expect(role).toMatchObject({id:'pen',kind:'product',textOnly:false,storyOriginalName:'钢笔',storyKey:'prop/钢笔'});
    expect(p.plan.shots.map((s:any)=>s.characters.includes('pen'))).toEqual([false,true,true]);
    const ref=await upload(role,'green');
    p=store.updateCharacter(id,'pen',{...item,name:'随行杯',appearance:'磨砂杯盖'});
    expect(p.assets.role.pen).toMatchObject({confirmed:true,id:ref.id});
    p=store.addCharacter(id,{...item,name:'杯套',shotIds:['03']});
    const added=p.plan.characters.at(-1);
    const next=buildStoryAssets(p.plan,p.assets);
    expect(next.characters.find((r:any)=>r.id==='pen')).toMatchObject({
      name:'随行杯',kind:'product',storyOriginalName:'钢笔',appearance:'磨砂杯盖',assetType:'product'});
    expect(next.shots.map((s:any)=>s.characters.includes('pen'))).toEqual([false,true,true]);
    expect(next.characters.find((r:any)=>r.id===added.id)).toMatchObject({name:'杯套',storyManual:true});
    expect(next.shots[2].characters).toContain(added.id);
    expect(next.screenplay).toEqual(plan.screenplay);
  });

  it('转为商品时移除前态同脸依赖，重新定稿后不再错误引用旧人物',()=>{
    const [before,,,,,after]=plan.characters;
    const result=store.updateCharacter(id,before.id,{name:'礼盒',kind:'product',appearance:'红色',shotIds:['01']});
    expect(result.plan.characters[0].identityId).toBeUndefined();
    expect(result.plan.characters.find((r:any)=>r.id===after.id).faceFrom).toBeUndefined();
    const revised=buildStoryAssets(result.plan,result.assets);
    expect(revised.characters[0].kind).toBe('product');
    expect(revised.characters.find((r:any)=>r.id===after.id).faceFrom).toBeUndefined();
  });

  it.each([true,false])('人物与商品分别更新后只影响对应的导演稿和已采用视频，保留原定稿（已手动编排 %s）',async(manual)=>{
    const shots=['01','02','03'].map((id,i)=>({id,start:i*5,end:i*5+5,title:'段落'+id,action:'示意',
      scene:'',people:i===0?['小夏']:[],products:i===1?['礼盒']:[],props:[],vehicles:[],characters:[]}));
    const screenplay={version:1,confirmed:true,settings:{banned:'',language:'en'},shots,lines:[]};
    plan=buildStoryAssets({screenplay,shots,characters:[],delivery:true,deliveryVersion:1,assetSchema:1,duration:15});
    const parts=shots.map((s,i)=>({first:i+1,last:i+1,start:s.start,end:s.end,title:s.title}));
    store.sql.prepare('INSERT INTO delivery_versions(project,version,body) VALUES (?,?,?)').run(id,1,JSON.stringify({parts,shots,version:1}));
    store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan),id);
    const [actor,product]=plan.characters;
    await upload(actor,'red');
    await upload(product,'blue');
    const state=manual ? saveDirection(store,id,{version:1,action:'compose'}) : store.project(id);
    expect(state.segments.every((s:any)=>s.directionReady)).toBe(true);
    for(const part of state.segments) {
      const task=randomUUID();
      store.sql.prepare("INSERT INTO tasks(id,project,kind,slot,status,request_key,input,confirmed) VALUES (?,?,'video',?,'completed',?,?,1)")
        .run(task,id,part.id,task,JSON.stringify({...part,segment:true}));
    }
    const edited=store.updateCharacter(id,actor.id,{name:'小秋',kind:'person',appearance:'青色外套',shotIds:['01']});
    expect(edited.plan.screenplay).toEqual(screenplay);
    expect(edited.segments.map((p:any)=>p.signature===state.segments[p.index].signature)).toEqual([false,true,true]);
    expect(edited.segments.map((p:any)=>!!edited.assets.video[p.id].outdated)).toEqual([true,false,false]);
    expect(edited.segments[0].references[0]).toMatchObject({name:'小秋',appearance:'青色外套'});
    const fresh=await upload(product,'green');
    const updated=store.project(id);
    expect(updated.segments[1].references[0].taskId).toBe(fresh.id);
    expect(updated.segments.map((p:any)=>p.signature===edited.segments[p.index].signature)).toEqual([true,false,true]);
    expect(updated.segments.map((p:any)=>!!updated.assets.video[p.id].outdated)).toEqual([true,true,false]);
    expect(updated.segments.map((p:any)=>p.outdated)).toEqual([true,true,false]);
    expect(updated.plan.screenplay).toEqual(screenplay);
  });
});
