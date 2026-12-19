// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import ProjectLibrary from '../client/src/canvas/ProjectLibrary';
import { newDocument, newNode, type CanvasDocument } from '../client/src/canvas/model';

afterEach(cleanup);
const at = { x: 0, y: 0 };
const target = newNode('video', at);
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const search = (value: string) => fireEvent.change(screen.getByLabelText('搜索画布素材'), { target: { value } });
function props(document: CanvasDocument, projects = [document]) {
  return { document, projects, selected: target, onClose: vi.fn(), onFocus: vi.fn(), onReuse: vi.fn(),
    onReference: vi.fn(), onCreateFolder: vi.fn(), onMove: vi.fn(), onDownload: vi.fn(), onUpload: vi.fn() };
}

it('skips prompt reads for empty image searches and reuses search results during viewport changes', () => {
  const read = vi.fn(() => '长提示词的末尾 Needle');
  const photo = { ...newNode('image', at), title: '夜景', src: '/uploads/night.png', get text() { return read(); } };
  const doc = { ...newDocument(), nodes: [photo] };
  const before = props(doc);
  const view = render(<ProjectLibrary {...before}/>);
  click(/参考素材/);
  expect(screen.getByText('夜景')).toBeTruthy();
  expect(read).not.toHaveBeenCalled();
  search('needle');
  expect(screen.getByText('夜景')).toBeTruthy();
  expect(read).toHaveBeenCalledOnce();
  const after = props({ ...doc, view: { x: 200, y: -50, zoom: .15 } });
  view.rerender(<ProjectLibrary {...after}/>);
  click('网格视图');
  click(/夜景/);
  click('引用');
  expect(read).toHaveBeenCalledOnce();
  expect(before.onFocus).not.toHaveBeenCalled();
  expect(after.onFocus).toHaveBeenCalledWith(photo);
  expect(after.onReference).toHaveBeenCalledWith(after.document, photo);
  expect(document.querySelector('article img')?.getAttribute('src')).toBe('/uploads/night.png?preview=image');
});

it('keeps folder counts, moved assets, sort order and filtering current without reordering the board', () => {
  const b = { ...newNode('image', at), title: 'B', src: '/B.png', assetFolder: '场景' };
  const a = { ...newNode('image', at), title: 'A', src: '/A.png', assetFolder: '场景' };
  const doc = { ...newDocument(), nodes: [b, a], assetFolders: ['待整理'] };
  const initial = props(doc);
  const view = render(<ProjectLibrary {...initial}/>);
  click(/场景\s*2/);
  const order = () => screen.getAllByRole('article').map(item => item.querySelector('strong')?.textContent);
  expect(order()).toEqual(['B', 'A']);
  click('按名称排序');
  expect(order()).toEqual(['A', 'B']);
  expect(doc.nodes).toEqual([b, a]);
  fireEvent.change(screen.getByLabelText('移动素材 B'), { target: { value: '待整理' } });
  expect(initial.onMove).toHaveBeenCalledWith(b.id, '待整理');
  view.rerender(<ProjectLibrary {...props({ ...doc, nodes: [{ ...b, assetFolder: '待整理' }, a] })}/>);
  expect(order()).toEqual(['A']);
  click('场景');
  expect(screen.getByRole('button', { name: /待整理\s*1/ })).toBeTruthy();
  click('筛选素材类型');
  fireEvent.change(screen.getByLabelText('素材类型筛选'), { target: { value: 'video' } });
  expect(screen.getByText('暂无符合条件的素材')).toBeTruthy();
});

it('updates cross-project results and callbacks as a source project changes or disappears', () => {
  const doc = newDocument('本地');
  const source = { ...newNode('video', at), title: '慢镜头', src: '/motion.mp4' };
  const remote = { ...newDocument('城市素材'), nodes: [source] };
  const view = render(<ProjectLibrary {...props(doc, [doc, remote])}/>);
  click('跨项目');
  search('城市素材');
  expect(screen.getByText('慢镜头')).toBeTruthy();
  const updated = { ...source, title: '街景', src: '/city.mp4' };
  const remote2 = { ...remote, nodes: [updated] };
  const after = props(doc, [doc, remote2]);
  view.rerender(<ProjectLibrary {...after}/>);
  expect(screen.queryByText('慢镜头')).toBeNull();
  const row = within(screen.getByRole('article'));
  fireEvent.click(row.getByRole('button', { name: /街景/ }));
  click('引用');
  click('下载');
  expect(after.onReuse).toHaveBeenCalledWith(remote2, updated);
  expect(after.onReference).toHaveBeenCalledWith(remote2, updated);
  expect(after.onDownload).toHaveBeenCalledWith(updated);
  view.rerender(<ProjectLibrary {...props(doc)}/>);
  expect(screen.getByText('暂无符合条件的素材')).toBeTruthy();
});
