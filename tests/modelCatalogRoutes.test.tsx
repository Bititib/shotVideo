// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
const mocks = vi.hoisted(() => ({
  settings: vi.fn(), publicModels: vi.fn(), standardModels: vi.fn(), privateModels: vi.fn(),
  successRates: vi.fn(), tokens: vi.fn(), docs: vi.fn(),
}));
const auth = vi.hoisted(() => ({ user: null as any, isAuthenticated: false, isLoading: false, showLoginModal: false,
  checkAuth: vi.fn(), openLoginModal: vi.fn(), closeLoginModal: vi.fn(), logout: vi.fn(), login: vi.fn(), register: vi.fn() }));
vi.mock('../client/src/stores/authStore', () => ({ useAuthStore: (selector?: any) => selector ? selector(auth) : auth }));
vi.mock('../client/src/api/admin', () => ({ getPublicSettings: mocks.settings }));
vi.mock('../client/src/api/developer', () => ({ developerApi: {
  getPublicModels: mocks.publicModels, getStandardModels: mocks.standardModels, getModels: mocks.privateModels,
  getModelSuccessRates: mocks.successRates,
} }));
vi.mock('../client/src/api/video', () => ({
  getCachedVideoModels: () => [],
  fetchVideoModels: async () => [{ id: 'studio-video', name: '示例视频模型', available: true, allowedSeconds: [5] }],
}));
vi.mock('../client/src/api/imageGen', () => ({
  getCachedImageModels: () => [], fetchImageModels: async () => [], imageReferenceLimit: () => 0,
}));
vi.mock('../client/src/api/analysis', () => ({
  getCachedTtsModels: () => [], getCachedAnalysisModels: () => [],
  analysisApi: { getTtsModels: async () => [], getAvailableModels: async () => [] },
}));
vi.mock('../client/src/api/showcase', () => ({ showcaseApi: { list: async () => ({ works: [] }) } }));
vi.mock('../client/src/api/skills', () => ({ skillsApi: { list: async () => ({ publicSkills: [], mySkills: [] }) } }));
vi.mock('../client/src/api/tokens', () => ({ tokensApi: { getTokens: mocks.tokens } }));
vi.mock('../client/src/pages/DocsPage', () => ({ default: () => { mocks.docs(); return <h2>接口文档内容</h2>; } }));
import App from '../client/src/App';

function Location() { const location = useLocation(); return <output aria-label="当前页面地址">{location.pathname + location.search}</output>; }
function open(url: string) { render(<MemoryRouter initialEntries={[url]}><App /><Location /></MemoryRouter>); }
beforeEach(() => {
  vi.clearAllMocks(); auth.user = null; auth.isAuthenticated = false;
  mocks.settings.mockResolvedValue({}); mocks.tokens.mockResolvedValue({ items: [], total: 0 });
  mocks.successRates.mockResolvedValue({ window: '24h', models: {} });
  const catalog = { token: null, checkedAt: '2026-10-31T10:00:00Z', items: [{
    id: 'ZH-TTseadanco2.5-480', canonicalId: 'ZH-TTseadanco2.5-480', name: 'TT 480P API', description: '支持视频 API',
    kinds: ['video'], endpoints: ['/v1/videos'], available: true, limits: null, health: null,
    pricing: { currency: 'CNY', billing_type: 'per_second', unit: 'second', unit_price: .28, output_unit_price: 0, resolution_prices: { '480p': .28 } },
  }] };
  mocks.standardModels.mockResolvedValue(catalog);
  // Exercise the visitor view even if a catalog response inadvertently includes a price.
  mocks.publicModels.mockResolvedValue(catalog);
});
afterEach(cleanup);

function expectNoAccountRequests() {
  expect(mocks.standardModels).not.toHaveBeenCalled();
  expect(mocks.tokens).not.toHaveBeenCalled();
  expect(mocks.privateModels).not.toHaveBeenCalled();
  expect(auth.openLoginModal).not.toHaveBeenCalled();
}

describe('studio model hub routes', () => {
  it.each(['/app/models', '/models'])('opens %s as a public model hub without loading docs or private keys', async url => {
    open(url);
    expect(await screen.findByRole('heading', { name: '模型广场', level: 1 })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: '示例视频模型' })).toBeInTheDocument();
    expect(mocks.successRates).toHaveBeenCalledWith('24h', expect.any(AbortSignal));
    expect(screen.getByLabelText('当前页面地址')).toHaveTextContent(/^\/app\/models$/);
    expect(within(screen.getByLabelText('主导航')).getByRole('link', { name: '模型' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('table', { name: 'API 模型列表' })).not.toBeInTheDocument();
    expect(mocks.publicModels).not.toHaveBeenCalled();
    expect(mocks.docs).not.toHaveBeenCalled();
    expectNoAccountRequests();
    fireEvent.click(screen.getByRole('button', { name: '立即登录' }));
    expect(auth.openLoginModal).toHaveBeenCalledWith('/app/models');
  });

  it.each(['desktop', 'mobile'])('navigates from the %s homepage to the hub and its API models tab', async layout => {
    open('/');
    if (layout === 'mobile') {
      fireEvent.click(await screen.findByRole('button', { name: '打开导航菜单' }));
    }
    const navigation = await screen.findByRole('complementary', { name: layout === 'mobile' ? '' : '主导航' });
    const link = within(navigation).getByRole('link', { name: '模型' });
    expect(link).toHaveAttribute('href', '/app/models');
    fireEvent.click(link);
    expect(await screen.findByRole('heading', { name: '模型广场', level: 1 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: '开发者 API 模型' }));
    expect(await screen.findByRole('heading', { name: 'TT 480P API' })).toBeInTheDocument();
    expect(screen.getByLabelText('当前页面地址')).toHaveTextContent('/app/docs?tab=models');
    expect(screen.getByRole('table', { name: 'API 模型列表' })).toHaveTextContent('登录后可见');
    expectNoAccountRequests();
  });
});

describe('standalone public API model catalog routes', () => {
  it('shows visitors the independent API catalog without loading docs, prices or private keys', async () => {
    open('/app/api-models');
    expect(await screen.findByRole('heading', { name: '模型列表', level: 1 })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'TT 480P API' })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'API 模型列表' })).toHaveTextContent('登录后可见');
    expect(screen.getByRole('table', { name: 'API 模型列表' })).not.toHaveTextContent('0.28');
    expect(mocks.publicModels).toHaveBeenCalled();
    expect(screen.getByLabelText('当前页面地址')).toHaveTextContent('/app/api-models');
    expect(screen.queryByRole('heading', { name: 'API 文档' })).not.toBeInTheDocument();
    expect(mocks.docs).not.toHaveBeenCalled();
    expectNoAccountRequests();
    fireEvent.click(screen.getByRole('button', { name: '登录后查看价格' }));
    expect(auth.openLoginModal).toHaveBeenCalledTimes(1);
  });
  it('retains the old docs model tab and links it to the independent page', async () => {
    open('/app/docs?tab=models');
    expect(await screen.findByRole('heading', { name: 'API 文档' })).toBeInTheDocument();
    expect(await screen.findByRole('table', { name: 'API 模型列表' })).toBeInTheDocument();
    const link = screen.getByRole('link', { name: '独立查看模型列表' });
    expect(link).toHaveAttribute('href', '/app/api-models');
    fireEvent.click(link);
    expect(await screen.findByRole('heading', { name: '模型列表', level: 1 })).toBeInTheDocument();
    expect(await screen.findByRole('table', { name: 'API 模型列表' })).toHaveTextContent('登录后可见');
    expect(screen.getByLabelText('当前页面地址')).toHaveTextContent('/app/api-models');
    expectNoAccountRequests();
  });
  it('provides a working return link to interface documentation', async () => {
    open('/app/api-models'); await screen.findByRole('heading', { name: '模型列表', level: 1 });
    fireEvent.click(screen.getByRole('link', { name: '接口文档' }));
    expect(await screen.findByRole('heading', { name: 'API 文档' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: '接口文档内容' })).toBeInTheDocument();
    expect(screen.getByLabelText('当前页面地址')).toHaveTextContent('/app/docs?tab=docs');
  });
  it('allows an authenticated account without an API key to use the standalone public catalog', async () => {
    auth.user = { id: 1, username: 'new-user', hasActiveApiKey: false }; auth.isAuthenticated = true;
    open('/app/api-models');
    expect(await screen.findByRole('heading', { name: 'TT 480P API' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '当前 API Key' })).toHaveValue('');
    expect(screen.getByRole('table', { name: 'API 模型列表' })).toHaveTextContent('¥0.28 / 秒');
    expect(screen.getByRole('link', { name: '管理 API Key' })).toHaveAttribute('href', '/app/profile');
    expect(mocks.tokens).toHaveBeenCalled();
    expect(mocks.standardModels).toHaveBeenCalled();
    expect(mocks.publicModels).not.toHaveBeenCalled();
    expect(mocks.privateModels).not.toHaveBeenCalled(); expect(auth.openLoginModal).not.toHaveBeenCalled();
  });
});
