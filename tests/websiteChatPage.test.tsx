// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ChatPage from '../client/src/pages/ChatPage';
import { useAuthStore } from '../client/src/stores/authStore';
import type { ChatTurn } from '../shared/websiteChat';
import * as normalization from '../client/src/utils/imageNormalization';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

it('opens the login modal from the chat page', () => {
  useAuthStore.setState({ user: null, isAuthenticated: false, isLoading: false, showLoginModal: false });
  render(<MemoryRouter><ChatPage /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: '登录后开始对话' }));
  expect(useAuthStore.getState().showLoginModal).toBe(true);
});

it('reveals streamed replies gradually even when the entire remainder arrives at once', async () => {
  localStorage.setItem('token', 'test-session');
  const profile = { id: 1, username: 'test' } as NonNullable<ReturnType<typeof useAuthStore.getState>['user']>;
  useAuthStore.setState({ user: profile, isAuthenticated: true, isLoading: false });
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let history: Array<{ id: string; title: string; updatedAt: number }> = [];
  let turns: ChatTurn[] = [];
  let payload!: Pick<ChatTurn, 'question' | 'model'> & { requestId: string };
  let id = '';
  const requests = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/api/chat/models') return Response.json([{ id: 'test-model', name: 'test-model' }]);
    if (path === '/api/chat/conversations') return Response.json(history);
    if (path === '/api/auth/me') return Response.json(profile);
    if (options?.method === 'POST') {
      id = path.split('/').at(-2)!;
      payload = JSON.parse(String(options.body));
      const body = new ReadableStream<Uint8Array>({ start(stream) { controller = stream; } });
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
    }
    return Response.json(turns);
  });
  vi.stubGlobal('fetch', requests);
  render(<MemoryRouter><ChatPage /></MemoryRouter>);
  await screen.findByRole('option', { name: 'test-model' });
  fireEvent.change(screen.getByRole('textbox', { name: '消息' }), { target: { value: '你好' } });
  fireEvent.click(screen.getByRole('button', { name: '发送消息' }));
  expect(payload).toMatchObject({ model: 'test-model', question: '你好', create: true });

  const encoder = new TextEncoder();
  controller.enqueue(encoder.encode('data: {"delta":"你好，"}\n\n'));
  await screen.findByText('你好，');
  expect(screen.getByText('正在回复…')).toBeTruthy();

  history = [{ id, title: '你好', updatedAt: 1 }];
  const answer = '你好，很高兴见到你。🙂 即使模型一次返回整段文字，回复也会逐步显示。';
  turns = [{ id: payload.requestId, model: payload.model, question: payload.question, answer, status: 'complete', error: null }];
  controller.enqueue(encoder.encode('data: ' + JSON.stringify({ turn: turns[0] }) + '\n\n'));
  controller.close();
  await waitFor(() => {
    const partial = screen.getByText(/^你好，很/).textContent!;
    expect(answer.startsWith(partial)).toBe(true);
    expect(partial).not.toBe(answer);
  });
  await screen.findByText(answer, {}, { timeout: 2_000 });
  const saved = await screen.findByRole('button', { name: '你好' });
  fireEvent.click(screen.getByRole('button', { name: '新对话' }));
  expect(screen.queryByText(answer)).toBeNull();
  fireEvent.click(saved);
  await screen.findByText(answer);
  expect(requests.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
});

it('queues picked or dropped attachments and sends a dropped PDF without a text prompt', async () => {
  localStorage.setItem('token', 'test-session');
  const profile = { id: 1, username: 'test' } as NonNullable<ReturnType<typeof useAuthStore.getState>['user']>;
  useAuthStore.setState({ user: profile, isAuthenticated: true, isLoading: false });
  let uploaded: FormData | undefined;
  const requests = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/api/chat/models') return Response.json([{ id: 'test-model', name: 'test-model' }]);
    if (path === '/api/auth/me') return Response.json(profile);
    if (options?.method === 'POST') {
      uploaded = options.body as FormData;
      return Response.json({ id: uploaded.get('requestId'), model: 'test-model', question: '', answer: '已读',
        status: 'complete', error: null, attachments: [{ name: 'notes.pdf', kind: 'document' }] });
    }
    return Response.json([]);
  });
  vi.stubGlobal('fetch', requests);
  const { container } = render(<MemoryRouter><ChatPage /></MemoryRouter>);
  await screen.findByRole('option', { name: 'test-model' });
  expect(screen.getByRole('button', { name: '添加图片或文档' })).toBeTruthy();
  const picker = container.querySelector<HTMLInputElement>('input[type=file]')!;
  fireEvent.change(picker, { target: { files: [new File(['image'], 'draft.png', { type: 'image/png' })] } });
  expect(screen.getByText('请选择支持看图的模型')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '移除 draft.png' }));
  const chat = screen.getByRole('region', { name: '聊天区' });
  const dataTransfer = { types: ['Files'], files: [new File(['document'], 'notes.pdf', { type: 'application/pdf' })] };
  fireEvent.dragEnter(chat, { dataTransfer });
  expect(screen.getByText('松开鼠标添加附件')).toBeTruthy();
  expect(fireEvent.drop(chat, { dataTransfer })).toBe(false);
  expect(screen.queryByText('松开鼠标添加附件')).toBeNull();
  expect(screen.getByText('notes.pdf')).toBeTruthy();
  expect(uploaded).toBeUndefined();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '发送消息' })); });
  expect(uploaded?.get('question')).toBe('');
  expect((uploaded?.get('attachments') as File).name).toBe('notes.pdf');
});

async function imageChat() {
  localStorage.setItem('token', 'chat-session');
  const profile = { id: 1, username: 'test' } as NonNullable<ReturnType<typeof useAuthStore.getState>['user']>;
  useAuthStore.setState({ user: profile, isAuthenticated: true, isLoading: false });
  const sent: FormData[] = [];
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => {
    if (path === '/api/chat/models') return Response.json([{ id: 'vision', name: 'vision', imageInput: true }]);
    if (path === '/api/auth/me') return Response.json(profile);
    if (options?.method === 'POST') {
      const payload = options.body as FormData;
      sent.push(payload);
      return Response.json({ id: payload.get('requestId'), model: 'vision', question: '', answer: 'ok', status: 'complete' });
    }
    return Response.json([]);
  });
  const { container } = render(<MemoryRouter><ChatPage /></MemoryRouter>);
  await screen.findByRole('option', { name: 'vision' });
  const picker = container.querySelector<HTMLInputElement>('input[type=file]')!;
  const source = new File(['original'], 'original.png', { type: 'image/png' });
  Object.defineProperty(source, 'size', { value: 500 * 1024 ** 2 });
  const jpg = new File(['jpeg'], 'original.jpg', { type: 'image/jpeg' });
  let done!: () => void;
  const compress = vi.spyOn(normalization, 'normalizeImageFile').mockImplementation(() => new Promise(resolve => {
    done = () => resolve({ blob: jpg, file: jpg, dataUrl: '', width: 2560, height: 1920, wasHeic: false });
  }));
  return { picker, sent, source, compress, finish: () => act(async () => done()) };
}

it('waits for large chat pictures and preserves mixed attachment order, small images and documents', async () => {
  const { picker, source, sent, compress, finish } = await imageChat();
  const small = new File(['small'], 'small.webp', { type: 'image/webp' });
  const pdf = new File(['document'], 'notes.pdf', { type: 'application/pdf' });
  fireEvent.change(screen.getByRole('textbox', { name: '消息' }), { target: { value: '看图' } });
  fireEvent.change(picker, { target: { files: [small, source, pdf] } });
  expect(compress).toHaveBeenCalledTimes(1);
  expect(compress).toHaveBeenCalledWith(source, normalization.referenceImageOptions());
  expect(picker.disabled).toBe(true);
  fireEvent.submit(picker.form!);
  expect(sent).toHaveLength(0);
  await finish();
  expect(picker.disabled).toBe(false);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '发送消息' })); });
  expect(sent[0].getAll('attachments').map(file => (file as File).name)).toEqual(['small.webp', 'original.jpg', 'notes.pdf']);
});

it('rejects oversized chat pictures before decoding and never attaches a late upload to a new conversation', async () => {
  const { picker, source, compress, finish } = await imageChat();
  const tooLarge = new File(['large'], 'too-large.png', { type: 'image/png' });
  Object.defineProperty(tooLarge, 'size', { value: source.size + 1 });
  const chat = screen.getByRole('region', { name: '聊天区' });
  fireEvent.drop(chat, { dataTransfer: { types: ['Files'], files: [source, tooLarge] } });
  expect(compress).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toContain('500 MB');
  fireEvent.drop(chat, { dataTransfer: { types: ['Files'], files: [source] } });
  expect(compress).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '新对话' }));
  expect(picker.disabled).toBe(false);
  await finish();
  expect(screen.queryByText('original.jpg')).toBeNull();
});
