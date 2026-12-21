// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import ProjectLibrary from '../client/src/canvas/ProjectLibrary';
import { isLibraryDrag, readLibraryDrag } from '../client/src/canvas/libraryDrag';
import { newDocument, newNode, type CanvasDocument, type CanvasNode } from '../client/src/canvas/model';

afterEach(cleanup);
const at = { x: 0, y: 0 };
const media = (name: string, kind: CanvasNode['kind'] = 'image') => ({
  ...newNode(kind, at), title: name, src: '/uploads/' + name + '?signature=private', text: 'private prompt',
});
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
function setup(nodes: CanvasNode[], others: CanvasDocument[] = []) {
  const document = { ...newDocument(), nodes };
  return {
    document, projects: [document, ...others], selected: newNode('video', at),
    onReferenceMany: vi.fn(), onReference: vi.fn(), onClose: vi.fn(), onFocus: vi.fn(),
    onReuse: vi.fn(), onCreateFolder: vi.fn(), onMove: vi.fn(), onDownload: vi.fn(), onUpload: vi.fn(),
  };
}

it('drags only source identifiers and resolves them against current, ready project assets', () => {
  const photo = media('林夏');
  const props = setup([photo]);
  render(<ProjectLibrary {...props}/>);
  const bag = new Map<string, string>();
  const data = {
    get types() { return [...bag.keys()]; },
    getData: (key: string) => bag.get(key),
    setData: (key: string, value: string) => bag.set(key, value),
  } as unknown as DataTransfer;
  expect(isLibraryDrag(data)).toBe(false);
  fireEvent.dragStart(screen.getByText('林夏'), { dataTransfer: data });
  expect(isLibraryDrag(data)).toBe(true);
  expect(JSON.parse([...bag.values()][0])).toEqual({ projectId: props.document.id, nodeId: photo.id });
  const current = { ...props.document, nodes: [{ ...photo, src: '/uploads/updated' }] };
  expect(readLibraryDrag(data, current, props.projects)).toEqual({ project: current, node: current.nodes[0] });
  expect(readLibraryDrag(data, { ...current, nodes: [] }, props.projects)).toBeNull();
  expect(readLibraryDrag(data, newDocument(), [current])?.node).toBe(current.nodes[0]);
  expect(readLibraryDrag(data, newDocument(), [])).toBeNull();
  expect(readLibraryDrag(data, { ...current, nodes: [{ ...photo, job: { status: 'running', message: '' } }] }, [])).toBeNull();
  bag.set(data.types[0], 'malformed');
  expect(readLibraryDrag(data, current, [])).toBeNull();
});

it.each([true, false])('applies a mixed local and cross-project selection in pick order, phone=%s', phone => {
  const image = media('人物'), coast = media('海岸'), voice = media('人声', 'audio');
  const train = { ...media('海边列车', 'video'), id: image.id };
  const other = { ...newDocument('另一个项目'), nodes: [train] };
  const props = setup([image, coast, voice], [other]);
  render(<ProjectLibrary {...props} phone={phone}/>);
  const pick = (label: string) => phone
    ? fireEvent.click(screen.getByText(label))
    : click('选择素材 ' + label);
  pick('海岸');
  pick('人声');
  click('跨项目');
  pick('海边列车');
  click('本项目');
  pick('人物');
  expect(props.onFocus).not.toHaveBeenCalled();
  expect(props.onReuse).not.toHaveBeenCalled();
  click(/引用已选素材.*4/);
  expect(props.onReferenceMany).toHaveBeenCalledOnce();
  const attached: CanvasNode[] = props.onReferenceMany.mock.calls[0][0];
  expect(attached.map(n => n.title)).toEqual(['海岸', '人声', '海边列车', '人物']);
  expect(attached.map(n => n.origin?.projectId)).toEqual([props.document.id, props.document.id, other.id, props.document.id]);
  expect(attached.map(n => n.origin?.nodeId)).toEqual([coast.id, voice.id, train.id, image.id]);
  expect(other.nodes[0].origin).toBeUndefined();
  expect(props.onReference).not.toHaveBeenCalled();
});

it('does not resubmit previously linked assets and rejects a stale selection as a whole', () => {
  const a = media('人物'), b = media('海岸'), c = media('列车');
  const props = setup([a, b, c]);
  const { rerender } = render(<ProjectLibrary {...props} references={[a]}/>);
  expect(screen.queryByRole('button', { name: '选择素材 人物' })).toBeNull();
  expect(within(screen.getByText('人物').closest('article')!).getByRole('button', { name: '引用' }).hasAttribute('disabled')).toBe(true);
  click('选择素材 列车');
  click('选择素材 海岸');
  rerender(<ProjectLibrary {...props} document={{ ...props.document, nodes: [a, b, { ...c, src: '/changed' }] }} references={[a]}/>);
  click(/引用已选素材.*2/);
  expect(screen.getByRole('alert').textContent).toMatch(/重新选择/);
  expect(props.onReferenceMany).not.toHaveBeenCalled();
});

it('resets picks after a target change and respects a video draft on a still image node', () => {
  const props = setup([media('人声', 'audio')]);
  const image = newNode('image', at);
  const { rerender } = render(<ProjectLibrary {...props} selected={image}/>);
  expect(screen.queryByRole('button', { name: '选择素材 人声' })).toBeNull();
  rerender(<ProjectLibrary {...props} selected={image} targetKind="video"/>);
  click('选择素材 人声');
  rerender(<ProjectLibrary {...props}/>);
  expect(screen.queryByRole('button', { name: /引用已选素材/ })).toBeNull();
});

it('bounds thumbnail rendering on large boards but searches all assets and never opens video streams', () => {
  const props = setup(Array.from({ length: 160 }, (_, n) => media('素材' + n, 'video')));
  const { container } = render(<ProjectLibrary {...props}/>);
  expect(container.querySelectorAll('article').length).toBeLessThan(160);
  expect(container.querySelector('video')).toBeNull();
  click('查看更多素材');
  expect(screen.getByText('素材100')).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox', { name: '搜索画布素材' }), { target: { value: '素材159' } });
  expect(screen.getAllByRole('article')).toHaveLength(1);
  expect(screen.getByText('素材159')).toBeTruthy();
});
