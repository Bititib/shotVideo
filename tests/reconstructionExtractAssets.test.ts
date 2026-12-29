import { describe, expect, it } from 'vitest';
import { extractAssets } from '../server/reconstruction-demo/extract-assets.mjs';

const actor={id:'a',name:'小林',appearance:'深蓝外套',kind:'person',aliases:['林先生']};
const names=(plan:any,index:number)=>plan.shots[index].characters.map((id:string)=>
  plan.characters.find((role:any)=>role.id===id)?.name);

describe('local visual asset extraction',()=>{
  it('keeps existing people, plan fields and confirmed role IDs while resolving repeated aliases and split clips',()=>{
    const plan={delivery:true,characters:[actor],shots:[
      {id:'01',characters:['a'],framePrompt:'定稿提示词'},
      {id:'01_2',characters:[],targetDuration:5},
      {id:'02',characters:[]},
    ]};
    const doc={characters:[
      {...actor,appearance:'旧的定妆稿'},
      {id:'b',kind:'scene',name:'车站',appearance:'高拱玻璃穹顶'},
      {id:'c',kind:'prop',name:'手提箱',appearance:'棕色皮面',aliases:['行李箱']},
      {id:'d',kind:'prop',name:'行李箱',appearance:'皮箱'},
    ],shots:[
      {id:'01',scene:'车站大厅',characters:['a','b','c','d'],action:'小林推着行李箱走进站台'},
      {id:'02',scene:'车站',characters:['d'],action:'行李箱滑过入口'},
    ]};
    const copy=structuredClone({plan,doc});
    const result=extractAssets(plan,doc);
    expect({plan,doc}).toEqual(copy);
    expect(result).not.toBe(plan);
    expect(result.shots[0]).not.toBe(plan.shots[0]);
    expect(result).toMatchObject({delivery:true,shots:[{framePrompt:'定稿提示词'},{targetDuration:5},{}]});
    expect(result.characters[0]).toEqual(actor);
    expect(result.characters).toHaveLength(3);
    expect(result.shots[0].characters).toEqual(['a','b','c']);
    expect(result.shots[1].characters).toEqual(['a','b','c']);
    expect(names(result,2).sort()).toEqual(['手提箱','车站'].sort());
    expect(extractAssets(result,doc)).toEqual(result);
  });

  it('maps each director take to its source, excluding the preamble, footer, locked speech and prohibitions',()=>{
    const plan={characters:[actor],shots:['12','12a','12b','13'].map(id=>({id,characters:[]}))};
    const doc={shots:[{id:'12',characters:['a'],action:'拿着旧雨伞'},{id:'13',scene:'黑场'}],
      parts:[{timeline:[{id:'12a',sourceId:'12'},{id:'12b',sourceId:'12'},{id:'13',sourceId:'13'}],
        text:['@图片1 棕色纸箱','【连续分镜】','0–1｜S12a','厨房，手里握着银色手机。禁止出现雨伞。',
          '1–2｜S12b','手中展开白色餐巾纸。小林 “我的钥匙呢？”','2–3｜S13','纯黑转场',
          '【声音与防穿帮】','手机、雨伞和闹钟'].join('\n'),
        writing:{shots:[{id:'12a',description:'已弃用，伸手拿闹钟'}]}}]};
    const result=extractAssets(plan,doc);
    expect(names(result,0)).toEqual(expect.arrayContaining(['手机','餐巾纸','厨房','小林']));
    expect(names(result,1)).toContain('手机');
    expect(names(result,1)).not.toContain('餐巾纸');
    expect(names(result,2)).toContain('餐巾纸');
    expect(names(result,2)).not.toContain('手机');
    expect(names(result,3)).toEqual([]);
    expect(result.characters.map((c:any)=>c.name).filter((n:string)=>['闹钟','钥匙','纸箱','雨伞'].includes(n))).toEqual([]);
  });

  it('uses an explicit product replacement, reference appearance and shot-level visual evidence only',()=>{
    const product={id:'p',name:'原片产品（改编替换为 LUMI）',kind:'product',appearance:'替换方案'};
    const plan={characters:[actor,product],shots:[
      {id:'01',characters:['p']},{id:'02',characters:[]},{id:'03',characters:[]},
    ]};
    const doc={director:{images:[{tag:'@图1',description:'LUMI 产品图，白色香水瓶与蓝色外盒。',dataUrl:'PRIVATE'}]},
      parts:[{writing:{shots:[{id:'02',description:'手掌托着白色香水瓶。'},{id:'03',description:'画面禁止出现 LUMI 或香水瓶。'}]}}]};
    const result=extractAssets(plan,doc);
    expect(result.characters[1]).toEqual({id:'p',kind:'product',name:'LUMI',appearance:'LUMI 产品图，白色香水瓶与蓝色外盒。'});
    expect(names(result,0)).toEqual(['LUMI']);
    expect(names(result,1)).toEqual(['LUMI']);
    expect(names(result,2)).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });

  it('groups equivalent scene descriptions and prefers actual binding details over placeholder text',()=>{
    const plan={characters:[],shots:[
      {id:'01',scene:'餐馆卡座，玻璃墙面反光',action:'桌上一只咖啡杯'},
      {id:'02',scene:'美式餐厅',action:'抬手拿起咖啡杯'},
      {id:'03',scene:'未知',action:'画面待核实'},
      {id:'04',scene:'纸箱表面特写',audio:'听到手机铃响'},
    ]};
    const result=extractAssets(plan,{parts:[{bindings:'@场景1（Diner）复古餐馆，红色卡座。@图片2 黑色雨伞'}]});
    expect(result.characters).toHaveLength(2);
    expect(result.characters).toContainEqual(expect.objectContaining({kind:'scene',appearance:'复古餐馆，红色卡座'}));
    expect(result.shots[0].characters).toEqual(result.shots[1].characters);
    expect(names(result,2)).toEqual([]);
    expect(names(result,3)).toEqual([]);
  });

  it('honors arbitrary named props and products, without guessing from an unrelated part or creating ID collisions',()=>{
    const plan={characters:[{...actor,id:'scene_1'}],shots:[
      {id:'01',scene:'展厅',props:[{name:'铜制星盘',appearance:'蓝色珐琅刻盘'}],products:['风铃套装']},
      {id:'02',scene:'展厅',props:['铜制星盘','未知道具']},
    ]};
    const result=extractAssets(plan,{parts:[{sourceOnly:true,text:'0–1｜S02 拿着手机'}]});
    expect(new Set(result.characters.map((c:any)=>c.id)).size).toBe(4);
    expect(result.characters).toContainEqual(expect.objectContaining({kind:'prop',name:'铜制星盘',appearance:'蓝色珐琅刻盘'}));
    expect(names(result,0)).toEqual(expect.arrayContaining(['铜制星盘','展厅','风铃套装']));
    expect(names(result,1).sort()).toEqual(['铜制星盘','展厅'].sort());
  });

  it('prefers current IDs over pre-merge numbering and falls back for a renamed production clip',()=>{
    const plan={characters:[actor],shots:[
      {id:'09',sourceIds:['10']},{id:'clip_2',sourceIds:['10']},
    ]};
    const doc={shots:[
      {id:'09',characters:['a'],action:'左腕戴着金色手表',scene:'卧室'},
      {id:'10',action:'桌上放着银色笔记本电脑',scene:'书房'},
    ]};
    const result=extractAssets(plan,doc);
    expect(names(result,0).sort()).toEqual(['小林','金色手表','卧室'].sort());
    expect(names(result,1).sort()).toEqual(['银色笔记本电脑','书房'].sort());
    expect(extractAssets(result,doc)).toEqual(result);
  });

  it('preserves typed objects and distinct people with the same display name, leaving ambiguous mentions alone',()=>{
    const plan={characters:[actor,{...actor,id:'b',appearance:'米白上衣'},
      {id:'red',name:'红手机',kind:'prop',appearance:'红色外壳'},
      {id:'blue',name:'蓝手机',kind:'prop',appearance:'蓝色外壳'},
    ],shots:[
      {id:'01',characters:['a','b','blue'],action:'手握手机'},
      {id:'02',characters:[],action:'蓝手机亮起'},
      {id:'03',characters:[],action:'一只手机响起'},
    ]};
    const result=extractAssets(plan);
    expect(result.characters).toEqual(plan.characters);
    expect(result.shots[0].characters).toEqual(['a','b','blue']);
    expect(result.shots[1].characters).toEqual(['blue']);
    expect(result.shots[2].characters).toEqual([]);
  });
});
