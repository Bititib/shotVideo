// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CanvasStudio from '../client/src/canvas/CanvasStudio';
import GeneratorPanel from '../client/src/canvas/GeneratorPanel';
import { newDocument, newNode, type CanvasDocument, type GenerationDraft } from '../client/src/canvas/model';
import { bindReferences } from '../client/src/canvas/referenceMentions';
import { referenceDataUrl, streamGeneration } from '../client/src/canvas/generation';
import { videoInputError } from '../client/src/canvas/videoInputs';
import { fetchVideoModels, fetchVideoQuote } from '../client/src/api/video';
import { useAuthStore } from '../client/src/stores/authStore';
import { defaultRoutingLimits } from '../shared/modelRouting';

vi.mock('../client/src/api/video', () => ({
  getCachedVideoModels: () => [],
  fetchVideoModels: vi.fn(),
  fetchVideoQuote: vi.fn(async (model, resolution, seconds) => ({ model, resolution, seconds, cost: 2.5, billingType: 'per_call' })),
}));
vi.mock('../client/src/api/content', () => ({ contentApi: { getById: vi.fn().mockResolvedValue({ status: 'processing' }) } }));
vi.mock('../client/src/canvas/generation', async original => ({
  ...await original<typeof import('../client/src/canvas/generation')>(),
  referenceDataUrl: vi.fn(async (url: string) => {
    if (url === '/C.png') throw new Error('不可下载的备用图片');
    return 'bytes:' + url;
  }),
  streamGeneration: vi.fn(async (_kind, _params, _signal, event) => event({ type: 'complete', videoUrl: '/result.mp4' })),
}));

beforeEach(() => {
  localStorage.setItem('token', 'frame-test-session');
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  useAuthStore.setState({ user: { id: 1 } as any, isAuthenticated: true, isLoading: false });
});
afterEach(() => {
  cleanup();
  localStorage.removeItem('token');
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const image = (id: string) => ({ ...newNode('image', { x: 0, y: 0 }), id, title: id, src: '/' + id + '.png' });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });

async function mount(phone: boolean, ids: string[], saved: Partial<GenerationDraft> = {}, firstOnly = false) {
  vi.stubGlobal('matchMedia', () => ({ matches: phone, addEventListener() {}, removeEventListener() {} }));
  const limits = { ...defaultRoutingLimits(), firstFrame: true, lastFrame: !firstOnly, maxImages: firstOnly ? 1 : 2 };
  vi.mocked(fetchVideoModels).mockResolvedValueOnce([{
    id: 'test-frames', name: 'Frames', description: '', available: true,
    rates: { '720p': 1 }, allowedSeconds: [5], routingLimits: limits,
  }]);
  const photos = ids.map(image);
  const target = { ...newNode('video', { x: 400, y: 0 }), title: '生成目标', generator: true };
  const draft: GenerationDraft = {
    kind: 'video', videoMode: 'frames', prompt: '画面渐变', model: 'test-frames', resolution: '720p',
    seconds: 5, ratio: '16:9', referenceBindings: bindReferences({}, photos), ...saved,
  };
  const initial = { ...newDocument(), nodes: [...photos, target], drafts: { [target.id]: draft },
    edges: photos.map(node => ({ id: 'edge-' + node.id, from: node.id, to: target.id })) };
  let current: CanvasDocument = initial;
  render(<MemoryRouter><CanvasStudio initial={initial} projects={[initial]} status="已保存"
    onChange={next => { current = next; }} onCreate={vi.fn()} onSwitch={vi.fn()} /></MemoryRouter>);
  fireEvent.doubleClick(screen.getByRole('article', { name: target.title }));
  await waitFor(() => expect(screen.getByLabelText('生成模型').textContent).toContain('Frames'));
  const submit = screen.getByRole('button', { name: '生成视频' }) as HTMLButtonElement;
  const run = async () => {
    await waitFor(() => expect(submit.disabled).toBe(false));
    expect(streamGeneration).not.toHaveBeenCalled();
    fireEvent.click(submit);
    await waitFor(() => expect(streamGeneration).toHaveBeenCalledOnce());
    const [kind, body] = vi.mocked(streamGeneration).mock.calls[0];
    expect(kind).toBe('video');
    expect(body).toMatchObject({ canvasRequestId: expect.any(String), expectedCost: 2.5 });
    return body;
  };
  return { submit, run, draft: () => current.drafts![target.id], edges: () => current.edges.map(edge => edge.from) };
}

describe.each([false, true])('canvas frame submission (phone=%s)', phone => {
  it('pins an implicit first frame when selecting a last frame from a chip and reordering', async () => {
    const { run, draft, edges } = await mount(phone, ['A', 'B'], { videoMode: 'reference', prompt: '@Image1 淡入 @Image2' });
    click(/参考素材 B/);
    change('参考用途 B', 'last');
    click('前移参考 B');
    expect(edges()).toEqual(['B', 'A']);
    expect(draft()).toMatchObject({ firstFrameId: 'A', lastFrameId: 'B' });
    const body = await run();
    expect(body).toMatchObject({ prompt: '首帧参考图片 淡入 尾帧参考图片', first_frame: 'bytes:/A.png', last_frame: 'bytes:/B.png' });
    expect(body.reference_images).toBeUndefined();
    expect(fetchVideoQuote).toHaveBeenCalledWith('test-frames', '720p', 5, expect.any(AbortSignal));
  });

  it('prevents a single photo from filling both slots, including a duplicate legacy draft', async () => {
    const { run, draft } = await mount(phone, ['A'], { firstFrameId: 'A', lastFrameId: 'A' });
    click(/参考素材 A/);
    const role = screen.getByLabelText('参考用途 A') as HTMLSelectElement;
    expect((within(role).getByRole('option', { name: '尾帧' }) as HTMLOptionElement).disabled).toBe(true);
    expect((screen.getByLabelText('尾帧（选填）') as HTMLSelectElement).disabled).toBe(true);
    expect(draft()).toMatchObject({ firstFrameId: 'A', lastFrameId: '' });
    const body = await run();
    expect(body.first_frame).toBe('bytes:/A.png');
    expect(body.last_frame).toBeUndefined();
  });

  it('exchanges roles from either selector without accidentally using the same asset twice', async () => {
    const { run, draft } = await mount(phone, ['A', 'B'], { firstFrameId: 'A', lastFrameId: 'B' });
    change('首帧', 'B');
    expect(draft()).toMatchObject({ firstFrameId: 'B', lastFrameId: 'A' });
    change('尾帧（选填）', 'B');
    expect(draft()).toMatchObject({ firstFrameId: 'A', lastFrameId: 'B' });
    click(/参考素材 A/);
    change('参考用途 A', 'last');
    expect(await run()).toMatchObject({ first_frame: 'bytes:/B.png', last_frame: 'bytes:/A.png' });
  });

  it.each(['A', 'B'])('recovers a single first frame after removing %s and clears only its mention', async removed => {
    const { run, draft } = await mount(phone, ['A', 'B'], {
      firstFrameId: 'A', lastFrameId: 'B', prompt: '@Image1 到 @Image2',
    });
    click(new RegExp('参考素材 ' + removed));
    click('移除参考 ' + removed);
    const remaining = removed === 'A' ? 'B' : 'A';
    expect(draft()).toMatchObject({ firstFrameId: remaining, lastFrameId: '', prompt: remaining === 'A' ? '@Image1 到' : '到 @Image2' });
    expect(screen.queryByText(/的素材已断开/)).toBeNull();
    const body = await run();
    expect(body.prompt).toBe(remaining === 'A' ? '首帧参考图片 到' : '到 首帧参考图片');
    expect(body.first_frame).toBe('bytes:/' + remaining + '.png');
    expect(body.last_frame).toBeUndefined();
  });

  it('excludes unused images from the model cap and downloads but keeps all edges and checks explicit mentions', async () => {
    const { run, submit, edges } = await mount(phone, ['C', 'B', 'A'], {
      firstFrameId: 'A', lastFrameId: 'B', prompt: '使用 @Image1',
    });
    expect(submit.disabled).toBe(true);
    expect(screen.getByText(/未设为首帧或尾帧/)).toBeTruthy();
    expect((screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement).value).toBe('使用 @Image3');
    expect([...document.querySelectorAll('.studio-chip-number')].map(badge => badge.textContent)).toEqual(['3', '2', '1']);
    change('你想创作什么？', '从 @Image1 到 @Image2');
    expect(submit.disabled).toBe(true);
    change('你想创作什么？', '从 @');
    fireEvent.click(screen.getByRole('option', {name:/· A/}));
    const prompt = screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
    expect(prompt.value).toBe('从 @图片1 ');
    change('你想创作什么？', prompt.value + '到 @');
    fireEvent.click(screen.getByRole('option', {name:/· B/}));
    expect(prompt.value).toBe('从 @图片1 到 @图片2 ');
    const body = await run();
    expect(body).toMatchObject({ first_frame: 'bytes:/A.png', last_frame: 'bytes:/B.png', prompt: '从 首帧参考图片 到 尾帧参考图片' });
    expect(vi.mocked(referenceDataUrl).mock.calls.map(call => call[0]).sort()).toEqual(['/A.png', '/B.png']);
    expect(edges()).toEqual(['C', 'B', 'A']);
  });

  it('honors first-frame-only models and ignores unused images even on old saved boards', async () => {
    const { run } = await mount(phone, ['A', 'C'], { firstFrameId: 'A', lastFrameId: 'deleted' }, true);
    expect((screen.getByLabelText('尾帧（选填）') as HTMLSelectElement).disabled).toBe(true);
    const body = await run();
    expect(body.first_frame).toBe('bytes:/A.png');
    expect(body.last_frame).toBeUndefined();
    expect(referenceDataUrl).toHaveBeenCalledOnce();
  });

  it('keeps explicit frame assignments when switching modes, and only starts one request on repeated clicks', async () => {
    const { draft, submit } = await mount(phone, ['A', 'B'], { firstFrameId: 'B', lastFrameId: 'A', prompt: '首尾帧测试' });
    if (phone) change('视频模式', 'reference'); else click('图片参考');
    expect(draft().videoMode).toBe('reference');
    if (phone) change('视频模式', 'frames'); else click('首尾帧');
    expect(draft()).toMatchObject({ firstFrameId: 'B', lastFrameId: 'A' });
    await waitFor(() => expect(submit.disabled).toBe(false));
    let finish!: () => void;
    vi.mocked(referenceDataUrl).mockImplementationOnce(src => new Promise(resolve => { finish = () => resolve('bytes:' + src); }));
    fireEvent.click(submit);
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    expect(submit.disabled).toBe(true);
    fireEvent.click(submit);
    expect(streamGeneration).not.toHaveBeenCalled();
    await act(async () => { finish(); });
    expect(streamGeneration).toHaveBeenCalledOnce();
    expect(vi.mocked(streamGeneration).mock.calls[0][1]).toMatchObject({ first_frame: 'bytes:/B.png', last_frame: 'bytes:/A.png' });
  });
});

it('blocks generation while an additional reference is importing, even with a ready model and quote', async () => {
  vi.mocked(fetchVideoModels).mockResolvedValueOnce([{
    id: 'wan3.0th', name: 'Wan', description: '', available: true, rates: { '720p': 1 }, allowedSeconds: [5],
  }]);
  const generate = vi.fn();
  const photos = [image('A')];
  const draft: GenerationDraft = { kind: 'video', videoMode: 'frames', prompt: '测试', model: 'wan3.0th', resolution: '720p', ratio: '16:9', seconds: 5 };
  const panel = (importing: boolean) => <MemoryRouter><GeneratorPanel draft={draft} references={photos} importing={importing}
    busy={false} onClose={vi.fn()} onConnect={vi.fn()} onGenerate={generate} /></MemoryRouter>;
  const view = render(panel(true));
  await waitFor(() => expect(screen.getByLabelText('本次生成费用').textContent).toContain('2.50'));
  const submit = screen.getByRole('button', { name: '生成视频' }) as HTMLButtonElement;
  expect(screen.getByText(/正在导入素材/)).toBeTruthy();
  expect(submit.disabled).toBe(true);
  fireEvent.click(submit);
  expect(generate).not.toHaveBeenCalled();
  view.rerender(panel(false));
  expect(submit.disabled).toBe(false);
});

it('only ignores missing or running images when they are not assigned to a frame', () => {
  const options = { kind: 'video' as const, model: 'wan3.0th', seconds: 5, ratio: '16:9', videoMode: 'frames' as const, firstFrameId: 'A' };
  const pending = { ...image('B'), job: { status: 'running' as const, message: '处理中' } };
  const refs = [image('A'), pending, { ...image('C'), src: undefined }];
  expect(videoInputError(options, refs)).toBe('');
  expect(videoInputError({ ...options, lastFrameId: 'A' }, refs)).toContain('同一张');
  expect(videoInputError({ ...options, lastFrameId: 'B' }, refs)).toContain('正在生成');
  expect(videoInputError({ ...options, lastFrameId: 'C' }, refs)).toContain('还没有内容');
  expect(videoInputError({ ...options, videoMode: 'reference' }, refs)).toContain('正在生成');
});
