// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({ personal:vi.fn(), apiHistory:vi.fn(), detail: vi.fn(), generate: vi.fn() }));
vi.mock('../client/src/api/admin', () => ({ adminApi: { getContent: mocks.detail } }));
vi.mock('../client/src/api/video', () => ({
  getCachedVideoModels: () => [{ id: 'seedance_v2.5', name: '默认模型', available: true }],
  fetchVideoModels: async () => [{ id: 'seedance_v2.5-101010', name: '多模态模型', available: true, rates: {'720p':1}, allowedSeconds:[6,10] }],
  generateVideo: mocks.generate,
  fetchVideoQuote: vi.fn(async (model: string, resolution: string, seconds: number) => ({ model, resolution, seconds, cost: 1, billingType: 'per_call' })),
}));
vi.mock('../client/src/api/content', () => ({ contentApi: { getById:mocks.personal, getMyApiHistoryById:mocks.apiHistory, getMyContents: async () => ({items:[],total:0}) } }));
vi.mock('../client/src/hooks/useAuthGuard', () => ({ useAuthGuard: () => () => true }));
vi.mock('../client/src/components/FaceProcessingModal', () => ({default:()=>null}));
vi.mock('../client/src/components/ImageSlicerModal', () => ({default:()=>null}));
vi.mock('../client/src/utils/idb', () => ({getAssets:async()=>[],saveAsset:vi.fn(),deleteAsset:vi.fn()}));
import VideoPage from '../client/src/pages/analysis/VideoPage';
import { useAuthStore } from '../client/src/stores/authStore';
const initialAuth = useAuthStore.getState();

const metadata = {
  model:'seedance_v2.5-101010',prompt:'[ref_0.jpg] [ref_video_1] [ref_audio_1] 一起跳舞',
  resolution:'720p',seconds:10,aspect_ratio:'9:16',
  reference_images:['/uploads/history-assets/a.jpg','/uploads/history-assets/b.jpg'],
  reference_videos:['/uploads/history-assets/a.mp4','/uploads/history-assets/b.mp4'],
  audio_urls:['/uploads/history-assets/a.mp3','/uploads/history-assets/b.wav'],
  first_frame:'/uploads/history-assets/first.jpg',last_frame:'/uploads/history-assets/last.jpg',
};
beforeEach(()=>{vi.clearAllMocks();mocks.generate.mockReturnValue(new AbortController());sessionStorage.clear();
  useAuthStore.setState({ user: { id: 1 } as any, isAuthenticated: true });
  vi.stubGlobal('ResizeObserver',class {observe(){} disconnect(){} unobserve(){}});
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();useAuthStore.setState(initialAuth);});
const mount=()=>render(<MemoryRouter initialEntries={['/app/video?replicate=11983']}><VideoPage/></MemoryRouter>);
describe('complete admin video replication',()=>{
  it('fetches full detail without session storage and submits every image, video, audio and frame in order',async()=>{
    mocks.detail.mockResolvedValue({id:11983,metadata:JSON.stringify(metadata)});
    mount();
    const submit=screen.getByRole('button',{name:'开始生成视频'});
    await waitFor(()=>expect(submit).toBeEnabled());
    expect(mocks.detail).toHaveBeenCalledWith(11983);
    fireEvent.click(submit);
    await waitFor(()=>expect(mocks.generate).toHaveBeenCalledOnce());
    expect(mocks.generate.mock.calls[0][0]).toMatchObject({
      model:metadata.model,video_length:10,resolution:'720p',aspect_ratio:'9:16',
      prompt:'@Image2 @Video2 @Audio2\n\n@Image1 @Video1 @Audio1 一起跳舞',
      reference_images:metadata.reference_images,reference_videos:metadata.reference_videos,
      audio_urls:metadata.audio_urls,first_frame:metadata.first_frame,last_frame:metadata.last_frame,
    });
  });
  it('restores original spellings, names, whitespace and all bindings without inserting unmentioned assets', async () => {
    const editorPrompt = {
      prompt: '  ＠院子.png 参考视频2 @视频2\n@aUdIo1 @图片1  ',
      namedReferences: [{start: 2, text: '＠院子.png', labels: ['图片2']}],
    };
    const prompt = '@Image2 参考视频2 @Video2\n@Audio1 @Image1';
    mocks.detail.mockResolvedValue({ id: 11983, metadata: { ...metadata, prompt, editorPrompt } });
    mount();
    const submit = screen.getByRole('button', { name: '开始生成视频' });
    await waitFor(() => expect(submit).toBeEnabled());
    const input = screen.getByPlaceholderText(/描述你想生成的视频/) as HTMLTextAreaElement;
    input.select();
    expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe(editorPrompt.prompt);
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.generate).toHaveBeenCalledOnce());
    expect(mocks.generate.mock.calls[0][0]).toMatchObject({
      prompt, editorPrompt, reference_images: metadata.reference_images,
      reference_videos: metadata.reference_videos, audio_urls: metadata.audio_urls,
    });
  });
  it('does not allow a partial replication to be submitted when detail assets are missing',async()=>{
    mocks.detail.mockResolvedValue({id:11983,metadata:{...metadata,reference_videos:[],referenceAssetCounts:{videos:2}}});
    mount();
    await screen.findByText(/参考素材不完整/);
    expect(screen.getByRole('button',{name:'开始生成视频'})).toBeDisabled();
    expect(mocks.generate).not.toHaveBeenCalled();
  });
});

it.each(['works','api-history'])('restores %s using the original account scope without submitting',async from=>{
  const detail=from==='works'?mocks.personal:mocks.apiHistory;
  detail.mockResolvedValue({id:11983,type:'video',metadata:JSON.stringify(metadata)});
  render(<MemoryRouter initialEntries={['/app/video?replicate=11983&from='+from]}><VideoPage/></MemoryRouter>);
  await waitFor(()=>expect(screen.getByRole('button',{name:'开始生成视频'})).toBeEnabled());
  expect(detail).toHaveBeenCalledWith(11983);
  expect(mocks.detail).not.toHaveBeenCalled();
  expect(mocks.generate).not.toHaveBeenCalled();
});
