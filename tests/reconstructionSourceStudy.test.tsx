// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SourceStudy } from '../client/src/reconstruction-demo/SourceStudy';
import type { SourceReport } from '../client/src/reconstruction-demo/SourceInsights';

const source='/demo/projects/solo/source';
const shot=(id:string,title:string,start:number,end:number)=>({id,title,start,end});
function sample():SourceReport{
  const quality=(id:string,part:number,reasons:string[])=>({
    id,part,reasons,missing:['情绪'],source:'原片音视频直读',voice:'Whisper',hd:'未复核',
  });
  const fields=(count:number)=>[{key:'lighting',label:'光影',count}];
  return {
    version:1,mode:'website',settings:{analysisModel:'gemini-auto',depth:'professional'},
    storyAnalysis:{
      synopsis:'小顾顺着线索找到了商店。',
      scenes:[{index:1,event:'顾客写字。',link:'留下了线索。'},{index:2,event:'按名称搜索。',link:'找到店铺。'}],
      threads:[{setup:'01',payoff:'80',detail:'纸上的字与电脑屏幕一致。'}],
      cast:[{id:'r1',name:'小顾',role:'主角',arc:'逐渐释然'}],
    },
    shots:[
      {...shot('01','记下名字',0,3),action:'用蓝笔写下字母。'},
      shot('79','打开电脑',3,4.5),
      {...shot('80','搜索',4.5,7),shotSize:'近景',camera:'固定机位',angle:'俯拍',cameraHeight:'桌面上方',
        audio:'轻微的脚步声',lighting:'来自右侧的暖光',stateIn:'手指悬在键盘上',stateOut:'敲击回车键',
        composition:'键盘在近处',hand:'右手',focus:'键盘',propState:'纸张放在桌子上',beats:'抬起指尖，敲字',
        hdReview:{evidence:'桌面左侧有影子',frames:[137,164]}}
    ],
    screenText:[{start:4.5,end:6,text:'Shop now'}],
    lines:[{shotIds:['80'],text:'There!',speaker:'小顾',start:5,end:6}],
    parts:[{first:1,last:1,title:'餐馆',start:0,end:3},{first:2,last:3,title:'夜间',start:3,end:7}],
    sourceQuality:{
      total:3,flagged:2,reviewed:1,fields:fields(1),notes:['部分对白需要核对。'],
      shots:[quality('01',1,['核对字迹']),quality('79',2,[]),{...quality('80',2,['手部状态有变化']),hd:'已复核'}],
      parts:[
        {index:1,total:1,flagged:1,reviewed:0,method:'剧情模型',fields:fields(0)},
        {index:2,total:2,flagged:1,reviewed:1,method:'镜头与停顿估算',fields:fields(1)}
      ],
    },
  };
}
const button=(name:string|RegExp)=>screen.getByRole('button',{name});
const click=(name:string|RegExp)=>fireEvent.click(button(name));
const player=()=>screen.getByLabelText('原片片段') as HTMLVideoElement;
async function open(d:SourceReport, initial=0){
  const api=vi.fn(async()=>d),assets=vi.fn(),next=vi.fn();
  render(<SourceStudy id="solo" source={source} initial={initial} api={api as any} assets={assets} next={next}/>);
  await screen.findByRole('article',{name:'原片记录'});
  return {api,assets,next};
}

afterEach(()=>{
  cleanup();window.history.replaceState(null,'','/');
});

it('质量报告支持全片与本段切换，从待复核列表一键切段、定位专业记录，不写入 V1',async()=>{
  const data=sample(),before=JSON.stringify(data);
  const {api,assets,next}=await open(data);
  expect(screen.getByText(/gemini-auto · 专业拉片 · 高清复核 1 镜/)).toBeTruthy();
  click('质量报告');
  const coverage=()=>screen.getByRole('progressbar',{name:'光影'}) as HTMLProgressElement;
  expect(coverage().max).toBe(3);
  expect(coverage().value).toBe(1);
  expect(screen.getByText('部分对白需要核对。')).toBeTruthy();
  click('第 01 段');
  expect(coverage().max).toBe(1);
  expect(coverage().value).toBe(0);
  click(/查看 1 个待复核镜头/);
  expect(screen.queryByText('手部状态有变化')).toBeNull();
  click('全片');
  click(/手部状态有变化/);
  const card=within(screen.getByRole('region',{name:'S80 专业记录'}));
  expect(card.getByText('手部状态有变化')).toBeTruthy();
  for(const value of ['Shop now','Whisper','桌面上方','来自右侧的暖光','桌面左侧有影子','137、164','右手','键盘在近处','纸张放在桌子上'])expect(card.getByText(value)).toBeTruthy();
  expect(screen.getByText(/镜头与停顿估算 · 原片音视频直读/)).toBeTruthy();
  expect(player().getAttribute('src')).toBe('/demo/projects/solo/delivery/clip/2?version=1');
  fireEvent.loadedMetadata(player());
  expect(player().currentTime).toBeCloseTo(1.5);
  expect(window.location.search).toBe('?part=2&shot=80');
  expect(screen.getByText(/There!/)).toBeTruthy();
  click('进入剧情改编');click('直接制作资产');
  expect(next).toHaveBeenCalledWith(2);
  expect(assets).toHaveBeenCalledWith(2);
  expect(api.mock.calls).toEqual([['/projects/solo/delivery?source=1']]);
  expect(JSON.stringify(data)).toBe(before);
});

it('镜号链接与剧情伏笔跳转共用原片相对时间，切段和切换镜头保持同步',async()=>{
  window.history.replaceState({},'','/analysis?part=2&shot=S80');
  await open(sample(),1);
  expect(screen.getByRole('region',{name:'S80 专业记录'})).toBeTruthy();
  fireEvent.loadedMetadata(player());
  expect(player().currentTime).toBeCloseTo(1.5);
  click('剧情脉络');
  expect(screen.getByText('小顾顺着线索找到了商店。')).toBeTruthy();
  expect(screen.getByText('按名称搜索。')).toBeTruthy();
  fireEvent.click(screen.getByText(/伏笔与回收/));
  click('S01');
  expect(screen.getByRole('region',{name:'S01 专业记录'})).toBeTruthy();
  expect(window.location.search).toBe('?part=1&shot=01');
  fireEvent.loadedMetadata(player());
  expect(player().currentTime).toBe(0);
  click(/02\s+夜间/);
  expect(window.location.search).toBe('?part=2');
  fireEvent.loadedMetadata(player());
  player().currentTime=1.8;
  fireEvent.timeUpdate(player());
  expect(button('跳到 S80').getAttribute('aria-current')).toBe('true');
});
it('按需对照当前镜的原片关键帧，以全片时码定位段内播放器，不提交分析请求',async()=>{
  window.history.replaceState({},'','/analysis?part=2&shot=S80');
  const api=vi.fn(async(url:string)=>url.endsWith('/source-frames/80')
    ? {shotId:'80',frames:[{frame:137,time:4.57,cited:true,src:'data:image/jpeg;base64,AA=='}]} : sample());
  render(<SourceStudy id="solo" source={source} initial={1} api={api as any} next={vi.fn()}/>);
  await screen.findByRole('button',{name:'对照原片关键帧'});
  fireEvent.loadedMetadata(player());
  const pause=vi.spyOn(player(),'pause').mockImplementation(()=>{});
  click('对照原片关键帧');
  fireEvent.click(await screen.findByText('首帧 · 模型引用'));
  expect(player().currentTime).toBeCloseTo(1.57);
  expect(pause).toHaveBeenCalledOnce();
  click('收起关键帧');click('对照原片关键帧');
  expect(api.mock.calls).toEqual([['/projects/solo/delivery?source=1'],['/projects/solo/delivery/source-frames/80']]);
});

it('未保存报告的本机项目仍可预览与导出，不将占位动作显示为视觉分析',async()=>{
  const d=sample();
  delete d.sourceQuality;delete d.storyAnalysis;delete d.settings;
  d.mode='local';
  d.shots[0].action='按原片 0–3 秒的构图与动作复现，具体动作待核。';
  await open(d);
  expect(screen.queryByText(/具体动作待核/)).toBeNull();
  expect(screen.getByText('检测分段',{exact:false})).toBeTruthy();
  expect(screen.queryByRole('button',{name:/待复核/})).toBeNull();
  expect(screen.getByRole('link',{name:'导出拉片'}).getAttribute('href')).toBe('/demo/projects/solo/delivery/archive?version=1');
  click('质量报告');
  expect(screen.getByText(/此版本没有质量报告/)).toBeTruthy();
  click('剧情脉络');
  expect(screen.getByText(/本机检测仅记录切点/)).toBeTruthy();
});
