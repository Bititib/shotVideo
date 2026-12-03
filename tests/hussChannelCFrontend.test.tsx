// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({ detail: vi.fn(), generate: vi.fn() }));
vi.mock('../client/src/api/admin', () => ({ adminApi: { getContent: mocks.detail } }));
vi.mock('../client/src/api/video', () => ({
  getCachedVideoModels: () => [],
  fetchVideoModels: async () => [{id:'custom-channel-c',name:'渠道C',available:true,requireRef:true,rates:{'720p':1},allowedSeconds:[30],routingLimits:limits}],
  generateVideo: mocks.generate,
  fetchVideoQuote: vi.fn(async (model: string, resolution: string, seconds: number) => ({ model, resolution, seconds, cost: 1, billingType: 'per_call' })),
}));
vi.mock('../client/src/api/content', () => ({ contentApi: { getMyContents: async () => ({items:[],total:0}) } }));
vi.mock('../client/src/hooks/useAuthGuard', () => ({ useAuthGuard: () => () => true }));
vi.mock('../client/src/components/FaceProcessingModal', () => ({default:()=>null}));
vi.mock('../client/src/components/ImageSlicerModal', () => ({default:()=>null}));
vi.mock('../client/src/utils/idb', () => ({getAssets:async()=>[],saveAsset:vi.fn(),deleteAsset:vi.fn()}));
import VideoPage from '../client/src/pages/analysis/VideoPage';
import { useAuthStore } from '../client/src/stores/authStore';
const initialAuth = useAuthStore.getState();


import {defaultRoutingLimits} from '../shared/modelRouting';
const limits={...defaultRoutingLimits(),minImages:1,maxImages:30,maxVideos:10,maxAudios:10,maxReferences:50,resolutions:['480p','720p','1080p'],ratios:['16:9'],duration:{mode:'range' as const,min:4,max:30,step:1,values:[]},defaultSeconds:30};
beforeEach(()=>{vi.clearAllMocks();mocks.generate.mockReturnValue(new AbortController());sessionStorage.clear();
 useAuthStore.setState({user:{id:1} as any,isAuthenticated:true});
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}unobserve(){}});
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();useAuthStore.setState(initialAuth);});
it.each([0,1])('video page enforces minimum reference count %s before submitting',async count=>{
 mocks.detail.mockResolvedValue({id:11983,metadata:JSON.stringify({model:'custom-channel-c',prompt:'castle',resolution:'720p',seconds:30,aspect_ratio:'16:9',reference_images:count?['/uploads/ref.jpg']:[],reference_videos:[],audio_urls:[]})});
 render(<MemoryRouter initialEntries={['/app/video?replicate=11983']}><VideoPage/></MemoryRouter>);
 const submit=screen.getByRole('button',{name:'开始生成视频'});
 await waitFor(()=>expect(submit).toBeEnabled());
 fireEvent.click(submit);
 if(!count){expect(await screen.findByText('图片数量需为 1–30')).toBeTruthy();expect(mocks.generate).not.toHaveBeenCalled();}
 else await waitFor(()=>expect(mocks.generate).toHaveBeenCalledWith(expect.objectContaining({model:'custom-channel-c',reference_images:['/uploads/ref.jpg']}),expect.anything()));
});
