// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import * as normalization from '../client/src/utils/imageNormalization';

// jsdom lacks a raster decoder. Preserve the byte-distinct fixtures used for
// matching and order assertions while observing the actual picker settings.
vi.mock('../client/src/utils/imageNormalization', async original => ({
  ...await original<typeof import('../client/src/utils/imageNormalization')>(),
  normalizeImageFile: vi.fn(async (file: File) => new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve({ dataUrl: reader.result });
    reader.readAsDataURL(file);
  })),
}));

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), profile: vi.fn(), library: vi.fn(), readImage: vi.fn(), models: vi.fn() }));
// These page fixtures exercise the local-only storage configuration. Direct
// grant, receipt, failure and session handling are covered by directMedia.test.
vi.mock('../client/src/api/directMedia',()=>({directMedia:vi.fn(async()=>null)}));
vi.mock('../client/src/api/client', () => ({ api: { get: mocks.get, post: mocks.post } }));
vi.mock('../client/src/api/video', () => ({ fetchVideoModels: mocks.models }));
vi.mock('../client/src/utils/smartAssetLibrary', () => ({ loadSmartLibrary: mocks.library }));
vi.mock('../client/src/api/imageGen', () => ({ generatedImageReference: mocks.readImage }));
vi.mock('../client/src/stores/authStore', () => ({ useAuthStore: (selector?: any) => {
  const auth = { user: { id: 7 }, isAuthenticated: true, fetchProfile: mocks.profile };
  return selector ? selector(auth) : auth;
} }));
vi.mock('../client/src/hooks/useAuthGuard', () => ({ useAuthGuard: () => () => true }));
import VideoBatchPage from '../client/src/pages/analysis/VideoBatchPage';
const model = { id: 'test-video', name: '测试视频模型', description: '测试模型', available: true, rates: { '720p': 1.5 }, allowedSeconds: [6, 10] };
const limits = { ratios: ['9:16'], maxImages: 3, maxVideos: 1, maxAudios: 2, maxReferences: 5 };
const data = 'data:image/png;base64,YQ==';
const quote = { unitCost: 1.5, total: 10, totalCost: 15 };
const creative = (index = 0) => within(screen.getAllByRole('article')[index]);
const smart = (index = 0) => fireEvent.click(creative(index).getByRole('button', { name: /智能引用/ }));
function editorPrompt(prompt: string, ...bindings: [string, ...string[]][]) {
  let next = 0;
  const namedReferences = bindings.map(([text, ...labels]) => {
    const start = prompt.indexOf(text, next);
    expect(start).toBeGreaterThanOrEqual(next);
    next = start + text.length;
    return { start, text, labels };
  });
  return { prompt, namedReferences: namedReferences.length ? namedReferences : undefined };
}

beforeEach(() => {
  localStorage.clear();
  vi.mocked(normalization.normalizeImageFile).mockClear();
  mocks.models.mockReset().mockResolvedValue([model]);
  mocks.library.mockReset().mockResolvedValue({ entries: [], warning: '' });
  mocks.readImage.mockReset().mockResolvedValue(data);
  mocks.get.mockReset().mockResolvedValue([]); mocks.post.mockReset(); mocks.profile.mockReset().mockResolvedValue(undefined);
});

describe('smart batch references', () => {
  it('reports a missing attachment in the original spelling without rewriting the batch prompt', async () => {
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    fireEvent.click(screen.getByRole('switch', {name:'自动匹配素材'}));
    const area = screen.getByLabelText('原始提示词');
    const text = '【视频2】动作跟随＠视频2';
    fireEvent.input(area,{inputType:'insertFromPaste',target:{value:text}});
    fireEvent.click(screen.getByRole('button',{name:/校验并预估/}));
    expect(await screen.findByRole('alert')).toHaveTextContent('创意 1 中的 ＠视频2 没有对应素材');
    expect(area).toHaveValue(text);
    expect(mocks.post).not.toHaveBeenCalled();
  });
  it('preserves a title and a filename in both quote and submit even with an uploaded matching image', async () => {
    vi.spyOn(window,'confirm').mockReturnValue(true);
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    const text='【参考视频2】张三 张三.png 参考图片1 [ref_video_2]';
    const prompt=screen.getByLabelText('原始提示词');
    fireEvent.input(prompt,{inputType:'insertFromPaste',target:{value:text}});
    fireEvent.change(screen.getByLabelText('添加参考图片'),{target:{files:[new File(['a'],'张三.png',{type:'image/png'})]}});
    await screen.findByAltText('创意 1 参考图 1');
    smart();
    fireEvent.click(screen.getByRole('button',{name:/校验并预估/}));
    const submit=await screen.findByRole('button',{name:/确认预扣/});
    mocks.post.mockRejectedValueOnce(new Error('模拟中断'));
    fireEvent.click(submit);
    await screen.findByRole('alert');
    expect(mocks.library).not.toHaveBeenCalled();
    expect(mocks.post).toHaveBeenCalledTimes(2);
    for(const [,payload] of mocks.post.mock.calls) expect(payload.creatives[0]).toMatchObject({prompt:text,reference_images:[data]});
  });
  beforeEach(() => {
    mocks.models.mockResolvedValue([{ ...model, routingLimits: limits }]);
    mocks.post.mockResolvedValue(quote);
  });
  it('keeps pasted names and numbered aliases selectable through manual insertions and submits the actual slots', async () => {
    const clip = 'https://example.test/turn.mp4', voice = 'https://example.test/wind.wav';
    mocks.library.mockResolvedValue({ entries: [
      { kind: 'image', id: 'city', title: '图片2.png', src: '/uploads/city.png' },
      { kind: 'video', id: 'clip', title: 'Video12.mp4', src: clip },
      { kind: 'audio', id: 'voice', title: '音频9.wav', src: voice },
    ], warning: '' });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    const area = screen.getByLabelText('原始提示词') as HTMLTextAreaElement;
    const text = '（＠图片2.png）@vIdeo12、@音频9.wav。\n@图片2，@图片2。';
    fireEvent.input(area, { inputType: 'insertFromPaste', target: { value: text } });
    await creative().findByText(/已引用 3 项素材/);
    const checkCopy = (expected: string) => {
      area.select();
      expect(area.value.slice(area.selectionStart, area.selectionEnd)).toBe(expected);
      expect(fireEvent.copy(area)).toBe(true);
    };
    checkCopy(text);
    fireEvent.click(screen.getByRole('switch', { name: '自动匹配素材' }));
    area.setSelectionRange(0, 0);
    for (const label of ['图片1', '视频1', '音频1']) {
      fireEvent.click(screen.getByRole('button', { name: '插入 @' + label }));
    }
    const original = '@图片1 @视频1 @音频1 ' + text;
    checkCopy(original);
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    const submit = await screen.findByRole('button', { name: /确认预扣/ });
    mocks.post.mockRejectedValueOnce(new Error('模拟响应中断'));
    fireEvent.click(submit);
    await screen.findByRole('alert');
    checkCopy(original);
    expect(mocks.post).toHaveBeenCalledTimes(2);
    for (const [, body] of mocks.post.mock.calls) expect(body.creatives).toEqual([{
      prompt: '@Image1 @Video1 @Audio1 （@Image1）@Video1、@Audio1。\n@Image1，@Image1。',
      editorPrompt: editorPrompt(original, ['＠图片2.png', '图片1'], ['@vIdeo12', '视频1'],
        ['@音频9.wav', '音频1'], ['@图片2', '图片1'], ['@图片2', '图片1']),
      count: 10, reference_images: [data], reference_videos: [clip], audio_urls: [voice],
    }]);
  });
  it('inserts clicked media only in its creative and submits the original arrays despite blank link lines and reverse clicks', async () => {
    mocks.models.mockResolvedValue([{ ...model, routingLimits: { ...limits, maxVideos: 2 } }]);
    mocks.post.mockResolvedValue({ ...quote, total: 20, totalCost: 30 });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    fireEvent.click(screen.getByRole('button', { name: /添加一组创意/ }));
    const [first, second] = screen.getAllByLabelText('原始提示词') as HTMLTextAreaElement[];
    fireEvent.change(first, { target: { value: '第一组原词' } });
    fireEvent.change(second, { target: { value: '镜头替换处向前。' } });
    const group = creative(1);
    const files = ['a', 'b'].map(name => new File([name], name + '.png', { type: 'image/png' }));
    fireEvent.change(group.getByLabelText('添加参考图片'), { target: { files } });
    await group.findByAltText('创意 2 参考图 2');
    const [walk, turn, voice] = ['walk.mp4','turn.mp4','voice.wav'].map(file => 'https://example.test/' + file);
    fireEvent.change(group.getByLabelText(/参考视频链接/), { target: { value: '\n' + walk + '\n  \n' + turn + ' ' } });
    fireEvent.change(group.getByLabelText(/参考音频链接/), { target: { value: '\n ' + voice + '\n' } });
    second.setSelectionRange(2, 5);
    first.focus();
    for (const label of ['图片2', '视频2', '音频1', '图片1']) {
      const button = group.getByRole('button', { name: '插入 @' + label });
      fireEvent.mouseDown(button, { button: 0 });
      fireEvent.click(button);
    }
    expect(second).toHaveFocus();
    expect(second).toHaveValue('镜头@图片2 @视频2 @音频1 @图片1 向前。');
    expect(second.selectionStart).toBe(second.value.indexOf('向前'));
    expect(first).toHaveValue('第一组原词');
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    const submit = await screen.findByRole('button', { name: /确认预扣/ });
    mocks.post.mockRejectedValueOnce(new Error('模拟响应中断'));
    fireEvent.click(submit);
    await screen.findByRole('alert');
    expect(mocks.library).not.toHaveBeenCalled();
    expect(mocks.post.mock.calls.map(([path]) => path)).toEqual(['/video-batches/quote', '/video-batches']);
    for (const [, body] of mocks.post.mock.calls) expect(body.creatives).toEqual([
      { prompt: '第一组原词', editorPrompt: editorPrompt('第一组原词'), count: 10, reference_images: [], reference_videos: [], audio_urls: [] },
      { prompt: '镜头@Image2 @Video2 @Audio1 @Image1 向前。', count: 10,
        editorPrompt: editorPrompt('镜头@图片2 @视频2 @音频1 @图片1 向前。'),
        reference_images: [data, 'data:image/png;base64,Yg=='], reference_videos: [walk, turn], audio_urls: [voice] },
    ]);
  });
  it('separates a smart alias from an identical manual marker after adding and removing images', async () => {
    mocks.library.mockResolvedValue({ entries: [
      { kind: 'image', id: 'town', title: '图片2.png', src: '/uploads/town.png' },
    ], warning: '' });
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    const area = screen.getByLabelText('原始提示词') as HTMLTextAreaElement;
    fireEvent.input(area, { inputType: 'insertFromPaste', target: { value: '场景@图片2，角色' } });
    await screen.findByAltText('创意 1 参考图 1');
    fireEvent.change(screen.getByLabelText('添加参考图片'), {
      target: { files: [new File(['b'], '角色.png', { type: 'image/png' })] },
    });
    await screen.findByAltText('创意 1 参考图 2');
    area.setSelectionRange(area.value.length, area.value.length);
    fireEvent.click(screen.getByRole('button', { name: '插入 @图片2' }));
    const text = '场景@图片2，角色@图片2 ';
    expect(area).toHaveValue(text);
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣/ });
    expect(mocks.post.mock.calls[0][1].creatives[0]).toMatchObject({
      editorPrompt: editorPrompt(text, ['@图片2', '图片1']), prompt: '场景@Image1，角色@Image2 ',
      reference_images: [data, 'data:image/png;base64,Yg=='],
    });
    fireEvent.click(screen.getByRole('button', { name: '移除参考图 1' }));
    expect(area).toHaveValue('场景，角色@图片1 ');
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣/ });
    expect(mocks.post.mock.calls[1][1].creatives[0]).toMatchObject({
      prompt: '场景，角色@Image1 ', reference_images: ['data:image/png;base64,Yg=='],
    });
  });
  it('rebinds just the selected occurrence when the clicked slot has exactly the same text as a smart alias', async () => {
    mocks.library.mockResolvedValue({ entries: [
      { kind: 'image', id: 'town', title: '图片2.png', src: '/uploads/town.png' },
    ], warning: '' });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    const area = screen.getByLabelText('原始提示词') as HTMLTextAreaElement;
    const text = '角色@图片2 在场景@图片2。';
    fireEvent.input(area, { inputType: 'insertFromPaste', target: { value: text } });
    await screen.findByAltText('创意 1 参考图 1');
    fireEvent.change(screen.getByLabelText('添加参考图片'), {
      target: { files: [new File(['b'], '角色.png', { type: 'image/png' })] },
    });
    await screen.findByAltText('创意 1 参考图 2');
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣/ });
    expect(mocks.post.mock.calls[0][1].creatives[0].prompt).toBe('角色@Image1 在场景@Image1。');

    const start = text.indexOf('@图片2');
    area.setSelectionRange(start, start + '@图片2'.length);
    fireEvent.click(screen.getByRole('button', { name: '插入 @图片2' }));
    expect(area).toHaveValue(text);
    expect(screen.queryByRole('button', { name: /确认预扣/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    const submit = await screen.findByRole('button', { name: /确认预扣/ });
    mocks.post.mockRejectedValueOnce(new Error('模拟响应中断'));
    fireEvent.click(submit);
    await screen.findByRole('alert');
    expect(mocks.post.mock.calls.slice(1).map(([path]) => path)).toEqual(['/video-batches/quote', '/video-batches']);
    for (const [, body] of mocks.post.mock.calls.slice(1)) expect(body.creatives[0]).toMatchObject({
      prompt: '角色@Image2 在场景@Image1。', editorPrompt: { prompt: text },
      reference_images: [data, 'data:image/png;base64,Yg=='],
    });
    expect(area).toHaveValue(text);
  });
  it('completes a pending audio marker with smart matching off, invalidates the quote and keeps removal separate', async () => {
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    fireEvent.click(screen.getByRole('switch', { name: '自动匹配素材' }));
    const prompt = screen.getByLabelText('原始提示词') as HTMLTextAreaElement;
    fireEvent.change(screen.getByLabelText(/参考音频链接/), { target: { value: 'https://example.test/a.wav\n\nhttps://example.test/b.wav' } });
    fireEvent.change(prompt, { target: { value: '听见＠音频 响起。' } });
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣/ });
    prompt.setSelectionRange(5, 5);
    fireEvent.click(screen.getByRole('button', { name: '插入 @音频2' }));
    expect(prompt).toHaveValue('听见＠音频2 响起。');
    expect(screen.queryByRole('button', { name: /确认预扣/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '移除参考音频 2' }));
    expect(prompt).toHaveValue('听见响起。');
    expect(screen.queryByRole('button', { name: '插入 @音频2' })).toBeNull();
    expect(mocks.library).not.toHaveBeenCalled();
  });
  it('processes 500 MiB originals one by one and uses the identical fitted images for quote and submit', async () => {
    const normalize = vi.mocked(normalization.normalizeImageFile);
    const files = ['角色.png', '场景.png'].map(name => Object.defineProperty(
      new File(['png'], name, { type: 'image/png' }), 'size', { value: 500 * 1024 ** 2 }));
    let release!: () => void;
    const second = 'data:image/jpeg;base64,Zm9v';
    normalize.mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve({ dataUrl: data } as normalization.NormalizedImage);
    })).mockResolvedValueOnce({ dataUrl: second } as normalization.NormalizedImage);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    fireEvent.change(screen.getByLabelText('添加参考图片'), { target: { files } });
    expect(normalize).toHaveBeenCalledExactlyOnceWith(files[0], expect.objectContaining({
      maxInputBytes: 500 * 1024 ** 2, maxDimension: 4096, maxOutputBytes: 3 * 1024 ** 2,
    }));
    expect(screen.getByRole('button', { name: /正在准备参考素材/ })).toBeDisabled();
    expect(mocks.post).not.toHaveBeenCalled();
    release();
    await screen.findByAltText('创意 1 参考图 2');
    expect(normalize.mock.calls.map(([file]) => file.name)).toEqual(files.map(f => f.name));
    const fit = vi.spyOn(normalization, 'fitReferenceDataUrl').mockResolvedValueOnce('data:image/jpeg;base64,YQ==');
    try {
      fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
      const submit = await screen.findByRole('button', { name: /确认预扣/ });
      mocks.post.mockRejectedValueOnce(new Error('网络中断'));
      fireEvent.click(submit);
      await screen.findByRole('alert');
      expect(fit).toHaveBeenCalledTimes(2);
      expect(mocks.post.mock.calls.map(([path]) => path)).toEqual(['/video-batches/quote', '/video-batches']);
      for (const [, body] of mocks.post.mock.calls) {
        expect(body.creatives[0].reference_images).toEqual(['data:image/jpeg;base64,YQ==', second]);
      }
    } finally { fit.mockRestore(); }
  });
  it('rejects an original one byte over the limit before starting any file or updating slots', async () => {
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    const tooLarge = Object.defineProperty(new File(['x'], 'large.png', { type: 'image/png' }), 'size', { value: 500 * 1024 ** 2 + 1 });
    fireEvent.change(screen.getByLabelText('添加参考图片'), { target: { files: [new File(['x'], 'a.png', { type: 'image/png' }), tooLarge] } });
    expect(await screen.findByRole('alert')).toHaveTextContent(/500 MB/);
    expect(normalization.normalizeImageFile).not.toHaveBeenCalled();
    expect(screen.queryByAltText('创意 1 参考图 1')).toBeNull();
    expect(mocks.post).not.toHaveBeenCalled();
  });
  it('does not submit a quoted image set under a different login', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    localStorage.setItem('token', 'first-test-session');
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    const file = new File(['a'], '角色.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('添加参考图片'), { target: { files: [file] } });
    await screen.findByAltText('创意 1 参考图 1');
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    const submit = await screen.findByRole('button', { name: /确认预扣/ });
    localStorage.setItem('token', 'second-test-session');
    fireEvent.click(submit);
    expect(await screen.findByRole('alert')).toHaveTextContent(/登录状态已变化/);
    expect(confirm).not.toHaveBeenCalled();
    expect(mocks.post.mock.calls.map(([path]) => path)).toEqual(['/video-batches/quote']);
    expect(JSON.stringify(mocks.post.mock.calls[0][1])).not.toContain('first-test-session');
  });
  it('automatically binds named files and URLs added after the prompt in just that group, without quoting', async () => {
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    fireEvent.click(screen.getByRole('button', { name: /添加一组创意/ }));
    const [first, second] = screen.getAllByLabelText('原始提示词');
    const text = '@小红和@张三，@起跳动作，@阿青的声音。';
    for (const prompt of [first, second]) fireEvent.input(prompt, { inputType: 'insertFromPaste', target: { value: text } });
    await waitFor(() => expect(mocks.library).toHaveBeenCalled());
    const files = [new File(['a'], '张三.png', { type: 'image/png' }), new File(['b'], '小红.png', { type: 'image/png' })];
    fireEvent.change(creative(1).getByLabelText('添加参考图片'), { target: { files } });
    await creative(1).findByText(/已引用 2 项素材/);
    expect(second).toHaveValue(text);
    const voice = 'https://example.test/' + encodeURIComponent('阿青') + '.wav?signature=x';
    const motion = 'https://example.test/起跳.mp4';
    fireEvent.input(creative(1).getByLabelText(/参考音频链接/), { inputType: 'insertFromPaste', target: { value: voice } });
    await creative(1).findByText(/已引用 1 项素材/);
    expect(second).toHaveValue(text);
    fireEvent.input(creative(1).getByLabelText(/参考视频链接/), { inputType: 'insertFromPaste', target: { value: motion } });
    const expected = '@Image2和@Image1，@Video1动作，@Audio1的声音。';
    // This scan has the same one-item notice as the preceding audio scan.
    await act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
    await creative(1).findByText(/已引用 1 项素材/);
    expect(second).toHaveValue(text);
    expect(first).toHaveValue(text);
    expect(mocks.readImage).not.toHaveBeenCalled();
    expect(mocks.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣/ });
    expect(mocks.post.mock.calls[0][1].creatives).toEqual([
      { prompt: text, editorPrompt: editorPrompt(text), count: 10, reference_images: [], reference_videos: [], audio_urls: [] },
      { prompt: expected, count: 10, reference_images: [data, 'data:image/png;base64,Yg=='], reference_videos: [motion], audio_urls: [voice],
        editorPrompt: editorPrompt(text, ['@小红', '图片2'], ['@张三', '图片1'], ['@起跳', '视频1'], ['@阿青', '音频1']) },
    ]);
  });
  it('keeps duplicate numbered titles literal while attaching a named audio URL', async () => {
    mocks.library.mockResolvedValue({ entries: [
      { kind: 'image', id: 'day', title: '图片2', src: '/uploads/day.png' },
      { kind: 'image', id: 'night', title: '图片2', src: '/uploads/night.png' },
    ], warning: '' });
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    const prompt = screen.getByLabelText('原始提示词');
    fireEvent.input(prompt, { inputType: 'insertFromPaste', target: { value: '【视频2】图片2，张三 @张三 的声音。' } });
    await waitFor(() => expect(mocks.library).toHaveBeenCalledOnce());
    const audios = screen.getByLabelText(/参考音频链接/);
    fireEvent.input(audios, { inputType: 'insertFromPaste', target: { value: 'https://example.test/张三.wav' } });
    await creative().findByText(/已引用 1 项素材/);
    expect(prompt).toHaveValue('【视频2】图片2，张三 @张三 的声音。');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: /校验并预估/ })).toBeEnabled();
    expect(mocks.readImage).not.toHaveBeenCalled();
    expect(mocks.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣/ });
    expect(mocks.post.mock.calls[0][1].creatives[0].prompt).toBe('【视频2】图片2，张三 @Audio1 的声音。');
  });
  it('matches pasted and dropped prompts immediately but does not rewrite undo or redo', async () => {
    mocks.library.mockResolvedValue({ entries: [{ kind: 'image', id: 'a', title: '古城', src: '/uploads/a.png' }], warning: '' });
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    const prompt = screen.getByLabelText('原始提示词');
    vi.useFakeTimers();
    try {
      for (const inputType of ['historyUndo', 'historyRedo']) {
        const value = inputType + '，@古城';
        fireEvent.input(prompt, { inputType, target: { value } });
        await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
        expect(prompt).toHaveValue(value);
      }
      expect(mocks.library).not.toHaveBeenCalled();
      for (const inputType of ['insertFromPaste', 'insertFromDrop']) {
        const value = inputType + '，@古城';
        fireEvent.input(prompt, { inputType, target: { value } });
        await act(async () => { await vi.advanceTimersByTimeAsync(1); });
        expect(prompt).toHaveValue(value);
        expect(screen.getByAltText('创意 1 参考图 1')).toHaveAttribute('src', data);
      }
      expect(mocks.readImage).toHaveBeenCalledTimes(1);
      expect(mocks.post).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it('does not restore intentionally removed voice markers on URL reorder, signature refresh or deletion', async () => {
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    const prompt = screen.getByLabelText('原始提示词');
    const audios = screen.getByLabelText(/参考音频链接/);
    const urls = ['https://example.test/小红.wav', 'https://example.test/小白.wav'];
    fireEvent.change(audios, { target: { value: urls.join('\n') } });
    const text = '小红的声音，小白的声音。';
    fireEvent.input(prompt, { inputType: 'historyUndo', target: { value: text } });
    vi.useFakeTimers();
    try {
      for (const value of [urls.slice().reverse().join('\n'), urls.slice().reverse().join('\n') + '?sig=x', urls[0]]) {
        fireEvent.input(audios, { inputType: 'insertFromPaste', target: { value } });
        await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
        expect(prompt).toHaveValue(text);
      }
      expect(mocks.library).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it('keeps voices and actions bound through pasted reorder, insertion, replacement, quote and actual submit', async () => {
    mocks.models.mockResolvedValue([{ ...model, routingLimits: { ...limits, maxVideos: 2, maxAudios: 3 } }]);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    const prompt = screen.getByLabelText('原始提示词');
    const videos = screen.getByLabelText(/参考视频链接/);
    const audios = screen.getByLabelText(/参考音频链接/);
    const [a, b, c] = ['张三', '小红', '李四'].map(s => 'https://example.test/' + s + '.wav');
    const [turn, jump] = ['转身', '起跳'].map(s => 'https://example.test/' + s + '.mp4');
    fireEvent.change(audios, { target: { value: a + '\n \n' + b } });
    fireEvent.change(videos, { target: { value: turn + '\n' + jump } });
    const text = '小红 @小红 的声音，张三 @张三 的声音，起跳 @起跳 动作，转身 @转身 动作。';
    fireEvent.change(prompt, { target: { value: text } });
    smart();
    await creative().findByText(/已引用 4 项素材/);
    expect(prompt).toHaveValue(text);
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣/ });
    expect(mocks.post.mock.calls[0][1].creatives[0].prompt).toBe('小红 @Audio2 的声音，张三 @Audio1 的声音，起跳 @Video2 动作，转身 @Video1 动作。');
    fireEvent.change(audios, { target: { value: b + '\n' + a } });
    expect(screen.queryByRole('button', { name: /确认预扣/ })).toBeNull();
    fireEvent.change(videos, { target: { value: jump + '\n\n' + turn } });
    expect(prompt).toHaveValue(text);
    fireEvent.change(audios, { target: { value: c + '\n' + b + '\n' + a } });
    fireEvent.change(audios, { target: { value: '\n' + c + '\n' + b + '?v=2\n' + a + ' ' } });
    const expected = '小红 @Audio2 的声音，张三 @Audio3 的声音，起跳 @Video1 动作，转身 @Video2 动作。';
    expect(prompt).toHaveValue(text);
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    const submit = await screen.findByRole('button', { name: /确认预扣/ });
    mocks.post.mockRejectedValueOnce(new Error('模拟响应中断'));
    fireEvent.click(submit);
    await screen.findByRole('alert');
    const requests = mocks.post.mock.calls.slice(-2);
    expect(requests.map(([path]) => path)).toEqual(['/video-batches/quote', '/video-batches']);
    for (const [, body] of requests) expect(body.creatives[0]).toEqual({
      prompt: expected, count: 10, reference_images: [], reference_videos: [jump, turn], audio_urls: [c, b + '?v=2', a],
      editorPrompt: editorPrompt(text, ['@小红', '音频2'], ['@张三', '音频3'], ['@起跳', '视频1'], ['@转身', '视频2']),
    });
  });
  it('keeps a binding through cut and paste but commits a real deletion when leaving the field', async () => {
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    const audios = screen.getByLabelText(/参考音频链接/);
    const prompt = screen.getByLabelText('原始提示词');
    const a = 'https://example.test/a.wav', b = 'https://example.test/b.wav';
    fireEvent.change(audios, { target: { value: [a, b].join('\n') } });
    fireEvent.change(prompt, { target: { value: '甲 @Audio1，乙 @Audio2。' } });
    fireEvent.focus(audios);
    fireEvent.change(audios, { target: { value: b } });
    fireEvent.change(audios, { target: { value: [b, a].join('\n') } });
    expect(prompt).toHaveValue('甲 @Audio2，乙 @Audio1。');
    fireEvent.change(audios, { target: { value: b } });
    fireEvent.blur(audios);
    fireEvent.focus(audios);
    fireEvent.change(audios, { target: { value: [b, a].join('\n') } });
    expect(prompt).toHaveValue('甲 ，乙 @Audio1。');
  });
  it('moves duplicate URL slots by occurrence and deletes precisely the selected occurrence', async () => {
    mocks.models.mockResolvedValue([{ ...model, routingLimits: { ...limits, maxAudios: 3 } }]);
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    const audios = screen.getByLabelText(/参考音频链接/);
    const prompt = screen.getByLabelText('原始提示词');
    const a = 'https://example.test/a.wav', b = 'https://example.test/b.wav';
    fireEvent.change(audios, { target: { value: [a, a, b].join('\n') } });
    fireEvent.change(prompt, { target: { value: '甲 @Audio1，乙 @Audio2，丙 @Audio3。' } });
    fireEvent.change(audios, { target: { value: [b, a, '', a].join('\n') } });
    expect(prompt).toHaveValue('甲 @Audio2，乙 @Audio3，丙 @Audio1。');
    fireEvent.click(screen.getByRole('button', { name: '移除参考音频 2' }));
    expect(prompt).toHaveValue('甲 ，乙 @Audio2，丙 @Audio1。');
    expect(audios).toHaveValue([b, a].join('\n'));
    fireEvent.change(audios, { target: { value: '\n  ' + a + '\n' } });
    expect(prompt).toHaveValue('甲 ，乙 @Audio1，丙 。');
  });
  it('keeps duplicate URL slots separate and permits explicitly choosing the second without a dialog', async () => {
    const src = 'https://example.test/voice.wav';
    mocks.library.mockResolvedValue({ entries: [{ kind: 'audio', id: 'voice', title: '张三.wav', src }], warning: '' });
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    const prompt = screen.getByLabelText('原始提示词');
    const audios = screen.getByLabelText(/参考音频链接/);
    fireEvent.change(prompt, { target: { value: '张三 @张三 的声音。' } });
    smart();
    await waitFor(() => expect(audios).toHaveValue(src));
    expect(prompt).toHaveValue('张三 @张三 的声音。');
    fireEvent.change(audios, { target: { value: [src, src].join('\n') } });
    fireEvent.change(prompt, { target: { value: '张三 @张三 的声音。' } });
    smart();
    await waitFor(()=>expect(creative().getByRole('button',{name:'智能引用'})).toBeEnabled());
    expect(prompt).toHaveValue('张三 @张三 的声音。');
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣/ });
    expect(mocks.post.mock.calls[0][1].creatives[0].prompt).toBe('张三 @Audio1 的声音。');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.change(prompt,{target:{value:'张三 @Audio2 的声音。'}});
    smart();
    await waitFor(()=>expect(creative().getByRole('button',{name:'智能引用'})).toBeEnabled());
    await waitFor(() => expect(prompt).toHaveValue('张三 @Audio2 的声音。'));
    expect(audios).toHaveValue([src, src].join('\n'));
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣/ });
    expect(mocks.post.mock.calls[1][1].creatives[0].prompt).toBe('张三 @Audio2 的声音。');
  });
  it('keeps uploaded slots with distinct filenames even when their contents are identical', async () => {
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    const files = ['张三.png', '小红.png'].map(name => new File(['same'], name, { type: 'image/png' }));
    fireEvent.change(screen.getByLabelText('添加参考图片'), { target: { files } });
    await screen.findByAltText('创意 1 参考图 2');
    const prompt = screen.getByLabelText('原始提示词');
    fireEvent.change(prompt, { target: { value: '小红 @小红，张三 @张三。' } });
    smart();
    await creative().findByText(/已引用 2 项素材/);
    expect(prompt).toHaveValue('小红 @小红，张三 @张三。');
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣/ });
    expect(mocks.post.mock.calls[0][1].creatives[0].prompt).toBe('小红 @Image2，张三 @Image1。');
  });
  it('passes the model to the shared matcher so Kling O3 does not bind style-only images', async () => {
    mocks.models.mockResolvedValue([{ ...model, id: 'kling-o3', routingLimits: { ...limits, maxImages: 6 } }]);
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    const files = ['张三.png', '小红.png', '李四.png', '古城.png'].map(name => new File([name], name, { type: 'image/png' }));
    fireEvent.change(screen.getByLabelText('添加参考图片'), { target: { files } });
    await screen.findByAltText('创意 1 参考图 4');
    const prompt = screen.getByLabelText('原始提示词');
    fireEvent.change(prompt, { target: { value: '@古城，张三 @张三。' } });
    smart();
    await creative().findByText(/超出上限/);
    expect(prompt).toHaveValue('@古城，张三 @张三。');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(creative().getByRole('status')).toHaveTextContent('超出上限');
    expect(screen.getByAltText('创意 1 参考图 4')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣/ });
    expect(mocks.post.mock.calls[0][1].creatives[0].prompt).toBe('@古城，张三 @Image1。');
  });
  it('uses uploaded filenames and decoded URL basenames with the same numbering in quote and submit', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    fireEvent.change(screen.getByLabelText('添加参考图片'), { target: { files: [new File(['a'], '张三.png', { type: 'image/png' })] } });
    await screen.findByAltText('创意 1 参考图 1');
    const video = 'https://example.test/转身.mp4?key=123';
    const audio = 'https://example.test/' + encodeURIComponent('张三') + '.wav?code=5';
    fireEvent.change(screen.getByLabelText(/参考视频链接/), { target: { value: video } });
    fireEvent.change(screen.getByLabelText(/参考音频链接/), { target: { value: '\n   \n ' + audio + '  ' } });
    const prompt = screen.getByLabelText('原始提示词');
    const text = '张三 @张三 说：“出发！”参考转身 @转身 动作。';
    fireEvent.change(prompt, { target: { value: text } });
    smart();
    await creative().findByText(/已引用 3 项素材/);
    expect(prompt).toHaveValue(text);
    expect(mocks.readImage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    const submit = await screen.findByRole('button', { name: /确认预扣/ });
    mocks.post.mockRejectedValueOnce(new Error('模拟中断'));
    fireEvent.click(submit);
    await screen.findByRole('alert');
    expect(mocks.post.mock.calls.map(([path]) => path)).toEqual(['/video-batches/quote', '/video-batches']);
    for (const [, payload] of mocks.post.mock.calls) {
      expect(payload.creatives).toEqual([{ prompt: '张三 @Audio1 @Image1 说：“出发！”参考转身 @Video1 动作。', count: 10, reference_images: [data],
        editorPrompt: editorPrompt(text, ['@张三', '音频1', '图片1'], ['@转身', '视频1']),
        reference_videos: [video], audio_urls: [audio] }]);
    }
    fireEvent.click(screen.getByRole('button', { name: '移除参考音频 1' }));
    expect(prompt).toHaveValue(text);
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣/ });
    expect(mocks.post.mock.calls[2][1].creatives[0]).toMatchObject({
      prompt: '张三 @Image1 说：“出发！”参考转身 @Video1 动作。', audio_urls: [],
      editorPrompt: editorPrompt(text, ['@张三', '图片1'], ['@转身', '视频1']),
    });
  });
  it('keeps library identities for repeated matches and invalidates old quotes on smart edits and removal', async () => {
    const source = '/api/media/12345678-1234-1234-1234-123456789abc';
    mocks.library.mockResolvedValue({ entries: [
      { kind: 'image', id: 'city', title: '古城', src: '/uploads/city.png' },
      { kind: 'audio', id: 'voice', title: '小红.wav', src: source },
    ], warning: '' });
    mocks.post.mockImplementation(async path => path.endsWith('/link') ? { url: 'https://example.test' + source } : quote);
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    fireEvent.click(screen.getByRole('switch', { name: '自动匹配素材' }));
    const prompt = screen.getByLabelText('原始提示词');
    fireEvent.change(prompt, { target: { value: '古城 @古城，小红 @小红 的声音。' } });
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣/ });
    smart();
    await screen.findByAltText('创意 1 参考图 1');
    expect(prompt).toHaveValue('古城 @古城，小红 @小红 的声音。');
    expect(screen.queryByRole('button', { name: /确认预扣/ })).toBeNull();
    expect(mocks.post).toHaveBeenCalledWith(source.slice(4) + '/link');
    fireEvent.change(prompt, { target: { value: '古城 @古城，小红 @小红 的声音。' } });
    smart();
    await waitFor(()=>expect(creative().getByRole('button',{name:'智能引用'})).toBeEnabled());
    expect(prompt).toHaveValue('古城 @古城，小红 @小红 的声音。');
    expect(mocks.readImage).toHaveBeenCalledTimes(1);
    expect(mocks.post.mock.calls.filter(([path]) => path.endsWith('/link'))).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣/ });
    expect(mocks.post.mock.calls.at(-1)?.[1].creatives[0]).toMatchObject({
      prompt: '古城 @Image1，小红 @Audio1 的声音。', audio_urls: ['https://example.test' + source],
    });
    fireEvent.click(screen.getByRole('button', { name: '移除参考音频 1' }));
    expect(screen.queryByRole('button', { name: /确认预扣/ })).toBeNull();
    expect((prompt as HTMLTextAreaElement).value).not.toContain('@小红');
    expect((prompt as HTMLTextAreaElement).value).toContain('@古城');
  });
  it('keeps other creatives editable and never applies a late download to a changed prompt', async () => {
    mocks.library.mockResolvedValue({ entries: [
      { kind: 'image', id: 'one', title: '古城', src: '/uploads/a.png' },
      { kind: 'image', id: 'two', title: '湖面', src: '/uploads/b.png' },
    ], warning: '' });
    let finish!: (src: string) => void;
    mocks.readImage.mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }));
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    fireEvent.click(screen.getByRole('button', { name: /添加一组创意/ }));
    const [first, second] = screen.getAllByLabelText('原始提示词');
    fireEvent.change(first, { target: { value: '古城 @古城' } });
    fireEvent.change(second, { target: { value: '湖面 @湖面' } });
    smart(0);
    await screen.findByRole('button', { name: /正在准备参考素材/ });
    smart(1);
    await screen.findByAltText('创意 2 参考图 1');
    expect(second).toHaveValue('湖面 @湖面');
    fireEvent.change(first, { target: { value: '新提示词' } });
    finish(data);
    await screen.findByRole('button', { name: /校验并预估/ });
    expect(first).toHaveValue('新提示词');
    expect(creative(0).queryByRole('img')).toBeNull();
    expect(creative(1).getByRole('img')).toHaveAttribute('src', data);
    fireEvent.click(screen.getByRole('button', { name: /删除创意 1/ }));
    expect(screen.getByLabelText('原始提示词')).toHaveValue('湖面 @湖面');
  });
  it('rejects additions exceeding the model combined reference cap before any media fetch', async () => {
    mocks.models.mockResolvedValue([{ ...model, routingLimits: { ...limits, maxReferences: 1 } }]);
    mocks.library.mockResolvedValue({ entries: [{ kind: 'image', id: 'one', title: '古城', src: '/uploads/a.png' }], warning: '' });
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    fireEvent.change(screen.getByLabelText(/参考视频链接/), { target: { value: 'https://example.test/a.mp4' } });
    fireEvent.change(screen.getByLabelText('原始提示词'), { target: { value: '@古城 @Video1' } });
    smart();
    await screen.findByText(/当前模式参考素材已达上限/);
    expect(mocks.readImage).not.toHaveBeenCalled();
    expect(screen.getByLabelText('原始提示词')).toHaveValue('@古城 @Video1');
  });
  it('defaults to automatic, shares the saved switch across groups and invalidates a quote on re-enable', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    mocks.library.mockResolvedValue({ entries: [{ kind: 'image', id: 'a', title: '古城', src: '/uploads/a.png' }], warning: '' });
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    const toggle = screen.getByRole('switch', { name: '自动匹配素材' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: /添加一组创意/ }));
    const [first, second] = screen.getAllByLabelText('原始提示词');
    for (const prompt of [first, second]) fireEvent.change(prompt, { target: { value: '古城 @古城' } });
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣/ });
    expect(mocks.library).not.toHaveBeenCalled();
    const switches = screen.getAllByRole('switch', { name: '自动匹配素材' });
    expect(switches[1]).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(switches[1]);
    expect(switches[0]).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('button', { name: /确认预扣/ }));
    await screen.findByAltText('创意 2 参考图 1', {}, { timeout: 3000 });
    expect(second).toHaveValue('古城 @古城');
    expect(confirm).not.toHaveBeenCalled();
    expect(mocks.post.mock.calls.map(([path]) => path)).toEqual(['/video-batches/quote']);
    // Enabling in one group must not rewrite a different untouched draft.
    expect(first).toHaveValue('古城 @古城');
    expect(screen.queryByAltText('创意 1 参考图 1')).toBeNull();
    fireEvent.change(first, { target: { value: '进入古城 @古城' } });
    await screen.findByAltText('创意 1 参考图 1', {}, { timeout: 3000 });
    expect(first).toHaveValue('进入古城 @古城');
    expect(screen.queryByRole('button', { name: /确认预扣/ })).toBeNull();
  });
  it('flushes automatic matching before quoting and keeps each group in its own submission order', async () => {
    const lake = 'data:image/png;base64,Yg==', voice = 'https://example.test/a.wav', clip = 'https://example.test/b.mp4';
    const existing = 'https://example.test/pre.wav';
    mocks.library.mockResolvedValue({ entries: [
      { kind: 'image', id: 'city', title: '古城', src: '/uploads/city.png' },
      { kind: 'image', id: 'lake', title: '湖面', src: '/uploads/lake.png' },
      { kind: 'video', id: 'clip', title: '转身.mp4', src: clip },
      { kind: 'audio', id: 'voice', title: '小红.wav', src: voice },
    ], warning: '' });
    let finish!: (value: string) => void;
    mocks.readImage.mockImplementation(async src => src === '/uploads/city.png' ? data : lake)
      .mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }));
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    fireEvent.click(screen.getByRole('button', { name: /添加一组创意/ }));
    const [first, second] = screen.getAllByLabelText('原始提示词');
    fireEvent.change(creative().getByLabelText(/参考音频链接/), { target: { value: existing + '\n ' } });
    const text1 = '湖面 @湖面，古城 @古城，转身 @转身 动作，小红 @小红 的声音。';
    const text2 = '古城 @古城，湖面 @湖面，小红 @小红 的声音。';
    fireEvent.change(first, { target: { value: text1 } });
    fireEvent.change(second, { target: { value: text2 } });
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByAltText('创意 2 参考图 2');
    expect(second).toHaveValue(text2);
    expect(mocks.library).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /正在准备参考素材/ })).toBeDisabled();
    fireEvent.change(creative().getByRole('spinbutton'), { target: { value: '7' } });
    finish(lake);
    await screen.findByAltText('创意 1 参考图 2');
    expect(first).toHaveValue(text1);
    expect(creative(0).getByRole('status')).toHaveTextContent('已引用 4 项素材');
    expect(creative(1).getByRole('status')).toHaveTextContent('已引用 3 项素材');
    expect(mocks.post).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: /校验并预估/ }));
    const submit = await screen.findByRole('button', { name: /确认预扣/ });
    mocks.post.mockRejectedValueOnce(new Error('模拟中断'));
    fireEvent.click(submit);
    await screen.findByRole('alert');
    expect(mocks.post.mock.calls.map(([path]) => path)).toEqual(['/video-batches/quote', '/video-batches']);
    for (const [, body] of mocks.post.mock.calls) expect(body.creatives).toEqual([
      { count: 7, prompt: '湖面 @Image1，古城 @Image2，转身 @Video1 动作，小红 @Audio2 的声音。', reference_images: [lake, data], reference_videos: [clip], audio_urls: [existing, voice],
        editorPrompt: editorPrompt(text1, ['@湖面', '图片1'], ['@古城', '图片2'], ['@转身', '视频1'], ['@小红', '音频2']) },
      { count: 10, prompt: '古城 @Image1，湖面 @Image2，小红 @Audio1 的声音。', reference_images: [data, lake], reference_videos: [], audio_urls: [voice],
        editorPrompt: editorPrompt(text2, ['@古城', '图片1'], ['@湖面', '图片2'], ['@小红', '音频1']) },
    ]);
  });
  it('does not quote while downloading a match or leave checkout locked after deleting the affected creative', async () => {
    let finish!: (value: string) => void;
    mocks.readImage.mockImplementationOnce(()=>new Promise<string>(resolve=>{finish=resolve;}));
    mocks.library.mockResolvedValue({ entries: [
      { kind: 'image', id: 'city', title: '古城', src: '/uploads/city.png' },
      { kind: 'image', id: 'night', title: '古城', src: '/uploads/night.png' },
    ], warning: '' });
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    fireEvent.click(screen.getByRole('button', { name: /添加一组创意/ }));
    const [first, second] = screen.getAllByLabelText('原始提示词');
    fireEvent.change(first, { target: { value: '古城 @古城' } });
    fireEvent.change(second, { target: { value: '无关词' } });
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await waitFor(()=>expect(mocks.readImage).toHaveBeenCalledOnce());
    expect(screen.getByRole('button', { name: /正在准备参考素材/ })).toBeDisabled();
    expect(mocks.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /删除创意 1/ }));
    await act(async()=>finish(data));
    fireEvent.click(await screen.findByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣/ });
    expect(mocks.post.mock.calls[0][1].creatives).toEqual([
      { count: 10, prompt: '无关词', editorPrompt: editorPrompt('无关词'), reference_images: [], reference_videos: [], audio_urls: [] },
    ]);
  });
  it('uses the first library match without a dialog, appends after the hand-written reference and renumbers on removal', async () => {
    mocks.library.mockResolvedValue({ entries: [
      { kind: 'image', id: 'a', title: '古城', src: '/uploads/a.png', projectTitle: '日景' },
      { kind: 'image', id: 'b', title: '古城', src: '/uploads/b.png', projectTitle: '夜景' },
    ], warning: '' });
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    fireEvent.change(screen.getByLabelText('添加参考图片'), { target: { files: [new File(['b'], '角色.png', { type: 'image/png' })] } });
    await screen.findByAltText('创意 1 参考图 1');
    const prompt = screen.getByLabelText('原始提示词');
    fireEvent.change(prompt, { target: { value: '@Image1 进入古城 @古城' } });
    smart();
    await screen.findByAltText('创意 1 参考图 2');
    expect(prompt).toHaveValue('@Image1 进入古城 @古城');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.readImage).toHaveBeenCalledOnce();
    expect(mocks.readImage).toHaveBeenCalledWith('/uploads/a.png', model.id, 14 * 1024 ** 2);
    fireEvent.click(screen.getByRole('button', { name: '移除参考图 1' }));
    expect(prompt).toHaveValue('进入古城 @古城');
    expect(screen.getByAltText('创意 1 参考图 1')).toHaveAttribute('src', data);
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣/ });
    expect(mocks.post.mock.calls[0][1].creatives[0]).toMatchObject({ prompt: '进入古城 @Image1', reference_images: [data] });
    fireEvent.click(screen.getByRole('button', { name: '移除参考图 1' }));
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣/ });
    expect(mocks.post.mock.calls[1][1].creatives[0]).toMatchObject({ prompt: '进入古城 ', reference_images: [] });
    expect(mocks.library).toHaveBeenCalledTimes(1);
  });
  it('applies neither the new prompt nor a partial reference list after an owned audio link fails', async () => {
    mocks.library.mockResolvedValue({ entries: [
      { kind: 'image', id: 'a', title: '古城', src: '/uploads/a.png' },
      { kind: 'audio', id: 'b', title: '小红', src: '/api/media/12345678-1234-1234-1234-123456789abc' },
    ], warning: '' });
    mocks.post.mockRejectedValueOnce(new Error('素材不存在'));
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    const prompt = screen.getByLabelText('原始提示词');
    fireEvent.change(prompt, { target: { value: '@小红的声音，@古城' } });
    smart();
    await screen.findByText('素材不存在');
    expect(prompt).toHaveValue('@小红的声音，@古城');
    expect(creative().queryByRole('img')).toBeNull();
    expect(screen.getByLabelText(/参考音频链接/)).toHaveValue('');
  });
  it('publishes a local library clip via owned media, keeping local bytes and library fields out of the batch request', async () => {
    const privatePath = '/api/media/12345678-1234-1234-1234-123456789abc';
    mocks.library.mockResolvedValue({ entries: [{ kind: 'video', id: 'v', title: '转身.mp4', src: 'data:video/mp4;base64,YQ==' }], warning: '' });
    mocks.post.mockImplementation(async path => path === '/media' ? { url: privatePath }
      : path.endsWith('/link') ? { url: 'https://example.test' + privatePath } : quote);
    render(<VideoBatchPage />);
    await screen.findByText(model.name);
    const prompt = screen.getByLabelText('原始提示词');
    fireEvent.change(prompt, { target: { value: '参考转身 @转身 动作。' } });
    smart();
    await waitFor(() => expect(screen.getByLabelText(/参考视频链接/)).toHaveValue('https://example.test' + privatePath));
    expect(prompt).toHaveValue('参考转身 @转身 动作。');
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣/ });
    expect(mocks.post.mock.calls.map(([path]) => path)).toEqual(['/media', privatePath.slice(4) + '/link', '/video-batches/quote']);
    expect(mocks.post.mock.calls[2][1].creatives[0]).toEqual({ prompt: '参考转身 @Video1 动作。', count: 10,
      editorPrompt: editorPrompt('参考转身 @转身 动作。', ['@转身', '视频1']),
      reference_images: [], reference_videos: ['https://example.test' + privatePath], audio_urls: [] });
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('batch page form and prepaid confirmation', () => {
  it('starts with auto retry disabled and submits separate unchanged creative prompts/counts for quote', async () => {
    render(<VideoBatchPage />);
    await screen.findByText('测试视频模型');
    expect(screen.getByRole('checkbox', { name: /确认失败后/ })).not.toBeChecked();
    fireEvent.change(screen.getByLabelText('原始提示词'), { target: { value: '  第一组用户原词  ' } });
    fireEvent.click(screen.getByRole('button', { name: /添加一组创意/ }));
    fireEvent.change(screen.getAllByLabelText('原始提示词')[1], { target: { value: '第二组创意' } });
    const counts = screen.getAllByRole('spinbutton');
    fireEvent.change(counts[0], { target: { value: '20' } });
    fireEvent.change(counts[1], { target: { value: '30' } });
    mocks.post.mockResolvedValue({ unitCost: 1.5, total: 50, totalCost: 75 });
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣 ¥75.00/ });
    const body = mocks.post.mock.calls[0][1];
    expect(body.autoRetry).toBe(false);
    expect(body.creatives.map((c: any) => [c.prompt, c.count])).toEqual([['  第一组用户原词  ', 20], ['第二组创意', 30]]);
  });
  it('invalidates a displayed quote after editing and exposes the retry limit choice', async () => {
    render(<VideoBatchPage />); await screen.findByText('测试视频模型');
    mocks.post.mockResolvedValue({ unitCost: 1.5, total: 10, totalCost: 15 });
    fireEvent.change(screen.getByLabelText('原始提示词'), { target: { value: '原词' } });
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    await screen.findByRole('button', { name: /确认预扣/ });
    fireEvent.click(screen.getByRole('checkbox', { name: /确认失败后/ }));
    expect(screen.queryByRole('button', { name: /确认预扣/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText('每条最多重试')).toHaveValue('2');
  });
  it('keeps the same idempotency key when submitting again after a lost response', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    mocks.models.mockResolvedValue([{ ...model, routingLimits:{...limits,maxImages:10,maxVideos:2,maxReferences:13} }]);
    render(<VideoBatchPage />); await screen.findByText('测试视频模型');
    fireEvent.click(screen.getByRole('switch', {name:'自动匹配素材'}));
    const files = Array.from({length:10}, (_,i) => new File([String(i+1)], (i+1)+'.png', {type:'image/png'}));
    fireEvent.change(screen.getByLabelText('添加参考图片'), { target: { files } });
    await screen.findByAltText('创意 1 参考图 10');
    fireEvent.change(screen.getByLabelText(/参考视频链接/), { target: { value:'https://example.test/1.mp4\nhttps://example.test/2.mp4' } });
    fireEvent.change(screen.getByLabelText(/参考音频链接/), { target: { value:'https://example.test/1.wav' } });
    fireEvent.change(screen.getByLabelText('原始提示词'), { target: { value: '用户原词 @图10 @视频2 @音频1' } });
    mocks.post.mockResolvedValueOnce({ unitCost: 1.5, total: 10, totalCost: 15 });
    fireEvent.click(screen.getByRole('button', { name: /校验并预估/ }));
    const submit = await screen.findByRole('button', { name: /确认预扣/ });
    mocks.post.mockRejectedValue(new Error('网络中断'));
    fireEvent.click(submit);
    await screen.findByRole('alert');
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(3));
    expect(mocks.post.mock.calls[1][1].requestKey).toBeTruthy();
    expect(mocks.post.mock.calls[2][1].requestKey).toBe(mocks.post.mock.calls[1][1].requestKey);
    expect(mocks.post.mock.calls[2][1].expectedUnitCost).toBe(1.5);
    for (const [, body] of mocks.post.mock.calls) {
      expect(body.creatives[0].prompt).toBe('用户原词 @Image10 @Video2 @Audio1');
      expect(body.creatives[0].editorPrompt.prompt).toBe('用户原词 @图10 @视频2 @音频1');
      expect(body.creatives[0].reference_images[9]).toBe('data:image/png;base64,MTA=');
    }
  });
});
