// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import ReferencePrompt from '../client/src/canvas/ReferencePrompt';
import { newDocument, newNode } from '../client/src/canvas/model';
import { resolveReferenceMentions } from '../client/src/canvas/referenceMentions';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const image = { ...newNode('image', { x: 0, y: 0 }), title: '角色图', src: '/actor.png' };
const video = { ...newNode('video', { x: 0, y: 0 }), title: '动作视频', src: '/action.mp4' };
const audio = { ...newNode('audio', { x: 0, y: 0 }), title: '背景音频', src: '/audio.wav' };
const props = { value: '', onChange: vi.fn(), placeholder: '提示词', references: [], bindings: {}, kind: 'video' as const, onPick: vi.fn() };
function mention() { fireEvent.change(screen.getByPlaceholderText('提示词'), { target: { value: '@', selectionStart: 1 } }); }

describe('canvas reference candidate selection', () => {
  it('leaves email and URL text alone, and closes stale ranges after an external edit', () => {
    const view = render(<ReferencePrompt {...props} document={{...newDocument(),nodes:[image]}}/>);
    const input = screen.getByPlaceholderText('提示词');
    for (const value of ['联系 a@image1.example','链接 https://example.test/@Video1']) {
      fireEvent.change(input, { target: { value, selectionStart:value.length } });
      expect(screen.queryByRole('listbox')).toBeNull();
    }
    mention();
    expect(screen.getByRole('listbox')).toBeTruthy();
    view.rerender(<ReferencePrompt {...props} value="已经更新 @Image1" document={{...newDocument(),nodes:[image]}}/>);
    expect(screen.queryByRole('listbox')).toBeNull();
  });
  it('does not inspect media for ordinary typing and reuses eligibility while filtering an open menu', () => {
    let reads = 0;
    const counted = {...image, get src() { reads++; return image.src; }};
    const document = {...newDocument(), nodes:[counted]};
    render(<ReferencePrompt {...props} document={document}/>);
    const input = screen.getByPlaceholderText('提示词');
    for(const value of ['普通输入','长提示词'.repeat(5000),'添加结尾']) fireEvent.change(input,{target:{value,selectionStart:value.length}});
    expect(reads).toBe(0);
    mention();
    expect(screen.getByRole('option',{name:/角色图/})).toBeTruthy();
    const inspected = reads; expect(inspected).toBeGreaterThan(0);
    fireEvent.change(input,{target:{value:'@角色',selectionStart:3}});
    expect(screen.getByRole('option',{name:/角色图/})).toBeTruthy();
    fireEvent.change(input,{target:{value:'@不存在',selectionStart:4}});
    expect(screen.queryByRole('option',{name:/角色图/})).toBeNull();
    expect(reads).toBe(inspected);
  });

  it('refreshes cycle and readiness checks while the menu stays open without losing existing references', () => {
    const target = {...newNode('video',{x:0,y:0}),generator:true};
    const bridge = newNode('text',{x:0,y:0});
    const document = {...newDocument(),nodes:[target,image,video,audio,bridge],edges:[
      {id:'in',from:image.id,to:target.id},
      {id:'out',from:target.id,to:bridge.id},
      {id:'descendant',from:bridge.id,to:video.id},
    ]};
    const view = render(<ReferencePrompt {...props} references={[image]} document={document} target={target}/>);
    mention();
    expect(screen.getByRole('option',{name:/角色图/})).toBeTruthy();
    expect(screen.queryByRole('option',{name:/动作视频/})).toBeNull();
    expect(screen.getByRole('option',{name:/背景音频/})).toBeTruthy();
    view.rerender(<ReferencePrompt {...props} references={[image]} document={{...document,edges:document.edges.slice(0,1),nodes:document.nodes.map(n=>n.id===audio.id?{...n,job:{status:'running'}}:n)}} target={target}/>);
    expect(screen.getByRole('option',{name:/动作视频/})).toBeTruthy();
    expect(screen.queryByRole('option',{name:/背景音频/})).toBeNull();
    expect(screen.getByRole('option',{name:/角色图/})).toBeTruthy();
  });
  it('keeps the mention list inside a short viewport when a tall prompt is clipped by its panel', () => {
    vi.stubGlobal('innerHeight', 360);
    render(<div style={{ overflowY: 'auto' }} data-testid="prompt-scroll"><ReferencePrompt {...props} document={{ ...newDocument(), nodes: [image] }} /></div>);
    vi.spyOn(screen.getByPlaceholderText('提示词'), 'getBoundingClientRect').mockReturnValue({ left: 40, right: 440, top: -160, bottom: 480, width: 400, height: 640 } as DOMRect);
    vi.spyOn(screen.getByTestId('prompt-scroll'), 'getBoundingClientRect').mockReturnValue({ left: 40, right: 440, top: 90, bottom: 270, width: 400, height: 180 } as DOMRect);
    mention();
    const menu = screen.getByRole('listbox').closest('.studio-mention-menu') as HTMLElement;
    const top = Number.parseFloat(menu.style.top);
    const height = Number.parseFloat(menu.style.maxHeight);
    expect(top).toBeGreaterThanOrEqual(12);
    expect(top + height).toBeLessThanOrEqual(348);
    expect(screen.getByRole('option', { name: /角色图/ })).toBeTruthy();
  });
  it('repositions the open menu when the composer scrolls, the prompt resizes or the viewport changes', () => {
    vi.stubGlobal('innerHeight', 800);
    let resize: ResizeObserverCallback | undefined;
    const disconnect = vi.fn();
    vi.stubGlobal('ResizeObserver', class { constructor(callback: ResizeObserverCallback) { resize = callback; } observe() {} disconnect = disconnect; });
    const view = render(<ReferencePrompt {...props} document={{ ...newDocument(), nodes: [image] }} />);
    const rect = vi.spyOn(screen.getByPlaceholderText('提示词'), 'getBoundingClientRect').mockReturnValue({ left: 40, right: 440, top: 500, bottom: 700, width: 400, height: 200 } as DOMRect);
    mention();
    const menu = screen.getByRole('listbox').closest('.studio-mention-menu') as HTMLElement;
    const firstTop = menu.style.top;
    rect.mockReturnValue({ left: 40, right: 440, top: 90, bottom: 200, width: 400, height: 110 } as DOMRect);
    fireEvent.scroll(screen.getByPlaceholderText('提示词'));
    expect(menu.style.top).not.toBe(firstTop);
    expect(menu.style.top).toBe('208px');
    rect.mockReturnValue({ left: 40, right: 440, top: 90, bottom: 250, width: 400, height: 160 } as DOMRect);
    act(() => resize?.([], {} as ResizeObserver));
    expect(menu.style.top).toBe('258px');
    vi.stubGlobal('innerHeight', 400);
    fireEvent(window, new Event('resize'));
    expect(Number.parseFloat(menu.style.top) + Number.parseFloat(menu.style.maxHeight)).toBeLessThanOrEqual(388);
    view.unmount();
    expect(disconnect).toHaveBeenCalled();
  });
  it('finds unconnected image, video and audio inputs without switching scopes', () => {
    render(<ReferencePrompt {...props} document={{ ...newDocument(), nodes: [image, video, audio] }} />);
    mention();
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(3);
    expect(screen.getByRole('option', { name: /角色图/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /动作视频/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /背景音频/ })).toBeTruthy();
  });
  it('keeps image generation limited to compatible media and supports search by media kind', () => {
    render(<ReferencePrompt {...props} kind="image" document={{ ...newDocument(), nodes: [image, video, audio] }} />);
    fireEvent.change(screen.getByPlaceholderText('提示词'), { target: { value: '@图片', selectionStart: 3 } });
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option', { name: /角色图/ })).toBeTruthy();
  });
  it('excludes the actual generator, unfinished media and links that would form a cycle', () => {
    const target = { ...newNode('video', { x: 0, y: 0 }), generator: true, src: '/previous.mp4' };
    const pending = { ...image, id: 'pending', job: { status: 'running' as const } };
    const document = { ...newDocument(), nodes: [target, image, video, pending], edges: [{ id: 'downstream', from: target.id, to: video.id }] };
    render(<ReferencePrompt {...props} document={document} target={target} />);
    mention();
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option', { name: /角色图/ })).toBeTruthy();
  });
  it('does not insert while composing and keeps keyboard selection valid after candidates change', () => {
    const onPick = vi.fn(() => 5);
    const view = render(<ReferencePrompt {...props} onPick={onPick} document={{ ...newDocument(), nodes: [image, video, audio] }} />);
    mention();
    const input = screen.getByPlaceholderText('提示词');
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    view.rerender(<ReferencePrompt {...props} onPick={onPick} document={{ ...newDocument(), nodes: [image] }} />);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: image.id }), 0, 1);
  });
  it.each([false, true])('lets the IME consume Escape and Enter without dismissing references or the editor (expanded=%s)', expanded => {
    const onPick = vi.fn();
    const canvasShortcut = vi.fn();
    function Editor() {
      const [text, setText] = React.useState('');
      return <div onKeyDown={canvasShortcut}>
        <ReferencePrompt {...props} references={[image]} value={text} onChange={setText} onPick={onPick}/>
      </div>;
    }
    render(<Editor/>);
    if (expanded) fireEvent.click(screen.getByRole('button', { name: '展开编辑' }));
    const input = screen.getByPlaceholderText('提示词');
    input.focus();
    mention();
    for (const options of [{isComposing:true}, {keyCode:229}]) {
      expect(fireEvent.keyDown(input, { key: 'Escape', ...options })).toBe(true);
      expect(fireEvent.keyDown(input, { key: 'Enter', ...options })).toBe(true);
      expect(screen.getByRole('listbox')).toBeTruthy();
    }
    fireEvent.compositionStart(input);
    expect(fireEvent.keyDown(input, { key: 'Escape' })).toBe(true);
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true);
    expect(onPick).not.toHaveBeenCalled();
    expect(canvasShortcut).not.toHaveBeenCalled();
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    if (expanded) {
      expect(screen.getByRole('dialog', { name: '长文提示词编辑器' })).toBeTruthy();
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(screen.queryByRole('dialog')).toBeNull();
    }
  });

  it('resolves previously saved full-width mentions to the submitted media order', () => {
    expect(resolveReferenceMentions('＠图片1 和 @视频1，配合＠音频1', { 图片1: image.id, 视频1: video.id, 音频1: audio.id }, [image, video, audio], { kind: 'video', videoMode: 'multimodal' }))
      .toEqual({ prompt: '@Image1 和 @Video1，配合@Audio1', error: '' });
  });
});

describe('prompt thumbnails stay bound to draft labels', () => {
  const next = { ...image, id: 'second', title: '海岸远景', src: '/uploads/coast.png' };
  const sources = [image, next, video, audio];
  const bindings = { 图片1: image.id, 图片2: next.id, 视频1: video.id, 音频1: audio.id };

  it('uses actual source identities for the thumbnail, including after disconnection and reorder', () => {
    const value = '让 @Image1 中的人物来到 ＠图片2 的海边，动作参考 @Video1，音色参考 @Audio1';
    const view = render(<ReferencePrompt {...props} value={value} references={sources} bindings={bindings} />);
    const chip = (label: string) => view.container.querySelector('[data-reference="@' + label + '"]');
    const mirror = view.container.querySelector('.studio-prompt-mirror');
    expect(mirror?.getAttribute('aria-hidden')).toBe('true');
    expect(chip('Image1')?.querySelector('img')?.getAttribute('src')).toBe('/actor.png');
    expect(chip('Image2')?.querySelector('img')?.getAttribute('src')).toBe('/uploads/coast.png?preview=image');
    expect(chip('Video1')?.getAttribute('data-node')).toBe(video.id);
    expect(chip('Audio1')?.getAttribute('data-node')).toBe(audio.id);
    expect(mirror?.querySelector('video,audio')).toBeNull();
    view.rerender(<ReferencePrompt {...props} value={value} bindings={bindings} references={[audio, next, image, video]} />);
    expect(chip('Image1')?.getAttribute('data-node')).toBe(image.id);
    expect(chip('Image2')?.getAttribute('data-node')).toBe(next.id);
    view.rerender(<ReferencePrompt {...props} value={value} bindings={bindings} references={[next]} />);
    expect(chip('Image1')).toBeNull();
    expect(chip('Image2')?.getAttribute('data-node')).toBe(next.id);
    expect((screen.getByPlaceholderText('提示词') as HTMLTextAreaElement).value).toBe(value);
  });

  it('does not decorate unbound ordinals, unavailable media, links, or email addresses', () => {
    const value = 'a@Image1.com https://example.test/@Image1 @Image3 @Video1 @Audio1';
    const running = { ...video, job: { status: 'running' as const } };
    const view = render(<ReferencePrompt {...props} value={value} references={[image, running]} bindings={bindings} />);
    expect(view.container.querySelector('.studio-prompt-mirror')).toBeNull();
  });

  it('retains a single textarea, its native selection and scroll position, and exposes raw text for IME and search', () => {
    const value = '站在 @Image1 的海边。'.repeat(30);
    const view = render(<ReferencePrompt {...props} value={value} references={[image]} bindings={bindings} />);
    const input = screen.getByPlaceholderText('提示词') as HTMLTextAreaElement;
    const mirror = view.container.querySelector('.studio-prompt-mirror') as HTMLElement;
    input.focus();
    fireEvent.scroll(input, { target: { scrollTop: 80 } });
    expect(mirror.scrollTop).toBe(80);
    fireEvent.compositionStart(input);
    expect(mirror.hidden).toBe(true);
    fireEvent.compositionEnd(input);
    expect(mirror.hidden).toBe(false);
    fireEvent.select(input, { target: { selectionStart: 4, selectionEnd: 7 } });
    expect(mirror.hidden).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '展开编辑' }));
    expect(view.container.querySelector('.studio-prompt-mirror')).toBe(mirror);
    expect(mirror.hidden).toBe(true);
    expect(screen.getByPlaceholderText('提示词')).toBe(input);
    expect(input.selectionStart).toBe(4);
    expect(input.selectionEnd).toBe(7);
    expect(screen.getByLabelText('查找提示词内容')).toBeTruthy();
    fireEvent.select(input, { target: { selectionStart: 0, selectionEnd: 0 } });
    expect(mirror.hidden).toBe(false);
    fireEvent.scroll(input, { target: { scrollTop: 120 } });
    expect(mirror.scrollTop).toBe(120);
    fireEvent.click(screen.getByRole('button', { name: '完成编辑' }));
    expect(screen.getByPlaceholderText('提示词')).toBe(input);
    expect(input.value).toBe(value);
    expect(input.scrollTop).toBe(120);
  });

  it('previews bound mixed media in an expanded prompt without modifying the selected draft or attaching new references', () => {
    const value = '镜头一 @图片2 在 @Image1 前方，动作参考 @Video1，配音 @Audio1。\n'.repeat(40);
    const onChange = vi.fn(), onPick = vi.fn(), onPreviewReference = vi.fn(), onLocateReference = vi.fn();
    const options = {...props, value, bindings, references:sources, onChange, onPick, onPreviewReference, onLocateReference};
    const view = render(<ReferencePrompt {...options}/>);
    const input = screen.getByPlaceholderText('提示词') as HTMLTextAreaElement;
    expect(input.closest('[data-long-prompt]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', {name:'展开编辑'}));
    const editor = screen.getByRole('dialog');
    const chip = editor.querySelector('[data-reference="@Image2"] .studio-prompt-chip')!;
    fireEvent(chip, Object.assign(new MouseEvent('pointerover', {bubbles:true}), {pointerType:'mouse'}));
    const preview = within(editor).getByRole('group', {name:'参考预览 海岸远景'});
    expect(within(preview).getByRole('img').getAttribute('src')).toBe('/uploads/coast.png?preview=image');
    fireEvent.click(within(preview).getByRole('button', {name:'放大图片'}));
    expect(onPreviewReference).toHaveBeenCalledWith(next);
    fireEvent.click(chip);
    fireEvent.keyDown(input, {key:'Escape'});
    expect(screen.queryByRole('group', {name:'参考预览 海岸远景'})).toBeNull();
    expect(screen.getByRole('dialog')).toBe(editor);
    fireEvent.select(input, {target:{selectionStart:2, selectionEnd:10}});
    const strip = within(editor).getByRole('group', {name:'提示词参考素材'});
    expect(within(strip).getAllByRole('button', {name: /^预览 @/})).toHaveLength(4);
    expect(within(strip).getAllByRole('button', {name: /^插入 @图片/})).toHaveLength(2);
    fireEvent.click(within(strip).getByRole('button', {name:'预览 @视频1 动作视频'}));
    expect(within(editor).getByRole('group',{name:'参考预览 动作视频'}).querySelector('video')).toBeTruthy();
    expect(screen.queryByRole('button',{name:'编辑引用标记'})).toBeNull();
    fireEvent.click(within(strip).getByRole('button', {name:'预览 @音频1 背景音频'}));
    expect(within(editor).getByRole('group',{name:'参考预览 背景音频'}).querySelector('audio')).toBeTruthy();
    view.rerender(<ReferencePrompt {...options} references={[image, next, video]}/>);
    expect(screen.queryByRole('group',{name:'参考预览 背景音频'})).toBeNull();
    expect(within(strip).getAllByRole('button', {name: /^预览 @/})).toHaveLength(3);
    fireEvent.click(within(strip).getByRole('button', {name:'预览 @图片1 角色图'}));
    fireEvent.click(screen.getByRole('button', {name:'定位节点'}));
    expect(onLocateReference).toHaveBeenCalledWith(image.id);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(input.value).toBe(value);
    expect(onChange).not.toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
  });
});
