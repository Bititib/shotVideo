// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ExploreHubPage from '../client/src/pages/ExploreHubPage';
import VideoPage from '../client/src/pages/analysis/VideoPage';
import ImageGenPage from '../client/src/pages/analysis/ImageGenPage';
import { useAuthStore } from '../client/src/stores/authStore';
import { saveStudioHandoff, consumeStudioHandoff, STUDIO_HANDOFF_KEY } from '../client/src/utils/studioHandoff';
import { clearPhoneDrafts } from '../client/src/hooks/usePhoneDraft';
import { defaultRoutingLimits } from '../shared/modelRouting';

const mocks = vi.hoisted(() => ({
  library: vi.fn(), images: vi.fn(), videos: vi.fn(), cachedImages: vi.fn(), cachedVideos: vi.fn(),
  fetchImages: vi.fn(), fetchVideos: vi.fn(), quote: vi.fn(), phone: false,
}));
vi.mock('../client/src/utils/smartAssetLibrary', () => ({ loadSmartLibrary: mocks.library }));
vi.mock('../client/src/api/imageGen', async original => ({
  ...await original<any>(), fetchImageModels: mocks.fetchImages, getCachedImageModels: mocks.cachedImages, generateImage: mocks.images,
}));
vi.mock('../client/src/api/video', () => ({
  getCachedVideoModels: mocks.cachedVideos, fetchVideoModels: mocks.fetchVideos, generateVideo: mocks.videos,
}));
vi.mock('../client/src/api/content', () => ({ contentApi: { getMyContents: async () => ({ items: [], total: 0 }) } }));
vi.mock('../client/src/api/showcase', () => ({ showcaseApi: { list: async () => ({ works: [] }) } }));
vi.mock('../client/src/stores/skillStore', async original => ({
  ...await original<any>(), useSkillStore: () => ({ customSkills: [], publicSkills: [], loadedFromServer: true }),
}));
vi.mock('../client/src/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => mocks.phone }));
vi.mock('../client/src/hooks/useAuthGuard', () => ({ useAuthGuard: () => () => true }));
vi.mock('../client/src/hooks/useVideoQuote', () => ({ useVideoQuote: mocks.quote }));
vi.mock('../client/src/components/FaceProcessingModal', () => ({ default: () => null }));
vi.mock('../client/src/components/ImageSlicerModal', () => ({ default: () => null }));
vi.mock('../client/src/utils/idb', () => ({ getAssets: async () => [], saveAsset: vi.fn(), deleteAsset: vi.fn() }));
vi.mock('../client/src/utils/imageNormalization', async original => ({
  ...await original<any>(), findUnreadableImageIndexes: async () => [],
}));

const images = [
  { id: 'default-image', name: '默认图片', available: true, maxReferenceImages: 2 },
  { id: 'image+2', name: '目标图片', available: true, maxReferenceImages: 2 },
];
const videos = [
  { id: 'default-video', name: '默认视频', available: true, allowedSeconds: [6], rates: { '720p': 1 } },
  { id: 'video+2', name: '目标视频', available: true, allowedSeconds: [5, 10], rates: { '720p': 1 },
    routingLimits: { ...defaultRoutingLimits(), defaultSeconds: 10, ratios:['16:9','9:16'], resolutions:['720p'] } },
];
const auth = useAuthStore.getState();
beforeEach(() => {
  mocks.phone = false;
  mocks.library.mockResolvedValue({ entries: [], warning: '' });
  mocks.images.mockReturnValue(new AbortController());
  mocks.videos.mockReturnValue(new AbortController());
  mocks.cachedVideos.mockReturnValue(videos);
  mocks.cachedImages.mockReturnValue(images);
  mocks.fetchVideos.mockResolvedValue(videos);
  mocks.fetchImages.mockResolvedValue(images);
  mocks.quote.mockReturnValue({ quote: { cost: 1 }, loading: false, refresh: vi.fn() });
  useAuthStore.setState({ user: { id: 42 } as any, isAuthenticated: true });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
});
afterEach(() => {
  cleanup(); consumeStudioHandoff(); sessionStorage.clear(); localStorage.clear(); clearPhoneDrafts();
  vi.resetAllMocks(); vi.unstubAllGlobals(); useAuthStore.setState(auth);
});

it.each(['image', 'video'])('submits the exact model chosen on Explore for %s', async mode => {
  const image = mode === 'image';
  render(<MemoryRouter><Routes>
    <Route path="/" element={<ExploreHubPage/>}/>
    <Route path="/app/video" element={<VideoPage/>}/>
    <Route path="/app/image-gen" element={<ImageGenPage/>}/>
  </Routes></MemoryRouter>);
  if (image) {
    fireEvent.click(screen.getByTitle('选择生成模式'));
    fireEvent.click(screen.getByRole('button',{ name: '图片生成' }));
  }
  fireEvent.click(screen.getByTitle('当前模型：' + (image ? images[0].name : videos[0].name)));
  fireEvent.click(screen.getByText(image ? images[1].name : videos[1].name));
  const idea = screen.getByPlaceholderText(/描述画面（支持上传参考图/);
  fireEvent.change(idea,{target:{value:'直达工作室'}});
  fireEvent.keyDown(idea,{key:'Enter'});
  const button = await screen.findByRole('button',{name:image ? '开始生成图片' : '开始生成视频'});
  const generate = image ? mocks.images : mocks.videos;
  expect(generate).not.toHaveBeenCalled();
  expect(sessionStorage.getItem(STUDIO_HANDOFF_KEY)).toBeNull();
  fireEvent.click(button);
  await waitFor(()=>expect(generate).toHaveBeenCalledTimes(1));
  expect(generate.mock.calls[0][0]).toMatchObject({model: image ? images[1].id : videos[1].id, prompt:'直达工作室'});
});

it('initializes the requested video before quoting, ignoring a stale phone draft and waiting for the catalog', async () => {
  mocks.phone = true;
  const old = render(<MemoryRouter><VideoPage/></MemoryRouter>);
  await act(async()=>{});
  old.unmount();
  mocks.quote.mockClear();
  mocks.cachedVideos.mockReturnValue([videos[0]]);
  saveStudioHandoff({ mode:'video', modelId:videos[1].id, prompt:'技能视频', duration:5, aspectRatio:'9:16', createdAt:Date.now() });
  render(<React.StrictMode><MemoryRouter><VideoPage/></MemoryRouter></React.StrictMode>);
  await waitFor(()=>expect(mocks.quote).toHaveBeenLastCalledWith(videos[1].id, '720p', 5, true, []));
  expect(mocks.quote.mock.calls.every(call=>call[0]===videos[1].id)).toBe(true);
  fireEvent.click(screen.getByRole('button',{ name:'开始生成视频' }));
  await waitFor(()=>expect(mocks.videos).toHaveBeenCalledOnce());
  expect(mocks.videos.mock.calls[0][0]).toMatchObject({model:videos[1].id, prompt:'技能视频', video_length:5, aspect_ratio:'9:16'});
});

it('restores a stored image handoff with its source and clears unrelated phone draft data', async () => {
  mocks.phone = true;
  const old = render(<ImageGenPage initialPrompt="旧内容" initialImages={['data:image/png;base64,old']}/>);
  await act(async()=>{});
  old.unmount();
  const referenceUrl = 'data:image/png;base64,new';
  sessionStorage.setItem(STUDIO_HANDOFF_KEY, JSON.stringify({ mode:'image', modelId:images[1].id, prompt:'参考图改图', referenceUrl, createdAt:Date.now() }));
  render(<ImageGenPage/>);
  expect(screen.getByLabelText('生成模型')).toHaveValue(images[1].id);
  fireEvent.click(await screen.findByRole('button',{name:'开始改图'}));
  expect(mocks.images.mock.calls[0][0]).toMatchObject({model:images[1].id, reference_images:[referenceUrl], prompt:'参考图改图'});
});

it('accepts a model-only link on both editors and leaves the model editable', async () => {
  const view = render(<ImageGenPage routeModel={images[1].id}/>);
  expect(screen.getByLabelText('生成模型')).toHaveValue(images[1].id);
  fireEvent.change(screen.getByLabelText('生成模型'), {target:{value:images[0].id}});
  await act(async()=>{});
  expect(screen.getByLabelText('生成模型')).toHaveValue(images[0].id);
  view.unmount();
  render(<MemoryRouter initialEntries={['/app/video?model=video%2B2']}><VideoPage/></MemoryRouter>);
  await waitFor(()=>expect(mocks.quote).toHaveBeenLastCalledWith(videos[1].id,'720p',10,true,[]));
});

it.each(['image','video'] as const)('does not silently substitute another model for a missing %s model', async mode => {
  saveStudioHandoff({mode, prompt:'不能换模型', modelId:'retired', createdAt:Date.now()});
  render(<MemoryRouter>{mode==='image' ? <ImageGenPage/> : <VideoPage/>}</MemoryRouter>);
  await act(async()=>{});
  expect(screen.getByRole('button',{name:mode==='image'?'开始生成图片':'开始生成视频'})).toBeDisabled();
  if(mode==='image') {
    const field = screen.getByLabelText('生成模型');
    expect(field).toHaveValue('retired');
    fireEvent.submit(field.closest('form')!);
    fireEvent.change(field,{target:{value:images[0].id}});
    expect(screen.getByRole('button',{name:'开始生成图片'})).toBeEnabled();
  }
  expect(mocks.images).not.toHaveBeenCalled();
  expect(mocks.videos).not.toHaveBeenCalled();
});

function homeEditor(phone = false) {
  mocks.phone = phone;
  const catalog = [{ ...videos[1], routingLimits: { ...defaultRoutingLimits(), maxImages: 3, maxVideos: 2, maxAudios: 2 } }];
  mocks.cachedVideos.mockReturnValue(catalog);
  mocks.fetchVideos.mockResolvedValue(catalog);
  render(<MemoryRouter><Routes>
    <Route path="/" element={<ExploreHubPage/>}/>
    <Route path="/app/video" element={<VideoPage/>}/>
    <Route path="/app/image-gen" element={<ImageGenPage/>}/>
  </Routes></MemoryRouter>);
  return screen.getByPlaceholderText(/描述画面（支持上传参考图/);
}
const library = [
  { kind:'image', id:'portrait', title:'小雪.png', src:'data:image/png;base64,QQ==' },
  { kind:'video', id:'walk', title:'散步.mp4', src:'/api/media/walk' },
  { kind:'audio', id:'alto', title:'低声.wav', src:'/api/media/alto' },
  { kind:'image', id:'garden', title:'花园.png', src:'data:image/png;base64,Qg==' },
  { kind:'video', id:'run', title:'快跑.mp4', src:'/api/media/run' },
  { kind:'audio', id:'high', title:'高声.wav', src:'/api/media/high' },
];

it('keeps unmarked names, filenames and numbered headings literal on paste, manual scan and handoff', async () => {
  mocks.library.mockResolvedValue({entries:library,warning:''});
  const input = homeEditor();
  const prose = '参考视频2，花园里小雪先快跑再散步。小雪.png，低声.wav，图片1。';
  fireEvent.input(input,{inputType:'insertFromPaste',target:{value:prose}});
  fireEvent.click(screen.getByRole('button',{name:'智能引用'}));
  expect(input).toHaveValue(prose);
  expect(screen.queryByLabelText('已引用素材')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'开始生成'}));
  const start = await screen.findByRole('button',{name:'开始生成视频'});
  expect(mocks.library).not.toHaveBeenCalled();
  expect(mocks.videos).not.toHaveBeenCalled();
  fireEvent.click(start);
  await waitFor(()=>expect(mocks.videos).toHaveBeenCalledOnce());
  const payload = mocks.videos.mock.calls[0][0];
  expect(payload.prompt).toBe(prose);
  for (const field of ['reference_images','reference_videos','audio_urls']) expect(payload[field] || []).toEqual([]);
});

it.each([false,true])('inserts each attached media type at the home caret and hands off the matching slots (phone=%s)', async phone => {
  mocks.library.mockResolvedValue({entries:library,warning:''});
  const input = homeEditor(phone) as HTMLTextAreaElement;
  fireEvent.input(input,{inputType:'insertFromPaste',target:{value:'@小雪 @散步 @低声 @花园 @快跑 @高声'}});
  await screen.findByRole('button',{name:'插入 @音频2'});
  fireEvent.change(input,{target:{value:'背景待定，动作＠视，配音。'}});
  input.focus();
  const insert = (label:string,start:number,end=start) => {
    input.setSelectionRange(start,end);
    const button = screen.getByRole('button',{name:'插入 ' + label});
    fireEvent.mouseDown(button);
    fireEvent.click(button);
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(input.selectionEnd);
  };
  insert('@图片2',2,4);
  expect(input.value).toBe('背景@图片2 ，动作＠视，配音。');
  expect(input.selectionStart).toBe(input.value.indexOf('，'));
  insert('@视频2',input.value.lastIndexOf('，'));
  insert('@音频1',input.value.indexOf('。'));
  expect(input.value).toBe('背景@图片2 ，动作＠视频2 ，配音@音频1 。');
  fireEvent.click(screen.getByRole('button',{name:'移除@视频1'}));
  expect(input.value).toBe('背景@图片2 ，动作＠视频1 ，配音@音频1 。');
  expect(screen.queryByRole('button',{name:'插入 @视频2'})).toBeNull();
  expect(mocks.library).toHaveBeenCalledTimes(1);
  expect(mocks.videos).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'开始生成'}));
  const start = await screen.findByRole('button',{name:'开始生成视频'});
  expect(screen.getByDisplayValue('背景@图片2 ，动作＠视频1 ，配音@音频1 。')).toBeInTheDocument();
  expect(mocks.videos).not.toHaveBeenCalled();
  fireEvent.click(start);
  await waitFor(()=>expect(mocks.videos).toHaveBeenCalledOnce());
  expect(mocks.videos.mock.calls[0][0]).toMatchObject({
    reference_images:[library[0].src,library[3].src], reference_videos:[library[4].src], audio_urls:[library[2].src,library[5].src],
    prompt:'背景@Image2 ，动作@Video1 ，配音@Audio1 。',
  });
});

it('inserts a home upload by clicking its thumbnail before passing the draft to image editing',async () => {
  const input = homeEditor() as HTMLTextAreaElement;
  fireEvent.click(screen.getByTitle('选择生成模式'));
  fireEvent.click(screen.getByRole('button',{name:'图片生成'}));
  fireEvent.change(input,{target:{value:'修改主体。'}});
  fireEvent.change(document.querySelector('.lx-composer input[type=file]')!,{target:{files:[
    new File(['a'],'小雪.png',{type:'image/png'}),new File(['b'],'花园.png',{type:'image/png'}),
  ]}});
  const image = await screen.findByRole('button',{name:'插入 @图片2'});
  input.setSelectionRange(4,4);
  fireEvent.click(image.querySelector('img')!);
  expect(input).toHaveValue('修改主体@图片2 。');
  expect(mocks.library).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'开始生成'}));
  const send = await screen.findByRole('button',{name:'开始改图'});
  expect(mocks.images).not.toHaveBeenCalled();
  fireEvent.click(send);
  await waitFor(()=>expect(mocks.images).toHaveBeenCalledOnce());
  expect(mocks.images.mock.calls[0][0]).toMatchObject({
    prompt:'修改主体@Image2 。',editorPrompt:{prompt:'修改主体@图片2 。'},reference_images:['data:image/png;base64,YQ==','data:image/png;base64,Yg=='],
  });
});

it.each([false, true])('flushes a fast Enter, confirms the exact mixed order and never submits from home (phone=%s)', async phone => {
  mocks.library.mockResolvedValue({entries:library, warning:''});
  const input = homeEditor(phone);
  expect(screen.getByRole('switch', {name:'自动匹配素材'})).toHaveAttribute('aria-checked','true');
  const original = '花园 @花园 里小雪 @小雪 先快跑 @快跑 再散步 @散步，从高声 @高声 到低声 @低声。';
  fireEvent.change(input,{target:{value:original}});
  fireEvent.keyDown(input,{key:'Enter'});
  await screen.findByRole('button',{name:'移除@音频2'});
  expect(screen.getByText(/请核对后再次点击/)).toBeInTheDocument();
  expect(input).toHaveValue(original);
  fireEvent.click(screen.getByRole('button',{name:'移除@视频1'}));
  const remaining = original.replace('@快跑 ','');
  expect(input).toHaveValue(remaining);
  fireEvent.click(screen.getByRole('button',{name:'开始生成'}));
  const start = await screen.findByRole('button',{ name:'开始生成视频' });
  expect(screen.getByDisplayValue(remaining)).toBeInTheDocument();
  expect(mocks.videos).not.toHaveBeenCalled();
  expect(mocks.library).toHaveBeenCalledTimes(1);
  fireEvent.click(start);
  await waitFor(()=>expect(mocks.videos).toHaveBeenCalledTimes(1));
  expect(mocks.videos.mock.calls[0][0]).toMatchObject({
    reference_images:[library[3].src,library[0].src], reference_videos:[library[1].src], audio_urls:[library[5].src,library[2].src],
    prompt:'花园 @Image1 里小雪 @Image2 先快跑 再散步 @Video1，从高声 @Audio1 到低声 @Audio2。',
  });
});

it.each([false,true])('keeps manual matching and the setting across the home-to-image handoff (phone=%s)', async phone => {
  mocks.library.mockResolvedValue({entries:library,warning:''});
  const input = homeEditor(phone);
  fireEvent.click(screen.getByRole('switch',{name:'自动匹配素材'}));
  fireEvent.click(screen.getByTitle('选择生成模式'));
  fireEvent.click(screen.getByRole('button',{ name:'图片生成' }));
  fireEvent.change(input,{target:{value:'花园 @花园 里有小雪 @小雪。'}});
  fireEvent.click(screen.getByRole('button',{name:'智能引用'}));
  await screen.findByRole('button',{name:'移除@图片2'});
  fireEvent.click(screen.getByRole('button',{name:'移除@图片1'}));
  expect(input).toHaveValue('花园 里有小雪 @小雪。');
  fireEvent.click(screen.getByRole('button',{name:'开始生成'}));
  const send = await screen.findByRole('button',{name:'开始改图'});
  expect(screen.getByRole('textbox',{name:'修改要求'})).toHaveValue('花园 里有小雪 @小雪。');
  expect(screen.getByRole('switch',{name:'自动匹配素材'})).toHaveAttribute('aria-checked','false');
  fireEvent.click(send);
  await waitFor(()=>expect(mocks.images).toHaveBeenCalledOnce());
  expect(mocks.images.mock.calls[0][0]).toMatchObject({ prompt:'花园 里有小雪 @Image1。', reference_images:[library[0].src] });
});

it.each([false,true])('handles text first and files second on the home page (phone=%s)', async phone => {
  const input = homeEditor(phone);
  const raw = '  花园 ＠花园 里的小雪 @小雪  ';
  fireEvent.input(input, {inputType:'insertFromPaste', target:{value:raw}});
  await waitFor(()=>expect(mocks.library).toHaveBeenCalledOnce());
  const upload = document.querySelector('.lx-composer input[type=file]')!;
  fireEvent.change(upload, {target:{files:[new File(['a'],'小雪.png',{type:'image/png'}),new File(['b'],'花园.png',{type:'image/png'})]}});
  await screen.findByText(/已引用 2 项素材/);
  expect(input).toHaveValue(raw);
  expect(mocks.videos).not.toHaveBeenCalled();
  expect(mocks.library).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button',{name:'开始生成'}));
  const start = await screen.findByRole('button',{name:'开始生成视频'});
  expect(screen.getByDisplayValue(raw.trim())).toHaveValue(raw);
  fireEvent.click(start);
  await waitFor(()=>expect(mocks.videos).toHaveBeenCalledOnce());
  expect(mocks.videos.mock.calls[0][0]).toMatchObject({
    prompt:'花园 @Image2 里的小雪 @Image1', reference_images:['data:image/png;base64,YQ==','data:image/png;base64,Yg=='],
  });
});

it('keeps incompatible attachments visible and blocks a silent loss on mode change', async () => {
  mocks.library.mockResolvedValue({entries:library,warning:''});
  const input = homeEditor();
  fireEvent.change(input,{target:{value:'@低声说话'}});
  fireEvent.click(screen.getByRole('button',{name:'智能引用'}));
  await screen.findByRole('button',{name:'移除@音频1'});
  fireEvent.click(screen.getByTitle('选择生成模式'));
  fireEvent.click(screen.getByRole('button',{ name:'图片生成' }));
  expect(screen.getByRole('alert')).toHaveTextContent('音频');
  expect(screen.getByRole('button',{name:'开始生成'})).toBeDisabled();
  fireEvent.click(screen.getByRole('button',{name:'移除@音频1'}));
  expect(screen.getByRole('button',{name:'开始生成'})).toBeEnabled();
  expect(input).toHaveValue('说话');
});

it('never persists a partial array or transfers a private handoff across accounts', () => {
  saveStudioHandoff({mode:'image',prompt:'old',createdAt:Date.now()});
  saveStudioHandoff({mode:'image',ownerId:41,prompt:'别人的 @Image1',createdAt:Date.now(),
    references:{image:[{value:library[0].src}],video:[],audio:[]}});
  expect(sessionStorage.getItem(STUDIO_HANDOFF_KEY)).toBeNull();
  render(<MemoryRouter><ImageGenPage/></MemoryRouter>);
  expect(screen.getByRole('textbox',{name:'图片描述'})).toHaveValue('');
  expect(screen.queryByRole('img',{name:'参考图 1'})).toBeNull();
});
