// @vitest-environment jsdom
import React from 'react';
import { BrowserRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { VideoReconstructionApp } from '../client/src/reconstruction-demo/main';

const root='/app/video-reconstruction';
const project='/demo/projects/creation-1';
const upload='/demo/projects/upload';
const generate=project+'/analysis/main/generate';
const button=(name:string)=>screen.getByRole('button',{name}) as HTMLButtonElement;
const choose=(name:string)=>fireEvent.click(screen.getByRole('radio',{name}));
const model={id:'gemini-auto',name:'Gemini',real:true,counts:[1],defaultCount:1};
const partial={
  title:'已保留的部分结果',workflow:'replicate',duration:4,delivery:true,
  characters:[{id:'role_1',name:'主角',appearance:'黑衣'}],
  shots:[{id:'01',title:'出门',start:0,end:4,characters:['role_1'],caption:'',framePrompt:'推门',videoPrompt:'向前走'}],
};

afterEach(()=>{
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null,'','/');
});

async function staged(status:'failed'|'needs_review'|'result_error'='failed',plan:object|null=null,segments?:object[]){
  const writes:{url:string;body:FormData|string}[]=[];
  const reads:string[]=[];
  const draft={
    id:'creation-1',aspectRatio:'9:16',title:'test.mp4',source:project+'/source',hasSource:true,style:'cel-anime',
    assets:{role:{},frame:{},video:{}},versions:{role:{},frame:{},video:{}},
    plan:null,analysis:null,film:null,cost:0,taskCount:0,
  };
  const analysis={id:'analysis-1',status,error:'原任务状态 '+status,input:{automatic:true}};
  let launched=false;
  const reply=(data:unknown)=>({ok:true,json:async()=>data});
  vi.stubGlobal('fetch',vi.fn(async(url:string,options:RequestInit={})=>{
    if(options.method==='POST'){
      writes.push({url,body:options.body as FormData|string});
      if(url===upload)return reply(draft);
      if(url===generate){
        launched=true;
        return reply({...draft,analysis:{...analysis,status:'queued',error:''}});
      }
      throw Error('意外提交 '+url);
    }
    reads.push(url);
    if(url==='/demo/analysis-configuration')return reply({selected:{mode:'mock'}});
    if(url==='/demo/projects')return reply([]);
    if(url==='/demo/styles')return reply([{id:'cel-anime',name:'电影感'}]);
    if(url==='/demo/generation-models')return reply({
      segments,text:[model],image:[{...model,id:'image'}],video:[{...model,id:'video',resolutions:['720p'],allowedSeconds:[4]}],
    });
    if(url===project)return reply(launched?{...draft,analysis,plan}:draft);
    if(url===project+'/delivery/director')return reply({status:'idle'});
    if(url===project+'/delivery')return reply({...partial,version:1,parts:[],coverage:[],stages:[],lines:[],screenText:[]});
    throw Error('意外读取 '+url);
  }));
  window.history.replaceState(null,'',root);
  render(<BrowserRouter><VideoReconstructionApp/></BrowserRouter>);
  await waitFor(()=>expect(reads).toContain('/demo/generation-models'));
  const file=new File(['mock-video'],'test.mp4',{type:'video/mp4'});
  fireEvent.change(screen.getByLabelText('上传原片'),{target:{files:[file]}});
  await screen.findByLabelText('原片预览',{selector:'video'});
  await waitFor(()=>expect(reads).toContain(project));
  expect(screen.queryByRole('combobox',{name:'分析模型'})).toBeNull();
  expect(writes.map(w=>w.url)).toEqual([upload]);
  const form=writes[0].body as FormData;
  expect(form.get('file')).toBe(file);
  expect(form.get('staged')).toBe('true');
  expect(form.get('operationId')).toEqual(expect.any(String));
  expect(form.has('automatic')).toBe(false);
  return {writes,reads};
}

describe('视频创作工作台完整入口',()=>{
  it('自动匹配上传画幅可用的分辨率及对应时长，不需要用户打开高级设置',async()=>{
    const duration={mode:'options',values:[5,12]};
    const {writes}=await staged('failed',null,[{...model,id:'segment',name:'分段模型',resolutions:['720p','1080p'],
      segmentLimits:{duration,routes:[
        {duration:{mode:'fixed',min:5},ratios:['16:9'],resolutions:['720p']},
        {duration:{mode:'fixed',min:12},ratios:['9:16'],resolutions:['1080p']},
      ]}}]);
    choose('拉片改编精修');
    await waitFor(()=>expect(screen.getByLabelText('分段视频模型').textContent).toContain('12 秒'));
    expect(screen.queryByRole('combobox',{name:'分段视频分辨率'})).toBeNull();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('开始改编精修'));
    await screen.findByText('自动拉片中断');
    expect(writes.map(w=>w.url)).toEqual([upload,generate]);
    expect(JSON.parse(writes[1].body as string)).toMatchObject({
      goal:12,limit:12,production:{segment:true,video:'segment',resolution:'1080p'},
    });
  });

  it('上传一次后只填人物和商品替换，自动带入改编简报和对白审校，原片不重复提交',async()=>{
    const {writes}=await staged();
    choose('拉片改编精修');
    expect(screen.getByRole('button',{name:/高级设置/}).getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button('替换人物'));
    fireEvent.change(screen.getByLabelText('原人物 1'),{target:{value:'店员'}});
    fireEvent.change(screen.getByLabelText('替换后的人物 1'),{target:{value:'女店长'}});
    fireEvent.click(button('替换商品'));
    fireEvent.change(screen.getByLabelText('原商品 1'),{target:{value:'罐装咖啡'}});
    fireEvent.change(screen.getByLabelText('替换后的商品 1'),{target:{value:'绿茶'}});
    expect(writes.map(w=>w.url)).toEqual([upload]);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('开始改编精修'));
    await screen.findByText('自动拉片中断');
    expect(writes.map(w=>w.url)).toEqual([upload,generate]);
    const body=JSON.parse(writes[1].body as string);
    expect(body).toMatchObject({workflow:'adapt',analysisModel:'gemini-auto',language:'auto',automatic:true});
    expect(body.file).toBeUndefined();
    const director=JSON.parse(body.director);
    expect(director).toMatchObject({quality:true,auditAfter:true,adaptDialogue:true,images:[]});
    expect(director.replacements).toEqual([
      {kind:'person',from:'店员',to:'女店长',tag:''},
      {kind:'product',from:'罐装咖啡',to:'绿茶',tag:''},
    ]);
    for(const name of ['店员','女店长','罐装咖啡','绿茶'])expect(director.brief).toContain(name);
  });

  it.each([
    ['仅拉片分析','开始拉片分析','analysis'],
    ['拉片改编精修','开始改编精修','adapt'],
  ])('切换三个流程和剧本直导后，%s仅提交原项目一次',async(name,action,workflow)=>{
    const {writes}=await staged();
    const player=screen.getByLabelText('原片预览',{selector:'video'});
    choose('拉片改编精修');
    fireEvent.change(screen.getByLabelText('改编要求'),{target:{value:'保留窗边光影'}});
    const settings=screen.getByRole('button',{name:/高级设置/});
    expect(settings.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(settings);
    expect((screen.getByRole('combobox',{name:'分析模型'}) as HTMLSelectElement).value).toBe('gemini-auto');
    const dialogue=screen.getByRole('switch',{name:'允许改编对白'}) as HTMLInputElement;
    expect(dialogue.checked).toBe(false);
    fireEvent.click(dialogue);
    fireEvent.click(settings);
    fireEvent.click(button('剧本直导'));
    expect(screen.getByText('导入剧本')).toBeTruthy();
    fireEvent.click(button('视频创作'));
    expect(screen.getByDisplayValue('保留窗边光影')).toBeTruthy();
    choose('全自动复刻');
    choose('仅拉片分析');
    choose(name);
    expect(screen.getByLabelText('原片预览',{selector:'video'})).toBe(player);
    expect(writes).toHaveLength(1);
    expect(button(action).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    const start=button(action);
    fireEvent.click(start);
    fireEvent.click(start);
    await screen.findByText('自动拉片中断');
    expect(writes.map(w=>w.url)).toEqual([upload,generate]);
    const body=JSON.parse(writes[1].body as string);
    expect(body).toMatchObject({automatic:true,workflow,requestKey:'analysis-creation-1',analysisModel:'gemini-auto'});
    expect(body.file).toBeUndefined();
    if(workflow==='analysis')expect(body.director).toBeUndefined();
    else expect(JSON.parse(body.director)).toMatchObject({brief:'保留窗边光影',quality:true,auditAfter:true,adaptDialogue:true});
  });

  it.each(['failed','needs_review','result_error'] as const)('复刻首查 %s 时即使已有部分计划也不重新分析或生成素材',async status=>{
    const {writes,reads}=await staged(status,status==='failed'?null:partial);
    const before=reads.filter(url=>url===project).length;
    choose('全自动复刻');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('开始全自动复刻'));
    await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('原任务状态 '+status));
    expect(reads.filter(url=>url===project).length).toBeGreaterThan(before);
    expect(writes.map(w=>w.url)).toEqual([upload,generate]);
    const body=JSON.parse(writes[1].body as string);
    expect(body).toMatchObject({
      workflow:'replicate',requestKey:'analysis-creation-1',analysisModel:'gemini-auto',
    });
    expect(JSON.parse(body.director)).toMatchObject({quality:true,auditAfter:true,strategy:'compose'});
  });
});
