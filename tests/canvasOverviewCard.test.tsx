// @vitest-environment jsdom
import React from 'react';
import {afterEach, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render} from '@testing-library/react';
import CanvasNodeCard, {type CanvasNodeActions} from '../client/src/canvas/CanvasNodeCard';
import {newNode, type CanvasNode} from '../client/src/canvas/model';

afterEach(() => {cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals();});

function propsFor(node: CanvasNode) {
  const current: CanvasNodeActions = {
    begin:vi.fn(), beginLink:vi.fn(), select:vi.fn(), context:vi.fn(), connectClick:vi.fn(), startEdit:vi.fn(), finishEdit:vi.fn(),
    titlePointerDown:vi.fn(), textPointerDown:vi.fn(), editNode:vi.fn(), pick:vi.fn(), downloadNode:vi.fn(), previewNode:vi.fn(), openHistory:vi.fn(),
  };
  return {node, isSelected:false, incomingReady:true, outgoingReady:true, linkState:'valid' as const, actions:{current}};
}

it('keeps the same article, ports and gestures in group selection and restores the full card on keyboard focus or individual selection', () => {
  const node = {...newNode('image',{x:40,y:80}), title:'远景', src:'/api/media/shore'};
  const props = {...propsFor(node), referenceLabel:'Image2', isSelected:true};
  const actions = props.actions.current;
  const card = render(<CanvasNodeCard {...props} overview/>);
  const article = card.getByRole('article',{name:'远景'});
  const image = card.getByAltText('远景');
  const input = card.getByLabelText('连接到 远景');
  const output = card.getByLabelText('从 远景 连接');
  expect(article.classList.contains('is-selected')).toBe(true);
  expect(article.getAttribute('data-overview-title')).toBe('@Image2 · 远景');
  expect(article.querySelector('header,input,.studio-node-media-actions')).toBeNull();
  expect(input.classList.contains('ready')).toBe(true);
  expect(output.classList.contains('link-valid')).toBe(true);
  fireEvent.pointerDown(image);
  expect(actions.begin).toHaveBeenCalledWith(expect.anything(),[node.id]);
  fireEvent.doubleClick(image);
  expect(actions.select).toHaveBeenCalledWith(node.id,true);
  fireEvent.contextMenu(image);
  expect(actions.context).toHaveBeenCalledWith(expect.anything(),node);
  fireEvent.pointerDown(output);
  expect(actions.beginLink).toHaveBeenCalledWith(expect.anything(),node,'out');
  fireEvent.click(input);
  expect(actions.connectClick).toHaveBeenCalledWith(expect.anything(),node.id);
  fireEvent.pointerDown(card.getByLabelText('调整素材大小'));
  expect(actions.begin).toHaveBeenCalledWith(expect.anything(),[node.id],true);
  act(() => input.focus());
  expect(card.getByLabelText('素材名称')).toBeTruthy();
  expect(card.getByText('@Image2')).toBeTruthy();
  expect(card.getByLabelText('从 远景 连接')).toBe(output);
  act(() => input.blur());
  expect(article.querySelector('header')).toBeNull();
  card.rerender(<CanvasNodeCard {...props}/>);
  expect(card.getByRole('article')).toBe(article);
  expect(card.getByLabelText('连接到 远景')).toBe(input);
  expect(card.getByAltText('远景')).toBe(image);
  fireEvent.click(card.getByLabelText('放大查看 远景'));
  fireEvent.click(card.getByLabelText('下载图片 远景'));
  expect(actions.previewNode).toHaveBeenCalledWith(node);
  expect(actions.downloadNode).toHaveBeenCalledWith(node);
});

it('keeps active text and title editors, IME input and caret through zoom changes', () => {
  const text = '长文本'.repeat(4000);
  const props = propsFor({...newNode('text',{x:0,y:0}),text});
  const card = render(<CanvasNodeCard {...props} overview/>);
  expect(card.queryByLabelText('卡片文字')).toBeNull();
  expect(card.container.querySelector('.studio-overview-text')?.textContent).toBe(text.slice(0,120));
  card.rerender(<CanvasNodeCard {...props}/>);
  const title = card.getByLabelText('素材名称');
  act(() => title.focus());
  card.rerender(<CanvasNodeCard {...props} overview/>);
  expect(card.getByLabelText('素材名称')).toBe(title);
  const editor = card.getByLabelText('卡片文字') as HTMLTextAreaElement;
  act(() => editor.focus());
  editor.setSelectionRange(33,57);
  fireEvent.compositionStart(editor);
  card.rerender(<CanvasNodeCard {...props}/>);
  card.rerender(<CanvasNodeCard {...props} overview/>);
  expect(card.getByLabelText('卡片文字')).toBe(editor);
  expect(document.activeElement).toBe(editor);
  expect(editor.value).toBe(text);
  expect([editor.selectionStart,editor.selectionEnd]).toEqual([33,57]);
  fireEvent.compositionEnd(editor);
  act(() => editor.blur());
  expect(card.queryByLabelText('卡片文字')).toBeNull();
  expect(props.actions.current.finishEdit).toHaveBeenCalledTimes(2);
});

it('avoids fetching a full-size original on overview preview failure, retaining the full-card fallback', () => {
  const props = propsFor({...newNode('image',{x:0,y:0}),title:'风景',src:'/api/media/shore'});
  const card = render(<CanvasNodeCard {...props} overview/>);
  const image = card.getByAltText('风景');
  expect(image.getAttribute('src')).toBe('/api/media/shore?preview=image');
  fireEvent.error(image);
  expect(card.container.querySelector('img')).toBeNull();
  expect(card.getByRole('img',{name:'风景'})).toBeTruthy();
  card.rerender(<CanvasNodeCard {...props}/>);
  const original = card.getByAltText('风景');
  expect(original.getAttribute('src')).toBe(props.node.src);
  fireEvent.load(original);
  card.rerender(<CanvasNodeCard {...props} overview/>);
  expect(card.getByAltText('风景')).toBe(original);
});

it('mounts a poster-only video on the first tap and keeps native playback and position across selections and zoom', () => {
  vi.stubGlobal('PointerEvent',MouseEvent);
  const play = vi.spyOn(HTMLMediaElement.prototype,'play').mockResolvedValue(undefined);
  const node = {...newNode('video',{x:0,y:0}),title:'海风',src:'/api/media/wind'};
  const props = {...propsFor(node),phone:true};
  const card = render(<CanvasNodeCard {...props} overview/>);
  expect(card.container.querySelector('video')).toBeNull();
  expect(card.getByAltText('海风').getAttribute('src')).toBe('/api/media/wind?preview=poster');
  const button = card.getByLabelText('播放视频 海风');
  fireEvent.pointerDown(button,{button:0});
  expect(props.actions.current.select).toHaveBeenCalledWith(node.id,false);
  expect(props.actions.current.begin).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(play).toHaveBeenCalledTimes(1);
  const player = card.container.querySelector('video')!;
  expect(player.controls).toBe(true);
  player.currentTime = 12;
  card.rerender(<CanvasNodeCard {...props} isSelected/>);
  fireEvent.pause(player);
  card.rerender(<CanvasNodeCard {...props} overview/>);
  expect(card.container.querySelector('video')).toBe(player);
  expect(player.currentTime).toBe(12);
  fireEvent.error(player);
  fireEvent.click(card.getByLabelText('重试播放 海风'));
  expect(play).toHaveBeenCalledTimes(2);
  card.rerender(<CanvasNodeCard {...props} node={{...node,src:'/api/media/wind2'}} overview/>);
  expect(card.container.querySelector('video')).toBeNull();
  expect(card.getByAltText('海风').getAttribute('src')).toBe('/api/media/wind2?preview=poster');
});

it.each(['audio','video'] as const)('keeps native %s without a poster mounted and does not preload it', kind => {
  const props = propsFor({...newNode(kind,{x:0,y:0}),src:'blob:local'});
  const card = render(<CanvasNodeCard {...props} overview/>);
  const player = card.container.querySelector(kind)!;
  expect(player.controls).toBe(true);
  expect(player.preload).toBe('none');
  player.currentTime = 5;
  card.rerender(<CanvasNodeCard {...props}/>);
  expect(card.container.querySelector(kind)).toBe(player);
  expect(player.currentTime).toBe(5);
});

it('keeps progress, errors and empty node creation reachable in overview', () => {
  const node = {...newNode('video',{x:0,y:0}),job:{status:'running' as const,progress:41,message:'排队中'}};
  const props = propsFor(node);
  const card = render(<CanvasNodeCard {...props} overview/>);
  expect(card.getByRole('status').textContent).toContain('41%');
  expect(card.container.querySelector('progress,.studio-spin')).toBeNull();
  card.rerender(<CanvasNodeCard {...props}/>);
  expect(card.getByLabelText('生成进度')).toBeTruthy();
  card.rerender(<CanvasNodeCard {...props} node={{...node,job:{status:'error',message:'素材过大'}}} overview/>);
  expect(card.getByRole('status').textContent).toContain('素材过大');
  fireEvent.doubleClick(card.getByText('生成未完成'));
  expect(props.actions.current.select).toHaveBeenCalledWith(node.id,true);
});
