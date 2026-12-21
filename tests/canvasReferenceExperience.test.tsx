// @vitest-environment jsdom
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import GeneratorPanel from '../client/src/canvas/GeneratorPanel';
import { newNode } from '../client/src/canvas/model';
import { useAuthStore } from '../client/src/stores/authStore';
import { defaultRoutingLimits } from '../shared/modelRouting';

const quote = vi.hoisted(() => vi.fn());
vi.mock('../client/src/hooks/useVideoQuote', () => ({useVideoQuote: quote}));
vi.mock('../client/src/canvas/useCanvasModels', () => ({
  useCanvasModels: () => ({models: [{
    id:'video-model', name:'分镜模型', available:true, rates:{'720p':1},
    allowedSeconds:[5,6], routingLimits:{...defaultRoutingLimits(), maxImages:3, maxVideos:1, maxAudios:1, defaultSeconds:5},
  }]}),
}));
const auth = useAuthStore.getState();
const image = {...newNode('image', {x:0,y:0}), title:'林夏.png', src:'/uploads/hero.png'};
const video = {...newNode('video', {x:0,y:100}), title:'列车', src:'/uploads/train.mp4'};
const audio = {...newNode('audio', {x:0,y:200}), title:'海浪声.wav', src:'/uploads/sea.wav'};
const prompt = '林夏 @Image1 在 @Video1 中，背景是 @Audio1。';
const key = 'lx.smart-reference.auto.user-389';
beforeEach(() => {
  useAuthStore.setState({user:{id:389} as any, isAuthenticated:true});
  quote.mockReturnValue({quote:{cost:1},loading:false,refresh:vi.fn()});
});
afterEach(() => {
  cleanup(); vi.unstubAllGlobals(); useAuthStore.setState(auth); localStorage.removeItem(key);
});
function mount(phone=false, seconds=6, storyboard=true) {
  vi.stubGlobal('matchMedia', () => ({matches:phone,addEventListener(){},removeEventListener(){}}));
  const actions = {
    onGenerate:vi.fn(), onConnect:vi.fn(), onClose:vi.fn(), onHighlightReference:vi.fn(), onDraft:vi.fn(),
    onLocateReference:vi.fn(), onPreviewReference:vi.fn(), onSmartReferences:vi.fn(),
  };
  const selected = {...newNode('video', {x:0,y:200}), generator:true,
    storyboardId:storyboard ? 'story-001' : undefined,settings:{resolution:'720p',seconds}};
  const props = {
    ...actions, selected, busy:false, references:[image,video,audio],
    draft:{kind:'video' as const,videoMode:'multimodal' as const,model:'',seconds,ratio:'16:9',resolution:'720p',prompt},
  };
  const view = render(<MemoryRouter><GeneratorPanel {...props}/></MemoryRouter>);
  return { ...actions, ...view, props };
}
it.each([false,true])('presents bound names, type-specific numbering and removable previews without rewriting the draft (mobile=%s)', phone => {
  const view = mount(phone);
  const input = screen.getByLabelText('你想创作什么？');
  expect(input).toHaveValue(prompt);
  expect([...view.container.querySelectorAll('.studio-chip-name')].map(e => e.textContent))
    .toEqual(['@Image1','@Video1','@Audio1']);
  const tokens = view.container.querySelectorAll('.studio-prompt-chip');
  expect([...tokens].map(e=>e.getAttribute('data-token'))).toEqual(['@林夏','@列车','@海浪声']);
  expect(tokens[0].closest('.studio-prompt-mention')).toHaveTextContent('林夏 @Image1');
  fireEvent.click(tokens[0]);
  const pane = screen.getByRole('group',{name:'参考预览 林夏.png'});
  expect(within(pane).getByRole('img')).toHaveAttribute('src','/uploads/hero.png?preview=image');
  expect(view.onHighlightReference).toHaveBeenLastCalledWith(image.id);
  expect(view.container.querySelector('[data-highlight]')).toHaveAttribute('data-source',image.id);
  fireEvent.click(within(pane).getByRole('button',{name:'定位节点'}));
  expect(view.onLocateReference).toHaveBeenCalledWith(image.id);
  expect(view.onHighlightReference).toHaveBeenLastCalledWith(null);
  fireEvent.click(tokens[1]);
  expect(screen.getByRole('group',{name:'参考预览 列车'}).querySelector('video')).toHaveAttribute('preload','none');
  fireEvent.keyDown(document,{key:'Escape'});
  expect(screen.queryByRole('group',{name:'参考预览 列车'})).toBeNull();
  fireEvent.click(tokens[2]);
  expect(screen.getByRole('group',{name:'参考预览 海浪声.wav'}).querySelector('audio')).toHaveAttribute('src',audio.src);
  expect(input).toHaveValue(prompt);
  view.rerender(<MemoryRouter><GeneratorPanel {...view.props} references={[image,video]}/></MemoryRouter>);
  expect(screen.queryByRole('group',{name:'参考预览 海浪声.wav'})).toBeNull();
  expect(view.onHighlightReference).toHaveBeenLastCalledWith(null);
  expect(view.onGenerate).not.toHaveBeenCalled();
  expect(view.onClose).not.toHaveBeenCalled();
});
it('previews a hovered source and lets the native editor select just its numeric marker', () => {
  const view = mount();
  const chip = view.container.querySelector('.studio-prompt-chip')!;
  fireEvent(chip, Object.assign(new MouseEvent('pointerover',{bubbles:true}),{pointerType:'mouse'}));
  fireEvent.click(screen.getByRole('button',{name:'编辑引用标记'}));
  const input = screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
  expect(input).toHaveFocus();
  expect(input.value.slice(input.selectionStart,input.selectionEnd)).toBe('@Image1');
  expect(input.value).toBe(prompt);
  expect(view.onGenerate).not.toHaveBeenCalled();
});
it('starts with automatic matching and retains a deliberate opt-out after closing settings', () => {
  mount();
  const settings = screen.getByRole('button',{name:'引用设置'});
  expect(settings).toHaveAttribute('aria-expanded','false');
  fireEvent.click(settings);
  const toggle = screen.getByRole('switch',{name:'自动匹配素材'});
  expect(toggle).toHaveAttribute('aria-checked','true');
  fireEvent.click(toggle);
  fireEvent.keyDown(toggle,{key:'Escape'});
  expect(settings).toHaveAttribute('aria-expanded','false');
  expect(localStorage.getItem(key)).toBe('false');
  fireEvent.click(settings);
  expect(toggle).toHaveAttribute('aria-checked','false');
});
it('preserves the planned shot length while the default model loads, without changing regular generation defaults', () => {
  const view = mount();
  expect(screen.getByRole('button',{name:'生成参数'})).toHaveTextContent('6 秒');
  expect(view.onDraft.mock.calls.every(([draft])=>draft.seconds===6)).toBe(true);
  expect(view.onGenerate).not.toHaveBeenCalled();
  view.unmount();
  mount(false,6,false);
  expect(screen.getByRole('button',{name:'生成参数'})).toHaveTextContent('5 秒');
});
it.each([true,false])('requires a deliberate choice when a storyboard duration is unsupported (mobile=%s)', phone => {
  const view = mount(phone,7);
  expect(screen.getByRole('alert')).toHaveTextContent('不支持分镜时长 7 秒');
  expect(quote).toHaveBeenLastCalledWith('video-model','720p',7,false,[video.src]);
  const submit = screen.getByRole('button',{name:'生成视频'});
  expect(submit).toBeDisabled();
  fireEvent.click(screen.getByRole('button',{name:'生成参数'}));
  const duration = screen.getByLabelText('视频时长');
  expect(duration).toHaveValue('7');
  expect(within(duration).getByRole('option',{name:/7 秒/})).toBeDisabled();
  fireEvent.change(duration,{target:{value:'6'}});
  expect(submit).toBeEnabled();
  expect(view.onGenerate).not.toHaveBeenCalled();
  fireEvent.click(submit);
  expect(view.onGenerate).toHaveBeenCalledOnce();
  expect(view.onGenerate).toHaveBeenCalledWith(expect.objectContaining({seconds:6,prompt}));
});
