// @vitest-environment jsdom
import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { V6K_FULL_720_MODEL as FULL, v6kFull720Limits } from '../shared/v6kFullReferenceVideo';
import { V6K_STABLE_720_MODEL as WD, v6kStable720Limits } from '../shared/v6kStableVideo';
import { ZHIYING_VIDEO_MODELS, zhiyingVideoSpec } from '../shared/zhiyingVideo';
import { canvasVideoReferenceLimits } from '../shared/canvasVideoReferences';
import { videoInputError } from '../client/src/canvas/videoInputs';
import { newNode } from '../shared/canvasModel';

const mocks=vi.hoisted(()=>({list:vi.fn(),detail:vi.fn(),generate:vi.fn(),history:vi.fn(),content:vi.fn()}));
vi.mock('../client/src/api/video',()=>({getCachedVideoModels:()=>[],fetchVideoModels:mocks.list,generateVideo:mocks.generate}));
vi.mock('../client/src/api/admin',()=>({adminApi:{getContent:mocks.detail}}));
vi.mock('../client/src/api/content',()=>({contentApi:{getMyContents:mocks.history,getById:mocks.content}}));
vi.mock('../client/src/hooks/useAuthGuard',()=>({useAuthGuard:()=>()=>true}));
vi.mock('../client/src/components/FaceProcessingModal',()=>({default:()=>null}));
vi.mock('../client/src/components/ImageSlicerModal',()=>({default:()=>null}));
vi.mock('../client/src/utils/idb',()=>({getAssets:async()=>[],saveAsset:vi.fn(),deleteAsset:vi.fn()}));
vi.mock('../client/src/hooks/useVideoQuote',()=>({useVideoQuote:()=>({quote:{cost:5.8},loading:false,error:null,refresh:vi.fn()})}));
vi.mock('../client/src/utils/imageNormalization',async original=>({...await original<any>(),findUnreadableImageIndexes:async()=>[]}));
import VideoPage from '../client/src/pages/analysis/VideoPage';
import HistoryPage from '../client/src/pages/analysis/HistoryPage';
import { useAuthStore } from '../client/src/stores/authStore';

beforeEach(()=>{
  vi.clearAllMocks();sessionStorage.clear();localStorage.clear();mocks.history.mockResolvedValue({items:[],total:0});mocks.content.mockResolvedValue({status:'processing'});
  mocks.generate.mockReturnValue(new AbortController());useAuthStore.setState({user:null,isAuthenticated:false});
  vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}unobserve(){}});
  mocks.list.mockResolvedValue([FULL,WD].map(id=>({id,name:id,description:'720P/5-30秒/按条计费',available:true,billingType:'per_call',allowedSeconds:Array.from({length:26},(_,i)=>i+5),rates:{'720p':id===FULL?5.8:6.5},routingLimits:id===FULL?v6kFull720Limits():v6kStable720Limits()})));
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();useAuthStore.setState({user:null,isAuthenticated:false});});
it('shows the requested full-model name and price separately from WD and shows supported video/audio references',async()=>{
  render(<MemoryRouter><VideoPage/></MemoryRouter>);
  const toggle=await screen.findByRole('button',{name:/Seedance 系列/});if(toggle.getAttribute('aria-expanded')!=='true')fireEvent.click(toggle);
  const panel=document.getElementById(toggle.getAttribute('aria-controls')!)!,entry=within(panel).getByText(FULL).closest('button')!;
  expect(within(panel).getByText(WD)).toBeVisible();expect(entry).toHaveTextContent('5.80');fireEvent.click(entry);
  expect(screen.getByRole('button',{name:'上传参考图片，最多 30 张'})).toBeVisible();expect(screen.getByRole('button',{name:'上传参考视频，最多 10 个'})).toBeVisible();expect(screen.getByRole('button',{name:'上传参考音频，最多 10 段'})).toBeVisible();
  expect(canvasVideoReferenceLimits(FULL)).toEqual({images:30,videos:10,audios:10});
  const images=Array.from({length:30},()=>({...newNode('image',{x:0,y:0}),src:'https://media.example/ref.jpg'}));
  expect(videoInputError({kind:'video',videoMode:'reference',model:FULL,ratio:'16:9',seconds:30,resolution:'720p'},images,v6kFull720Limits())).toBe('');
  const videos=Array.from({length:10},()=>({...newNode('video',{x:0,y:0}),src:'https://media.example/ref.mp4'}));
  const audios=Array.from({length:10},()=>({...newNode('audio',{x:0,y:0}),src:'https://media.example/ref.mp3'}));
  const options={kind:'video',videoMode:'multimodal',model:FULL,ratio:'16:9',seconds:30,resolution:'720p'} as const;
  expect(videoInputError(options,[...images,...videos,...audios],v6kFull720Limits())).toBe('');
  expect(videoInputError(options,[...images,...videos,...audios,videos[0]],v6kFull720Limits())).not.toBe('');
  expect(videoInputError(options,[...images,...videos,...audios,audios[0]],v6kFull720Limits())).not.toBe('');
  expect(mocks.generate).not.toHaveBeenCalled();
});
it('restores and sends all 30 images, 10 videos and 10 audios with the independent public ID and flat 5.8 quote',async()=>{
  const images=Array.from({length:30},(_,i)=>'https://media.example/image'+i+'.jpg');
  const videos=Array.from({length:10},(_,i)=>'https://media.example/video'+i+'.mp4'),audios=Array.from({length:10},(_,i)=>'https://media.example/audio'+i+'.mp3');
  mocks.detail.mockResolvedValue({id:42,metadata:{model:FULL,prompt:'极速音视频参考',seconds:30,resolution:'720p',aspect_ratio:'16:9',reference_images:images,reference_videos:videos,audio_urls:audios}});
  render(<MemoryRouter initialEntries={['/app/video?replicate=42']}><VideoPage/></MemoryRouter>);
  const submit=screen.getByRole('button',{name:'开始生成视频'});await waitFor(()=>expect(submit).toBeEnabled());fireEvent.click(submit);
  await waitFor(()=>expect(mocks.generate).toHaveBeenCalledTimes(1));expect(mocks.generate.mock.calls[0][0]).toMatchObject({model:FULL,video_length:30,resolution:'720p',expectedCost:5.8,reference_images:images});
  expect(mocks.generate.mock.calls[0][0].reference_videos).toEqual(videos);expect(mocks.generate.mock.calls[0][0].audio_urls).toEqual(audios);
});

it('renders new ratios and requires a valid duration after selecting a different resolution', async () => {
  const { limits } = zhiyingVideoSpec(ZHIYING_VIDEO_MODELS[0]);
  const id = 'Lx-Seedance-new';
  mocks.list.mockResolvedValue([{ id, name: id, available: true, strictReferences: true, promptMax: 2000,
    routingLimits: { ...limits, ratios: ['16:9', '32:9'], resolutions: ['720p','2K'], defaultSeconds: 5 },
    validationRules: { durationsByResolution: { '720p': [5, 8], '2K': [10] } }, allowedSeconds: [5,8,10],
    rates: { '720p': 1, '2K': 2 }, billingType: 'per_call' }]);
  render(<MemoryRouter><VideoPage/></MemoryRouter>);
  await screen.findByRole('button', { name: '5 秒' });
  fireEvent.click(screen.getByRole('button', { name: '16:9' }));
  fireEvent.click(screen.getByRole('button', { name: '32:9' }));
  fireEvent.click(screen.getByRole('button', { name: '720p' }));
  fireEvent.click(screen.getByRole('button', { name: '2K' }));
  fireEvent.click(screen.getByRole('button', { name: '请选择时长' }));
  expect(screen.queryByRole('button', { name: '8 秒' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '10 秒' }));
  fireEvent.change(document.querySelector('textarea')!, { target: { value: '光影' } });
  fireEvent.click(screen.getByRole('button', { name: '开始生成视频' }));
  await waitFor(() => expect(mocks.generate.mock.calls[0]?.[0]).toMatchObject({
    model: id, resolution: '2K', aspect_ratio: '32:9', video_length: 10,
  }));
});

it('shows the public name saved on each video while preserving old and unrelated history labels', async () => {
  const original = { id: 1, type: 'video', modelId: ZHIYING_VIDEO_MODELS[0], title: '旧片',
    createdAt: '2026-11-01T00:00:00Z', cost: 3, status: 'completed', metadata: '{}' };
  const renamed = { ...original, id: 2, title: '新片', metadata: JSON.stringify({ publicModelName: 'Lx-New-1' }) };
  const other = { ...original, id: 3, type: 'image', modelId: 'image-original', metadata: renamed.metadata };
  mocks.history.mockResolvedValue({ items: [original, renamed, other], total: 3 });
  mocks.content.mockResolvedValue({ ...renamed, metadata: JSON.parse(renamed.metadata) });
  render(<MemoryRouter><HistoryPage works /></MemoryRouter>);
  expect(await screen.findByText('Lx-New-1')).toBeVisible();
  expect(screen.getByText('Lx-Seedance2.5-1')).toBeVisible();
  expect(screen.getByText('image-original')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '查看新片详情' }));
  const detail = await screen.findByRole('dialog', { name: '新片' });
  expect(within(detail).getByText('Lx-New-1')).toBeVisible();
  expect(mocks.content).toHaveBeenCalledWith(2);
});

it('uses the renamed label on failed task feedback and the same internal ID when generating', async () => {
  const id = ZHIYING_VIDEO_MODELS[0], { limits } = zhiyingVideoSpec(id);
  mocks.list.mockResolvedValue([{ id, name: 'Lx-New-1', available: true, strictReferences: true,
    routingLimits: limits, allowedSeconds: [30], rates: { '720p': 2 }, billingType: 'per_call' }]);
  const refresh = vi.spyOn(useAuthStore.getState(), 'fetchProfile').mockResolvedValue(undefined);
  try {
    render(<MemoryRouter><VideoPage/></MemoryRouter>);
    fireEvent.click((await screen.findByText('Lx-New-1', { selector: 'button.earth-model-card p' })).closest('button')!);
    fireEvent.change(document.querySelector('textarea')!, { target: { value: '光影' } });
    fireEvent.click(screen.getByRole('button', { name: '开始生成视频' }));
    await waitFor(() => expect(mocks.generate.mock.calls[0]?.[0]).toMatchObject({ model: id }));
    act(() => { mocks.generate.mock.calls[0][1]({ type: 'error', message: '模拟上游拒绝' }); });
    fireEvent.click(await screen.findByRole('button', { name: '反馈' }));
    const dialog = screen.getByRole('dialog', { name: '反馈模型故障' });
    expect(within(dialog).getByText('Lx-New-1')).toBeVisible();
  } finally { refresh.mockRestore(); }
});

it('uses each Zhiying model default on selection and exposes only its supported references', async () => {
  mocks.list.mockResolvedValue(ZHIYING_VIDEO_MODELS.map(id => {
    const { displayName, limits } = zhiyingVideoSpec(id);
    return { id, name: displayName, available: true, routingLimits: limits, allowedSeconds: Array.from({length:26}, (_,i)=>i+5),
      rates: { [limits.resolutions[0]]:2 }, billingType:'per_call' };
  }));
  render(<MemoryRouter><VideoPage/></MemoryRouter>);
  for (const id of ZHIYING_VIDEO_MODELS) {
    const { displayName, limits } = zhiyingVideoSpec(id);
    const card = (await screen.findByText(displayName, {selector:'button.earth-model-card p'})).closest('button')!;
    fireEvent.click(card);
    expect(screen.getByRole('button', {name:`上传参考图片，最多 ${limits.maxImages} 张`})).toBeVisible();
    expect(screen.queryByRole('button', {name:/上传参考视频，最多/}) !== null).toBe(limits.maxVideos > 0);
    fireEvent.change(document.querySelector('textarea')!, {target:{value:'光影'}});
    fireEvent.click(screen.getByRole('button', {name:'开始生成视频'}));
    await waitFor(() => expect(mocks.generate.mock.calls.at(-1)?.[0]).toMatchObject({
      model:id, resolution:limits.resolutions[0], video_length:30,
    }));
  }
});
