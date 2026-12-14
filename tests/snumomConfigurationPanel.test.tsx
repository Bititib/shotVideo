// @vitest-environment jsdom
import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach,expect,it,vi } from 'vitest';
import { cleanup,fireEvent,render,screen,waitFor } from '@testing-library/react';
import Panel from '../client/src/components/ChannelModelConfigurationPanel';
const api=vi.hoisted(()=>({list:vi.fn(),remove:vi.fn(),catalog:vi.fn(),save:vi.fn(),preview:vi.fn()}));
vi.mock('../client/src/api/admin',()=>({adminApi:{removeChannelModelConfiguration:api.remove,getChannelModelConfigurations:api.list,getAuthorizedChannelModels:api.catalog,saveChannelModelConfiguration:api.save,previewChannelModelRequest:api.preview}}));
afterEach(()=>{cleanup();vi.clearAllMocks();});
it.each(['snumom',undefined])('snumom panel preserves material and frame settings with protocol=%s',async protocol=>{
 const config={models:[],canAdd:true,canSync:true,protocol,version:'v1'};
 api.list.mockResolvedValue(config);api.catalog.mockResolvedValue([{id:'new-snumom-video'}]);api.save.mockResolvedValue(config);
 render(<Panel channelId={14} channelName="snumom" channelType="snumom" onClose={vi.fn()} onSaved={vi.fn()} onManage={vi.fn()}/>);
 fireEvent.click(await screen.findByText('添加新模型'));fireEvent.click(screen.getByText('读取已授权的上游型号'));
 await screen.findByRole('option',{name:'new-snumom-video'});
 fireEvent.change(screen.getByLabelText('上游模型 ID'),{target:{value:'new-snumom-video'}});
 fireEvent.change(screen.getByLabelText('可选分辨率'),{target:{value:'720p,1080p'}});
 fireEvent.change(screen.getByLabelText('可选比例'),{target:{value:'16:9,9:16'}});
 fireEvent.change(screen.getByLabelText('计费方式'),{target:{value:'per_second'}});
 fireEvent.click(screen.getByLabelText(/参考视频计费/));
 fireEvent.change(screen.getByLabelText('最多参考视频'),{target:{value:'2'}});
 fireEvent.change(screen.getByLabelText('最多参考音频'),{target:{value:'3'}});
 const first=screen.getByLabelText('独立首帧'),last=screen.getByLabelText('独立尾帧');
 expect(last).toBeDisabled();
 fireEvent.click(first);fireEvent.click(last);
 expect(last).toBeChecked();
 fireEvent.click(first);
 expect(last).not.toBeChecked();
 expect(last).toBeDisabled();
 fireEvent.click(first);fireEvent.click(last);
 fireEvent.submit(document.querySelector('#channel-model-form')!);
 await waitFor(()=>expect(api.save).toHaveBeenCalled());
 expect(api.save.mock.calls[0][1]).toMatchObject({snumom:{billingType:'per_second',referenceVideoBilling:true},limits:{maxVideos:2,maxAudios:3,firstFrame:true,lastFrame:true,resolutions:['720p','1080p']}});
 expect(api.save.mock.calls[0][1]).not.toHaveProperty('inputPrice');
});
it('switches from video to Midjourney image limits and clears video billing',async()=>{
 const config={models:[],canAdd:true,canSync:true,protocol:'snumom',version:'v1'};
 const id='midjourney-mj-v8.2';
 const {snumomImageLimits}=await import('../shared/snumomImage');
 api.list.mockResolvedValue(config);api.catalog.mockResolvedValue([{id,kind:'image',limits:snumomImageLimits(id)}]);api.save.mockResolvedValue(config);
 render(<Panel channelId={14} channelName="snumom" channelType="snumom" onClose={vi.fn()} onSaved={vi.fn()} onManage={vi.fn()}/>);
 fireEvent.click(await screen.findByText('添加新模型'));fireEvent.click(screen.getByText('读取已授权的上游型号'));
 await screen.findByRole('option',{name:id});
 fireEvent.change(screen.getByLabelText('上游模型 ID'),{target:{value:id}});
 expect(screen.getByLabelText('接入协议')).toHaveValue('snumom 图片 JSON · 按次');
 expect(screen.queryByLabelText('计费方式')).toBeNull();
 expect(screen.queryByLabelText('独立首帧')).toBeNull();
 expect(screen.getByLabelText('最多参考图')).toHaveValue(5);
 fireEvent.click(screen.getByText('校验授权并添加模型'));
 await waitFor(()=>expect(api.save).toHaveBeenCalled());
 expect(api.save.mock.calls[0][1]).toMatchObject({kind:'image',modelId:id,limits:{maxOutputs:1,resolutions:['1080p']}});
});

it.each(['detach','delete'])('confirms %s with its scope and refreshes the selection',async action=>{
 const row={modelId:'custom-model',displayName:'Custom',capabilities:['video'],upstreamModel:'up',custom:true,linkedChannelCount:2};
 const builtin={...row,modelId:'builtin',displayName:'Built-in',custom:false};
 api.list.mockResolvedValue({models:[row,builtin],canAdd:true,version:'v3'});
 api.remove.mockResolvedValue({models:[builtin],canAdd:true,version:'v4'});
 const confirm=vi.spyOn(window,'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
 const onSaved=vi.fn();
 try {
  render(<Panel channelId={14} channelName="snumom" channelType="snumom" onClose={vi.fn()} onSaved={onSaved} onManage={vi.fn()}/>);
  const button=await screen.findByRole('button',{name:action==='delete'?'删除自定义模型':'解除关联'});
  fireEvent.click(button);
  expect(api.remove).not.toHaveBeenCalled();
  expect(confirm.mock.calls[0][0]).toContain(action==='delete'?'全部 2 个渠道':'仅移除当前渠道');
  fireEvent.click(button);
  await waitFor(()=>expect(onSaved).toHaveBeenCalledOnce());
  expect(api.remove).toHaveBeenCalledWith(14,'custom-model',action,'v3');
  expect(screen.queryByRole('button',{name:'删除自定义模型'})).toBeNull();
 } finally {confirm.mockRestore();}
});
