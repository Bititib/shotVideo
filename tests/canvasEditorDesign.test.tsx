// @vitest-environment jsdom
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import GeneratorPanel from '../client/src/canvas/GeneratorPanel';
import { newNode } from '../client/src/canvas/model';
import { useAuthStore } from '../client/src/stores/authStore';

const quote = vi.hoisted(() => vi.fn());
vi.mock('../client/src/hooks/useVideoQuote', () => ({ useVideoQuote: quote }));
vi.mock('../client/src/canvas/useCanvasModels', () => ({
  useCanvasModels: () => ({ models: [{
    id: 'test-video', name: '视频模型', description: '说明', available: true, rates: { '720p': 1 },
    allowedSeconds: [5], promptMax: 20000,
  }, {
    id: 'veo-3-1', name: '首尾帧模型', description: '', available: true, rates: { '720p': 1 }, allowedSeconds: [5],
  }, {
    id: 'empty-ratio-model', name: '无预设比例模型', description: '', available: true, rates: { '720p': 3 },
    allowedSeconds: [15], routingLimits: { maxImages: 9, maxVideos: 3, maxAudios: 3, maxOutputs: 1, minImages: 0, resolutions: [], ratios: [], duration: { mode: 'options', min: 15, max: 15, step: 1, values: [15] }, firstFrame: false, lastFrame: false, qualities: [] },
  }] }),
}));

const auth = useAuthStore.getState();
beforeEach(() => {
  useAuthStore.setState({ user: { id: 1 } as any, isAuthenticated: true });
  quote.mockReturnValue({ quote: { cost: 1 }, loading: false, error: '', refresh: vi.fn() });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); useAuthStore.setState(auth); });
const hero = { ...newNode('image', { x: 0, y: 0 }), title: '人物参考', src: '/uploads/hero.png' };
const shore = { ...newNode('image', { x: 200, y: 0 }), title: '海岸远景', src: '/uploads/shore.png' };
const draft = {
  kind: 'video' as const, prompt: '让 @Image1 中的女孩站在 @Image2 的海边。', model: 'test-video',
  ratio: '16:9', resolution: '720p', seconds: 5, count: 1, videoMode: 'reference' as const,
};
const mount = (phone = false) => {
  vi.stubGlobal('matchMedia', () => ({ matches: phone, addEventListener() {}, removeEventListener() {} }));
  const actions = {
    onGenerate: vi.fn(), onClose: vi.fn(), onFocus: vi.fn(), onConnect: vi.fn(), onUploadReferences: vi.fn(),
    onPickReferences: vi.fn(), onPreviewReference: vi.fn(), onRemoveReference: vi.fn(), onReorderReference: vi.fn(),
  };
  const view = render(<MemoryRouter><div className="studio-shell studio-node-first studio-redesign">
    <div className="studio-composer-anchor"><GeneratorPanel references={[hero, shore]} busy={false} {...actions} draft={draft} /></div>
  </div></MemoryRouter>);
  return { ...view, ...actions };
};

it.each([false, true])('shows the estimate on the submit control without changing the payload (phone=%s)', phone => {
  const view = mount(phone);
  const button = screen.getByRole('button', { name: '生成视频' });
  expect(button).toHaveTextContent('生成视频¥1.00');
  expect(screen.getByLabelText('本次生成费用')).toHaveTextContent('生成失败自动退回');
  expect(screen.getByLabelText('提示词字数')).toHaveTextContent(' / 20,000');
  expect(screen.getByLabelText('创作类型')).toHaveValue('video');
  if (phone) expect(screen.getByLabelText('视频模式')).toHaveValue('reference');
  else expect(screen.getByRole('button', { name: '图片参考' })).toHaveAttribute('aria-pressed', 'true');
  expect(view.onGenerate).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(view.onGenerate).toHaveBeenCalledOnce();
  expect(view.onGenerate.mock.calls[0][0]).toMatchObject({ ...draft, expectedCost: 1, inputPrompt: draft.prompt });
});

it.each([false, true])('inserts an attached image once at the selection and keeps the other thumbnail actions separate (phone=%s)', phone => {
  const view = mount(phone);
  const input = screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
  const insert = screen.getByRole('button', {name: '插入 @图片2 海岸远景'});
  const options = screen.getByRole('button', {name: /参考素材 海岸远景/});
  const start = draft.prompt.indexOf('女孩');
  input.focus();
  input.setSelectionRange(start, start + 2);
  fireEvent.pointerDown(insert, {pointerType: phone ? 'touch' : 'mouse'});
  expect(fireEvent.mouseDown(insert, {button: 0})).toBe(false);
  fireEvent.click(insert);
  expect(input.value).toBe(draft.prompt.replace('女孩', '@图片2 '));
  expect(input).toHaveFocus();
  expect(input.selectionStart).toBe(start + '@图片2 '.length);
  expect(input.selectionEnd).toBe(input.selectionStart);
  expect(options).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(options);
  expect(options).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(screen.getByRole('button', {name: '放大参考图 海岸远景'}));
  expect(view.onPreviewReference).toHaveBeenCalledWith(shore);
  expect(input.value).toBe(draft.prompt.replace('女孩', '@图片2 '));
  expect(view.onRemoveReference).not.toHaveBeenCalled();
  expect(view.onGenerate).not.toHaveBeenCalled();
});

it.each([false, true])('keeps add, preview, reorder, and remove actions on the original node (phone=%s)', phone => {
  const view = mount(phone);
  fireEvent.click(screen.getByRole('button', { name: '从素材库引用' }));
  expect(view.onPickReferences).toHaveBeenCalledWith('video');
  fireEvent.click(screen.getByRole('button', { name: '上传参考图片 / 视频 / 音频' }));
  expect(view.onUploadReferences).toHaveBeenCalledWith('video');
  const chip = screen.getByRole('button', { name: /参考素材 海岸远景/ });
  const remove = within(chip.parentElement!).getByRole('button', { name: '移除参考 海岸远景' });
  expect(remove.parentElement).toBe(chip.parentElement);
  expect(remove.parentElement).toHaveAttribute('data-kind', 'image');
  fireEvent.click(chip);
  expect(chip).toHaveAttribute('aria-expanded', 'true');
  const row = within(chip.parentElement!);
  fireEvent.click(row.getByRole('button', { name: '前移参考 海岸远景' }));
  expect(view.onReorderReference).toHaveBeenCalledWith(shore.id, -1);
  fireEvent.click(row.getByRole('button', { name: '放大参考图 海岸远景' }));
  expect(view.onPreviewReference).toHaveBeenCalledWith(shore);
  expect(chip).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(chip);
  fireEvent.click(row.getByRole('button', { name: '移除参考 海岸远景' }));
  expect(view.onRemoveReference).toHaveBeenCalledWith(shore.id);
  expect(view.onGenerate).not.toHaveBeenCalled();
});

it('disables generation and allows retrying a failed estimate without sending the prompt', () => {
  const refresh = vi.fn();
  quote.mockReturnValue({ quote: undefined, loading: false, error: '预估失败', refresh });
  const view = mount();
  const submit = screen.getByRole('button', { name: '生成视频' });
  expect(submit).toBeDisabled();
  expect(submit).not.toHaveTextContent('¥');
  expect(screen.getByLabelText('本次生成费用')).toHaveTextContent('预估失败');
  fireEvent.click(screen.getByRole('button', { name: '重新预估' }));
  expect(refresh).toHaveBeenCalledOnce();
  expect(view.onGenerate).not.toHaveBeenCalled();
});

it('follows the mobile keyboard and releases all viewport overrides on close', () => {
  const viewport = Object.assign(new EventTarget(), { offsetTop: 0, height: 832, scale: 1 });
  vi.stubGlobal('innerHeight', 832);
  vi.stubGlobal('visualViewport', viewport);
  const view = mount(true);
  const anchor = view.container.querySelector('.studio-composer-anchor') as HTMLElement;
  expect(anchor.style.getPropertyValue('--studio-keyboard-offset')).toBe('0px');
  act(() => { viewport.height = 376; viewport.offsetTop = 26; viewport.dispatchEvent(new Event('resize')); });
  expect(anchor.style.getPropertyValue('--studio-keyboard-offset')).toBe('430px');
  expect(anchor.style.getPropertyValue('--studio-editor-height')).toBe('364px');
  expect(anchor).toHaveAttribute('data-short-editor');
  act(() => { viewport.height = 832; viewport.offsetTop = 0; viewport.dispatchEvent(new Event('resize')); });
  expect(anchor.style.getPropertyValue('--studio-keyboard-offset')).toBe('0px');
  expect(anchor).not.toHaveAttribute('data-short-editor');
  view.unmount();
  viewport.dispatchEvent(new Event('scroll'));
  expect(anchor.style.getPropertyValue('--studio-keyboard-offset')).toBe('');
  expect(anchor.style.getPropertyValue('--studio-editor-height')).toBe('');
});

it.each([false, true])('keeps parameter and asset controls independent of generation when frame settings and a long estimate error coexist (phone=%s)', phone => {
  const error = '该模型不支持当前规格，请核实视频时长与清晰度。'.repeat(12);
  const refresh = vi.fn();
  quote.mockReturnValue({ error, loading: false, refresh });
  const view = mount(phone);
  fireEvent.click(screen.getByRole('button', { name: '生成模型' }));
  fireEvent.click(screen.getByRole('option', { name: '首尾帧模型' }));
  if (phone) fireEvent.change(screen.getByLabelText('视频模式'), { target: { value: 'frames' } });
  else fireEvent.click(screen.getByRole('button', { name: '首尾帧' }));
  fireEvent.change(screen.getByLabelText('尾帧（选填）'), { target: { value: shore.id } });
  fireEvent.click(screen.getByRole('button', { name: '生成参数' }));
  expect(screen.getByRole('dialog', { name: '生成参数设置' })).toBeInTheDocument();
  fireEvent.keyDown(document, { key: 'Escape' });
  const long = '分镜描述。'.repeat(2100) + draft.prompt;
  const input = screen.getByLabelText('你想创作什么？');
  fireEvent.change(input, { target: { value: long } });
  const chip = screen.getByRole('button', { name: /参考素材 海岸远景/ });
  fireEvent.click(chip);
  const asset = within(chip.parentElement!);
  expect(asset.getByLabelText('参考用途 海岸远景')).toHaveValue('last');
  expect(asset.getByRole('button', { name: '移除参考 海岸远景' })).toBeEnabled();
  fireEvent.keyDown(chip, { key: 'Escape' });
  expect(chip).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByLabelText('本次生成费用')).toHaveTextContent(error);
  expect(screen.getByRole('button', { name: '生成视频' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '重新预估' }));
  expect(input).toHaveValue(long);
  expect(refresh).toHaveBeenCalledOnce();
  expect(view.onGenerate).not.toHaveBeenCalled();
  expect(view.onClose).not.toHaveBeenCalled();
});

it('places numbered reference thumbnails above the prompt, omits extra preset/smart-ref toolbars, and never shows undefined ratio when routingLimits.ratios is empty', () => {
  const view = mount(false);
  const topAttachments = view.container.querySelector('.studio-top-attachments');
  const promptField = view.container.querySelector('.studio-prompt-field');
  expect(topAttachments).toBeTruthy();
  expect(promptField).toBeTruthy();
  expect(topAttachments!.compareDocumentPosition(promptField!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect([...topAttachments!.querySelectorAll('.studio-chip-number')].map(n => n.textContent)).toEqual(['1', '2']);
  expect(screen.queryByRole('button', { name: '智能引用' })).toBeNull();
  expect(screen.queryByRole('switch', { name: '自动匹配素材' })).toBeNull();
  expect(screen.queryByRole('button', { name: '@ 引用素材' })).toBeNull();
  expect(screen.queryByRole('button', { name: '提示词风格预设' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '生成模型' }));
  fireEvent.click(screen.getByRole('option', { name: '无预设比例模型' }));
  const paramsBtn = screen.getByRole('button', { name: '生成参数' });
  expect(paramsBtn).not.toHaveTextContent('undefined');
  expect(paramsBtn).toHaveTextContent('16:9 · 720p · 15 秒');
});
