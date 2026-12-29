// @vitest-environment jsdom
import React, { StrictMode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import SmartReference from '../client/src/components/SmartReference';
import { useAuthStore } from '../client/src/stores/authStore';
import { newDocument, newNode } from '../client/src/canvas/model';
import { loadSmartLibrary } from '../client/src/utils/smartAssetLibrary';
import { matchAssets, projectAssets, type SmartReferenceResult } from '../client/src/utils/smartReferences';

vi.mock('../client/src/utils/smartAssetLibrary', () => ({
  loadSmartLibrary: vi.fn(),
  loadLocalSmartLibrary: vi.fn(async () => ({entries: [], warning:''})),
}));

const library = vi.mocked(loadSmartLibrary);
const portrait = { id:'s', title:'小红.png', kind:'image' as const, src:'/uploads/red.png' };
const libraryData = { entries:[portrait], warning:'' };
const auth = useAuthStore.getState();
const login = (id?: number) => act(() => {
  useAuthStore.setState({user:id ? {id} as any : null, isAuthenticated:!!id});
});
const toggle = () => screen.getByRole('switch',{name:'自动匹配素材'});
const tick = (ms=901) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
function fixture() {
  const pending = vi.fn();
  const apply = vi.fn((result:SmartReferenceResult) => { void result.prompt; });
  const guard = {current:null as (()=>Promise<boolean>) | null};
  const props = {prompt:'', modelId:'demo', current:[], limits:{image:2}, onApply:apply,
    onPendingChange:pending, beforeSubmitRef:guard};
  return {pending,apply,guard,props};
}

beforeEach(() => {
  vi.useFakeTimers();
  library.mockReset().mockResolvedValue(libraryData);
  login(501);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.clear();
  useAuthStore.setState(auth);
});

it('shares the default across controls, persists per signed-in account and guest, and follows other tabs', () => {
  const { props } = fixture();
  const write=vi.spyOn(Storage.prototype,'setItem');
  const page = render(<><SmartReference {...props}/><SmartReference {...props}/></>);
  const toggles = screen.getAllByRole('switch');
  expect(toggles.every(t => t.getAttribute('aria-checked')==='true')).toBe(true);
  fireEvent.click(toggles[0]);
  expect(toggles[1]).toHaveAttribute('aria-checked','false');
  const [key] = write.mock.calls.at(-1)!;
  expect(localStorage.getItem(key)).toBe('false');
  page.unmount();
  render(<SmartReference {...props}/>);
  expect(toggle()).toHaveAttribute('aria-checked','false');
  login(502); expect(toggle()).toHaveAttribute('aria-checked','true');
  login(); expect(toggle()).toHaveAttribute('aria-checked','true');
  fireEvent.click(toggle());
  login(502); expect(toggle()).toHaveAttribute('aria-checked','true');
  login(501); expect(toggle()).toHaveAttribute('aria-checked','false');
  act(()=>window.dispatchEvent(new StorageEvent('storage',{key,newValue:'true'})));
  expect(toggle()).toHaveAttribute('aria-checked','true');
  login(); expect(toggle()).toHaveAttribute('aria-checked','false');
});

it('continues to remember a setting in memory when persistent storage is unavailable', () => {
  const { props } = fixture();
  login(503);
  vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new Error('Storage blocked');});
  const page=render(<SmartReference {...props}/>);
  fireEvent.click(toggle());
  page.unmount();
  render(<SmartReference {...props}/>);
  expect(toggle()).toHaveAttribute('aria-checked','false');
  fireEvent.click(toggle());
  expect(toggle()).toHaveAttribute('aria-checked','true');
});

it('waits for an edit, respects IME, and does not rescan a restored prompt, history, or camera move', async () => {
  const { props, apply, guard } = fixture();
  const board = {...newDocument(),nodes:[{...newNode('image',{x:40,y:20}),src:portrait.src,title:'小红'}]};
  const view = (p:string, edits:number, x=0) => <StrictMode><SmartReference {...props}
    mentionsOnly canvasPlan={matchAssets(p,[],projectAssets([],board),props.limits,{canvasId:board.id,mentionsOnly:true})}
    autoEditKey={edits} prompt={p} document={{...board,view:{...board.view,x}}}/></StrictMode>;
  const page=render(view('视频2：@小红',0));
  await tick();
  const reads=vi.spyOn(Storage.prototype,'getItem');
  for (let i=1;i<=15;i++) page.rerender(view('视频2：@小红',0,i));
  page.rerender(view('视频2：@小红 回头',0));
  expect(guard.current).toBeNull();
  await tick();
  expect(reads).not.toHaveBeenCalled();
  fireEvent.compositionStart(document);
  page.rerender(view('视频2：@小红 回头走',1));
  await tick(1200);
  expect(apply).not.toHaveBeenCalled();
  expect(await guard.current!()).toBe(false);
  fireEvent.compositionEnd(document);
  await tick();
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply.mock.calls[0][0].prompt).toBe('视频2：@Image1 回头走');
  expect(library).not.toHaveBeenCalled();
  expect(guard.current).toBeNull();
});

it('does not consult the library or bind unmarked text on paste, attachment or manual scan', async () => {
  const {props,guard,apply} = fixture();
  const text = '参考视频2、图片1、小红、小红.png、[ref_video_2]';
  const page = render(<SmartReference {...props}/>);
  page.rerender(<SmartReference {...props} fastEdit prompt={text}/>);
  await tick();
  page.rerender(<SmartReference {...props} fastEdit prompt={text} current={[portrait]} attachmentEditKey={1}/>);
  fireEvent.click(screen.getByRole('button',{name:'智能引用'}));
  await tick();
  expect(guard.current).toBeNull();
  expect(library).not.toHaveBeenCalled();
  expect(apply).not.toHaveBeenCalled();
  expect(screen.getByRole('status')).toHaveTextContent('输入 @');
});

it('flushes once on an immediate submit, lets an unmatched prompt through and pauses after a match', async () => {
  const { props, apply, guard, pending } = fixture();
  const page=render(<SmartReference {...props}/>);
  page.rerender(<SmartReference {...props} prompt="@远山"/>);
  expect(pending).not.toHaveBeenCalled();
  const flush=guard.current!;
  await act(async()=> {expect(await Promise.all([flush(),flush()])).toEqual([true,false]);});
  expect(guard.current).toBeNull();
  expect(apply).not.toHaveBeenCalled();
  page.rerender(<SmartReference {...props} prompt="@小红"/>);
  await act(async()=> { expect(await guard.current!()).toBe(false); });
  expect(apply).toHaveBeenCalledOnce();
  await tick();
  expect(apply).toHaveBeenCalledOnce();
  expect(library).toHaveBeenCalledOnce();
});

it('handles paste on the next task, coalesces ordinary typing and ignores attachments when switched off', async () => {
  const { props, apply }=fixture();
  const page=render(<SmartReference {...props} autoEditKey={0} attachmentEditKey={0}/>);
  page.rerender(<SmartReference {...props} autoEditKey={1} attachmentEditKey={0} prompt="@小"/>);
  await tick(250);
  expect(library).not.toHaveBeenCalled();
  page.rerender(<SmartReference {...props} autoEditKey={2} attachmentEditKey={0} prompt="@小红"/>);
  await tick(349);
  expect(apply).not.toHaveBeenCalled();
  await tick(1);
  expect(apply).toHaveBeenCalledOnce();
  page.rerender(<SmartReference {...props} autoEditKey={3} attachmentEditKey={0} fastEdit prompt="@小红回家"/>);
  await tick(0);
  expect(apply).toHaveBeenCalledTimes(2);
  fireEvent.click(toggle());
  page.rerender(<SmartReference {...props} autoEditKey={3} attachmentEditKey={1} current={[portrait]} prompt="@小红回家"/>);
  await tick();
  expect(apply).toHaveBeenCalledTimes(2);
  expect(library).toHaveBeenCalledOnce();
});

it('restores the selection in a homepage text input and does not scan its newly inserted marker', async () => {
  const { props, guard } = fixture();
  function Editor() {
    const [value,setValue]=React.useState('');
    return <><input value={value} onChange={e=>setValue(e.target.value)}/>
      <SmartReference {...props} prompt={value} onApply={result=>setValue(result.prompt)}/></>;
  }
  render(<Editor/>);
  const input=screen.getByRole('textbox') as HTMLInputElement;
  input.focus();
  fireEvent.change(input,{target:{value:'@小红走进院子'}});
  input.setSelectionRange(4,5);
  await tick();
  expect(input.value).toContain('@Image1');
  expect(input.value.slice(input.selectionStart!,input.selectionEnd!)).toBe('进');
  expect(guard.current).toBeNull();
  await tick();
  expect(library).toHaveBeenCalledOnce();
});

it('lets a text-only submission through on a failed library read and retries on the next edit', async () => {
  library.mockRejectedValueOnce(new Error('offline'));
  const { props, guard, apply }=fixture();
  const page=render(<SmartReference {...props} inlineNotice/>);
  page.rerender(<SmartReference {...props} inlineNotice prompt="@天边的云"/>);
  await act(async()=>{ expect(await guard.current!()).toBe(true); });
  expect(screen.getByRole('status')).toHaveTextContent('素材库暂时无法读取');
  expect(screen.getByRole('status').previousElementSibling).toHaveClass('smart-ref');
  page.rerender(<SmartReference {...props} inlineNotice prompt="@小红"/>);
  await tick();
  expect(library).toHaveBeenCalledTimes(2);
  expect(apply).toHaveBeenCalledOnce();
});

it('uses the current attachment at flush time when its URL changed during the debounce', async () => {
  const { props, guard }=fixture();
  const page=render(<SmartReference {...props} current={[portrait]}/>);
  page.rerender(<SmartReference {...props} current={[portrait]} prompt="@天边的云"/>);
  page.rerender(<SmartReference {...props} current={[{...portrait,src:'/uploads/red-2.png'}]} prompt="@天边的云"/>);
  await act(async()=>{ expect(await guard.current!()).toBe(true); });
});

it('does not carry a debounced edit into a history restore with the same editor mounted', async () => {
  const { props, guard, apply }=fixture();
  const page=render(<SmartReference {...props} autoEditKey={0}/>);
  page.rerender(<SmartReference {...props} autoEditKey={1} prompt="@天边的云"/>);
  expect(guard.current).toBeTypeOf('function');
  page.rerender(<SmartReference {...props} autoEditKey={1} prompt="@小红"/>);
  await tick();
  expect(guard.current).toBeNull();
  expect(library).not.toHaveBeenCalled();
  expect(apply).not.toHaveBeenCalled();
});

it('bounds a blocked library read and does not apply a late result', async () => {
  let finish!:(data:typeof libraryData)=>void;
  library.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  const { props, guard, apply }=fixture();
  const page=render(<SmartReference {...props}/>);
  page.rerender(<SmartReference {...props} prompt="@小红"/>);
  await tick();
  const check=guard.current!();
  await tick(9100);
  expect(await check).toBe(true);
  expect(screen.getByRole('status')).toHaveTextContent('素材库读取超时');
  await act(async()=>{finish(libraryData);});
  expect(apply).not.toHaveBeenCalled();
  expect(guard.current).toBeNull();
});

it('silently resolves duplicate library names without opening any dialog and prefers the first/newest match', async () => {
  library.mockResolvedValue({entries:[portrait,{...portrait,id:'alt',src:'/uploads/b.png'}],warning:''});
  const { props, apply, guard, pending } = fixture();
  const page=render(<SmartReference {...props}/>);
  page.rerender(<SmartReference {...props} prompt="@小红"/>);
  await act(async()=> { expect(await guard.current!()).toBe(false); });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(pending).not.toHaveBeenCalledWith(true);
  expect(apply).toHaveBeenCalledOnce();
  expect(apply.mock.calls[0][0].additions[0].src).toBe(portrait.src);
});

it.each(['owner','draft','prompt','disable','unmount'])('never releases a stale draft for generation after %s changes mid-query', async reason => {
  let finish!:(data:typeof libraryData)=>void;
  library.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  const { props, apply, guard } = fixture();
  const page=render(<SmartReference {...props}/>);
  page.rerender(<SmartReference {...props} prompt="@小红"/>);
  await tick();
  const check=guard.current!();
  if(reason==='owner') login(802);
  else if(reason==='draft') page.rerender(<SmartReference {...props} prompt="@小红" draftKey="another"/>);
  else if(reason==='prompt') page.rerender(<SmartReference {...props} prompt="new"/>);
  else if(reason==='disable') fireEvent.click(toggle());
  else page.unmount();
  await act(async()=>{finish(libraryData);expect(await check).toBe(false);});
  expect(apply).not.toHaveBeenCalled();
});

it('shares in-flight reads across batch creatives, skips failed caches, and never applies to an unmounted group', async () => {
  let finish!:(data:typeof libraryData)=>void;
  library.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  const a=fixture(), b=fixture();
  const page=render(<><SmartReference {...a.props}/><SmartReference {...b.props}/></>);
  page.rerender(<><SmartReference {...a.props} prompt="@小红"/><SmartReference {...b.props} prompt="@小红"/></>);
  await tick();
  expect(library).toHaveBeenCalledTimes(1);
  page.rerender(<><SmartReference {...a.props} prompt="@小红"/></>);
  await act(async()=>{finish({...libraryData,warning:'未读取全部素材'});});
  expect(a.apply).toHaveBeenCalledOnce();
  expect(b.apply).not.toHaveBeenCalled();
  page.rerender(<><SmartReference {...a.props} prompt="@小红回头"/></>);
  await tick();
  expect(library).toHaveBeenCalledTimes(2);
  expect(a.apply).toHaveBeenCalledTimes(2);
});
