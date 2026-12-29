// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import HistoryPage from '../client/src/pages/analysis/HistoryPage';
import { V6K_FULL_720_MODEL, v6kFull720Limits } from '../shared/v6kFullReferenceVideo';
import { clearPhoneDrafts } from '../client/src/hooks/usePhoneDraft';
import { useAuthStore } from '../client/src/stores/authStore';
import ImageGenPage from '../client/src/pages/analysis/ImageGenPage';
import VideoPage from '../client/src/pages/analysis/VideoPage';

const mocks = vi.hoisted(() => ({
  images: vi.fn(), videos: vi.fn(), reference: vi.fn(), library: vi.fn(), save: vi.fn(), assets: vi.fn(),
  videoModels: vi.fn(), phone: false, works: vi.fn(), detail: vi.fn(), normalize: vi.fn(),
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
vi.mock('../client/src/api/content', () => ({ contentApi: { getMyContents: mocks.works, getById: mocks.detail } }));
vi.mock('../client/src/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => mocks.phone }));
vi.mock('../client/src/hooks/useAuthGuard', () => ({ useAuthGuard: () => () => true }));
vi.mock('../client/src/hooks/useVideoQuote', () => ({ useVideoQuote: () => ({ quote: { cost: 1 }, loading: false, refresh: vi.fn() }) }));
vi.mock('../client/src/components/FaceProcessingModal', () => ({ default: () => null }));
vi.mock('../client/src/components/ImageSlicerModal', () => ({
  default: ({ onConfirm }: { onConfirm: (items: string[]) => void }) =>
    <button onClick={() => onConfirm(['slice1', 'slice2'])}>确认切分测试</button>,
}));
vi.mock('../client/src/utils/idb', () => ({ getAssets: mocks.assets, saveAsset: mocks.save, deleteAsset: vi.fn() }));
vi.mock('../client/src/utils/smartAssetLibrary', () => ({ loadSmartLibrary: mocks.library }));
vi.mock('../client/src/utils/imageNormalization', async original => ({
  ...await original<any>(),
  normalizeImageFile: mocks.normalize,
  findUnreadableImageIndexes: async () => [],
}));

const auth = useAuthStore.getState();
const scene = { id: 's', title: '院子.png', kind: 'image', src: '/api/media/scene' };
const portrait = { id: 'p', title: '小红.png', kind: 'image', src: '/api/media/portrait' };
const sound = { id: 'a', title: '小红.mp3', kind: 'audio', src: '/api/media/voice' };
const video = { id: 'v', title: '舞蹈.mp4', kind: 'video', src: '/api/media/dance' };
beforeEach(() => {
  mocks.phone = false;
  mocks.normalize.mockImplementation(async (file: File) => ({ dataUrl: 'data:image/jpeg;base64,' + file.name }));
  mocks.works.mockResolvedValue({ items: [], total: 0 });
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
  fireEvent.change(prompt, { target: { value: '张三 @张三 走进院子 @院子，张三回头。' } });
  await match();
  await screen.findByRole('img', { name: '参考图 2' });
  expect(prompt).toHaveValue('张三 @张三 走进院子 @院子，张三回头。');
  expect(mocks.reference).toHaveBeenCalledTimes(1);
  expect(mocks.reference).toHaveBeenCalledWith(scene.src, 'gpt-image-2');
  expect(mocks.images).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '移除参考图 1' }));
  expect(prompt).toHaveValue('张三 走进院子 @院子，张三回头。');
  fireEvent.click(screen.getByRole('button', { name: '开始改图' }));
  expect(mocks.images).toHaveBeenCalledOnce();
  expect(mocks.images.mock.calls[0][0]).toMatchObject({
    reference_images: ['data:image/png;base64,scene'], prompt: '张三 走进院子 @Image1，张三回头。',
  });
});

it.each([false,true])('inserts ordinary video references at the current selection and sends the correct files (phone=%s)', async phone => {
  mocks.phone = phone;
  const input = await openVideo() as HTMLTextAreaElement;
  upload('image', '角色.png', 'image/png');
  upload('video', '慢走.mp4', 'video/mp4');
  upload('audio', '声音.wav', 'audio/wav');
  const image = await screen.findByRole('button', {name:'插入 @图片1'});
  const video = await screen.findByRole('button', {name:'插入 @视频1'});
  const audio = await screen.findByRole('button', {name:'插入 @音频1'});
  upload('image', '背景.png', 'image/png');
  const second = await screen.findByRole('button', {name:'插入 @图片2'});
  input.focus();
  const value = '开头替换继续。';
  fireEvent.input(input, {inputType:'insertText', target:{value, selectionStart:value.length, selectionEnd:value.length}});
  // Move the cursor without typing. A cached onChange cursor would append here.
  input.setSelectionRange(2,4);
  for (const button of [second, video, audio, image, video]) {
    expect(fireEvent.mouseDown(button, {button:0})).toBe(false);
    fireEvent.click(button);
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(input.value.indexOf('继续'));
    expect(input.selectionEnd).toBe(input.selectionStart);
  }
  expect(input.value).toBe('开头@图片2 @视频1 @音频1 @图片1 @视频1 继续。');
  expect(mocks.videos).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', {name:'确认切分测试'})).toBeNull();
  fireEvent.click(screen.getByRole('button', {name:'删除参考图片 1'}));
  expect(input.value).toBe('开头@图片1 @视频1 @音频1 @视频1 继续。');
  expect(await sendVideo()).toMatchObject({
    prompt:'开头@Image1 @Video1 @Audio1 @Video1 继续。',
    reference_images:['data:image/jpeg;base64,背景.png'],
    reference_videos:[expect.stringMatching(/^data:video\/mp4/)],
    audio_urls:[expect.stringMatching(/^data:audio\/wav/)],
  });
});

it.each([false, true])('keeps pasted media names and manual spellings through editing and a rejected video (phone=%s)', async phone => {
  mocks.phone = phone;
  useAuthStore.setState({ fetchProfile: vi.fn().mockResolvedValue(undefined) });
  mocks.library.mockResolvedValue({ entries: [
    { ...scene, title: '图片2.png' }, { ...video, title: '视频3.mp4' }, { ...sound, title: '音频4.mp3' },
  ], warning: '' });
  let input = await openVideo() as HTMLTextAreaElement;
  const original = '  参考视频2（＠图片2.png）\n@视频3.mp4 @音频4.mp3。';
  fireEvent.input(input, { inputType: 'insertFromPaste', data: original, target: { value: original } });
  await screen.findByRole('button', { name: '删除参考音频 1' });
  if (phone) {
    cleanup();
    input = await openVideo() as HTMLTextAreaElement;
  }
  input.select();
  expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe(original);
  expect(input.previousElementSibling?.textContent).toBe(original);
  expect(input.previousElementSibling?.querySelector('.line-through')).toBeNull();
  input.setSelectionRange(0, 0);
  fireEvent.click(screen.getByRole('button', { name: '插入 @图片1' }));
  const edited = '@图片1' + original + ' ＠ViDeO1 @aUDio1';
  fireEvent.input(input, { inputType: 'insertText', target: { value: input.value + ' ＠ViDeO1 @aUDio1' } });
  expect(input.value).toBe(edited);
  const sent = await sendVideo();
  expect(sent).toMatchObject({
    editorPrompt: { prompt: edited },
    prompt: '@Image1  参考视频2（@Image1）\n@Video1 @Audio1。 @Video1 @Audio1',
    reference_images: [sceneData], reference_videos: [video.src], audio_urls: [sound.src],
  });
  expect(input).toHaveValue('');
  await act(async () => mocks.videos.mock.calls[0][1]({ type: 'error', message: '提交未受理', undone: true }));
  expect(input.value).toBe(edited);
  mocks.videos.mockClear();
  expect(await sendVideo()).toMatchObject(sent);
});

it('keeps the remaining bindings when one kind is deleted from a name shared by an image and audio', async () => {
  const input = await openVideo() as HTMLTextAreaElement;
  const text = '@小红 说：“你好”。背景 @院子 。';
  fireEvent.input(input, { inputType: 'insertFromPaste', target: { value: text } });
  await screen.findByRole('button', { name: '删除参考音频 1' });
  fireEvent.click(await screen.findByRole('button', { name: '删除参考图片 1' }));
  expect(input).toHaveValue(text);
  expect(await sendVideo()).toMatchObject({
    prompt: '@Audio1 说：“你好”。背景 @Image1 。', editorPrompt: { prompt: text },
    reference_images: [sceneData], audio_urls: [sound.src],
  });
});

it('does not consume an @ while typing or cancelling the picker when automatic matching is off', async () => {
  localStorage.setItem('lx.smart-reference.auto.user-55', 'false');
  const input = await openVideo() as HTMLTextAreaElement;
  upload('image', '角色.png', 'image/png');
  upload('audio', '台词.wav', 'audio/wav');
  upload('video', '动作.mp4', 'video/mp4');
  await screen.findByRole('button', { name: '插入 @图片1' });
  await screen.findByRole('button', { name: '插入 @视频1' });
  await screen.findByRole('button', { name: '插入 @音频1' });
  fireEvent.input(input, { inputType: 'insertText', data: '@', target: { value: '@' } });
  fireEvent.click(screen.getByLabelText('关闭素材选择'));
  expect(input).toHaveValue('@');
  fireEvent.input(input, { inputType: 'insertText', data: '图片1', target: { value: '@图片1' } });
  fireEvent.input(input, { inputType: 'insertText', data: '＠', target: { value: '@图片1 ＠' } });
  fireEvent.input(input, { inputType: 'insertText', data: '视频1', target: { value: '@图片1 ＠视频1' } });
  expect(screen.queryByLabelText('关闭素材选择')).toBeNull();
  const pasted = '@图片1 ＠视频1 ＠Audio1，@小红';
  fireEvent.input(input, { inputType: 'insertFromPaste', data: ' ＠Audio1，@小红', target: { value: pasted } });
  input.select();
  expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe(pasted);
  expect(await sendVideo()).toMatchObject({ prompt: '@Image1 @Video1 @Audio1，@小红', editorPrompt: { prompt: pasted } });
  expect(mocks.library).not.toHaveBeenCalled();
});

it('uses the live caret for the @ picker and for direct audio clicks without a late cursor reset', async () => {
  const input = await openVideo() as HTMLTextAreaElement;
  upload('audio', '台词.wav', 'audio/wav');
  const audio = await screen.findByRole('button', {name:'插入 @音频1'});
  fireEvent.change(input, {target:{value:'起止'}});
  fireEvent.input(input, {data:'＠', inputType:'insertText', target:{value:'起＠止',selectionStart:2,selectionEnd:2}});
  fireEvent.click(screen.getByTitle('点击在光标处插入 @音频1'));
  expect(input).toHaveValue('起＠音频1 止');
  expect(screen.queryByLabelText('关闭素材选择')).toBeNull();
  input.setSelectionRange(0,0);
  fireEvent.click(audio);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
  expect(input).toHaveValue('@音频1 起＠音频1 止');
  expect(input.selectionStart).toBe('@音频1 '.length);
  expect(mocks.videos).not.toHaveBeenCalled();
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
  const original = '张三 @张三 说：“你好”。小红 @小红 说：“再见”。参考跑步 @跑步 动作和舞蹈 @舞蹈 动作。';
  fireEvent.change(prompt, { target: { value: original } });
  await match();
  await screen.findByRole('button', { name: '删除参考音频 2' });
  expect(prompt).toHaveValue(original);
  const text = '张三 @Audio1 @Image1 说：“你好”。小红 @Audio2 @Image2 说：“再见”。参考跑步 @Video1 动作和舞蹈 @Video2 动作。';
  expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ name: '张三.png', ownerId: 55 }));
  expect(mocks.reference).toHaveBeenCalledWith(portrait.src, V6K_FULL_720_MODEL);
  expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ name: '跑步.mp4', ownerId: 55 }));
  expect(mocks.videos).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '开始生成视频' }));
  await waitFor(() => expect(mocks.videos).toHaveBeenCalledOnce());
  expect(mocks.videos.mock.calls[0][0]).toMatchObject({
    reference_images: ['data:image/jpeg;base64,张三.png', 'data:image/png;base64,portrait'],
    reference_videos: [expect.stringMatching(/^data:video\/mp4/), video.src],
    audio_urls: [expect.stringMatching(/^data:audio\/wav/), sound.src], prompt: text, editorPrompt: { prompt: original },
  });
});

it('discards a stale reference when the user edits the prompt during an image download', async () => {
  let finish!: (data: string) => void;
  mocks.reference.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  render(<MemoryRouter><ImageGenPage /></MemoryRouter>);
  const prompt = screen.getByRole('textbox', { name: '图片描述' });
  fireEvent.change(prompt, { target: { value: '院子 @院子' } });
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
  fireEvent.change(prompt, { target: { value: '院子 @院子' } });
  await match();
  await screen.findByRole('img', { name: '参考图 1' });
  expect(prompt).toHaveValue('院子 @院子');
  expect(screen.getByRole('button', { name: '图生图 / 改图' })).toHaveAttribute('aria-pressed','true');
  fireEvent.change(prompt, { target: { value: '院子里的小红 @小红 @Image1' } });
  await match();
  await screen.findByRole('img', { name: '参考图 2' });
  expect(prompt).toHaveValue('院子里的小红 @小红 @Image1');
  expect(mocks.reference.mock.calls.map(([src]) => src)).toEqual([scene.src, portrait.src]);
  expect(mocks.images).not.toHaveBeenCalled();
});

it('silently caps matches to the model limit without opening any dialog or submitting the form', async () => {
  mocks.library.mockResolvedValueOnce({ entries: [scene, portrait, { ...portrait, id: 'other', title: '松树.jpg', src: '/api/media/tree' }], warning: '' });
  render(<MemoryRouter><ImageGenPage /></MemoryRouter>);
  const prompt = screen.getByRole('textbox', { name: '图片描述' });
  fireEvent.change(prompt, { target: { value: '院子 @院子 里的小红 @小红 和@松树' } });
  await match();
  expect(screen.queryByRole('dialog')).toBeNull();
  await screen.findByRole('img', { name: '参考图 2' });
  expect(prompt).toHaveValue('院子 @院子 里的小红 @小红 和@松树');
  expect(mocks.reference).toHaveBeenCalledTimes(2);
  expect(mocks.images).not.toHaveBeenCalled();
});

it('silently picks the first/newest source without opening any dialog when two library portraits share a name', async () => {
  mocks.library.mockResolvedValueOnce({ entries: [
    { ...portrait, id: 'p2', src: '/api/media/other', projectTitle: '定稿' },
    { ...portrait, projectTitle: '草稿' },
  ], warning: '' });
  render(<MemoryRouter><ImageGenPage /></MemoryRouter>);
  const prompt = screen.getByRole('textbox', { name: '图片描述' });
  fireEvent.change(prompt, { target: { value: '小红 @小红' } });
  await match();
  expect(screen.queryByRole('dialog')).toBeNull();
  await screen.findByRole('img', { name: '参考图 1' });
  expect(prompt).toHaveValue('小红 @小红');
  expect(mocks.reference.mock.calls.map(([src]) => src)).toEqual(['/api/media/other']);
  expect(mocks.images).not.toHaveBeenCalled();
});

it.each([false,true])('binds an upload to existing text without opening the picker or scanning the library again (phone=%s)', async phone => {
  mocks.phone = phone;
  render(<MemoryRouter><ImageGenPage /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: '图生图 / 改图' }));
  const prompt = screen.getByRole('textbox', { name: '修改要求' });
  fireEvent.input(prompt, { target: { value: '远山 @远山 变成水墨画' }, inputType: 'insertFromPaste' });
  await waitFor(() => expect(mocks.library).toHaveBeenCalledOnce());
  upload('image', '远山.jpg', 'image/jpeg');
  await screen.findByText(/已引用 1 项素材/);
  expect(prompt).toHaveValue('远山 @远山 变成水墨画');
  expect(mocks.library).toHaveBeenCalledOnce();
  expect(mocks.reference).not.toHaveBeenCalled();
  expect(mocks.images).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '开始改图' }));
  await waitFor(() => expect(mocks.images).toHaveBeenCalledOnce());
  expect(mocks.images.mock.calls[0][0]).toMatchObject({prompt:'远山 @Image1 变成水墨画',reference_images:['data:image/jpeg;base64,远山.jpg']});
});

it.each([false,true])('recognizes all three types added after the prompt without manual matching (phone=%s)', async phone => {
  mocks.phone = phone;
  render(<MemoryRouter><VideoPage /></MemoryRouter>);
  await screen.findByRole('button', { name: '上传参考音频，最多 10 段' });
  const prompt = screen.getByPlaceholderText(/描述你想生成的视频/);
  fireEvent.input(prompt,{inputType:'insertFromPaste', target:{value:'张三 @张三 说：“你好”，参考跑步 @跑步 动作。'}});
  await waitFor(()=>expect(mocks.library).toHaveBeenCalledOnce());
  upload('image', '张三.png', 'image/png');
  upload('audio', '张三.wav', 'audio/wav');
  upload('video', '跑步.mp4', 'video/mp4');
  const text = '张三 @Audio1 @Image1 说：“你好”，参考跑步 @Video1 动作。';
  await screen.findByText('@跑步', { selector: 'span' });
  expect(prompt).toHaveValue('张三 @张三 说：“你好”，参考跑步 @跑步 动作。');
  expect(mocks.videos).not.toHaveBeenCalled();
  expect(mocks.reference).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name:'开始生成视频' }));
  await waitFor(()=>expect(mocks.videos).toHaveBeenCalledOnce());
  expect(mocks.videos.mock.calls[0][0]).toMatchObject({
    prompt:text, reference_images:['data:image/jpeg;base64,张三.png'],
    reference_videos:[expect.stringMatching(/^data:video\/mp4/)],audio_urls:[expect.stringMatching(/^data:audio\/wav/)],
  });
});

it('silently binds all matched assets on paste without blocking generation or opening any dialog even when duplicates exist', async () => {
  mocks.library.mockResolvedValue({ entries: [scene, { ...portrait, id: 'p2', src:'/api/media/other', projectTitle:'定稿' }, portrait], warning:'' });
  render(<MemoryRouter><ImageGenPage /></MemoryRouter>);
  const prompt = screen.getByRole('textbox', { name: '图片描述' });
  fireEvent.input(prompt,{ target: { value: '小红 @小红 走进院子 @院子' }, inputType:'insertFromPaste' });
  await screen.findByRole('img', { name: '参考图 2' });
  expect(prompt).toHaveValue('小红 @小红 走进院子 @院子');
  expect(screen.queryByRole('dialog', { name: '确认引用素材' })).toBeNull();
  expect(screen.getByRole('button',{name:'智能引用'})).not.toHaveTextContent('待确认');
  expect(screen.getByRole('button',{name:'开始改图'})).toBeEnabled();
  fireEvent.click(screen.getByRole('button',{name:'开始改图'}));
  await waitFor(()=>expect(mocks.images).toHaveBeenCalledOnce());
  expect(mocks.images.mock.calls[0][0]).toMatchObject({
    prompt:'小红 @Image1 走进院子 @Image2',reference_images:['data:image/png;base64,other','data:image/png;base64,scene'],
  });
});

it('enables automatic matching by default and does not submit when it matches on mobile', async () => {
  mocks.phone = true;
  render(<MemoryRouter><ImageGenPage /></MemoryRouter>);
  const prompt = screen.getByRole('textbox', { name: '图片描述' });
  const toggle = screen.getByRole('switch', { name: '自动匹配素材' });
  expect(toggle).toHaveAttribute('aria-checked','true');
  fireEvent.change(prompt, { target: { value: '院子 @院子 里的花开了' } });
  expect(mocks.library).not.toHaveBeenCalled();
  prompt.focus();
  const flower = (prompt as HTMLTextAreaElement).value.indexOf('花');
  (prompt as HTMLTextAreaElement).setSelectionRange(flower,flower+1);
  await screen.findByRole('img', { name: '参考图 1' }, { timeout: 3000 });
  expect(prompt).toHaveValue('院子 @院子 里的花开了');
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
  expect(prompt).toHaveValue('@图片1 ');
  fireEvent.change(prompt, { target: { value: '老图 @老图' } });
  await match();
  await screen.findByText('@老图', { selector: 'span' });
  expect(prompt).toHaveValue('老图 @老图');
  expect(await sendVideo()).toMatchObject({ prompt: '老图 @Image1', reference_images: ['data:image/png;base64,old'] });
  expect(mocks.reference).not.toHaveBeenCalled();
});

const sceneData = 'data:image/png;base64,scene';
const portraitData = 'data:image/png;base64,portrait';
async function openVideo(id?: string) {
  if (id) mocks.videoModels.mockResolvedValue([{
    id, name: id, available: true, description: '', allowedSeconds: [6,10], rates: { '720p': 1 },
  }]);
  render(<MemoryRouter><VideoPage /></MemoryRouter>);
  await screen.findByRole('button', { name: /上传参考图片/ });
  return screen.getByPlaceholderText(/描述你想生成的视频/);
}
async function sendVideo() {
  fireEvent.click(screen.getByRole('button', { name: '开始生成视频' }));
  await waitFor(() => expect(mocks.videos).toHaveBeenCalledOnce());
  return mocks.videos.mock.calls[0][0];
}
async function addFrame(name: '首帧' | '尾帧') {
  const button = await screen.findByRole('button', { name });
  const input = button.nextElementSibling!;
  fireEvent.change(input, { target: { files: [new File(['img'], name + '.png', { type: 'image/png' })] } });
  return screen.findByRole('button', { name: '移除' + name });
}
async function selectTwoImages(prompt: HTMLElement) {
  fireEvent.change(prompt, { target: { value: '院子 @院子 里的小红 @小红' } });
  await match();
  await screen.findByRole('button', { name: '删除参考图片 2' });
  expect(prompt).toHaveValue('院子 @院子 里的小红 @小红');
}

// Use a tiny fixture with a synthetic size. This suite verifies the native
// input and the request sent to generation, not the decoder transport.
function largePhoto(name: string, excess = 0) {
  const file = new File(['x'], name, { type: 'image/jpeg' });
  return Object.defineProperty(file, 'size', { value: 500 * 1024 * 1024 + excess });
}

it.each(['failed', 'signed-out', 'unmounted'])('does not start a second large upload or attach a partial set when %s', async event => {
  let finish!: () => void;
  mocks.normalize.mockImplementationOnce(() => new Promise((resolve, reject) => {
    finish = () => event === 'failed' ? reject(new Error('图片处理失败')) : resolve({ dataUrl: 'data:image/jpeg;base64,first' });
  }));
  const view = render(<MemoryRouter><ImageGenPage /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: '图生图 / 改图' }));
  fireEvent.change(document.querySelector('input[type="file"]')!, {
    target: { files: [largePhoto('first.jpg'), largePhoto('second.jpg')] },
  });
  expect(mocks.normalize).toHaveBeenCalledOnce();
  if (event === 'unmounted') view.unmount();
  if (event === 'signed-out') localStorage.setItem('token', 'changed');
  await act(async () => finish());
  expect(mocks.normalize).toHaveBeenCalledOnce();
  expect(screen.queryByRole('img', { name: '参考图 1' })).toBeNull();
  expect(mocks.images).not.toHaveBeenCalled();
});

it.each([false, true])('accepts 500 MiB in the image editor and rejects a larger file without changing the draft (phone=%s)', async phone => {
  mocks.phone = phone;
  render(<MemoryRouter><ImageGenPage /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: '图生图 / 改图' }));
  const control = document.querySelector('input[type="file"]')!;
  const file = largePhoto('photo.jpg');
  fireEvent.change(control, { target: { files: [file] } });
  await screen.findByRole('img', { name: '参考图 1' });
  expect(mocks.normalize).toHaveBeenCalledWith(file, expect.objectContaining({ maxInputBytes: file.size, outputType: 'image/jpeg' }));
  fireEvent.change(control, { target: { files: [largePhoto('too-large.jpg', 1)] } });
  expect(await screen.findByRole('alert')).toHaveTextContent('500 MB');
  expect(mocks.normalize).toHaveBeenCalledOnce();
  fireEvent.change(screen.getByRole('textbox', { name: '修改要求' }), { target: { value: '白天' } });
  fireEvent.click(screen.getByRole('button', { name: '开始改图' }));
  await waitFor(() => expect(mocks.images).toHaveBeenCalledOnce());
  expect(mocks.images.mock.calls[0][0].reference_images).toEqual(['data:image/jpeg;base64,photo.jpg']);
});

it.each([false, true])('waits for large video references and preserves both dedicated frames (phone=%s)', async phone => {
  mocks.phone = phone;
  const prompt = await openVideo('seedance_v2.5-301010');
  fireEvent.change(prompt, { target: { value: '白天' } });
  const send = screen.getByRole('button', { name: '开始生成视频' });
  let finish!: (data: { dataUrl: string }) => void;
  mocks.normalize.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.change(document.querySelector('input[type="file"][accept*="image"]')!, {
    target: { files: [largePhoto('hero.jpg')] },
  });
  expect(send).toBeDisabled();
  fireEvent.click(send);
  expect(mocks.videos).not.toHaveBeenCalled();
  await act(async () => finish({ dataUrl: 'data:image/jpeg;base64,hero' }));
  for (const frame of ['首帧', '尾帧']) {
    const button = await screen.findByRole('button', { name: frame });
    fireEvent.change(button.nextElementSibling!, { target: { files: [largePhoto(frame + '.jpg')] } });
    await screen.findByRole('button', { name: '移除' + frame });
  }
  expect(mocks.normalize).toHaveBeenCalledTimes(3);
  for (const [, options] of mocks.normalize.mock.calls) {
    expect(options.maxInputBytes).toBe(500 * 1024 * 1024);
    expect(options.maxDimension).toBeGreaterThan(768);
  }
  expect(await sendVideo()).toMatchObject({
    reference_images: ['data:image/jpeg;base64,hero'],
    first_frame: 'data:image/jpeg;base64,首帧.jpg', last_frame: 'data:image/jpeg;base64,尾帧.jpg',
  });
});

it.each([false, true])('does not send dangling references or unhide unrelated images in text mode (phone=%s)', async phone => {
  mocks.phone = phone;
  render(<MemoryRouter><ImageGenPage /></MemoryRouter>);
  const prompt = screen.getByRole('textbox', { name: '图片描述' });
  fireEvent.change(prompt, { target: { value: '院子 @院子' } });
  await match();
  await screen.findByRole('img', { name: '参考图 1' });
  expect(prompt).toHaveValue('院子 @院子');
  fireEvent.click(screen.getByRole('button', { name: '文生图' }));
  fireEvent.click(screen.getByRole('button', { name: '开始生成图片' }));
  await screen.findByText(/@院子 没有对应素材/);
  expect(mocks.images).not.toHaveBeenCalled();
  fireEvent.change(prompt, { target: { value: '小红 @小红' } });
  await match();
  await screen.findByText(/仍有暂存参考图/);
  expect(prompt).toHaveValue('小红 @小红');
  fireEvent.click(screen.getByRole('button', { name: '图生图 / 改图' }));
  expect(screen.getByRole('img', { name: '参考图 1' })).toHaveAttribute('src', sceneData);
  expect(screen.queryByRole('img', { name: '参考图 2' })).not.toBeInTheDocument();
});

it('numbers by final bytes after resolving a library alias for an existing inline image', async () => {
  render(<MemoryRouter><ImageGenPage initialPrompt="院子 @院子" initialImages={[sceneData]} initialModel="gpt-image-2" /></MemoryRouter>);
  const prompt = screen.getByRole('textbox', { name: '修改要求' });
  await match();
  await screen.findByText(/已引用 1 项素材/);
  expect(prompt).toHaveValue('院子 @院子');
  fireEvent.click(screen.getByRole('button', { name: '开始改图' }));
  expect(mocks.images.mock.calls[0][0]).toMatchObject({ prompt: '院子 @Image1', reference_images: [sceneData] });
});

it('does not overwrite a reserved label when a library alias resolves to the same image', async () => {
  render(<MemoryRouter><ImageGenPage initialPrompt="@院子 @Image1" initialImages={[sceneData]} initialModel="gpt-image-2" /></MemoryRouter>);
  await match();
  await screen.findByText(/已有手写编号与新素材冲突/);
  expect(screen.getByRole('textbox', { name: '修改要求' })).toHaveValue('@院子 @Image1');
  expect(screen.queryByRole('img', { name: '参考图 2' })).not.toBeInTheDocument();
  expect(mocks.images).not.toHaveBeenCalled();
});

it('keeps an image binding through phone style changes and leaving and returning to the editor', async () => {
  mocks.phone = true;
  const view = render(<MemoryRouter><ImageGenPage /></MemoryRouter>);
  const raw = '画面 ＠院子.png。';
  fireEvent.input(screen.getByRole('textbox', {name:'图片描述'}), {target:{value:raw},inputType:'insertFromPaste'});
  await screen.findByRole('img', {name:'参考图 1'});
  fireEvent.click(screen.getByRole('button', {name:'插画'}));
  fireEvent.click(screen.getByRole('button', {name:'水彩'}));
  view.unmount();
  render(<MemoryRouter><ImageGenPage /></MemoryRouter>);
  const restored = screen.getByRole('textbox', {name:'修改要求'});
  expect(restored).toHaveValue(raw + '【风格：水彩】');
  fireEvent.click(screen.getByRole('button', {name:'开始改图'}));
  await waitFor(() => expect(mocks.images).toHaveBeenCalledOnce());
  expect(mocks.images.mock.calls[0][0]).toMatchObject({
    prompt:'画面 @Image1。【风格：水彩】',editorPrompt:{prompt:raw + '【风格：水彩】'},reference_images:[sceneData],
  });
});

it.each([false,true])('restores complete prompt and original private reference images from works (snapshot=%s)', async snapshot => {
  const item = { id: 14, type: 'image', title: '原作', modelId: 'gpt-image-2', status: 'completed', inputText: '截断内容' };
  const prompt = '小红 @Image2 来到院子 @Image1';
  const editorPrompt = snapshot ? {prompt:'小红 ＠小红.jpg 来到院子 @图片1',namedReferences:[{start:3,text:'＠小红.jpg',labels:['图片2']}]} : undefined;
  mocks.works.mockResolvedValueOnce({ items: [{ ...item, metadata: '{"listAssetsCompacted":true}' }], total: 1 });
  mocks.detail.mockResolvedValueOnce({ ...item, metadata: { prompt, editorPrompt, reference_images: ['/uploads/history-assets/scene', portrait.src] } });
  function Editor() {
    const { workModel, workImages, workPrompt, workNamedReferences } = useLocation().state;
    return <ImageGenPage initialPrompt={workPrompt} initialNamedReferences={workNamedReferences} initialImages={workImages} initialModel={workModel} />;
  }
  render(<MemoryRouter initialEntries={['/app/works?open=14&type=image']}><Routes>
    <Route path="/app/works" element={<HistoryPage works />} />
    <Route path="/app/image-gen" element={<Editor />} />
  </Routes></MemoryRouter>);
  const reuse = await screen.findByRole('button', { name: '使用提示词和参考图' });
  if (editorPrompt) {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', {clipboard:{writeText}});
    fireEvent.click(screen.getByRole('button', {name:'复制'}));
    await screen.findByRole('button', {name:'已复制'});
    expect(writeText).toHaveBeenCalledWith(editorPrompt.prompt);
  }
  fireEvent.click(reuse);
  expect(await screen.findByRole('textbox', { name: '修改要求' })).toHaveValue(editorPrompt?.prompt ?? prompt);
  expect(mocks.images).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '开始改图' }));
  await waitFor(() => expect(mocks.images).toHaveBeenCalledOnce());
  expect(mocks.images.mock.calls[0][0]).toMatchObject({ prompt, reference_images: [sceneData, portraitData] });
});

it('renumbers later mentions after slicing an earlier image without losing intervening assets', async () => {
  const prompt = await openVideo();
  await selectTwoImages(prompt);
  fireEvent.click(screen.getAllByTitle('智能切分拼图')[0]);
  fireEvent.click(screen.getByRole('button', { name: '确认切分测试' }));
  expect(await sendVideo()).toMatchObject({
    prompt: '院子 @Image1 里的小红 @Image3', reference_images: ['slice1', 'slice2', portraitData],
  });
});

it('keeps the original model and input slots when switching or slicing would exceed model limits', async () => {
  const model = { id: V6K_FULL_720_MODEL, name: '全参考', description: '', available: true, allowedSeconds: [6],
    rates: { '720p': 1 }, routingLimits: { ...v6kFull720Limits(), maxImages: 2 } };
  mocks.videoModels.mockResolvedValue([model, { ...model, id: 'other-model', name: '小模型', routingLimits: { ...model.routingLimits, maxImages: 1 } }]);
  const prompt = await openVideo();
  await selectTwoImages(prompt);
  fireEvent.click(screen.getByText('小模型').closest('button')!);
  await screen.findByText(/小模型 支持 1 张图片/);
  fireEvent.click(screen.getAllByTitle('智能切分拼图')[0]);
  fireEvent.click(screen.getByRole('button', { name: '确认切分测试' }));
  await screen.findByText(/全参考 支持 2 张图片/);
  expect(await sendVideo()).toMatchObject({
    model: model.id, prompt: '院子 @Image1 里的小红 @Image2', reference_images: [sceneData, portraitData],
  });
});

it('keeps Sora V4 independent frame mode exclusive and allows switching modes after removing the frame', async () => {
  const prompt = await openVideo('sora-v4-fast');
  const remove = await addFrame('首帧');
  fireEvent.change(prompt, { target: { value: '院子 @院子' } });
  await match();
  await screen.findByText(/独立首尾帧不能和普通参考素材混用/);
  expect(prompt).toHaveValue('院子 @院子');
  expect(mocks.reference).not.toHaveBeenCalled();
  fireEvent.click(remove);
  await match();
  await screen.findByRole('button', { name: '删除参考图片 1' });
  expect(prompt).toHaveValue('院子 @院子');
  expect(await sendVideo()).toMatchObject({ prompt: '院子 @Image1', reference_images: [sceneData], first_frame: undefined });
});

it('keeps first and last frame buttons distinct from remove and numbers them after ordinary pictures', async () => {
  const input = await openVideo('seedance_v2.5-301010') as HTMLTextAreaElement;
  upload('image', '人物.png', 'image/png');
  await screen.findByRole('button', {name:'插入 @图片1'});
  await addFrame('首帧');
  await addFrame('尾帧');
  fireEvent.click(screen.getByRole('button', {name:'插入 @图片3'}));
  fireEvent.click(screen.getByRole('button', {name:'插入 @图片2'}));
  expect(input.value).toBe('@图片3 @图片2 ');
  expect(await sendVideo()).toMatchObject({
    prompt:'@Image3 @Image2', reference_images:['data:image/jpeg;base64,人物.png'],
    first_frame:'data:image/jpeg;base64,首帧.png', last_frame:'data:image/jpeg;base64,尾帧.png',
  });
});

it.each(['seedance_v2.5', 'seedance_v2.5-101010', 'seedance_v2.5-301010'])('preserves HM mixed references and all frames on reuse for %s', async id => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  useAuthStore.setState({ fetchProfile: vi.fn().mockResolvedValue(undefined) });
  const prompt = await openVideo(id);
  await addFrame('首帧');
  await addFrame('尾帧');
  await selectTwoImages(prompt);
  const expected = {
    prompt: '院子 @Image1 里的小红 @Image2', reference_images: [sceneData, portraitData],
    first_frame: 'data:image/jpeg;base64,首帧.png', last_frame: 'data:image/jpeg;base64,尾帧.png',
  };
  expect(await sendVideo()).toMatchObject(expected);
  await act(async () => mocks.videos.mock.calls[0][1]({ type: 'complete', videoUrl: '/uploads/ok.mp4' }));
  fireEvent.click(await screen.findByRole('button', { name: '套用当前任务配置' }));
  await waitFor(() => expect(prompt).toHaveValue('院子 @院子 里的小红 @小红'));
  mocks.videos.mockClear();
  expect(await sendVideo()).toMatchObject(expected);
});
