// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import GenerationUndo from '../client/src/components/GenerationUndo';
import { notifyUndo } from '../client/src/api/generationUndo';

const api=vi.hoisted(()=>({get:vi.fn(),post:vi.fn()}));
vi.mock('../client/src/api/client',()=>({api}));
vi.mock('../client/src/stores/authStore',()=>{
  const state={user:{id:5},fetchProfile:async()=>{}};
  return {useAuthStore:Object.assign((select:any)=>select(state),{getState:()=>state})};
});
afterEach(()=>{cleanup();vi.clearAllMocks();vi.useRealTimers()});
function mount(path:string){render(<MemoryRouter initialEntries={[path]}><GenerationUndo/></MemoryRouter>)}
it.each(['/app/image-gen','/app/video','/app/canvas'])('restores server deadline and cancels by original id on %s',async path=>{
  api.get.mockResolvedValue({serverNow:1000,items:[{id:99,due:11000,title:'保留原始提示词'}]});
  api.post.mockResolvedValue({});
  mount(path);
  fireEvent.click(await screen.findByText('撤销'));
  await waitFor(()=>expect(api.post).toHaveBeenCalledWith('/contents/99/undo'));
  await screen.findByText(/全额退回/);
  expect(screen.queryByText('撤销')).toBeNull();
});
it('does not report success for a late request or automatically repeat the request',async()=>{
  api.get.mockResolvedValue({serverNow:1,items:[]});
  api.post.mockRejectedValue(new Error('撤销时间已结束'));
  mount('/app/video');
  await act(async()=>{});
  api.get.mockResolvedValue({serverNow:1000,items:[{id:100,due:11000}]});
  act(()=>notifyUndo({contentId:100,serverNow:1000,undoUntil:11000}));
  fireEvent.click(await screen.findByText('撤销'));
  await screen.findByText('撤销时间已结束');
  expect(screen.queryByText(/全额退回/)).toBeNull();
  expect(api.post).toHaveBeenCalledTimes(1);
});
it('removes the button at the server deadline without POSTing anything',async()=>{
  vi.useFakeTimers();
  api.get.mockResolvedValue({serverNow:5000,items:[{id:100,due:7000}]});
  await act(async()=>mount('/app/video'));
  expect(screen.getByText('撤销')).toBeTruthy();
  act(()=>vi.advanceTimersByTime(2100));
  expect(screen.queryByText('撤销')).toBeNull();
  expect(api.post).not.toHaveBeenCalled();
});
