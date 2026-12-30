// @vitest-environment jsdom
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import GeneratorPanel from '../client/src/canvas/GeneratorPanel';
import { canvasVideoSource, newNode } from '../client/src/canvas/model';
import { useAuthStore } from '../client/src/stores/authStore';
import { defaultRoutingLimits } from '../shared/modelRouting';

const quote = vi.hoisted(() => vi.fn());
const library = vi.hoisted(() => vi.fn());
vi.mock('../client/src/utils/smartAssetLibrary', () => ({ loadSmartLibrary: library }));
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
const canvasKey = 'lx.canvas.smart-reference.auto.user-389';
const smartSwitch = () => screen.getByRole('switch', { name: '智能引用' });
beforeEach(() => {
  library.mockReset().mockResolvedValue({entries: [], warning: ''});
  useAuthStore.setState({user:{id:389} as any, isAuthenticated:true});
  quote.mockReturnValue({quote:{cost:1},loading:false,refresh:vi.fn()});
});
afterEach(() => {
  cleanup(); vi.unstubAllGlobals(); useAuthStore.setState(auth); localStorage.removeItem(key); localStorage.removeItem(canvasKey);
});
function mount(phone=false, seconds=6, storyboard=true) {
  vi.stubGlobal('matchMedia', () => ({matches:phone,addEventListener(){},removeEventListener(){}}));
  const actions = {
    onGenerate:vi.fn(), onConnect:vi.fn(), onClose:vi.fn(), onHighlightReference:vi.fn(), onDraft:vi.fn(),
    onLocateReference:vi.fn(), onPreviewReference:vi.fn(), onPickReferences:vi.fn(),
    onSmartReferences:vi.fn((draft, result) => ({...draft, prompt:result.prompt})),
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
it.each([false,true])('shows per-type ordinals in the prompt and keeps asset names in previews without rewriting the draft (mobile=%s)', phone => {
  const view = mount(phone);
  const input = screen.getByLabelText('你想创作什么？');
  expect(input).toHaveValue(prompt);
  expect([...view.container.querySelectorAll('.studio-chip-name')].map(e => e.textContent))
    .toEqual(['@Image1','@Video1','@Audio1']);
  const tokens = view.container.querySelectorAll('.studio-prompt-chip');
  expect([...tokens].map(e=>e.getAttribute('data-token'))).toEqual(['@Image1','@Video1','@Audio1']);
  const imageMarker = tokens[0].closest('.studio-prompt-mention')!;
  expect(imageMarker.textContent).toBe('@Image1');
  expect(imageMarker.previousSibling?.textContent).toBe('林夏 ');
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
it.each([false,true])('keeps video and audio thumbnail insertion separate from playback, locate and removal (phone=%s)', phone => {
  const view = mount(phone);
  const onRemoveReference = vi.fn();
  view.rerender(<MemoryRouter><GeneratorPanel {...view.props} onRemoveReference={onRemoveReference}/></MemoryRouter>);
  const input = screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
  const start = prompt.indexOf('背景');
  input.focus();
  input.setSelectionRange(start, start);
  let text = prompt;
  for (const [source, label, action] of [[video, '视频1', '预览'], [audio, '音频1', '试听']] as const) {
    const insert = screen.getByRole('button', {name:'插入 @' + label + ' ' + source.title});
    const row = within(insert.parentElement!);
    const options = row.getByRole('button', {name:/^参考素材 /});
    fireEvent.pointerDown(insert, {pointerType:phone ? 'touch' : 'mouse'});
    fireEvent.mouseDown(insert, {button:0});
    fireEvent.click(insert);
    text = text.replace('背景', '@' + label + ' 背景');
    expect(input).toHaveValue(text);
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(text.indexOf('背景'));
    expect(options).toHaveAttribute('aria-expanded', 'false');
    expect(onRemoveReference).not.toHaveBeenCalled();
    fireEvent.click(options);
    expect(row.getByLabelText(action + ' ' + source.title)).toHaveAttribute('src',
      source.kind === 'video' ? canvasVideoSource(source.src) : source.src);
    fireEvent.click(row.getByRole('button', {name:'定位节点 ' + source.title}));
    expect(view.onLocateReference).toHaveBeenLastCalledWith(source.id);
    expect(input).toHaveValue(text);
  }
  fireEvent.click(screen.getByRole('button', {name:'移除参考 ' + audio.title}));
  expect(onRemoveReference).toHaveBeenCalledExactlyOnceWith(audio.id);
  expect(view.onSmartReferences).not.toHaveBeenCalled();
  expect(view.onGenerate).not.toHaveBeenCalled();
});

it('does not offer insertion for unfinished video, empty audio or text attachments', () => {
  const view = mount();
  const references = [image, {...video, job:{status:'running' as const}}, {...audio, src:''}, newNode('text',{x:0,y:0})];
  view.rerender(<MemoryRouter><GeneratorPanel {...view.props} references={references}/></MemoryRouter>);
  expect(screen.getAllByRole('button',{name:/^插入 @/})).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', {name:'展开编辑'}));
  expect(screen.getAllByRole('button',{name:/^插入 @/})).toHaveLength(1);
  expect(screen.getByRole('button',{name:'插入 @图片1 林夏.png'})).toBeEnabled();
});

it.each([false,true])('keeps a character name visible outside a same-name voice chip in an existing draft (phone=%s)', phone => {
  const view = mount(phone);
  const voice = {...audio, title:'露西.wav · 引用'};
  const script = '无配乐、无字幕\n露西 @Audio1 视觉锚定参考@Image1。';
  const draft = {...view.props.draft, prompt:script};
  const props = {...view.props, draft, references:[image, voice]};
  view.rerender(<MemoryRouter><GeneratorPanel key="voice" {...props}/></MemoryRouter>);
  const input = screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
  expect(input).toHaveValue(script);
  const marker = view.container.querySelector('.studio-prompt-mention[data-kind="audio"]')!;
  expect(marker.previousSibling?.textContent).toBe('无配乐、无字幕\n露西 ');
  expect(marker.textContent).toBe('@Audio1');
  expect(marker.nextSibling?.textContent).toBe(' 视觉锚定参考');
  fireEvent.click(marker.querySelector('.studio-prompt-chip')!);
  fireEvent.click(screen.getByRole('button',{name:'编辑引用标记'}));
  expect(input.value.slice(input.selectionStart,input.selectionEnd)).toBe('@Audio1');
  expect(input.value.slice(0,input.selectionStart)).toBe('无配乐、无字幕\n露西 ');

  // A legacy draft with no explicit disconnect action still offers manual cleanup.
  view.rerender(<MemoryRouter><GeneratorPanel key="voice" {...props} references={[image]}/></MemoryRouter>);
  fireEvent.click(screen.getByRole('button',{name:'清理失效引用'}));
  const cleaned = '无配乐、无字幕\n露西 视觉锚定参考@Image1。';
  expect(input).toHaveValue(cleaned);
  expect(view.container.querySelector('.studio-prompt-mention[data-kind="audio"]')).toBeNull();
  expect(view.container.querySelector('.studio-prompt-mention[data-kind="image"]')?.textContent).toBe('@Image1');
  fireEvent.click(screen.getByRole('button',{name:'生成视频'}));
  expect(view.onGenerate).toHaveBeenCalledWith(expect.objectContaining({prompt:cleaned,inputPrompt:cleaned}));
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
it.each([false,true])('keeps the canvas switch off by default and allows manual @ and generation (phone=%s)', phone => {
  localStorage.setItem(key, 'true');
  const view = mount(phone);
  expect(smartSwitch()).toHaveAttribute('aria-checked', 'false');
  expect(smartSwitch().closest('.studio-attachments')).toContainElement(screen.getByRole('button', {name:'从素材库引用'}));
  const input = screen.getByLabelText('你想创作什么？');
  fireEvent.change(input, {target:{value:'林夏看海。@林夏'}});
  fireEvent.click(screen.getByRole('option', {name:/林夏/}));
  expect(input).toHaveValue('林夏看海。@图片1 ');
  fireEvent.input(input, {target:{value:'林夏看海。@图片1 海浪声'}, inputType:'insertFromPaste'});
  fireEvent.click(screen.getByRole('button', {name:'生成视频'}));
  expect(view.onGenerate).toHaveBeenCalledWith(expect.objectContaining({prompt:'林夏看海。@Image1 海浪声'}));
  expect(library).not.toHaveBeenCalled();
  expect(view.onSmartReferences).not.toHaveBeenCalled();
});
it('matches only explicit mentions on opt-in and keeps a separate per-account setting in both editors', async () => {
  localStorage.setItem(key, 'false');
  const view = mount();
  const input = screen.getByLabelText('你想创作什么？');
  fireEvent.change(input, {target:{value:'林夏看海。列车经过，@林夏回头。'}});
  fireEvent.click(smartSwitch());
  expect(smartSwitch()).toHaveAttribute('aria-checked', 'true');
  await waitFor(() => expect(input).toHaveValue('林夏看海。列车经过，@Image1回头。'));
  expect(view.onSmartReferences).toHaveBeenCalledOnce();
  expect(localStorage.getItem(key)).toBe('false');
  expect(localStorage.getItem(canvasKey)).toBe('true');
  view.unmount();
  mount();
  expect(smartSwitch()).toHaveAttribute('aria-checked', 'true');
  act(() => { useAuthStore.setState({user:{id:390} as any}); });
  expect(smartSwitch()).toHaveAttribute('aria-checked', 'false');
  act(() => { useAuthStore.setState({user:{id:389} as any}); });
  fireEvent.click(screen.getByRole('button',{name:'展开编辑'}));
  expect(smartSwitch()).toHaveAttribute('aria-checked', 'true');
  fireEvent.click(smartSwitch());
  fireEvent.click(screen.getByRole('button',{name:'完成编辑'}));
  expect(smartSwitch()).toHaveAttribute('aria-checked', 'false');
  expect(screen.getByLabelText('你想创作什么？')).toHaveValue(prompt);
  expect(localStorage.getItem(canvasKey)).toBe('false');
});
it.each(['disable','remove @'])('discards a scheduled canvas match on %s without a late rewrite or duplicate submit', async change => {
  localStorage.setItem(canvasKey, 'true');
  const view = mount();
  const input = screen.getByLabelText('你想创作什么？');
  fireEvent.change(input, {target:{value:'@林夏看海。'}});
  const submit = screen.getByRole('button',{name:'生成视频'});
  expect(library).not.toHaveBeenCalled();
  expect(view.onGenerate).not.toHaveBeenCalled();
  const expected = change === 'disable' ? '@林夏看海。' : '林夏看海。';
  if (change === 'disable') fireEvent.click(smartSwitch());
  else fireEvent.change(input, {target:{value:expected}});
  fireEvent.click(submit);
  expect(view.onGenerate).toHaveBeenCalledWith(expect.objectContaining({prompt:expected}));
  await act(async () => { await new Promise(r=>setTimeout(r,400)); });
  expect(library).not.toHaveBeenCalled();
  expect(view.onGenerate).toHaveBeenCalledOnce();
  expect(view.onSmartReferences).not.toHaveBeenCalled();
  expect(input).toHaveValue(expected);
});
it('only removes stale draft mentions on request and preserves links and valid media in the submitted prompt', () => {
  const view = mount();
  const input = screen.getByLabelText('你想创作什么？');
  const submit = screen.getByRole('button',{name:'生成视频'});
  const stale = '@Image8 ' + prompt + ' @Video9';
  // Two edits outside the existing reference chips preserve their identity.
  fireEvent.change(input, {target:{value:'@Image8 ' + prompt,selectionStart:8,selectionEnd:8}});
  fireEvent.change(input, {target:{value:stale}});
  expect(screen.getByRole('alert')).toHaveTextContent('@Image8');
  expect(submit).toBeDisabled();
  expect(input).toHaveValue(stale);
  fireEvent.click(screen.getByRole('button',{name:'清理失效引用'}));
  expect(input).toHaveValue(prompt);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(view.container.querySelectorAll('.studio-attachment')).toHaveLength(3);
  fireEvent.click(submit);
  expect(view.onGenerate).toHaveBeenCalledWith(expect.objectContaining({prompt, inputPrompt:prompt,
    referenceBindings:{图片1:image.id, 视频1:video.id, 音频1:audio.id}}));
});
it('locates a disconnected mention from a shared text node without editing it', () => {
  const view = mount();
  const source = {...newNode('text',{x:0,y:0}),title:'镜头描述',text:'推近 @Image8'};
  view.rerender(<MemoryRouter><GeneratorPanel {...view.props} references={[...view.props.references, source]}/></MemoryRouter>);
  expect(screen.queryByRole('button',{name:'清理失效引用'})).toBeNull();
  expect(screen.getByRole('alert')).toHaveTextContent('镜头描述');
  fireEvent.click(screen.getByRole('button',{name:'定位文本节点'}));
  expect(view.onLocateReference).toHaveBeenCalledWith(source.id);
  expect(source.text).toBe('推近 @Image8');
  expect(screen.getByLabelText('你想创作什么？')).toHaveValue(prompt);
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
