// @vitest-environment jsdom
import React from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {defaultRoutingLimits} from '../shared/modelRouting';
import V6k from '../client/src/components/V6kModelConfigurationPanel';
import Zhiying from '../client/src/components/ZhiyingModelConfigurationPanel';
import Minikey from '../client/src/components/MinikeyModelConfigurationPanel';

const api=vi.hoisted(()=>({list:vi.fn(),remove:vi.fn()}));
vi.mock('../client/src/api/admin',()=>({adminApi:{
  getV6kModelConfigurations:api.list,getSiYueTianModelConfigurations:api.list,
  getZhiyingModelConfigurations:api.list,getMinikeyModelConfigurations:api.list,
  getZhiyingModelCatalog:async()=>({options:[],warnings:[]}),
  getMinikeyModelCatalog:async()=>{throw new Error('catalog offline');},
  removeChannelModelConfiguration:api.remove,
}}));
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.resetAllMocks();});

it.each(['v6k','siyuetian','zhiying','minikey'])('%s limits actions to custom models, confirms removal and refreshes',async kind=>{
  const modelId='Lx-Custom';
  const row={modelId,displayName:modelId,kind:'video',upstreamModel:'custom-upstream',enabled:true,routeEnabled:true,
    limits:defaultRoutingLimits(),editable:true,version:'edit',removal:{version:'remove',count:2}};
  api.list.mockResolvedValueOnce([row]).mockResolvedValue([]);
  api.remove.mockResolvedValue({});
  const onSaved=vi.fn(), props={channelId:21,onSaved,onClose:vi.fn()};
  const confirm=vi.spyOn(window,'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  render(kind==='minikey'?<Minikey {...props}/>:kind==='zhiying'?<Zhiying {...props}/>:<V6k {...props} siYueTian={kind==='siyuetian'}/>);
  if(kind==='minikey'||kind==='zhiying') fireEvent.click(await screen.findByRole('button',{name:/Lx-Custom/}));
  fireEvent.click(await screen.findByRole('button',{name:'删除自定义模型'}));
  expect(confirm.mock.calls[0][0]).toContain('全部 2 个渠道');
  expect(api.remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'解除关联'}));
  await waitFor(()=>expect(onSaved).toHaveBeenCalledOnce());
  expect(api.remove).toHaveBeenCalledWith(21,modelId,'detach','remove');
  expect(screen.queryByRole('button',{name:'删除自定义模型'})).toBeNull();
});
