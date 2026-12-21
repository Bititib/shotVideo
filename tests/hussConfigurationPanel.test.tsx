import {channelC} from './fixtures/hussChannelC';
import {defaultRoutingLimits} from '../shared/modelRouting';
// @vitest-environment jsdom
import React from 'react';
import '@testing-library/jest-dom/vitest';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import Panel from '../client/src/components/ChannelModelConfigurationPanel';
import {hussConfigurationCatalog} from '../shared/hussConfiguration';
const api=vi.hoisted(()=>({list:vi.fn(),catalog:vi.fn(),save:vi.fn(),preview:vi.fn()}));
vi.mock('../client/src/api/admin',()=>({adminApi:{getChannelModelConfigurations:api.list,getAuthorizedChannelModels:api.catalog,saveChannelModelConfiguration:api.save,previewChannelModelRequest:api.preview}}));
afterEach(()=>{cleanup();vi.clearAllMocks();});
it.each(['bb-2.5-301010-渠道A','Midjourney V8.2'])('loads HUSS %s parameters and saves the appropriate kind',async upstream=>{
 const config={models:[],canAdd:true,canSync:true,huss:true,version:'v1'};
 api.list.mockResolvedValue(config);api.catalog.mockResolvedValue(hussConfigurationCatalog());api.save.mockResolvedValue(config);
 render(<Panel channelId={22} channelName="HUSS" channelType="huss" onClose={vi.fn()} onSaved={vi.fn()} onManage={vi.fn()}/>);
 fireEvent.click(await screen.findByText('添加新模型'));
 fireEvent.click(screen.getByText('读取已授权的上游型号'));
 await screen.findByRole('option',{name:upstream});
 fireEvent.change(screen.getByLabelText('上游模型 ID'),{target:{value:upstream}});
 const image=upstream==='Midjourney V8.2';
 if(!image)fireEvent.change(screen.getByLabelText('本站 API 模型 ID'),{target:{value:'new-video'}});
 expect(screen.getByLabelText('模型类型')).toHaveValue(image?'图片':'视频');
 expect(screen.getByLabelText('可选分辨率')).toHaveValue(image?'1K,2K':'720p');
 expect(screen.getByLabelText('最多参考视频')).toHaveValue(image?0:10);
 fireEvent.submit(document.querySelector('#channel-model-form')!);
 await waitFor(()=>expect(api.save).toHaveBeenCalled());
 expect(api.save.mock.calls[0][1]).toMatchObject({modelId:image?upstream:'new-video',upstreamModel:upstream,kind:image?'image':'video',limits:{maxVideos:image?0:10}});
 expect(api.save.mock.calls[0][1]).not.toHaveProperty('inputPrice');
});

it('shows the full account list including unsupported entries with reasons',async()=>{
 api.list.mockResolvedValue({models:[],canAdd:true,huss:true,version:'v1'});
 const limits=hussConfigurationCatalog().find(e=>e.kind==='video')!.limits;
 api.catalog.mockResolvedValue([...Array.from({length:12},(_,i)=>({id:'authorized-'+i,kind:'video',limits})),{id:'other-protocol',unavailableReason:'未返回统一视频能力'}]);
 render(<Panel channelId={22} channelName="HUSS" channelType="huss" onClose={vi.fn()} onSaved={vi.fn()} onManage={vi.fn()}/>);
 fireEvent.click(await screen.findByText('添加新模型'));fireEvent.click(screen.getByText('读取已授权的上游型号'));
 expect(await screen.findByRole('option',{name:'authorized-11'})).toBeEnabled();
 expect(screen.getByRole('option',{name:'other-protocol（暂不可配置）'})).toBeDisabled();
 const unsupported=screen.getAllByRole('listitem').find(item=>item.textContent?.startsWith('other-protocol：'));
 expect(unsupported).toHaveTextContent(/^other-protocol：未返回统一视频能力$/);
 expect(screen.getByText('已授权 13 个型号，其中 12 个具备可配置协议。')).toBeInTheDocument();
});


it('channel C is selectable and fills the required minimum reference image',async()=>{
 const config={models:[],canAdd:true,huss:true,version:'v1'};
 const limits={...defaultRoutingLimits(),minImages:1,maxImages:30,maxVideos:10,maxAudios:10,maxReferences:50,resolutions:channelC.resolutions,ratios:channelC.ratios,duration:{mode:'range',min:4,max:30,step:1,values:[]},defaultSeconds:30};
 api.list.mockResolvedValue(config);api.catalog.mockResolvedValue([{id:channelC.model,kind:'video',limits}]);api.save.mockResolvedValue(config);
 render(<Panel channelId={22} channelName="HUSS" channelType="huss" onClose={vi.fn()} onSaved={vi.fn()} onManage={vi.fn()}/>);
 fireEvent.click(await screen.findByText('添加新模型'));fireEvent.click(screen.getByText('读取已授权的上游型号'));
 expect(await screen.findByRole('option',{name:channelC.model})).toBeEnabled();
 fireEvent.change(screen.getByLabelText('上游模型 ID'),{target:{value:channelC.model}});
 expect(screen.getByLabelText('最少参考图')).toHaveValue(1);
 expect(screen.getByLabelText('可选分辨率')).toHaveValue('480p,720p,1080p');
 fireEvent.change(screen.getByLabelText('本站 API 模型 ID'),{target:{value:'custom-channel-c'}});
 fireEvent.submit(document.querySelector('#channel-model-form')!);
 await waitFor(()=>expect(api.save).toHaveBeenCalled());
 expect(api.save.mock.calls[0][1]).toMatchObject({upstreamModel:channelC.model,limits:{minImages:1}});
});
