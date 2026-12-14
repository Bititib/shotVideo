// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import HistoryPage from '../client/src/pages/analysis/HistoryPage';
import { usePhoneDraft, clearPhoneDrafts } from '../client/src/hooks/usePhoneDraft';
import { PhoneNav } from '../client/src/components/PhoneWorkspace';
import { usePhoneLayout } from '../client/src/hooks/usePhoneLayout';
import { act } from '@testing-library/react';

const content = vi.hoisted(()=>({getMyContents:vi.fn(),getById:vi.fn(),delete:vi.fn(),getMyApiHistory:vi.fn()}));
vi.mock('../client/src/api/content',()=>({contentApi:content}));
vi.mock('../client/src/stores/authStore',()=>({useAuthStore:(select?:any)=>select ? select({user:{id:1}}) : {user:{id:1},isAuthenticated:true}}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();sessionStorage.clear()});

it('opens recent website work from home, applies type filters and never submits or deletes a task',async()=>{
  const item={id:14,type:'image',title:'测试作品',inputText:'图像描述',status:'completed',cost:0.2,metadata:'{}'};
  content.getMyContents.mockResolvedValue({items:[item],total:1});
  content.getById.mockResolvedValue(item);
  render(<MemoryRouter initialEntries={['/app/works?open=14&type=image']}><HistoryPage works/></MemoryRouter>);
  await screen.findByText('使用此提示词');
  expect(content.getById).toHaveBeenCalledWith(14);
  expect(content.getMyContents.mock.calls[0][0]).toMatchObject({source:'web',type:'image'});
  fireEvent.keyDown(window,{key:'Escape'});
  fireEvent.click(screen.getByRole('tab',{name:'视频'}));
  await waitFor(()=>expect(content.getMyContents.mock.calls.at(-1)?.[0]).toMatchObject({source:'web',type:'video'}));
  expect(content.delete).not.toHaveBeenCalled();
  expect(content.getMyApiHistory).not.toHaveBeenCalled();
});

it('switches phone layout off when the viewport reaches desktop width',()=>{
  const media = Object.assign(new EventTarget(),{matches:true});
  vi.stubGlobal('matchMedia',vi.fn(()=>media));
  function View(){return <div>{usePhoneLayout()?'手机':'电脑'}</div>}
  render(<View/>);
  expect(window.matchMedia).toHaveBeenCalledWith('(max-width: 767px)');
  screen.getByText('手机');
  act(()=>{media.matches=false;media.dispatchEvent(new Event('change'))});
  screen.getByText('电脑');
});

it('opens all works from the dock even after a filtered video history visit', async()=>{
  sessionStorage.setItem('admin-view:1:/app/works','type=video&page=2');
  render(<MemoryRouter initialEntries={['/app']}><PhoneNav/></MemoryRouter>);
  expect(screen.getByRole('link',{name:'作品'}).getAttribute('href')).toBe('/app/works?page=1');
});

it('restores unsent phone drafts only for the same editor and user, then forgets them on logout',()=>{
  function Editor({id, fresh=false}:{id:string|null;fresh?:boolean}) {
    const [value,setValue] = usePhoneDraft(id,'',fresh);
    return <textarea aria-label="草稿" value={value} onChange={e=>setValue(e.target.value)}/>;
  }
  const text='风景'.repeat(5000);
  const open=(id:string|null,fresh=false)=>{
    cleanup();
    render(<Editor id={id} fresh={fresh}/>);
    return screen.getByLabelText('草稿') as HTMLTextAreaElement;
  };
  fireEvent.change(open('video:1:prompt'),{target:{value:text}});
  expect(open('image:1:prompt').value).toBe('');
  expect(open('video:2:prompt').value).toBe('');
  expect(open(null).value).toBe('');
  expect(open('video:1:prompt').value).toBe(text);
  expect(open('video:1:prompt',true).value).toBe('');
  fireEvent.change(open('image:1:prompt'),{target:{value:text}});
  clearPhoneDrafts();
  expect(open('image:1:prompt').value).toBe('');
});
