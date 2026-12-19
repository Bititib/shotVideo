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
  images: vi.fn(), videos: vi.fn(), cachedImages: vi.fn(), cachedVideos: vi.fn(),
  fetchImages: vi.fn(), fetchVideos: vi.fn(), quote: vi.fn(), phone: false,
}));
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
  cleanup(); consumeStudioHandoff(); sessionStorage.clear(); clearPhoneDrafts();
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
