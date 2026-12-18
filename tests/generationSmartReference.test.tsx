// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MemoryRouter } from 'react-router-dom';
import { V6K_FULL_720_MODEL, v6kFull720Limits } from '../shared/v6kFullReferenceVideo';
import { clearPhoneDrafts } from '../client/src/hooks/usePhoneDraft';
import { useAuthStore } from '../client/src/stores/authStore';
import ImageGenPage from '../client/src/pages/analysis/ImageGenPage';
import VideoPage from '../client/src/pages/analysis/VideoPage';

const mocks = vi.hoisted(() => ({
  images: vi.fn(), videos: vi.fn(), reference: vi.fn(), library: vi.fn(), save: vi.fn(), assets: vi.fn(),
  videoModels: vi.fn(), phone: false,
}));
vi.mock('../client/src/api/imageGen', async original => ({
  ...await original<any>(),
  fetchImageModels: async () => [{ id: 'gpt-image-2', name: 'GPT Image 2', available: true, maxReferenceImages: 2 }],
  getCachedImageModels: () => [{ id: 'gpt-image-2', name: 'GPT Image 2', available: true, maxReferenceImages: 2 }],
  generateImage: mocks.images, generatedImageReference: mocks.reference,
}));
vi.mock('../client/src/api/video', () => ({
  getCachedVideoModels: () => [], fetchVideoModels: mocks.videoModels, generateVideo: mocks.videos,
}));
vi.mock('../client/src/api/content', () => ({ contentApi: { getMyContents: async () => ({ items: [], total: 0 }) } }));
vi.mock('../client/src/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => mocks.phone }));
vi.mock('../client/src/hooks/useAuthGuard', () => ({ useAuthGuard: () => () => true }));
vi.mock('../client/src/hooks/useVideoQuote', () => ({ useVideoQuote: () => ({ quote: { cost: 1 }, loading: false, refresh: vi.fn() }) }));
vi.mock('../client/src/components/FaceProcessingModal', () => ({ default: () => null }));
vi.mock('../client/src/components/ImageSlicerModal', () => ({ default: () => null }));
vi.mock('../client/src/utils/idb', () => ({ getAssets: mocks.assets, saveAsset: mocks.save, deleteAsset: vi.fn() }));
vi.mock('../client/src/utils/smartAssetLibrary', () => ({ loadSmartLibrary: mocks.library }));
vi.mock('../client/src/utils/imageNormalization', async original => ({
  ...await original<any>(),
  normalizeImageFile: async (file: File) => ({ dataUrl: 'data:image/jpeg;base64,' + file.name }),
  findUnreadableImageIndexes: async () => [],
}));

const auth = useAuthStore.getState();
const scene = { id: 's', title: '院子.png', kind: 'image', src: '/api/media/scene' };
const portrait = { id: 'p', title: '小红.png', kind: 'image', src: '/api/media/portrait' };
const sound = { id: 'a', title: '小红.mp3', kind: 'audio', src: '/api/media/voice' };
const video = { id: 'v', title: '舞蹈.mp4', kind: 'video', src: '/api/media/dance' };
beforeEach(() => {
  mocks.phone = false;
  mocks.library.mockResolvedValue({ entries: [scene, portrait, sound, video], warning: '' });
  mocks.reference.mockImplementation(async (src: string) => 'data:image/png;base64,' + src.split('/').at(-1));
  mocks.images.mockReturnValue(new AbortController());
  mocks.videos.mockReturnValue(new AbortController());
  mocks.assets.mockResolvedValue([]);
  mocks.save.mockResolvedValue(undefined);
  mocks.videoModels.mockResolvedValue([{
    id: V6K_FULL_720_MODEL, name: '全参考', description: '', available: true, allowedSeconds: [6],
    rates: { '720p': 1 }, routingLimits: v6kFull720Limits(),
  }]);
  useAuthStore.setState({ user: { id: 55 } as any, isAuthenticated: true });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
});
afterEach(() => {
  cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); clearPhoneDrafts(); localStorage.clear(); useAuthStore.setState(auth);
});
function upload(kind: string, name: string, type: string) {
  const control = document.querySelector(`input[type="file"][accept*="${kind}"]`)!;
  fireEvent.change(control, { target: { files: [new File([name], name, { type })] } });
}
async function match() {
  const button = await screen.findByRole('button', { name: '智能引用' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}

it.each([false, true])('matches an uploaded image and a canvas image, maintains order and renumbers on removal (phone=%s)', async phone => {
  mocks.phone = phone;
  render(<MemoryRouter><ImageGenPage /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: '图生图 / 改图' }));
  upload('image', '张三.jpg', 'image/jpeg');
  await screen.findByRole('img', { name: '参考图 1' });
  const prompt = screen.getByRole('textbox', { name: '修改要求' });
  fireEvent.change(prompt, { target: { value: '张三走进院子，张三回头。' } });
  await match();
  await waitFor(() => expect(prompt).toHaveValue('张三 @Image1 走进院子 @Image2，张三回头。'));
  expect(mocks.reference).toHaveBeenCalledTimes(1);
  expect(mocks.images).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '移除参考图 1' }));
  expect(prompt).toHaveValue('张三 走进院子 @Image1，张三回头。');
  fireEvent.click(screen.getByRole('button', { name: '开始改图' }));
  expect(mocks.images).toHaveBeenCalledOnce();
  expect(mocks.images.mock.calls[0][0]).toMatchObject({
    reference_images: ['data:image/png;base64,scene'], prompt: '张三 走进院子 @Image1，张三回头。',
  });
});

it.each([false, true])('sends all three kinds in their exact named and numbered order (phone=%s)', async phone => {
  mocks.phone = phone;
  render(<MemoryRouter><VideoPage /></MemoryRouter>);
  await screen.findByRole('button', { name: '上传参考音频，最多 10 段' });
  upload('image', '张三.png', 'image/png');
  upload('video', '跑步.mp4', 'video/mp4');
  upload('audio', '张三.wav', 'audio/wav');
  await screen.findByRole('button', { name: '删除参考图片 1' });
  await screen.findByRole('button', { name: '删除参考音频 1' });
  await screen.findByRole('button', { name: '删除参考视频 1' });
  const prompt = screen.getByPlaceholderText(/描述你想生成的视频/);
  fireEvent.change(prompt, { target: { value: '张三说：“你好”。小红说：“再见”。参考跑步动作和舞蹈动作。' } });
  await match();
  await waitFor(() => expect((prompt as HTMLTextAreaElement).value).toContain('@Audio2'));
  const text = (prompt as HTMLTextAreaElement).value;
  expect(text).toMatch(/张三 @Audio1 @Image1 /);
  expect(text).toMatch(/小红 @Audio2 @Image2 /);
  expect(text).toMatch(/跑步 @Video1 动作和舞蹈 @Video2 动作/);
  expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ name: '张三.png', ownerId: 55 }));
  expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ name: '跑步.mp4', ownerId: 55 }));
  expect(mocks.videos).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '开始生成视频' }));
  await waitFor(() => expect(mocks.videos).toHaveBeenCalledOnce());
  expect(mocks.videos.mock.calls[0][0]).toMatchObject({
    reference_images: ['data:image/jpeg;base64,张三.png', 'data:image/png;base64,portrait'],
    reference_videos: [expect.stringMatching(/^data:video\/mp4/), video.src],
    audio_urls: [expect.stringMatching(/^data:audio\/wav/), sound.src], prompt: text,
  });
});

it('discards a stale reference when the user edits the prompt during an image download', async () => {
  let finish!: (data: string) => void;
  mocks.reference.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  render(<MemoryRouter><ImageGenPage /></MemoryRouter>);
  const prompt = screen.getByRole('textbox', { name: '图片描述' });
  fireEvent.change(prompt, { target: { value: '院子' } });
  await match();
  await waitFor(() => expect(mocks.reference).toHaveBeenCalledOnce());
  fireEvent.change(prompt, { target: { value: '修改后' } });
  await act(async () => { finish('data:image/png;base64,scene'); });
  expect(prompt).toHaveValue('修改后');
  expect(screen.queryByRole('img', { name: '参考图 1' })).not.toBeInTheDocument();
  expect(mocks.images).not.toHaveBeenCalled();
});

it('switches to image mode for a matched library reference, deduplicates its original URL and preserves manual mentions', async () => {
  render(<MemoryRouter><ImageGenPage /></MemoryRouter>);
  const prompt = screen.getByRole('textbox', { name: '图片描述' });
  fireEvent.change(prompt, { target: { value: '院子' } });
  await match();
  await waitFor(() => expect(prompt).toHaveValue('院子 @Image1'));
  expect(screen.getByRole('button', { name: '图生图 / 改图' })).toHaveAttribute('aria-pressed','true');
  fireEvent.change(prompt, { target: { value: '院子里的小红 @Image1' } });
  await match();
  await waitFor(() => expect(prompt).toHaveValue('院子里的小红 @Image2 @Image1'));
  expect(mocks.reference.mock.calls.map(([src]) => src)).toEqual([scene.src, portrait.src]);
  expect(mocks.images).not.toHaveBeenCalled();
});

it('does not insert partial mentions or trigger a form submission when matches exceed the total model limit', async () => {
  mocks.library.mockResolvedValueOnce({ entries: [scene, portrait, { ...portrait, id: 'other', title: '松树.jpg', src: '/api/media/tree' }], warning: '' });
  render(<MemoryRouter><ImageGenPage /></MemoryRouter>);
  const prompt = screen.getByRole('textbox', { name: '图片描述' });
  fireEvent.change(prompt, { target: { value: '院子里的小红和松树' } });
  await match();
  await screen.findByRole('dialog', { name: '确认引用素材' });
  expect(screen.getByRole('button', { name: '确认引用' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(prompt).toHaveValue('院子里的小红和松树');
  expect(mocks.reference).not.toHaveBeenCalled();
  expect(mocks.images).not.toHaveBeenCalled();
});

it('requires a choice when two library portraits share a name and uses only the selected source', async () => {
  mocks.library.mockResolvedValueOnce({ entries: [
    { ...portrait, projectTitle: '草稿' },
    { ...portrait, id: 'p2', src: '/api/media/other', projectTitle: '定稿' },
  ], warning: '' });
  render(<MemoryRouter><ImageGenPage /></MemoryRouter>);
  const prompt = screen.getByRole('textbox', { name: '图片描述' });
  fireEvent.change(prompt, { target: { value: '小红' } });
  await match();
  await screen.findByRole('dialog', { name: '确认引用素材' });
  expect(screen.getByRole('button', { name: '确认引用' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: /小红.*定稿/ }));
  fireEvent.click(screen.getByRole('button', { name: '确认引用' }));
  await waitFor(() => expect(prompt).toHaveValue('小红 @Image1'));
  expect(mocks.reference.mock.calls.map(([src]) => src)).toEqual(['/api/media/other']);
  expect(mocks.images).not.toHaveBeenCalled();
});

it('keeps automatic matching opt-in and does not submit when it matches on mobile', async () => {
  mocks.phone = true;
  render(<MemoryRouter><ImageGenPage /></MemoryRouter>);
  const prompt = screen.getByRole('textbox', { name: '图片描述' });
  const toggle = screen.getByRole('switch', { name: '自动匹配素材' });
  expect(toggle).toHaveAttribute('aria-checked','false');
  fireEvent.change(prompt, { target: { value: '院子里的花开了' } });
  expect(mocks.library).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  prompt.focus();
  (prompt as HTMLTextAreaElement).setSelectionRange(4,5);
  await waitFor(() => expect(prompt).toHaveValue('院子 @Image1 里的花开了'), { timeout: 3000 });
  const editor=prompt as HTMLTextAreaElement;
  expect(editor.value.slice(editor.selectionStart, editor.selectionEnd)).toBe('花');
  expect(mocks.images).not.toHaveBeenCalled();
});

it('allows manual selection of unlabelled legacy assets but never lists another account’s local uploads', async () => {
  mocks.assets.mockResolvedValueOnce([
    { id: '1', name: '老图.png', dataUrl: 'data:image/png;base64,old', type: 'image' },
    { id: '2', name: '私有.png', dataUrl: 'data:image/png;base64,private', type: 'image', ownerId: 77 },
    { id: '3', name: '本图.png', dataUrl: 'data:image/png;base64,mine', type: 'image', ownerId: 55 },
  ]);
  render(<MemoryRouter><VideoPage /></MemoryRouter>);
  await screen.findByRole('button', { name: '上传参考音频，最多 10 段' });
  const prompt = screen.getByPlaceholderText(/描述你想生成的视频/);
  fireEvent.input(prompt, { target: { value: '@' }, data: '@' });
  const old = await screen.findByRole('img', { name: '老图.png' });
  expect(screen.getByRole('img', { name: '本图.png' })).toBeInTheDocument();
  expect(screen.queryByRole('img', { name: '私有.png' })).not.toBeInTheDocument();
  fireEvent.click(old);
  expect(prompt).toHaveValue('@Image1 ');
  fireEvent.change(prompt, { target: { value: '老图' } });
  await match();
  await waitFor(() => expect(prompt).toHaveValue('老图 @Image1'));
  expect(mocks.reference).not.toHaveBeenCalled();
});
