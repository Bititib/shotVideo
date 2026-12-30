// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AutoDelivery, directorFields } from '../client/src/reconstruction-demo/AutoDelivery';
import { AfterAnalysis } from '../client/src/reconstruction-demo/AfterAnalysis';
import { normalizeImageFile } from '../client/src/utils/imageNormalization';

vi.mock('../client/src/utils/imageNormalization',()=>({
  MOBILE_IMAGE_ACCEPT:'image/jpeg,image/png',
  normalizeImageFile:vi.fn(),
}));

const models=[{id:'mock-local',name:'本机检测'},{id:'gemini-auto',name:'Gemini',real:true,billingType:'per_call',rate:0.12}];
const dataUrl='data:image/jpeg;base64,/9j/'+('A'.repeat(480000));
const image=new File(['img'],'hero.png',{type:'image/png'});
const d=(version=1)=>({
  version,mode:'paid',settings:{limit:60},media:{duration:10,count:300},coverage:[],screenText:[],lines:[],stages:[],
  summary:'示例剧情',director:{brief:'保留对白',bindings:'@主角 服装',images:[{tag:'@主角',description:'棕色外衣'}]},
  parts:[
    {title:'开场',first:1,last:1,start:0,end:5,target:5,errors:[],risks:[],locked:true,text:'保留原稿',
      check:{frames:150},writing:{mode:'director',shots:[{id:'01',description:'保留原稿'}],geminiIds:[]}},
    {title:'出发',first:2,last:2,start:5,end:10,target:5,errors:[],risks:[],text:'导演稿 V'+version,
      check:{frames:150},writing:{mode:'director',shots:[{id:'02',description:'导演稿'}],geminiIds:['02']}},
  ],shots:[{id:'01'},{id:'02'}],
});
const endpoint='/projects/sample/delivery';
const button=(name:string)=>screen.getByRole('button',{name}) as HTMLButtonElement;
const settings=()=>screen.getByRole('button',{name:/高级设置/});
const init=(api:ReturnType<typeof vi.fn>)=>render(<AutoDelivery id="sample" api={api as any} models={models}/>);
const adapt=(onStart:(input:Record<string,unknown>)=>void)=>render(<AfterAnalysis
  project={{id:'sample',hasSource:true,plan:{
    characters:[{id:'hero',kind:'person',name:'女主角',appearance:'棕色外衣'},{id:'tea',kind:'product',name:'绿茶',appearance:'瓶装'}],
    shots:[{id:'01',characters:['hero','tea']}],
  }}} version={1} models={models} videoTiming={{name:'Video',model:'video',real:true,seconds:[5,10],label:'5 / 10 秒',controls:<span>Video</span>}}
  disabled={false} allowDialogue preview={false} onStart={onStart}/>);
afterEach(()=>{
  cleanup();sessionStorage.clear();vi.restoreAllMocks();vi.unstubAllGlobals();
  window.history.replaceState(null,'','/');
});

describe('导演稿输入和交付',()=>{
  it('已由模型合稿的镜头单列来源，不再计入初写或本地重排',async()=>{
    const doc=d(2);
    const api=vi.fn(async(url:string)=>url===endpoint?{...doc,
      director:{...doc.director,quality:true},directorPlan:{scenes:['开场','出发']},
      stages:[{phase:'导演编排-01-01',status:'网关超时待核实，原请求未重发'}],
      parts:doc.parts.map((p,i)=>i?p:{...p,locked:false,writing:{...p.writing,geminiIds:['01'],recoveredIds:['01']}})}:{status:'completed'});
    init(api);
    expect(await screen.findByText(/1 批超时已隔离 · 模型初写 1 镜 · 模型合稿 1 镜/)).toBeTruthy();
    expect(screen.getByText(/已用原片记录、对白切点和前后镜头完成模型合稿.*S01/)).toBeTruthy();
    expect(screen.queryByText(/原片重排 1 镜|缺稿 1 镜|已暂停模型调用/)).toBeNull();
  });
  it('隔离个别请求时不误报全片暂停，明确区分模型初写和本地原片重排',async()=>{
    const doc=d(4);
    const api=vi.fn(async(url:string)=>url===endpoint?{...doc,
      director:{...doc.director,quality:true},directorPlan:{scenes:['开场','出发'],synchronizedIds:['U03']},
      stages:[{phase:'导演编排-01-01',status:'网关超时待核实，原请求未重发'}],
      parts:doc.parts.map((p,i)=>i?p:{...p,writing:{...p.writing,localIds:['01']}})}:{status:'completed'});
    init(api);
    expect(await screen.findByText(/1 批超时已隔离 · 模型初写 1 镜 · 原片重排 1 镜/)).toBeTruthy();
    expect(screen.queryByText(/已暂停模型调用/)).toBeNull();
    expect(screen.getByText(/1 句对白已随分镜编排或合稿完成/)).toBeTruthy();
    expect(screen.getByText(/查看第 01 段 · S01/)).toBeTruthy();
  });
  it('拉片后不填改编材料也可在常规模式启用自动审校，修改后重新确认费用',()=>{
    const submit=vi.fn();
    adapt(submit);
    expect(screen.queryByRole('combobox',{name:'导演稿模式'})).toBeNull();
    fireEvent.click(settings());
    expect((screen.getByLabelText('导演稿模式') as HTMLSelectElement).value).toBe('quality');
    fireEvent.change(screen.getByLabelText('导演稿模式'),{target:{value:'standard'}});
    const toggle=screen.getByRole('switch',{name:'生成后自动审校'}) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(toggle);
    expect(button('开始改编精修').disabled).toBe(true);
    expect(screen.getByText(/每批审校调用 1 次模型，发现问题时再复核 1 次，按次计费/)).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('开始改编精修'));
    expect(submit.mock.calls[0][0].workflow).toBe('adapt');
    expect(submit.mock.calls[0][0].director).toEqual({brief:'',bindings:'',images:[],auditAfter:true,strategy:'compose'});
  });

  it('单独审校取消此前的生成后审校开关，重新计费确认且不捎带旧图',async()=>{
    const api=vi.fn(async(url:string,body?:any)=>url===endpoint?d(4):{status:body?'queued':'idle'});
    init(api);
    await screen.findByText('精修导演稿');
    fireEvent.click(button('第2段 出发'));
    fireEvent.click(button('精修导演稿'));
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByLabelText('编写方式'),{target:{value:'audit'}});
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByText(/每批审校调用 1 次模型，发现问题时再复核 1 次，按次计费/)).toBeTruthy();
    expect(button('审校本段').disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('审校本段'));
    await waitFor(()=>expect(api).toHaveBeenCalledWith(endpoint+'/director',expect.objectContaining({
      version:4,index:1,director:{strategy:'audit',brief:'保留对白',bindings:'@主角 服装',images:[]},
    })));
  });

  it('生成后自动审校保留选中的编写方式，提交时只增加 auditAfter',async()=>{
    const api=vi.fn(async(url:string,body?:any)=>url===endpoint?d(4):{status:body?'queued':'idle'});
    init(api);
    await screen.findByText('精修导演稿');
    fireEvent.click(button('精修导演稿'));
    fireEvent.change(screen.getByLabelText('编写方式'),{target:{value:'compose'}});
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('switch'));
    expect(button('生成全片导演稿').disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('生成全片导演稿'));
    await waitFor(()=>expect(api).toHaveBeenCalledWith(endpoint+'/director',expect.objectContaining({
      director:{strategy:'compose',brief:'保留对白',bindings:'@主角 服装',images:[],auditAfter:true},
    })));
  });

  it('审校按镜去重，保留原写作来源，改动和待复核可定位，精修对照优先展示当前正文',async()=>{
    const sample=d(5);
    Object.assign(sample.parts[1],{text:'0–5｜S02\n左手推门，镜头缓进。',directorReview:{
      baseVersion:4,checkedIds:['02','02'],unreviewedIds:[],
      changes:[
        {id:'02',category:'动作',reason:'沿用原片中的左手',before:'右手推门',after:'左手推门'},
        {id:'02',category:'运镜',reason:'与相邻镜头衔接',before:'镜头后退',after:'镜头缓进'},
      ],flags:[{id:'',category:'待核实',reason:'缺少站位证据'}],
    }});
    window.history.replaceState(null,'','/script?view=delivery');
    init(vi.fn(async(url:string)=>url===endpoint?sample:{status:'idle'}));
    const totals=within(await screen.findByRole('group',{name:'全片审校统计'}));
    expect(totals.getByText('已审 1 / 2 镜')).toBeTruthy();
    expect(totals.getByText('未审校 1 镜')).toBeTruthy();
    expect(totals.getByText('改动 1 镜')).toBeTruthy();
    fireEvent.click(button('查看改动'));
    expect(window.location.search).toContain('part=2');
    expect(window.location.search).toContain('tab=audit');
    expect(button('审校对照').getAttribute('aria-pressed')).toBe('true');
    const card=screen.getByRole('article',{name:'S02 审校记录'});
    expect(card.textContent).toContain('模型完整重写');
    expect(card.textContent).toContain('沿用原片中的左手');
    expect(card.querySelector('del')?.textContent).toBe('右');
    expect(card.querySelector('ins')?.textContent).toBe('左');
    expect(card.querySelectorAll('ins')).toHaveLength(2);
    fireEvent.click(button('待复核 1 项'));
    expect(screen.getAllByRole('article')[0].textContent).toContain('缺少站位证据');
    fireEvent.click(button('精修对照'));
    expect(window.location.search).not.toContain('tab=audit');
    const shot=screen.getByRole('article',{name:'S02 模型完整重写'});
    expect(shot.textContent).toContain('左手推门，镜头缓进。');
    expect(shot.textContent).not.toContain('导演稿');
  });

  it('审校直链只展示实际检查过的拆镜数，尚无审校的段落显示未审说明',async()=>{
    window.history.replaceState(null,'','/script?view=delivery&part=2&tab=audit');
    const sample=d(5);
    Object.assign(sample.parts[1],{timeline:[{id:'02a'},{id:'02b'}],directorReview:{
      baseVersion:4,checkedIds:['02a'],unreviewedIds:['02b'],changes:[],flags:[],
    }});
    init(vi.fn(async(url:string)=>url===endpoint?sample:{status:'idle'}));
    await screen.findByText(/未审校.*S02b/);
    expect(screen.getByText('已审 1 / 3 镜')).toBeTruthy();
    expect(screen.getByText('已审 1 / 2 镜')).toBeTruthy();
    fireEvent.click(button('第1段 开场'));
    expect(screen.getByText(/本段尚未审校/)).toBeTruthy();
  });

  it('旧版逐镜区分模型重写、模型补写、原稿与本地补写，并从正文恢复未单列的本地镜头',async()=>{
    const sample=d(3);
    Object.assign(sample.parts[0],{directorGuide:{text:'0–2｜S01a\n旧调度\n2–5｜S01b\n原稿保持'},
      timeline:[{id:'01a'},{id:'01b'}],writing:{mode:'director',geminiIds:['01a'],shots:[{id:'01a',description:'新增调度'}]}});
    Object.assign(sample.parts[1],{text:'0–1｜S02a\n进店\n1–5｜S02b\n本地补上店门音效\n【声音与防穿帮】\n人群声',
      timeline:[{id:'02a'},{id:'02b',sourceId:'02',start:1,end:5}],
      writing:{mode:'director',geminiIds:['02a'],localIds:['02b'],shots:[{id:'02a',description:'进店'}]}});
    Object.assign(sample.shots[1],{start:6,end:10});
    const play=vi.spyOn(HTMLMediaElement.prototype,'play').mockResolvedValue(undefined);
    init(vi.fn(async(url:string)=>url===endpoint?sample:{status:'idle'}));
    await screen.findByText('AI 已精修 2 / 4 镜');
    const all=within(screen.getByRole('group',{name:'全片来源'}));
    for(const label of ['模型完整重写 1 镜','模型补写 1 镜','原稿 1 镜','本地补写 1 镜','未完成 0 镜'])expect(all.getByText(label)).toBeTruthy();
    fireEvent.click(button('精修对照'));
    expect(screen.getByRole('article',{name:'S01a 模型补写'}).textContent).toContain('新增调度');
    expect(screen.getByRole('article',{name:'S01b 原稿'}).textContent).toContain('原稿保持');
    fireEvent.click(button('第2段 出发'));
    expect(screen.getByRole('article',{name:'S02a 模型完整重写'}).textContent).toContain('进店');
    const local=screen.getByRole('article',{name:'S02b 本地补写'});
    expect(local.textContent).toContain('本地补上店门音效');
    expect(local.textContent).not.toContain('人群声');
    fireEvent.click(button('播放 S02b 对应原片'));
    expect(play).toHaveBeenCalledOnce();
    expect((screen.getByLabelText('已生成的原速片段') as HTMLVideoElement).currentTime).toBe(1);
  });

  it('新版本以逐镜来源为准，剩余策略只计未锁定范围内的非模型镜头',async()=>{
    const sample=d(4);
    Object.assign(sample.parts[0],{directorGuide:{text:'受保护'}});
    Object.assign(sample.parts[1],{directorGuide:{text:'原始底稿'},timeline:['02a','02b','02c','02d','02e'].map(id=>({id})),
      writing:{mode:'director',geminiIds:['02a','02b','02e'],localIds:['02c'],
        origins:{'02a':'compose','02b':'supplement','02c':'original','02d':'local','02e':'pending'},shots:[]}});
    const api=vi.fn(async(url:string,body?:any)=>url===endpoint?sample:{status:body?'queued':'idle'});
    init(api);
    await screen.findByText('AI 已精修 2 / 6 镜');
    fireEvent.click(button('第2段 出发'));
    const current=within(screen.getByRole('group',{name:'本段来源'}));
    for(const name of ['模型完整重写','模型补写','原稿','本地补写','未完成'])expect(current.getByText(name+' 1 镜')).toBeTruthy();
    fireEvent.click(button('精修导演稿'));
    expect((screen.getByLabelText('编写方式') as HTMLSelectElement).value).toBe('remaining');
    expect(screen.getByText(/本段 3 镜 · 全片 3 镜/)).toBeTruthy();
    fireEvent.click(screen.getByRole('switch'));
    expect(screen.getByText(/先重写 3 镜，再审校涉及的整段，共 5 镜/)).toBeTruthy();
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.change(screen.getByLabelText('生成范围'),{target:{value:'all'}});
    expect(screen.getByText('本次处理 3 镜，跳过 1 个锁定段')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('生成全片导演稿'));
    await waitFor(()=>expect(api).toHaveBeenCalledWith(endpoint+'/director',expect.objectContaining({
      version:4,director:expect.objectContaining({strategy:'remaining'}),
    })));
    expect(api.mock.calls.filter(([,body])=>body)).toHaveLength(1);
  });

  it('所有段落锁定时不可提交，已完成的单段也不可重复使用剩余策略',async()=>{
    const sample=d(4);
    sample.parts[1].locked=true;
    const api=vi.fn(async(url:string)=>url===endpoint?sample:{status:'idle'});
    const {unmount}=init(api);
    await screen.findByText('精修导演稿');
    expect(button('精修导演稿').disabled).toBe(true);
    unmount();
    sample.parts[1].locked=false;
    init(api);
    await screen.findByText('精修导演稿');
    fireEvent.click(button('第2段 出发'));
    fireEvent.click(button('精修导演稿'));
    fireEvent.change(screen.getByLabelText('编写方式'),{target:{value:'remaining'}});
    fireEvent.click(screen.getByRole('checkbox'));
    expect(button('生成本段导演稿').disabled).toBe(true);
    expect(screen.getByText('本段没有可重写的剩余镜头。')).toBeTruthy();
    expect(api.mock.calls.filter(call=>call.length>1)).toHaveLength(0);
  });

  it('中断后同时显示批次位置、原因及当前保存量，查询状态只发 GET',async()=>{
    const api=vi.fn(async(url:string)=>url===endpoint?d(4):{
      status:'needs_review',version:3,progressMessage:'第 3 批，共 6 批，已保存 1 镜',error:'连接中断，尚无完整回执',
    });
    init(api);
    await screen.findByText('第 3 批，共 6 批，已保存 1 镜');
    expect(screen.getByText('连接中断，尚无完整回执')).toBeTruthy();
    expect(screen.getByText('当前版本 V4 已保存模型内容 1 / 2 镜')).toBeTruthy();
    expect(screen.getByText(/不会自动重发/)).toBeTruthy();
    fireEvent.click(button('重新查询状态'));
    await screen.findByText('连接中断，尚无完整回执');
    expect(api.mock.calls.filter(call=>call.length>1)).toHaveLength(0);
  });

  it('从 part 链接定位一基段号，放大阅读完整导演稿，切段后同步地址',async()=>{
    window.history.replaceState({idx:1},'','/script?view=delivery&part=2');
    const api=vi.fn(async(url:string)=>url===endpoint?d():{status:'idle'});
    init(api);
    await screen.findByDisplayValue('导演稿 V1');
    const reader=document.querySelector('dialog')!;
    reader.showModal=()=>{reader.open=true;};
    reader.close=()=>{reader.open=false;};
    fireEvent.click(button('放大阅读'));
    expect(screen.getByRole('dialog',{name:'导演稿全文'}).textContent).toContain('导演稿 V1');
    fireEvent.click(button('关闭'));
    fireEvent.click(button('第1段 开场'));
    expect(window.location.search).toBe('?view=delivery&part=1');
    expect(window.history.state.idx).toBe(1);
    expect((screen.getByLabelText('本段导演稿') as HTMLTextAreaElement).value).toBe('保留原稿');
    expect(api.mock.calls.filter(call=>call.length>1)).toHaveLength(0);
  });

  it('只填文字标签也能改编，重新收起说明不会清空已填内容',()=>{
    const submit=vi.fn();
    adapt(submit);
    expect(screen.queryByRole('button',{name:'添加参考图'})).toBeNull();
    fireEvent.click(settings());
    const toggle=screen.getByText('手动补充素材标签');
    expect(toggle.closest('details')?.open).toBe(false);
    expect(button('添加参考图')).toBeTruthy();
    fireEvent.click(toggle);
    fireEvent.change(screen.getByLabelText('素材绑定说明'),{target:{value:'@主角 红色外套'}});
    fireEvent.click(toggle);
    expect(toggle.closest('details')?.open).toBe(false);
    expect(toggle.textContent).toContain('已填写');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('开始改编精修'));
    expect(submit.mock.calls[0][0].director).toEqual({
      brief:'',bindings:'@主角 红色外套',images:[],quality:true,auditAfter:true,strategy:'compose',
    });
  });

  it('复刻和改编共用替换图，自动绑定目标标签，不提交额外的改编说明和通用参考图',async()=>{
    const personImage='data:image/jpeg;base64,/9j/AAAA',genericImage='data:image/jpeg;base64,/9j/BBBB';
    vi.mocked(normalizeImageFile).mockResolvedValueOnce({dataUrl:personImage} as any)
      .mockResolvedValueOnce({dataUrl:genericImage} as any);
    const submit=vi.fn();
    adapt(submit);
    fireEvent.change(screen.getByLabelText('改编要求'),{target:{value:'改成阴天'}});
    fireEvent.click(button('替换女主角'));
    expect(button('开始改编精修').disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('女主角参考图'),{target:{files:[image]}});
    expect((await screen.findByRole('img',{name:'女主角的新参考图'})).getAttribute('src')).toBe(personImage);
    fireEvent.click(settings());
    fireEvent.change(screen.getByLabelText('选择参考图'),{target:{files:[image]}});
    fireEvent.change(await screen.findByLabelText('参考图 1 用途'),{target:{value:'阴天街景'}});
    fireEvent.click(settings());
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('radio',{name:'复刻'}));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('开始全自动复刻'));
    expect(submit).toHaveBeenCalledTimes(1);
    const result=submit.mock.calls[0][0].director;
    expect(result.replacements).toMatchObject([{kind:'person',from:'女主角',tag:'@人物1',sourceRoleId:'hero'}]);
    expect(result.images).toHaveLength(1);
    expect(result.images[0]).toMatchObject({tag:'@人物1',dataUrl:personImage});
    expect(result.brief).toContain('女主角');
    expect(result.brief).not.toContain('改成阴天');
    expect(JSON.stringify(result)).not.toContain(genericImage);
  });

  it('替换图与高级参考图共用八张上限，超额不压缩也不自动发起请求',async()=>{
    const normalize=vi.mocked(normalizeImageFile);
    normalize.mockClear();
    normalize.mockResolvedValue({dataUrl:'data:image/jpeg;base64,/9j/AAAA'} as any);
    const submit=vi.fn();
    adapt(submit);
    fireEvent.click(screen.getByRole('button',{name:/^商品/}));
    fireEvent.click(button('替换绿茶'));
    fireEvent.change(screen.getByLabelText('绿茶参考图'),{target:{files:[image]}});
    await screen.findByRole('img',{name:'绿茶的新参考图'});
    fireEvent.click(settings());
    fireEvent.change(screen.getByLabelText('选择参考图'),{target:{files:Array(8).fill(image)}});
    expect(screen.getByRole('alert').textContent).toContain('还可以选择 7 张');
    expect(normalize).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
  });

  it('压缩多张参考图并校验标签，确认后一次提交整套导演稿参数',async()=>{
    vi.mocked(normalizeImageFile).mockResolvedValue({dataUrl} as any);
    const submit=vi.fn();
    adapt(submit);
    fireEvent.click(settings());
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByText('手动补充素材标签'));
    fireEvent.change(screen.getByLabelText('改编要求'),{target:{value:'同步脚步'}});
    fireEvent.change(screen.getByLabelText('素材绑定说明'),{target:{value:'@图1 服装'}});
    fireEvent.change(screen.getByLabelText('选择参考图'),{target:{files:[image,image]}});
    const tag=await screen.findByLabelText('参考图 2 标签');
    expect((tag as HTMLInputElement).value).toBe('@图2');
    expect(screen.getByText('请逐张填写参考图的用途')).toBeTruthy();
    expect(normalizeImageFile).toHaveBeenCalledWith(image,expect.objectContaining({browserOnly:true,outputType:'image/jpeg'}));
    fireEvent.change(tag,{target:{value:'@图1'}});
    expect(screen.getByText(/每张参考图需要不同/)).toBeTruthy();
    fireEvent.change(tag,{target:{value:'@视频1'}});
    expect(screen.getByText(/由原片占用/)).toBeTruthy();
    fireEvent.change(tag,{target:{value:'@路灯'}});
    fireEvent.change(screen.getByLabelText('参考图 1 用途'),{target:{value:'衣服细节'}});
    fireEvent.change(screen.getByLabelText('参考图 2 用途'),{target:{value:'灯光'}});
    const upload=button('开始改编精修');
    expect(upload.disabled).toBe(true);
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(upload);
    const [fields]=submit.mock.calls[0];
    expect(fields.workflow).toBe('adapt');
    expect(fields.director).toEqual({
      quality:true,auditAfter:true,strategy:'compose',
      brief:'同步脚步',bindings:'@图1 服装',images:[{tag:'@图1',description:'衣服细节',dataUrl},{tag:'@路灯',description:'灯光',dataUrl}],
    });
  });

  it('兼容 multipart 表单的大字段分块，保留所有参考图数据',()=>{
    const director={brief:'同步脚步',bindings:'',images:[{tag:'@图1',description:'衣服细节',dataUrl},{tag:'@图2',description:'灯光',dataUrl}]};
    const fields=directorFields(director,true,true);
    expect(fields.director).toBeUndefined();
    expect(fields.director0.length).toBe(800000);
    expect(JSON.parse(fields.director0+fields.director1)).toEqual({...director,quality:true,auditAfter:true,strategy:'compose'});
  });

  it('全片跳过锁定稿，只传新选择的图片，轮询完成后显示新版本',async()=>{
    let submitted=false, polls=0;
    const api=vi.fn(async(url:string,body?:any)=>{
      if(url===endpoint)return d(submitted?2:1);
      if(body){submitted=true;return {status:'queued'};}
      if(!submitted)return {status:'idle'};
      return ++polls===1?{status:'running',progressPercent:30,progressMessage:'精修第 2 段'}:{status:'completed',version:1};
    });
    init(api);
    await screen.findByText('AI 已精修 1 / 2 镜');
    fireEvent.click(button('精修导演稿'));
    expect(screen.getByText(/跳过 1 个锁定段/)).toBeTruthy();
    expect(button('添加参考图')).toBeTruthy();
    expect((screen.getByLabelText('改编要求') as HTMLTextAreaElement).value).toBe('保留对白');
    expect(button('生成全片导演稿').disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('生成全片导演稿'));
    await screen.findByText('精修第 2 段');
    expect(button('精修导演稿').disabled).toBe(true);
    expect((screen.getByLabelText('本段导演稿') as HTMLTextAreaElement).disabled).toBe(true);
    await screen.findByText('导演稿已保存为 V2',{}, {timeout:3000});
    expect(api.mock.calls.filter(([,body])=>body)).toEqual([[endpoint+'/director',{
      version:1,analysisModel:'gemini-auto',requestKey:expect.any(String),
      director:{brief:'保留对白',bindings:'@主角 服装',images:[]},
    }]]);
    expect(button('精修导演稿').disabled).toBe(false);
  });

  it('显示生成镜头数量及采用的调度，可选择保留底稿并在改变方式后重新确认费用',async()=>{
    const sample=d();
    Object.assign(sample.parts[1],{timeline:[{id:'02a'},{id:'02b'}],
      directorGuide:{text:'底稿保留原句'},writing:{mode:'director',shots:[{id:'02a',description:'贴近桌面',sound:'纸页翻动'}],geminiIds:['02a']}});
    const api=vi.fn(async(url:string)=>url===endpoint?sample:{status:'idle'});
    init(api);
    await screen.findByText('AI 已精修 1 / 3 镜');
    fireEvent.click(button('第2段 出发'));
    fireEvent.click(button('精修对照'));
    expect(screen.getByText('贴近桌面')).toBeTruthy();
    expect(screen.getByText(/纸页翻动/)).toBeTruthy();
    expect(screen.getByText('底稿保留原句')).toBeTruthy();
    fireEvent.click(button('精修导演稿'));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByLabelText('编写方式'),{target:{value:'compose'}});
    expect(button('生成本段导演稿').disabled).toBe(true);
  });

  it('单段使用零基编号，提交失联后只查询状态，待核实禁止再次生成',async()=>{
    let sent=false;
    const api=vi.fn(async(url:string,body?:any)=>{
      if(url===endpoint)return d();
      if(body){sent=true;throw Error('响应中断');}
      return sent?{status:'needs_review',error:'等待回执'}:{status:'idle'};
    });
    init(api);
    await screen.findByText('精修导演稿');
    fireEvent.click(button('第2段 出发'));
    fireEvent.click(button('精修导演稿'));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('生成本段导演稿'));
    await screen.findByText(/等待回执/);
    expect(button('精修导演稿').disabled).toBe(true);
    fireEvent.click(button('重新查询状态'));
    await screen.findByText(/等待回执/);
    expect(api.mock.calls.filter(([,body])=>body)).toEqual([[endpoint+'/director',expect.objectContaining({index:1,version:1})]]);
  });

  it('仅首次明确拒绝可以重新打开精修，不自动重发，也不误报待核实',async()=>{
    const api=vi.fn(async(url:string)=>url===endpoint?d():{status:'result_error',initialRefusal:true,error:'503'});
    init(api);
    await screen.findByText(/模型服务暂不可用/);
    expect(screen.queryByText(/任务结果待核实/)).toBeNull();
    expect(button('精修导演稿').disabled).toBe(false);
    expect(api.mock.calls.every(c=>c.length===1)).toBe(true);
  });

  it('失败后确认沿用原任务，只提交恢复编号',async()=>{
    let resumed=false;
    const api=vi.fn(async(url:string,body?:any)=>{
      if(url===endpoint)return d();
      if(body)resumed=true;
      return resumed?{status:'queued'}:{status:'failed',version:1,id:'abc'};
    });
    const confirm=vi.spyOn(window,'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    init(api);
    const resume=await screen.findByText('继续上次任务');
    fireEvent.click(resume);
    expect(api.mock.calls.filter(([,body])=>body)).toHaveLength(0);
    fireEvent.click(resume);
    await waitFor(()=>expect(api).toHaveBeenCalledWith(endpoint+'/director',{resume:'abc'}));
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('中断也加载已保存的部分结果，不把上次的全片标签写回本段设置',async()=>{
    let sent=false;
    const api=vi.fn(async(url:string,body?:any)=>{
      if(url===endpoint){
        const doc=d(sent?2:1);
        Object.assign(doc.parts[1],{bindings:'@主角 棕色外衣\n@本段 道具',manualBindings:'@本段 道具'});
        return doc;
      }
      if(body)sent=true;
      return sent?{status:'result_error',error:'待核实',version:1}:{status:'idle'};
    });
    init(api);
    await screen.findByText('精修导演稿');
    fireEvent.click(button('第2段 出发'));
    fireEvent.click(button('精修导演稿'));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('生成本段导演稿'));
    await screen.findByDisplayValue('导演稿 V2');
    expect(button('精修导演稿').disabled).toBe(true);
    fireEvent.click(button('时长与素材'));
    expect((screen.getByLabelText('本段素材标签') as HTMLTextAreaElement).value).toBe('@本段 道具');
  });
});
