// @vitest-environment jsdom
import React from 'react';
import { BrowserRouter } from 'react-router-dom';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach,afterEach,expect,it,vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server/reconstruction-demo/store.mjs';
import { installStory } from '../server/reconstruction-demo/story-api.mjs';
import { VideoReconstructionApp } from '../client/src/reconstruction-demo/main';

let root:string, id:string, store:any, origin:string;
let requests:string[];
const model=vi.fn();
const handlers=new Map<string,Function>();
const current=()=>store.project(id);
const v1=()=>store.sql.prepare('SELECT body FROM delivery_versions WHERE project=? AND version=1').get(id).body;
async function story(method:string, suffix='', body?:any) {
  const version=suffix.split('/')[2];
  const route=method+' /projects/:id/story'+(version?'/versions/:version':suffix);
  const handler=handlers.get(route)!;
  let value:any;
  await handler({params:{id,version},method,body},{json:(result:any)=>{value=result;}});
  return value;
}
beforeEach(()=>{
  root=mkdtempSync(join(tmpdir(),'story-nav-'));
  store=createStore(root);
  id=store.create('切点测试');
  writeFileSync(join(root,id,'source.mp4'),'fixture');
  const shots=['01','02'].map((id,i)=>({id,start:i*5,end:i*5+5,characters:[],title:'镜头 S'+id,
    action:'按原片构图与动作复现，具体动作待核。',scene:'',caption:'',framePrompt:'',videoPrompt:''}));
  const parts=shots.map((s,i)=>({first:i+1,last:i+1,title:s.title,start:s.start,end:s.end}));
  const lines=[{id:'U1',start:1,end:2,text:'Hello',speaker:'',shotIds:['01']}];
  origin=JSON.stringify({version:1,shots,parts,lines,characters:[],mode:'local'});
  store.sql.prepare('INSERT INTO delivery_versions(project,version,body) VALUES (?,1,?)').run(id,origin);
  store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify({
    title:'切点测试',delivery:true,deliveryVersion:1,workflow:'analysis',storyWorkflow:true,
    assetSchema:1,duration:10,shots,characters:[],
  }),id);
  requests=[];
  const router={get:(route:string,fn:Function)=>handlers.set('GET '+route,fn),
    post:(route:string,fn:Function)=>handlers.set('POST '+route,fn)};
  installStory(router,'',store,(fn:Function)=>fn,undefined,model,new Set());
  const reply=(data:any)=>({ok:true,json:async()=>JSON.parse(JSON.stringify(data))});
  vi.spyOn(window,'scrollTo').mockImplementation(()=>{});
  Object.defineProperty(HTMLElement.prototype,'scrollIntoView',{configurable:true,value:vi.fn()});
  vi.stubGlobal('fetch',vi.fn(async(url:string,options:RequestInit={})=>{
    const base='/demo/projects/'+id;
    if(url==='/demo/projects')return reply([]);
    if(url==='/demo/analysis-configuration')return reply({selected:{mode:'mock'}});
    if(url==='/demo/styles')return reply([{id:'original',name:'原片'}]);
    if(url==='/demo/generation-models')return reply({text:[],image:[],video:[],segments:[]});
    if(url===base)return reply(current());
    if(url===base+'/delivery?source=1')return reply(JSON.parse(v1()));
    if(url.startsWith(base+'/story')){
      const data=options.body?JSON.parse(String(options.body)):undefined;
      if(data)requests.push(data.action);
      return reply(await story(options.method || 'GET',url.slice((base+'/story').length),data));
    }
    throw new Error('unexpected request '+url);
  }));
});
afterEach(()=>{
  cleanup();
  Reflect.deleteProperty(HTMLElement.prototype,'scrollIntoView');
  vi.unstubAllGlobals();vi.restoreAllMocks();
  window.history.replaceState(null,'','/');
  store.sql.close();
  rmSync(root,{recursive:true,force:true});
});
function open(step:string){
  window.history.replaceState(null,'','/app/video-reconstruction/project/'+id+'/'+step);
  render(<BrowserRouter><VideoReconstructionApp/></BrowserRouter>);
}
it('原片切点与缺说话人不阻塞直接进入资产、编辑导演稿，全程不发起模型请求',async()=>{
  open('analysis');
  const nav=within(await screen.findByRole('navigation',{name:'创作步骤导航'}));
  const optional=nav.getByRole('button',{name:/剧情改编（可选）/}) as HTMLButtonElement;
  expect(optional.disabled).toBe(false);
  const assets=nav.getByRole('button',{name:/资产制作/}) as HTMLButtonElement;
  expect(assets.disabled).toBe(false);
  fireEvent.click(assets);
  await screen.findByRole('region',{name:'资产制作'});
  fireEvent.click(nav.getByRole('button',{name:/分段导演稿与视频/}));
  const video=within(await screen.findByRole('region',{name:'按剧情分段生成视频'}));
  fireEvent.click(video.getByRole('button',{name:'修改导演稿'}));
  const box=video.getByLabelText('编辑整段导演稿') as HTMLTextAreaElement;
  expect(box.value).not.toMatch(/具体动作待核|构图与动作复现/);
  fireEvent.change(box,{target:{value:'傍晚，旅客跑向候车亭。\n1–2秒 旅客 “Wait!”'}});
  fireEvent.click(video.getByRole('button',{name:'保存本段导演稿'}));
  await waitFor(()=>expect(current().segments[0].directionReady).toBe(true));
  expect(current().segments[0].prompt).toContain('Wait!');
  expect(current().segments[0].directionCaptions).toEqual([{start:1,end:2,caption:'Wait!'}]);
  expect(requests).toEqual(['initialize','edit']);
  expect(current().plan.screenplay.sourceDefault).toBe(true);
  expect(model).not.toHaveBeenCalled();
  expect(v1()).toBe(origin);
});

it('导航跳过改编会保存未提交的改编指令，原片底稿与改稿历史相互独立',async()=>{
  open('script');
  const brief=await screen.findByLabelText('改编指令');
  fireEvent.change(brief,{target:{value:'把故事改成雨夜重逢'}});
  const nav=within(screen.getByRole('navigation',{name:'创作步骤导航'}));
  fireEvent.click(nav.getByRole('button',{name:/资产制作/}));
  await screen.findByRole('region',{name:'资产制作'});
  expect(requests).toEqual(['save','initialize']);
  expect(current().plan.storyDraft.settings.brief).toContain('雨夜重逢');
  expect(current().plan.screenplay.settings.brief).toBe('');
  const {draft}=await story('GET');
  draft.settings.brief='第二次修改';
  const second=await story('POST','',{action:'save',draft});
  expect(second.history.map((v:any)=>v.version)).toEqual([2,1]);
  const historical=await story('GET','/versions/1');
  expect(historical.draft.settings.brief).toContain('雨夜重逢');
  expect(historical.draft.scenes).toHaveLength(2);
  await expect(story('GET','/versions/99')).rejects.toThrow(/版本/);
  expect((await story('GET')).draft.settings.brief).toBe('第二次修改');
  expect(current().plan.screenplay.sourceDefault).toBe(true);
  expect(v1()).toBe(origin);
});
