import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadLocalSmartLibrary, loadSmartLibrary } from '../client/src/utils/smartAssetLibrary';
import { newDocument, newNode } from '../client/src/canvas/model';

const mocks=vi.hoisted(()=>({load:vi.fn(),get:vi.fn(),local:vi.fn()}));
vi.mock('../client/src/canvas/storage',()=>({loadWorkspace:mocks.load}));
vi.mock('../client/src/api/client',()=>({api:{get:mocks.get}}));
vi.mock('../client/src/utils/idb',()=>({getAssets:mocks.local}));

const project = newDocument('角色库');
const a={...newNode('image',{x:0,y:0}),title:'张三.jpg',src:'/original.png'};
const b={...a,title:'李四.jpg',src:'/other.png'};
const workspace = (node:typeof a) => ({projects:[{...project,nodes:[node]}],version:2,activeId:project.id});

beforeEach(()=>{
  vi.stubGlobal('indexedDB',{});
  mocks.local.mockResolvedValue([]);
  mocks.load.mockResolvedValue({...workspace(b),cloudPending:false,cloudRevision:2});
  mocks.get.mockResolvedValue({workspace:workspace(a),revision:3});
});
afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks();});

it('only uses local assets belonging to the signed-in account, including when other records have no owner',async()=>{
  mocks.local.mockResolvedValue([7,8,undefined].map((ownerId,i)=>({ownerId,id:String(i),name:'A'+i+'.jpg',dataUrl:'data:image/png;base64,iVBOR',type:'image'})));
  const result=await loadSmartLibrary(7,true);
  expect(mocks.load).toHaveBeenCalledWith('user-7');
  expect(result.entries.map(a=>a.title)).toEqual(['张三.jpg','A0.jpg']);
  expect(mocks.get).toHaveBeenCalledTimes(1);
});
it('does not read signed-in media or the shared asset database as a guest',async()=>{
  const result=await loadSmartLibrary(undefined,false);
  expect(mocks.load).toHaveBeenCalledWith('guest');
  expect(mocks.get).not.toHaveBeenCalled();
  expect(mocks.local).not.toHaveBeenCalled();
  expect(result.entries.map(a=>a.title)).toEqual(['李四.jpg']);
});
it('adds only named files from the current account to a live board without reloading any workspace',async()=>{
  mocks.local.mockResolvedValue([
    {ownerId:7,id:'image',name:'张三.png',type:'image',dataUrl:'data:image/png;base64,AA=='},
    {ownerId:7,id:'video',name:'步态.mp4',type:'video',dataUrl:'data:video/mp4;base64,AA=='},
    {ownerId:7,id:'other',name:'  ',type:'image',dataUrl:'data:image/png;base64,AA=='},
    {ownerId:8,id:'foreign',name:'张三.png',type:'image',dataUrl:'data:image/png;base64,AA=='},
    {id:'legacy',name:'张三.png',type:'image',dataUrl:'data:image/png;base64,AA=='},
  ]);
  const result=await loadLocalSmartLibrary(7,project.id);
  expect(result.entries).toMatchObject([
    {canvasId:project.id,title:'张三.png',node:{id:'local-image',kind:'image'}},
    {canvasId:project.id,title:'步态.mp4',node:{id:'local-video',kind:'video'}},
  ]);
  expect(mocks.local).toHaveBeenCalledTimes(1);
  expect(mocks.load).not.toHaveBeenCalled();
  expect(mocks.get).not.toHaveBeenCalled();
});
it('preserves offline edits and returns both versions when revisions conflict',async()=>{
  mocks.load.mockResolvedValue({...workspace(b),cloudPending:true,cloudRevision:3});
  expect((await loadSmartLibrary(7,true)).entries.map(a=>a.title)).toEqual(['李四.jpg']);
  mocks.load.mockResolvedValue({...workspace(b),cloudPending:true,cloudRevision:2});
  expect((await loadSmartLibrary(7,true)).entries.map(a=>a.title)).toEqual(['李四.jpg','张三.jpg']);
  mocks.get.mockRejectedValue(new Error('offline'));
  const local=await loadSmartLibrary(7,true);
  expect(local.warning).toContain('云端');
  expect(local.entries.map(a=>a.title)).toEqual(['李四.jpg']);
});
