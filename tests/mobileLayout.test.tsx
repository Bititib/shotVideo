// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import Layout from '../client/src/components/Layout';
import ImageGenPage from '../client/src/pages/analysis/ImageGenPage';
import VideoPage from '../client/src/pages/analysis/VideoPage';
import { useAuthStore } from '../client/src/stores/authStore';

const mocks = vi.hoisted(() => ({
  phone: true,
  publicSettings: vi.fn(),
  imageModels: vi.fn(),
  videoModels: vi.fn(),
}));

vi.mock('../client/src/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => mocks.phone }));
vi.mock('../client/src/api/admin', () => ({
  getPublicSettings: mocks.publicSettings,
  adminApi: {},
}));
vi.mock('../client/src/api/imageGen', async (original) => ({
  ...(await original<any>()),
  fetchImageModels: mocks.imageModels,
  getCachedImageModels: () => [
    { id: 'gpt-image-2', name: 'GPT Image 2', available: true, maxReferenceImages: 2, rate: 0.5 },
  ],
  generateImage: vi.fn(() => new AbortController()),
}));
vi.mock('../client/src/api/video', () => ({
  fetchVideoModels: mocks.videoModels,
  getCachedVideoModels: () => [
    {
      id: 'seedance-2.0-720p',
      name: 'Seedance 2.0',
      description: '测试视频模型',
      available: true,
      allowedSeconds: [5, 10],
      rates: { '720p': 1 },
    },
  ],
  generateVideo: vi.fn(() => new AbortController()),
}));
vi.mock('../client/src/api/content', () => ({
  contentApi: { getMyContents: vi.fn().mockResolvedValue({ items: [], total: 0 }) },
}));
vi.mock('../client/src/hooks/useVideoQuote', () => ({
  useVideoQuote: () => ({ quote: { cost: 5, billingType: 'per_second', rate: 1, seconds: 5 }, loading: false, refresh: vi.fn() }),
}));
vi.mock('../client/src/hooks/useAuthGuard', () => ({ useAuthGuard: () => () => true }));
vi.mock('../client/src/components/FaceProcessingModal', () => ({ default: () => null }));
vi.mock('../client/src/components/ImageSlicerModal', () => ({ default: () => null }));
vi.mock('../client/src/utils/idb', () => ({ getAssets: async () => [], saveAsset: vi.fn(), deleteAsset: vi.fn() }));
vi.mock('../client/src/utils/smartAssetLibrary', () => ({ loadSmartLibrary: async () => ({ entries: [], warning: '' }) }));

const initialAuth = useAuthStore.getState();

beforeEach(() => {
  mocks.phone = true;
  mocks.publicSettings.mockResolvedValue({ contact_wechat: 'lingxu_help', contact_qq: '123456' });
  mocks.imageModels.mockResolvedValue([
    { id: 'gpt-image-2', name: 'GPT Image 2', available: true, maxReferenceImages: 2, rate: 0.5 },
  ]);
  mocks.videoModels.mockResolvedValue([
    {
      id: 'seedance-2.0-720p',
      name: 'Seedance 2.0',
      description: '测试视频模型',
      available: true,
      allowedSeconds: [5, 10],
      rates: { '720p': 1 },
    },
  ]);
  useAuthStore.setState({
    user: {
      id: 1,
      username: 'tester',
      email: 'tester@example.com',
      balance: 88.5,
      role: 'admin',
      usedToday: 2,
      tier: { id: 1, name: 'pro', displayName: 'PRO', dailyQuota: 50 },
      org: { id: 9, name: '测试团队', balance: 100 },
    } as any,
    isAuthenticated: true,
    isLoading: false,
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
});

afterEach(() => {
  cleanup();
  useAuthStore.setState(initialAuth);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Mobile Layout & Portal Popovers', () => {
  it('shows mobile bottom navigation on browse routes and auto-hides on bottom-composer workspaces', () => {
    const { unmount } = render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/" element={<div>探索页</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByRole('navigation', { name: '移动端快捷导航' })).toBeInTheDocument();
    unmount();

    for (const route of ['/app/video', '/app/image-gen', '/app/comic-drama', '/app/tts', '/app/music', '/app/chat']) {
      const view = render(
        <MemoryRouter initialEntries={[route]}>
          <Routes>
            <Route element={<Layout />}>
              <Route path={route} element={<div>工作台</div>} />
            </Route>
          </Routes>
        </MemoryRouter>
      );
      expect(screen.queryByRole('navigation', { name: '移动端快捷导航' })).toBeNull();
      view.unmount();
    }
  });

  it('opens mobile slide-out drawer with full account/admin/plugin links and closes on Escape', async () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/" element={<div>探索页</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: '打开导航菜单' }));
    const dialog = await screen.findByRole('dialog', { name: '主导航菜单' });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText('开发者 API 密钥')).toBeInTheDocument();
    expect(screen.getByText('插件下载')).toBeInTheDocument();
    expect(screen.getByText('管理后台')).toBeInTheDocument();
    expect(screen.getByText('余额 ¥88.50')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '主导航菜单' })).toBeNull());
  });

  it('renders ImageGenPage quality settings popover via portal into document.body and closes on Escape', async () => {
    render(
      <MemoryRouter initialEntries={['/app/image-gen']}>
        <ImageGenPage />
      </MemoryRouter>
    );

    const trigger = screen.getByRole('button', { name: '画质设置' });
    expect(screen.queryByRole('dialog', { name: '画质设置面板' })).toBeNull();

    fireEvent.click(trigger);
    const popover = await screen.findByRole('dialog', { name: '画质设置面板' });
    expect(popover.parentElement).toBe(document.body);
    expect(screen.getByLabelText('输出画质')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '画质设置面板' })).toBeNull());
  });

  it('renders VideoPage CustomSelect menu via portal into document.body and updates selection', async () => {
    render(
      <MemoryRouter initialEntries={['/app/video']}>
        <VideoPage />
      </MemoryRouter>
    );

    const ratioBtn = await screen.findByRole('button', { name: '16:9' });
    fireEvent.click(ratioBtn);

    const verticalOption = await screen.findByRole('button', { name: '9:16' });
    expect(verticalOption.closest('div')?.parentElement).toBe(document.body);

    fireEvent.click(verticalOption);
    await waitFor(() => expect(screen.getByRole('button', { name: '9:16' })).toBeInTheDocument());
  });
});
