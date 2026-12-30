// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StoryStudio } from '../client/src/reconstruction-demo/StoryStudio';
import { SegmentStudio } from '../client/src/reconstruction-demo/SegmentStudio';

afterEach(()=>{cleanup();vi.restoreAllMocks();});
const shot={id:'80',start:7,end:9,title:'餐巾上的字',action:'写下 GARLIC',scene:'餐馆',people:['Kato'],products:[],props:['笔'],vehicles:[]};
const line={id:'U1',start:7.5,end:8.5,shotIds:['80'],speaker:'Kato',en:'Garlic',zh:''};
const source={version:0,confirmed:false,settings:{language:'en',banned:'',product:'',brief:'',backstory:'',sellingPoints:''},shots:[shot],lines:[line]};
const draft={...source,version:1,settings:{...source.settings,banned:'蒜片、血压、雪茄'},shots:[{...shot,action:'写下 VELRO'}],
  lines:[{...line,zh:'搜这个名字。',en:'Look this up.'}]};
const report={draft,source,issues:[],parts:[{title:'午餐',first:1,last:1,start:7,end:9}]};

it('分场剧本一屏审改，禁词精确定位到抽屉，定稿只提交一次对白',async()=>{
  const api=vi.fn().mockResolvedValueOnce(report).mockResolvedValueOnce({...report,draft:{...draft,confirmed:true,version:2}});
  const refresh=vi.fn().mockResolvedValue(undefined);
  render(<StoryStudio id="demo" initial={0} api={api} source="/preview/projects/demo/source" models={[]} onDirtyChange={vi.fn()} refresh={refresh}/>);
  const english=await screen.findByLabelText('U1 英语主台词');
  expect(document.body.textContent).not.toMatch(/导演稿|提示词|首帧/);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByLabelText('S80 核心动作')).toBeNull();
  expect(screen.getByAltText('S80 原片缩略图').getAttribute('src')).toBe('/preview/projects/demo/original/80');
  expect(screen.getAllByText('00:07 – 00:09').length).toBeGreaterThan(0);
  expect((screen.getByLabelText('第 01 场 剧情叙述') as HTMLTextAreaElement).value).toBe('写下 VELRO');
  expect(screen.getByLabelText('U1 中文对照')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/预览原片/}));
  expect(screen.getByRole('dialog').querySelector('video')?.getAttribute('src')).toBe('/preview/projects/demo/delivery/clip/1?version=1');
  fireEvent.click(screen.getByRole('button',{name:'关闭'}));
  fireEvent.change(english,{target:{value:'Blood pressure?'}});
  fireEvent.click(screen.getByRole('button',{name:/确认剧本/}));
  const detail=within(screen.getByRole('dialog'));
  expect(detail.getByRole('alert').textContent).toContain('禁词');
  expect(detail.getByText('GARLIC',{exact:true,selector:'mark'})).toBeTruthy();
  expect(detail.getByText(/禁词残留 · 血压/)).toBeTruthy();
  const filter=detail.getByLabelText('按禁词定位');
  expect(filter.textContent).toMatch(/蒜片.*1 → 0 镜/);
  fireEvent.change(filter,{target:{value:'血压'}});
  expect(api).toHaveBeenCalledTimes(1);
  fireEvent.change(detail.getByLabelText('U1 英语主台词'),{target:{value:'Search here.'}});
  fireEvent.click(screen.getByRole('button',{name:'关闭'}));
  fireEvent.click(screen.getByRole('button',{name:/确认剧本/}));
  await waitFor(()=>expect(refresh).toHaveBeenCalledWith(true,1));
  expect(api.mock.calls[1][0]).toBe('/projects/demo/story');
  expect(api.mock.calls[1][1]).toMatchObject({action:'confirm',draft:{lines:[{...draft.lines[0],en:'Search here.'}]}});
  expect(api.mock.calls[1][1].draft.scenes[0].dialogues).toBeUndefined();
});

it('仅检测切点时过滤占位语，免补对白跳过改编，不提交模型',async()=>{
  const local={...source,shots:[{...shot,action:'按原片构图与动作复现，具体动作待核。未识别画面。'}],lines:[{...line,speaker:'',en:''}]};
  const api=vi.fn().mockResolvedValueOnce({...report,source:local,draft:local,reference:{localOnly:true,people:[],objects:[],summary:''}}).mockResolvedValueOnce({});
  const refresh=vi.fn().mockResolvedValue(undefined);
  render(<StoryStudio id="p" initial={0} models={[{id:'model',name:'AI',real:true}]} api={api} refresh={refresh} onDirtyChange={vi.fn()}/>);
  expect(await screen.findByText(/本机检测仅提取/)).toBeTruthy();
  expect(screen.getByText('待补充本段剧情')).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/具体动作待核|构图与动作复现|未识别画面/);
  expect(screen.queryByLabelText('产品名称')).toBeNull();
  expect(screen.getByLabelText('目标投放市场语言').querySelectorAll('option')).toHaveLength(9);
  fireEvent.click(screen.getByRole('button',{name:/跳过改编/}));
  await waitFor(()=>expect(refresh).toHaveBeenCalledWith(true,1));
  expect(api.mock.calls[1][1]).toEqual({action:'initialize'});
});

it('模板只填入指令，印尼语单语可边看原片边定稿，中文及原片不显示译文开关',async()=>{
  const api=vi.fn().mockResolvedValueOnce({...report,draft:source}).mockResolvedValueOnce(report);
  const refresh=vi.fn().mockResolvedValue(undefined);
  render(<StoryStudio id="p" initial={0} models={[]} api={api} refresh={refresh} onDirtyChange={vi.fn()}/>);
  fireEvent.click(await screen.findByRole('button',{name:'仅翻译为目标语言'}));
  expect((screen.getByLabelText('改编指令') as HTMLTextAreaElement).value).toContain('目标市场');
  expect(api).toHaveBeenCalledTimes(1);
  for(const value of ['zh','original']){
    fireEvent.change(screen.getByLabelText('目标投放市场语言'),{target:{value}});
    expect(screen.queryByLabelText('显示中文对照翻译')).toBeNull();
  }
  fireEvent.change(screen.getByLabelText('目标投放市场语言'),{target:{value:'id'}});
  expect(screen.queryByLabelText('U1 中文对照')).toBeNull();
  const cue=screen.getByLabelText('U1 印尼语主台词');
  fireEvent.change(cue,{target:{value:'Ayo!'}});
  fireEvent.click(screen.getByRole('button',{name:/确认剧本/}));
  await waitFor(()=>expect(refresh).toHaveBeenCalledWith(true,1));
  expect(api.mock.calls[1][1].draft.lines[0]).toMatchObject({id:'U1',translations:{id:'Ayo!'}});
});

it('只改当前场根据右侧叙述发起改稿，可撤销新版，历史需保存后生效',async()=>{
  const confirm=vi.spyOn(window,'confirm').mockReturnValue(true);
  const first={...shot,id:'01',start:0,end:7,title:'序',action:'走到街边'};
  const initial={...report,source:{...source,shots:[first,shot]},draft:{...draft,shots:[first,draft.shots[0]]},
    parts:[{first:1,last:1,start:0,end:7,title:'序'},{first:2,last:2,start:7,end:9,title:'午餐'}]};
  const updated={...initial,draft:{...initial.draft,version:2},history:[{version:1,confirmed:false,created:'2026-01-01'}]};
  const api=vi.fn().mockResolvedValueOnce(initial).mockResolvedValueOnce(updated).mockResolvedValueOnce(initial).mockResolvedValueOnce(updated);
  const refresh=vi.fn().mockResolvedValue(undefined);
  render(<StoryStudio id="p" initial={1} models={[{id:'model',name:'AI',real:true}]} api={api} refresh={refresh} onDirtyChange={vi.fn()}/>);
  const scene=await screen.findByLabelText('第 02 场 剧情叙述');
  fireEvent.change(scene,{target:{value:'把纸巾递给对方。'}});
  fireEvent.click(screen.getByRole('button',{name:'只改当前场次'}));
  fireEvent.click(screen.getByRole('button',{name:'AI 改稿'}));
  await waitFor(()=>expect(refresh).toHaveBeenCalledWith(false,2));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('第 02 场'));
  const input=api.mock.calls[1][1];
  expect(input).toMatchObject({action:'adapt',index:1,modelId:'model'});
  expect(input.draft.scenes[1].narrative).toBe('把纸巾递给对方。');
  fireEvent.click(screen.getByRole('button',{name:'撤销修改'}));
  expect((scene as HTMLTextAreaElement).value).toBe('把纸巾递给对方。');
  fireEvent.click(screen.getByRole('button',{name:'历史版本'}));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name:/载入/}));
  await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
  expect(api.mock.calls[2][0]).toBe('/projects/p/story/versions/1');
  fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
  await waitFor(()=>expect(api).toHaveBeenCalledTimes(4));
  expect(api.mock.calls[3][1]).toMatchObject({action:'save',draft:{version:2,restoreVersion:1}});
});

it('跳过改编时先保存未提交的草稿，保存失败会继续留在当前界面',async()=>{
  const api=vi.fn().mockResolvedValueOnce({...report,draft:source}).mockRejectedValueOnce(Error('版本冲突'))
    .mockResolvedValueOnce(report).mockResolvedValueOnce({});
  const refresh=vi.fn().mockResolvedValue(undefined);
  render(<StoryStudio id="p" initial={0} models={[]} api={api} refresh={refresh} onDirtyChange={vi.fn()}/>);
  fireEvent.change(await screen.findByLabelText('第 01 场 场次标题'),{target:{value:'新标题'}});
  fireEvent.click(screen.getByRole('button',{name:/跳过改编/}));
  expect((await screen.findByRole('alert')).textContent).toContain('版本冲突');
  expect(api.mock.calls[1][1].action).toBe('save');
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:/跳过改编/}));
  await waitFor(()=>expect(refresh).toHaveBeenCalledWith(true,1));
  expect(api.mock.calls.slice(1).map(c=>c[1].action)).toEqual(['save','save','initialize']);
});

it('整篇改稿可使用原片语言，直接从顶部导航离开可先保存手改内容',async()=>{
  const confirm=vi.spyOn(window,'confirm').mockReturnValue(true);
  const api=vi.fn().mockResolvedValueOnce({...report,draft:source}).mockResolvedValueOnce(report).mockResolvedValueOnce(report);
  const refresh=vi.fn().mockResolvedValue(undefined);
  let save:(()=>Promise<void>)|null=null;
  render(<StoryStudio id="p" initial={0} models={[{id:'m',name:'选中模型',real:true}]} api={api}
    registerSave={fn=>{save=fn;}} refresh={refresh} onDirtyChange={vi.fn()}/>);
  fireEvent.change(await screen.findByLabelText('目标投放市场语言'),{target:{value:'original'}});
  fireEvent.change(screen.getByLabelText('U1 原片语言主台词'),{target:{value:'Follow me.'}});
  fireEvent.click(screen.getByRole('button',{name:'AI 改稿'}));
  await waitFor(()=>expect(refresh).toHaveBeenCalledWith(false,1));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('全片'));
  expect(api.mock.calls[1][1]).toMatchObject({action:'adapt',modelId:'m',draft:{lines:[{original:'Follow me.'}]}});
  expect(api.mock.calls[1][1].index).toBeUndefined();
  fireEvent.change(screen.getByLabelText('第 01 场 场景氛围'),{target:{value:'傍晚的咖啡店'}});
  await save!();
  expect(api.mock.calls[2][1]).toMatchObject({action:'save',draft:{scenes:[{location:'傍晚的咖啡店'}]}});
});

it('导演稿在视频页编排和局部补充，不跳回剧情改编，不直接触发计费视频',async()=>{
  const onDirection=vi.fn().mockResolvedValue(undefined);
  const part={index:0,parentIndex:0,id:'part-01',start:0,end:5,target:5,title:'午餐',shotIds:['80'],cueCount:1,
    prompt:'',signature:'basis',references:[],directionReady:false,qualityProblem:'请先合成分段导演稿'};
  const props={projectId:'p',source:'',parts:[part],active:0,settings:null,busy:false,simulated:true,modelNotice:'',
    onSelect:vi.fn(),onGenerate:vi.fn(),onBatch:vi.fn(),onConfirm:vi.fn(),onEdit:vi.fn(),onAssets:vi.fn(),onNext:vi.fn(),onDirection};
  const view=render(<SegmentStudio {...props}/>);
  const selector=within(screen.getByRole('region',{name:'按剧情分段生成视频'}));
  fireEvent.click(selector.getByRole('button',{name:'编排 1 段导演稿'}));
  await waitFor(()=>expect(onDirection).toHaveBeenCalledWith('compose'));
  const ready={...part,directionReady:true,qualityProblem:'',directionText:'机位｜固定机位',prompt:'生成参数\n机位｜固定机位'};
  view.rerender(<SegmentStudio {...props} parts={[ready]}/>);
  fireEvent.click(selector.getByRole('button',{name:'修改导演稿'}));
  const update=ready.directionText+'\n落笔后停顿';
  fireEvent.change(screen.getByLabelText('编辑整段导演稿'),{target:{value:update}});
  fireEvent.click(selector.getByRole('button',{name:'保存本段导演稿'}));
  await waitFor(()=>expect(onDirection).toHaveBeenCalledWith('edit',ready,update));
  expect(props.onEdit).not.toHaveBeenCalled();
  expect(props.onGenerate).not.toHaveBeenCalled();
  expect(props.onBatch).not.toHaveBeenCalled();
});
