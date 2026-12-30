// @vitest-environment jsdom
import React from 'react';
import { BrowserRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { VideoReconstructionApp } from '../client/src/reconstruction-demo/main';
import VideoReconstructionPage from '../client/src/pages/analysis/VideoReconstructionPage';

const root='/app/video-reconstruction';
const project='/demo/projects/creation-1';
const upload='/demo/projects/upload';
const generate=project+'/analysis/main/generate';
const button=(name:string)=>screen.getByRole('button',{name}) as HTMLButtonElement;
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

async function staged(status:'failed'|'needs_review'|'result_error'='failed',plan:object|null=null,segments?:object[],website=false){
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
    if(website){
      expect(url).toMatch(/^\/api\/video-reconstruction\//);
      expect((options.headers as any)?.Authorization).toBe('Bearer test-session');
      url=url.replace('/api/video-reconstruction','/demo');
    }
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
    if(url===project+'/delivery?source=1')return reply({...partial,version:1,parts:[],coverage:[],stages:[],lines:[],screenText:[]});
    throw Error('意外读取 '+url);
  }));
  window.history.replaceState(null,'',root);
  render(<BrowserRouter>{website?<VideoReconstructionPage/>:<VideoReconstructionApp/>}</BrowserRouter>);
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
  it('正式网站页面上传、启动专业拉片与查询项目均使用登录用户的站内接口',async()=>{
    window.localStorage.setItem('token','test-session');
    try {
      const {writes}=await staged('failed',null,[],true);
      fireEvent.click(screen.getByRole('button',{name:/高级设置/}));
      fireEvent.change(screen.getByLabelText('分析深度'),{target:{value:'professional'}});
      fireEvent.click(screen.getByRole('checkbox'));
      fireEvent.click(button('开始拉片分析'));
      await screen.findByText('自动拉片中断');
      expect(writes.map(item=>item.url)).toEqual([upload,generate]);
      expect(JSON.parse(writes[1].body as string)).toMatchObject({
        analysisModel:'gemini-auto',automatic:true,storyWorkflow:true,workflow:'analysis',depth:'professional',
      });
    } finally {window.localStorage.removeItem('token');}
  });

  it('即使有可用视频模型，上传后也仅分析原片，不提交视频生成和改编参数',async()=>{
    const {writes}=await staged('failed',null,[{...model,id:'segment',name:'分段模型',resolutions:['720p'],
      segmentLimits:{duration:{mode:'options',values:[5,12]}}}]);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByLabelText('分段视频模型')).toBeNull();
    expect(screen.queryByLabelText('改编要求')).toBeNull();
    expect(screen.queryByRole('button',{name:/替换人物|替换商品/})).toBeNull();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('开始拉片分析'));
    await screen.findByText('自动拉片中断');
    expect(writes.map(w=>w.url)).toEqual([upload,generate]);
    const body=JSON.parse(writes[1].body as string);
    expect(body).toMatchObject({workflow:'analysis',analysisModel:'gemini-auto',language:'auto',automatic:true,goal:30,storyWorkflow:true,depth:'standard'});
    expect(body.file).toBeUndefined();
    expect(body.director).toBeUndefined();
    expect(body.production).toBeUndefined();
  });

  it('改变分析深度后重新确认计费，原片仍只上传一次',async()=>{
    const {writes}=await staged();
    fireEvent.click(screen.getByRole('button',{name:/高级设置/}));
    fireEvent.click(screen.getByRole('checkbox'));
    expect(button('开始拉片分析').disabled).toBe(false);
    fireEvent.change(screen.getByLabelText('分析深度'),{target:{value:'professional'}});
    expect(button('开始拉片分析').disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('开始拉片分析'));
    await screen.findByText('自动拉片中断');
    expect(writes.map(w=>w.url)).toEqual([upload,generate]);
    expect(JSON.parse(writes[1].body as string)).toMatchObject({storyWorkflow:true,depth:'professional'});
  });

  it('进入剧本直导再返回保留分析选项，双击开始只在原项目提交一次',async()=>{
    const {writes}=await staged();
    const player=screen.getByLabelText('原片预览',{selector:'video'});
    const settings=screen.getByRole('button',{name:/高级设置/});
    expect(settings.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(settings);
    expect((screen.getByRole('combobox',{name:'分析模型'}) as HTMLSelectElement).value).toBe('gemini-auto');
    fireEvent.change(screen.getByLabelText('原声语言'),{target:{value:'ja'}});
    fireEvent.change(screen.getByLabelText('每段约多少秒'),{target:{value:'21'}});
    fireEvent.click(settings);
    fireEvent.click(button('剧本直导'));
    expect(screen.getByText('导入剧本')).toBeTruthy();
    fireEvent.click(button('视频创作'));
    expect(screen.getByLabelText('原片预览',{selector:'video'})).toBe(player);
    expect(writes).toHaveLength(1);
    expect(button('开始拉片分析').disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    const start=button('开始拉片分析');
    fireEvent.click(start);
    fireEvent.click(start);
    await screen.findByText('自动拉片中断');
    expect(writes.map(w=>w.url)).toEqual([upload,generate]);
    const body=JSON.parse(writes[1].body as string);
    expect(body).toMatchObject({automatic:true,workflow:'analysis',requestKey:'analysis-creation-1',
      analysisModel:'gemini-auto',language:'ja',goal:21});
    expect(body.file).toBeUndefined();
    expect(body.director).toBeUndefined();
  });

  it.each(['failed','needs_review','result_error'] as const)('拉片首查 %s 时保留任务错误，不重新分析或生成素材',async status=>{
    const {writes,reads}=await staged(status);
    const before=reads.filter(url=>url===project).length;
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('开始拉片分析'));
    await screen.findByText('原任务状态 '+status);
    expect(reads.filter(url=>url===project).length).toBeGreaterThan(before);
    expect(writes.map(w=>w.url)).toEqual([upload,generate]);
    const body=JSON.parse(writes[1].body as string);
    expect(body).toMatchObject({
      workflow:'analysis',requestKey:'analysis-creation-1',analysisModel:'gemini-auto',
    });
    expect(body.director).toBeUndefined();
    expect(body.production).toBeUndefined();
  });
  it.each(['needs_review','result_error'] as const)('拉片 %s 已有部分计划也不自动生成素材或重复分析',async status=>{
    const {writes,reads}=await staged(status,partial);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('开始拉片分析'));
    await waitFor(()=>expect(reads).toContain(project+'/delivery?source=1'));
    expect(writes.map(w=>w.url)).toEqual([upload,generate]);
    expect(JSON.parse(writes[1].body as string).workflow).toBe('analysis');
  });
});
