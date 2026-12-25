// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CanvasStudio from '../client/src/canvas/CanvasStudio';
import { bounds, newDocument, newNode, parseDocument, screenToWorld } from '../client/src/canvas/model';

vi.mock('../client/src/utils/imageNormalization', async original => ({
  ...await original<typeof import('../client/src/utils/imageNormalization')>(),
  normalizeImageFile: vi.fn(async () => ({ dataUrl: 'data:image/png;base64,Y2xpcA==' })),
}));

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

function board() {
  const image = { ...newNode('image', { x: 50, y: 100 }), src: '/api/media/private-source', title: '私人素材' };
  const target = { ...newNode('video', { x: 480, y: 100 }), generator: true };
  const doc = parseDocument({
    ...newDocument(), nodes: [image, target], view: { x: 40, y: 70, zoom: .5 },
    edges: [{ id: 'link', from: image.id, to: target.id }],
    drafts: { [target.id]: { kind: 'video', model: 'example', ratio: '16:9', resolution: '720p', seconds: 5,
      prompt: '露西 @Image1 走来', referenceBindings: { 图片1: image.id } } },
  });
  let current = doc;
  render(<MemoryRouter><CanvasStudio initial={doc} projects={[doc]} status="已保存"
    onChange={next => { current = next; }} onCreate={vi.fn()} onSwitch={vi.fn()} /></MemoryRouter>);
  const stage = screen.getByLabelText('无限画布编辑区');
  fireEvent.keyDown(stage, { key: 'a', ctrlKey: true });
  return { stage, doc, current: () => current };
}

function transfer(files: File[] = []) {
  const data = new Map<string, string>();
  return { files, data, setData: (type: string, value: string) => data.set(type, value),
    getData: (type: string) => data.get(type) ?? '' };
}

it('copies a private selection as an opaque token, pastes at the pointer and undoes/redoes the complete graph', () => {
  const { stage, doc, current } = board();
  const clipboardData = transfer();
  expect(fireEvent.copy(stage, { clipboardData })).toBe(false);
  expect([...clipboardData.data.keys()]).toEqual(['application/x-lingxu-canvas-selection']);
  const token = clipboardData.getData('application/x-lingxu-canvas-selection');
  expect(token).toBeTruthy();
  expect(token).not.toMatch(/私人素材|private-source|露西|@Image1/);
  for (const node of doc.nodes) expect(token).not.toContain(node.id);
  expect(current()).toBe(doc);
  fireEvent.keyDown(stage, { key: 'Escape' });
  fireEvent.pointerMove(stage, { clientX: 600, clientY: 350, pointerType: 'mouse' });
  expect(fireEvent.paste(stage, { clipboardData })).toBe(false);
  const pasted = current();
  expect(pasted.nodes).toHaveLength(4);
  const [image, target] = pasted.nodes.slice(2);
  const box = bounds([image, target]);
  expect({ x: box.x + box.width / 2, y: box.y + box.height / 2 })
    .toEqual(screenToWorld({ x: 600, y: 350 }, doc.view));
  expect(pasted.edges).toEqual([...doc.edges, expect.objectContaining({ from: image.id, to: target.id })]);
  expect(pasted.drafts![target.id]).toMatchObject({ prompt: '露西 @Image1 走来', referenceBindings: { 图片1: image.id } });
  for (let cycle = 0; cycle < 2; cycle++) {
    fireEvent.keyDown(stage, { key: 'z', ctrlKey: true });
    expect(current()).toMatchObject({ nodes: doc.nodes, edges: doc.edges });
    expect(current().drafts).toEqual(doc.drafts);
    fireEvent.keyDown(stage, { key: 'Z', ctrlKey: true, shiftKey: true });
    expect(current()).toMatchObject({ nodes: pasted.nodes, edges: pasted.edges, drafts: pasted.drafts });
  }
});

it('does not intercept text editing or let an old token override an external text or file paste', async () => {
  const { stage, current } = board();
  const saved = transfer();
  fireEvent.copy(stage, { clipboardData: saved });
  const other = transfer();
  other.setData('text/plain', '外部文字');
  other.setData('application/x-lingxu-canvas-selection', 'another-session');
  fireEvent.paste(stage, { clipboardData: other });
  expect(current().nodes).toHaveLength(3);
  expect(current().nodes[2]).toMatchObject({ kind: 'text', text: '外部文字' });
  const editor = screen.getByLabelText('卡片文字');
  const native = transfer();
  expect(fireEvent.copy(editor, { clipboardData: native })).toBe(true);
  expect(native.data.size).toBe(0);
  expect(fireEvent.paste(editor, { clipboardData: saved })).toBe(true);
  expect(fireEvent.paste(editor, { clipboardData: other })).toBe(true);
  expect(fireEvent.keyDown(editor, { key: 'd', ctrlKey: true })).toBe(true);
  expect(current().nodes).toHaveLength(3);
  const file = new File(['sample'], 'external.png', { type: 'image/png' });
  fireEvent.paste(stage, { clipboardData: transfer([file]) });
  await waitFor(() => expect(current().nodes).toHaveLength(4));
  expect(current().nodes[3]).toMatchObject({ kind: 'image', title: file.name, src: 'data:image/png;base64,Y2xpcA==' });
  expect(current().edges).toHaveLength(1);
});

it.each(['ctrlKey', 'metaKey'])('duplicates the selection once with %s + D, ignoring key repeat', modifier => {
  const { stage, doc, current } = board();
  const shortcut = { key: 'd', [modifier]: true };
  expect(fireEvent.keyDown(stage, shortcut)).toBe(false);
  fireEvent.keyDown(stage, { ...shortcut, repeat: true });
  expect(current().nodes).toHaveLength(4);
  const [image, target] = current().nodes.slice(2);
  expect(image).toMatchObject({ x: doc.nodes[0].x + 40, y: doc.nodes[0].y + 40 });
  expect(current().edges[1]).toMatchObject({ from: image.id, to: target.id });
  expect(current().drafts![target.id].referenceBindings).toEqual({ 图片1: image.id });
});
