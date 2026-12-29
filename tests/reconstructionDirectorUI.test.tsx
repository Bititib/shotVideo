// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AutoImport, AutoDelivery } from '../client/src/reconstruction-demo/AutoDelivery';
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
const init=(api:ReturnType<typeof vi.fn>)=>render(<AutoDelivery id="sample" api={api as any} models={models}/>);
afterEach(()=>{
  cleanup();sessionStorage.clear();vi.restoreAllMocks();vi.unstubAllGlobals();
  window.history.replaceState(null,'','/');
});

describe('导演稿输入和交付',()=>{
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

  it('压缩多张参考图并校验标签，在确认前不上传，大字段分块',async()=>{
    vi.mocked(normalizeImageFile).mockResolvedValue({dataUrl} as any);
    vi.stubGlobal('URL',Object.assign(class extends URL {},{createObjectURL:()=> 'blob:preview',revokeObjectURL:vi.fn()}));
    const submit=vi.fn();
    const {container}=render(<AutoImport models={models} busy={false} submit={submit}/>);
    const video=new File(['v'],'movie.mp4',{type:'video/mp4'});
    fireEvent.change(container.querySelector('input[accept="video/*"]')!,{target:{files:[video]}});
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByText('导演改编与参考图'));
    fireEvent.change(screen.getByLabelText('导演改编要求'),{target:{value:'同步脚步'}});
    fireEvent.change(screen.getByLabelText('素材绑定说明'),{target:{value:'@图1 服装'}});
    fireEvent.change(screen.getByLabelText('选择参考图'),{target:{files:[image,image]}});
    const tag=await screen.findByLabelText('参考图 2 标签');
    expect(normalizeImageFile).toHaveBeenCalledWith(image,expect.objectContaining({browserOnly:true,outputType:'image/jpeg'}));
    fireEvent.change(tag,{target:{value:'@图1'}});
    expect(screen.getByText(/每张参考图需要不同/)).toBeTruthy();
    fireEvent.change(tag,{target:{value:'@视频1'}});
    expect(screen.getByText(/由原片占用/)).toBeTruthy();
    fireEvent.change(tag,{target:{value:'@路灯'}});
    fireEvent.change(screen.getByLabelText('参考图 1 用途'),{target:{value:'衣服细节'}});
    fireEvent.change(screen.getByLabelText('参考图 2 用途'),{target:{value:'灯光'}});
    const upload=button('上传并开始拉片');
    expect(upload.disabled).toBe(true);
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(upload);
    const [source,fields]=submit.mock.calls[0];
    expect(source).toBe(video);
    expect(fields.director).toBeUndefined();
    expect(fields.director0.length).toBe(800000);
    expect(JSON.parse(fields.director0+fields.director1)).toEqual({
      brief:'同步脚步',bindings:'@图1 服装',images:[{tag:'@图1',description:'衣服细节',dataUrl},{tag:'@路灯',description:'灯光',dataUrl}],
    });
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
    expect(screen.getByText(/未添加参考图/)).toBeTruthy();
    expect((screen.getByLabelText('导演改编要求') as HTMLTextAreaElement).value).toBe('保留对白');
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
