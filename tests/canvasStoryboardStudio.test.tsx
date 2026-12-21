// @vitest-environment jsdom
import React from 'react';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CanvasStudio from '../client/src/canvas/CanvasStudio';
import { newDocument, newNode, parseDocument, type CanvasDocument } from '../client/src/canvas/model';
import { chatApi, streamChatTurn } from '../client/src/api/chat';
import { useAuthStore } from '../client/src/stores/authStore';
import { streamGeneration } from '../client/src/canvas/generation';

vi.mock('../client/src/api/chat', () => ({
  chatApi: { models: vi.fn(async () => [{id:'test-chat', name:'对话测试'}]), turns:vi.fn() },
  streamChatTurn:vi.fn(),
}));
vi.mock('../client/src/canvas/generation', async orig => ({...await orig<any>(),streamGeneration:vi.fn()}));

const answer = JSON.stringify({shots:[
  { title:'航拍', prompt:'[[A2]] 中的 [[A1]]，保留 [[A3]]。',assetIds:['A2','A1','A3'],seconds:6 },
  { title:'定格', prompt:'[[A1]] 转身。',assetIds:['A1'],seconds:5 },
]});
function mount(initial: CanvasDocument) {
  let current = initial;
  const onChange = (doc: CanvasDocument) => { current = doc; };
  const view = render(<MemoryRouter><CanvasStudio initial={initial} projects={[initial]} onChange={onChange}
    status="已同步" onSwitch={vi.fn()} onCreate={vi.fn()}/></MemoryRouter>);
  return { current: () => current, ...view };
}
function fixture() {
  const doc = newDocument();
  doc.nodes = ['林夏','海岸','潮声'].map((title,i) => ({
    ...newNode(i === 2 ? 'audio' : 'image',{x:10,y:i*300}), title, src:'/api/media/' + i,
    versions:[{id:'v'+i,src:'/api/media/old'+i,createdAt:1,prompt:'旧提示词'}],
  }));
  return doc;
}
const click = (name:string) => fireEvent.click(screen.getByRole('button',{name,exact:true}));
const confirm = async () => {
  click('AI 助手');
  await screen.findByText('对话测试');
  fireEvent.change(screen.getByLabelText('分镜需求'),{target:{value:'写两个镜头'}});
  click('预览分镜请求');
  expect(streamChatTurn).not.toHaveBeenCalled();
  click('确认发送并计费');
};
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('ResizeObserver',class { observe(){} disconnect(){} });
  useAuthStore.setState({user:{id:22} as any,isLoading:false,isAuthenticated:true});
  vi.mocked(streamChatTurn).mockImplementation(async (_,req) => ({id:req.requestId, status:'complete',answer,question:req.question,model:req.model,error:null}));
});
afterEach(() => {cleanup();sessionStorage.clear();vi.clearAllMocks();vi.unstubAllGlobals();});

it('sends only after confirmation, attaches the exact ordered references once, preserves versions, and restores drafts on redo',async () => {
  const doc=fixture(), app=mount(doc);
  expect(chatApi.models).not.toHaveBeenCalled();
  await confirm();
  const add = await screen.findByText('添加 2 个草稿到画布');
  expect(app.current().nodes).toHaveLength(3);
  expect(streamChatTurn).toHaveBeenCalledTimes(1);
  expect(vi.mocked(streamChatTurn).mock.calls[0][1].question).not.toContain('/api/media/');
  fireEvent.click(add);
  expect(app.current().nodes).toHaveLength(5);
  const [a,b] = app.current().nodes.slice(3);
  expect(a.settings?.seconds).toBe(6);
  expect(app.current().edges.map(e=>e.from)).toEqual([doc.nodes[1].id,doc.nodes[0].id,doc.nodes[2].id,doc.nodes[0].id]);
  const saved=parseDocument(app.current());
  expect(saved.drafts?.[a.id].prompt).toContain('@Image1 中的 @Image2');
  expect(saved.drafts?.[b.id].referenceBindings).toEqual({图片1:doc.nodes[0].id});
  expect(saved.drafts?.[a.id].referenceBindings).toMatchObject({图片1:doc.nodes[1].id,音频1:doc.nodes[2].id});
  expect(saved.nodes[0].versions?.[0].prompt).toBe('旧提示词');
  expect(saved.nodes[3].storyboardId).toBe(a.storyboardId);
  expect(saved.nodes[3].job).toBeUndefined();
  fireEvent.click(screen.getByText('已添加到画布'));
  expect(app.current().nodes).toHaveLength(5);
  click('撤销');
  expect(app.current().nodes).toHaveLength(3);
  expect(app.current().edges).toHaveLength(0);
  expect(app.current().drafts?.[a.id]).toBeUndefined();
  click('重做');
  expect(app.current().drafts?.[a.id].seconds).toBe(6);
  expect(streamGeneration).not.toHaveBeenCalled();
});

it('recovers an interrupted response after remount without another chat charge and rejects replaced references',async () => {
  vi.mocked(streamChatTurn).mockRejectedValueOnce(new TypeError('offline'));
  const doc=fixture(), app=mount(doc);
  await confirm();
  await screen.findByText(/分镜对话连接中断/);
  const [conversationId,{requestId}] = vi.mocked(streamChatTurn).mock.calls[0];
  const stored = sessionStorage.getItem(sessionStorage.key(0)!) || '';
  expect(stored).not.toContain('/api/media/');
  app.unmount();
  vi.mocked(chatApi.turns).mockResolvedValue([{id:requestId,answer,status:'complete',question:'test',model:'test-chat',error:null}]);
  const edited = structuredClone(doc);
  edited.nodes[0].src='/api/media/changed';
  const next=mount(edited);
  click('AI 助手');
  click('读取上次分镜结果（不重发）');
  fireEvent.click(await screen.findByText('添加 2 个草稿到画布'));
  expect(chatApi.turns).toHaveBeenCalledWith(conversationId,expect.anything());
  expect(streamChatTurn).toHaveBeenCalledTimes(1);
  expect(next.current().nodes).toHaveLength(3);
  expect(next.current().edges).toHaveLength(0);
  expect(streamGeneration).not.toHaveBeenCalled();
  await waitFor(()=>expect(screen.getByRole('alert').textContent).toMatch(/已变化|不可用/));
});
