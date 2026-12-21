// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CanvasStudio from '../client/src/canvas/CanvasStudio';
import { newDocument, newNode, type CanvasDocument } from '../client/src/canvas/model';
import { streamGeneration } from '../client/src/canvas/generation';

vi.mock('../client/src/canvas/useCanvasModels', () => {
  const models: unknown[] = [];
  return { useCanvasModels: () => ({ models, refresh: vi.fn() }) };
});
vi.mock('../client/src/canvas/generation', async importOriginal => ({
  ...await importOriginal<typeof import('../client/src/canvas/generation')>(), streamGeneration: vi.fn(),
}));

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

function mount(initial: CanvasDocument, remote?: CanvasDocument) {
  let current = initial;
  render(<MemoryRouter><CanvasStudio initial={initial} projects={remote ? [initial, remote] : [initial]}
    status="已保存" onChange={doc => { current = doc; }} onCreate={vi.fn()} onSwitch={vi.fn()}/></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: '素材列表' }));
  if (remote) fireEvent.click(screen.getByRole('button', { name: '跨项目' }));
  return () => current;
}

function drop(title: string, destination: Element, x = 500, y = 270) {
  const source = within(screen.getByLabelText('项目素材库')).getByText(title).closest('button')!;
  const bag = new Map<string, string>();
  const dataTransfer = {
    get types() { return [...bag.keys()]; },
    files: [],
    getData: (key: string) => bag.get(key),
    setData: (key: string, value: string) => bag.set(key, value),
  };
  fireEvent.dragStart(source, { dataTransfer });
  fireEvent.dragOver(destination, { dataTransfer });
  const event = createEvent.drop(destination, { dataTransfer });
  Object.defineProperties(event, { clientX: { value: x }, clientY: { value: y } });
  fireEvent(destination, event);
  fireEvent.dragEnd(source, { dataTransfer });
}

const photo = {
  ...newNode('image', { x: 50, y: 110 }), title: '海边人像', src: '/uploads/portrait.png',
  job: { status: 'done' as const, contentId: 91, message: '' },
  versions: [{ id: 'history', src: '/uploads/v1.png', prompt: '原有分镜', createdAt: 1 }],
};
const target = { ...newNode('video', { x: 620, y: 80 }), title: '镜头01', generator: true };
const targetCard = () => screen.getByRole('article', { name: target.title });

it('places one independent copy under the pointer at the current zoom and undoes only that copy', () => {
  const initial = { ...newDocument(), view: { x: 50, y: 80, zoom: .5 }, nodes: [photo] };
  const current = mount(initial);
  drop(photo.title, screen.getByLabelText('无限画布编辑区'));
  expect(current().nodes).toHaveLength(2);
  const copy = current().nodes[1];
  expect(copy.id).not.toBe(photo.id);
  expect(copy).toMatchObject({ src: photo.src, origin: { projectId: initial.id, nodeId: photo.id } });
  expect(copy.job).toBeUndefined();
  expect(copy.x + copy.width / 2).toBe(900);
  expect(copy.y + copy.height / 2).toBe(380);
  expect(current().edges).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: '撤销' }));
  expect(current().nodes).toHaveLength(1);
  expect(current().nodes[0]).toMatchObject({ id: photo.id, versions: photo.versions, job: { contentId: 91 } });
  expect(streamGeneration).not.toHaveBeenCalled();
});

it('connects a local source to the requested generator only once, including repeated drops into the composer', () => {
  const current = mount({ ...newDocument(), nodes: [photo, target] });
  drop(photo.title, targetCard());
  expect(current().edges).toMatchObject([{ from: photo.id, to: target.id }]);
  drop(photo.title, screen.getByLabelText('你想创作什么？'));
  expect(current().nodes).toHaveLength(2);
  expect(current().edges).toMatchObject([{ from: photo.id, to: target.id }]);
  expect(current().nodes[0]).toMatchObject({ job: { contentId: 91 }, versions: photo.versions });
  expect(streamGeneration).not.toHaveBeenCalled();
});

it('keeps the remote project intact and rejects a repeated cross-project drop by origin', () => {
  const remote = { ...newDocument('其他项目'), nodes: [photo] };
  const current = mount({ ...newDocument(), nodes: [target] }, remote);
  drop(photo.title, targetCard());
  const attached = current().nodes[1];
  expect(attached.id).not.toBe(photo.id);
  expect(attached.origin).toMatchObject({ projectId: remote.id, nodeId: photo.id });
  expect(attached.job).toBeUndefined();
  drop(photo.title, targetCard());
  expect(current().nodes).toHaveLength(2);
  expect(current().edges).toMatchObject([{ from: attached.id, to: target.id }]);
  expect(remote.nodes).toEqual([photo]);
  expect(streamGeneration).not.toHaveBeenCalled();
});
