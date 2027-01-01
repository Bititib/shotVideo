import React, { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  Building2,
  Clapperboard,
  Code2,
  Compass,
  Cpu,
  Download,
  Flame,
  Film,
  FolderOpen,
  Layers3,
  LogIn,
  LogOut,
  Menu,
  MessageCircle,
  Moon,
  Repeat2,
  Shield,
  ShoppingBag,
  Sparkles,
  Sun,
  User,
  X,
  Zap,
} from 'lucide-react';
import BrandMark from './BrandMark';
import MascotPet, { loadMascotPetVisible, saveMascotPetVisible } from './MascotPet';
import { useAuthStore } from '../stores/authStore';
import { useThemeStore } from '../stores/themeStore';
import { getPublicSettings } from '../api/admin';

type RailItem = {
  id: string;
  to: string;
  label: string;
  icon: typeof Compass;
  matchPaths: string[];
  exact?: boolean;
};

const RAIL_ITEMS: RailItem[] = [
  {
    id: 'explore',
    to: '/',
    label: '探索',
    icon: Compass,
    matchPaths: ['/', '/app'],
    exact: true,
  },
  {
    id: 'community',
    to: '/app/community',
    label: '社区',
    icon: Flame,
    matchPaths: ['/app/community'],
  },
  {
    id: 'studio',
    to: '/app/video',
    label: '生成',
    icon: Sparkles,
    matchPaths: ['/app/video', '/app/image-gen', '/app/video-batch', '/app/music', '/app/chat'],
  },
  {
    id: 'models',
    to: '/app/models',
    label: '模型',
    icon: Cpu,
    matchPaths: ['/app/models'],
  },
  {
    id: 'clone',
    to: '/app/video-reconstruction',
    label: '复刻',
    icon: Repeat2,
    matchPaths: ['/app/video-reconstruction'],
  },
  {
    id: 'canvas',
    to: '/app/canvas',
    label: '画布',
    icon: Layers3,
    matchPaths: ['/app/canvas'],
  },
  {
    id: 'drama',
    to: '/app/comic-drama',
    label: '漫剧',
    icon: Clapperboard,
    matchPaths: ['/app/comic-drama'],
  },
  {
    id: 'ecom',
    to: '/app/ecom-hub',
    label: '电商',
    icon: ShoppingBag,
    matchPaths: [
      '/app/ecom-hub',
      '/app/general',
      '/app/ecommerce',
      '/app/image',
      '/app/tts',
      '/app/copywriting',
      '/app/account',
    ],
  },
  {
    id: 'skills',
    to: '/app/skills',
    label: 'Skill',
    icon: Zap,
    matchPaths: ['/app/skills'],
  },
];

const PREDICTION_ITEM: RailItem = {
  id: 'predictions', to: '/app/predictions', label: 'AI 试映', icon: Film, matchPaths: ['/app/predictions'],
};

const STUDIO_SWITCH_TABS = [
  { to: '/app/video', label: '视频生成' },
  { to: '/app/image-gen', label: '图片生成' },
  { to: '/app/video-batch', label: '批量视频' },
  { to: '/app/music', label: '音乐生成' },
  { to: '/app/chat', label: '大模型对话' },
];

const MOBILE_BOTTOM_TABS: Array<{
  id: string;
  to: string;
  label: string;
  icon: typeof Compass;
  matchPaths: string[];
  exact?: boolean;
}> = [
  { id: 'explore', to: '/', label: '探索', icon: Compass, matchPaths: ['/', '/app'], exact: true },
  {
    id: 'studio',
    to: '/app/video',
    label: '生成',
    icon: Sparkles,
    matchPaths: ['/app/video', '/app/image-gen', '/app/video-batch', '/app/music', '/app/chat'],
  },
  { id: 'clone', to: '/app/video-reconstruction', label: '复刻', icon: Repeat2, matchPaths: ['/app/video-reconstruction'] },
  { id: 'canvas', to: '/app/canvas', label: '画布', icon: Layers3, matchPaths: ['/app/canvas'] },
];

const MOBILE_HIDE_BOTTOM_NAV_PREFIXES = [
  '/app/video',
  '/app/image-gen',
  '/app/tts',
  '/app/comic-drama',
  '/app/canvas',
  '/app/music',
  '/app/chat',
];

const TOOLS_SWITCH_TABS = [
  { to: '/app/ecom-hub', label: '电商中心' },
  { to: '/app/general', label: '通用视频分析' },
  { to: '/app/ecommerce', label: '带货视频分析' },
  { to: '/app/image', label: '图片逆向' },
  { to: '/app/tts', label: '语音合成' },
  { to: '/app/copywriting', label: '电商文案' },
  { to: '/app/account', label: '账号诊断' },
];

const ROUTE_PRELOADS: Record<string, () => Promise<unknown>> = {
  '/': () => import('../pages/ExploreHubPage'),
  '/app/video': () => import('../pages/analysis/VideoPage'),
  '/app/image-gen': () => import('../pages/analysis/ImageGenPage'),
  '/app/video-batch': () => import('../pages/analysis/VideoBatchPage'),
  '/app/music': () => import('../pages/analysis/MusicPage'),
  '/app/chat': () => import('../pages/ChatPage'),
  '/app/plugins': () => import('../pages/PluginDownloadPage'),
  '/app/models': () => import('../pages/ModelHubPage'),
  '/app/video-reconstruction': () => import('../pages/analysis/VideoReconstructionPage'),
  '/app/canvas': () => import('../pages/CanvasPage'),
  '/app/comic-drama': () => import('../pages/analysis/ComicDramaPage'),
  '/app/ecom-hub': () => import('../pages/EcommerceHubPage'),
  '/app/skills': () => import('../pages/SkillsPage'),
  '/app/community': () => import('../pages/CommunityPage'),
  '/app/history': () => import('../pages/analysis/HistoryPage'),
  '/app/docs': () => import('../pages/DeveloperPage'),
};

const preloadedRoutes = new Set<string>();
function preloadRoute(to: string) {
  if (preloadedRoutes.has(to)) return;
  const loader = ROUTE_PRELOADS[to];
  if (!loader) return;
  preloadedRoutes.add(to);
  void loader().catch(() => { preloadedRoutes.delete(to); });
}

export default function Layout({ children }: { children?: React.ReactNode }) {
  const { user, isAuthenticated, logout, openLoginModal } = useAuthStore();
  const visibleRail = user?.predictionAccess ? [...RAIL_ITEMS, PREDICTION_ITEM] : RAIL_ITEMS;
  const { theme, toggleTheme } = useThemeStore();
  const navigate = useNavigate();
  const location = useLocation();

  const [contactInfo, setContactInfo] = useState<Record<string, string>>({});
  const [showContact, setShowContact] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [userPopoverOpen, setUserPopoverOpen] = useState(false);
  const [petVisible, setPetVisible] = useState<boolean>(() => loadMascotPetVisible());
  const togglePet = (next?: boolean) => {
    setPetVisible((prev) => {
      const value = typeof next === 'boolean' ? next : !prev;
      saveMascotPetVisible(value);
      return value;
    });
  };

  useEffect(() => {
    getPublicSettings().then(setContactInfo).catch(() => {});
  }, []);

  useEffect(() => {
    setMobileNavOpen(false);
    setUserPopoverOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!userPopoverOpen) return;
    const close = () => setUserPopoverOpen(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [userPopoverOpen]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileNavOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [mobileNavOpen]);

  const handleLogout = () => {
    setMobileNavOpen(false);
    setUserPopoverOpen(false);
    logout();
    navigate('/');
  };

  const isRailItemActive = (item: RailItem) => {
    if (item.exact) {
      return item.matchPaths.includes(location.pathname);
    }
    return item.matchPaths.some(
      (p) => location.pathname === p || location.pathname.startsWith(p + '/')
    );
  };

  const isStudioSubpage = STUDIO_SWITCH_TABS.some(
    (t) => location.pathname === t.to || location.pathname.startsWith(t.to + '/')
  );
  const isToolSubpage = TOOLS_SWITCH_TABS.some(
    (t) => location.pathname === t.to || location.pathname.startsWith(t.to + '/')
  );
  const activeTopTabs = isStudioSubpage ? STUDIO_SWITCH_TABS : isToolSubpage ? TOOLS_SWITCH_TABS : null;
  const hideMobileBottomNav = MOBILE_HIDE_BOTTOM_NAV_PREFIXES.some(
    (p) => location.pathname === p || location.pathname.startsWith(p + '/')
  );
  const isAssetsActive =
    location.pathname.startsWith('/app/works') || location.pathname.startsWith('/app/history');

  const openAssets = () => {
    setMobileNavOpen(false);
    if (!isAuthenticated) {
      openLoginModal('/app/works');
      return;
    }
    navigate('/app/works');
  };

  const handleRechargeClick = () => {
    setMobileNavOpen(false);
    setUserPopoverOpen(false);
    if (contactInfo.contact_wechat || contactInfo.contact_qq) {
      setShowContact(true);
      localStorage.removeItem('hide_contact');
    } else {
      navigate('/app/profile');
    }
  };

  const userInitial = (user?.username || user?.email || 'U')[0].toUpperCase();

  return (
    <div className="earth-app-shell lx-bg min-h-dvh md:h-screen md:overflow-hidden flex flex-col md:flex-row relative transition-colors duration-200">
      {/* ── Mobile Top Bar ── */}
      <header className="md:hidden sticky top-0 z-40 min-h-[52px] pt-[env(safe-area-inset-top)] flex items-center justify-between px-3 border-b lx-border bg-[var(--lx-rail)]/95 backdrop-blur-md shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            aria-label="打开导航菜单"
            aria-expanded={mobileNavOpen}
            onClick={() => setMobileNavOpen(true)}
            className="w-9 h-9 rounded-xl lx-pill flex items-center justify-center shrink-0"
          >
            <Menu className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => navigate('/')}
            className="flex items-center gap-2 min-w-0"
          >
            <div className="w-7 h-7 rounded-lg flex items-center justify-center bg-indigo-500/15 border lx-border shrink-0">
              <BrandMark size={20} />
            </div>
            <span className="text-sm font-semibold truncate">灵序 AI</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={toggleTheme}
            aria-label="切换深浅色主题"
            className="w-8 h-8 rounded-xl lx-pill flex items-center justify-center"
          >
            {theme === 'dark' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>
          {isAuthenticated ? (
            <button
              type="button"
              onClick={() => navigate('/app/profile')}
              aria-label="个人中心"
              className="w-8 h-8 rounded-full bg-gradient-to-br from-indigo-500 to-purple-600 text-white text-xs font-bold flex items-center justify-center"
            >
              {userInitial}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => openLoginModal()}
              className="lx-send-btn px-3 py-1.5 rounded-full text-xs font-semibold"
            >
              登录
            </button>
          )}
        </div>
      </header>

      {/* ── Mobile Slide-Out Drawer ── */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-50 md:hidden flex"
          role="dialog"
          aria-modal="true"
          aria-label="主导航菜单"
        >
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-xs"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-10 w-72 max-w-[84vw] h-full lx-rail border-r lx-border px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] flex flex-col justify-between gap-3">
            <div className="space-y-3.5 overflow-y-auto min-h-0 pr-0.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl flex items-center justify-center bg-indigo-500/15 border lx-border">
                    <BrandMark size={26} />
                  </div>
                  <span className="font-semibold text-sm">灵序 AI</span>
                </div>
                <button
                  type="button"
                  aria-label="关闭导航菜单"
                  onClick={() => setMobileNavOpen(false)}
                  className="w-8 h-8 rounded-lg lx-pill flex items-center justify-center"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <nav className="flex flex-col gap-0.5" aria-label="移动主导航">
                {visibleRail.map((item) => {
                  const active = isRailItemActive(item);
                  return (
                    <NavLink
                      key={item.id}
                      to={item.to}
                      className={`px-3 py-2.5 rounded-xl flex items-center gap-3 text-xs ${
                        active ? 'lx-nav-btn is-active' : 'lx-nav-btn'
                      }`}
                    >
                      <item.icon className="w-4 h-4 shrink-0" />
                      <span>{item.label}</span>
                    </NavLink>
                  );
                })}
                <button
                  type="button"
                  onClick={openAssets}
                  className={`px-3 py-2.5 rounded-xl flex items-center gap-3 text-xs text-left ${
                    isAssetsActive ? 'lx-nav-btn is-active' : 'lx-nav-btn'
                  }`}
                >
                  <FolderOpen className="w-4 h-4 shrink-0" />
                  <span>我的资产库</span>
                </button>
              </nav>

              {isAuthenticated && (
                <div className="pt-2.5 border-t lx-border space-y-0.5 text-xs">
                  <NavLink
                    to="/app/profile"
                    className="w-full px-3 py-2 rounded-xl lx-nav-btn flex items-center gap-2.5"
                  >
                    <User className="w-4 h-4 shrink-0" />
                    <span>个人中心与账单</span>
                  </NavLink>
                  <NavLink
                    to="/app/docs"
                    className="w-full px-3 py-2 rounded-xl lx-nav-btn flex items-center gap-2.5"
                  >
                    <Code2 className="w-4 h-4 shrink-0" />
                    <span>开发者 API 密钥</span>
                  </NavLink>
                  <NavLink
                    to="/app/plugins"
                    className="w-full px-3 py-2 rounded-xl lx-nav-btn flex items-center gap-2.5"
                  >
                    <Download className="w-4 h-4 shrink-0" />
                    <span>插件下载</span>
                  </NavLink>
                  {(user?.role === 'admin' || user?.role === 'super_admin') && (
                    <NavLink
                      to="/admin"
                      className="w-full px-3 py-2 rounded-xl lx-nav-btn flex items-center gap-2.5 text-amber-400"
                    >
                      <Shield className="w-4 h-4 shrink-0" />
                      <span>管理后台</span>
                    </NavLink>
                  )}
                  {user?.org && (user?.role === 'org_owner' || user?.role === 'org_admin') && (
                    <NavLink
                      to="/org"
                      className="w-full px-3 py-2 rounded-xl lx-nav-btn flex items-center gap-2.5 text-teal-400"
                    >
                      <Building2 className="w-4 h-4 shrink-0" />
                      <span>团队管理</span>
                    </NavLink>
                  )}
                  {(contactInfo.contact_wechat || contactInfo.contact_qq) && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileNavOpen(false);
                        setShowContact(true);
                        localStorage.removeItem('hide_contact');
                      }}
                      className="w-full px-3 py-2 rounded-xl lx-nav-btn flex items-center gap-2.5 text-left"
                    >
                      <MessageCircle className="w-4 h-4 shrink-0" />
                      <span>在线客服与充值</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="pt-3 border-t lx-border space-y-2.5 text-xs shrink-0">
              {isAuthenticated ? (
                <>
                  <div className="rounded-xl p-2.5 lx-pill flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-medium text-xs">{user?.username || user?.email}</div>
                      <div className="text-emerald-400 font-semibold tabular-nums text-[11px] mt-0.5">
                        余额 ¥{user?.balance?.toFixed(2) ?? '0.00'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleRechargeClick}
                      className="lx-send-btn px-3 py-1 rounded-full text-[11px] font-semibold shrink-0"
                    >
                      充值
                    </button>
                  </div>
                  {user?.tier && user.tier.dailyQuota !== -1 && (
                    <div className="space-y-1 px-1">
                      <div className="flex justify-between text-[11px] lx-muted">
                        <span>今日用量</span>
                        <span className="tabular-nums">
                          {user.usedToday} / {user.tier.dailyQuota}
                        </span>
                      </div>
                      <div className="w-full h-1.5 rounded-full lx-pill overflow-hidden">
                        <div
                          className="h-full bg-indigo-500 rounded-full transition-all"
                          style={{
                            width: `${Math.min(100, (user.usedToday / user.tier.dailyQuota) * 100)}%`,
                          }}
                        />
                      </div>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="w-full px-3 py-2 rounded-xl text-rose-400 hover:bg-rose-500/10 flex items-center justify-center gap-2 transition-colors"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>退出登录</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setMobileNavOpen(false);
                    openLoginModal();
                  }}
                  className="lx-send-btn w-full py-2.5 rounded-xl font-semibold flex items-center justify-center gap-1.5"
                >
                  <LogIn className="w-4 h-4" />
                  <span>登录 / 注册</span>
                </button>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* ── Desktop Fixed 72px Viewport Icon Rail ── */}
      <aside
        className="hidden md:flex lx-rail w-[72px] h-full shrink-0 border-r lx-border flex-col items-center justify-between py-3.5 z-30 select-none"
        aria-label="主导航"
      >
        <div className="flex flex-col items-center gap-2.5 w-full px-2 min-h-0">
          <button
            type="button"
            onClick={() => navigate('/')}
            onDoubleClick={() => togglePet(true)}
            title={petVisible ? '灵序 AI · 首页' : '灵序 AI · 首页（双击召唤灵序小宠）'}
            className="w-10 h-10 shrink-0 rounded-2xl overflow-hidden flex items-center justify-center bg-gradient-to-br from-indigo-500/20 to-purple-500/20 border lx-border cursor-pointer hover:scale-105 transition-transform"
          >
            <BrandMark size={30} />
          </button>

          <nav className="flex flex-col items-center gap-0.5 w-full overflow-y-auto [&::-webkit-scrollbar]:hidden">
            {visibleRail.map((item) => {
              const active = isRailItemActive(item);
              return (
                <NavLink
                  key={item.id}
                  to={item.to}
                  onMouseEnter={() => preloadRoute(item.to)}
                  onFocus={() => preloadRoute(item.to)}
                  className={`w-full py-1.5 rounded-xl flex flex-col items-center gap-0.5 text-[11px] leading-tight cursor-pointer ${
                    active ? 'lx-nav-btn is-active' : 'lx-nav-btn'
                  }`}
                >
                  <item.icon className="w-[18px] h-[18px] stroke-[1.8]" />
                  <span>{item.label}</span>
                </NavLink>
              );
            })}
          </nav>
        </div>

        {/* Bottom-Left Pinned Utilities & Personal Profile */}
        <div className="flex flex-col items-center gap-2 w-full px-2 shrink-0 relative">
          <button
            type="button"
            onClick={openAssets}
            className={`w-full py-1.5 rounded-xl flex flex-col items-center gap-0.5 text-xs cursor-pointer ${
              location.pathname.startsWith('/app/works') || location.pathname.startsWith('/app/history') ? 'lx-nav-btn is-active' : 'lx-nav-btn'
            }`}
          >
            <FolderOpen className="w-[19px] h-[19px] stroke-[1.8]" />
            <span>资产</span>
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            title={theme === 'dark' ? '切换为浅色主题' : '切换为深色主题'}
            aria-label="切换深浅色主题"
            className="w-8 h-8 rounded-xl lx-pill flex items-center justify-center cursor-pointer"
          >
            {theme === 'dark' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>

          <div className="w-8 border-t lx-border" />

          {/* Bottom-Left Personal Info Trigger */}
          {isAuthenticated ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setUserPopoverOpen((v) => !v);
              }}
              title="个人信息与账户"
              className="group flex flex-col items-center gap-1 py-1 w-full rounded-xl hover:bg-white/5 transition-colors cursor-pointer"
            >
              <div className="relative">
                <div className="w-9 h-9 rounded-full bg-gradient-to-br from-indigo-500 to-purple-600 text-white text-xs font-bold flex items-center justify-center border lx-border group-hover:ring-2 group-hover:ring-indigo-500/60 transition-all">
                  {userInitial}
                </div>
                <span
                  className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-400 ring-2"
                  style={{ '--tw-ring-color': 'var(--lx-rail)' } as React.CSSProperties}
                />
              </div>
              <span className="text-[11px] lx-muted group-hover:text-current">我的</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => openLoginModal()}
              title="登录 / 注册"
              className="group flex flex-col items-center gap-1 py-1 w-full rounded-xl hover:bg-white/5 transition-colors cursor-pointer"
            >
              <div className="w-9 h-9 rounded-full lx-pill border lx-border flex items-center justify-center group-hover:border-indigo-400/50 transition-colors">
                <User className="w-4 h-4" />
              </div>
              <span className="text-[11px] lx-muted group-hover:text-current">登录</span>
            </button>
          )}

          {/* Bottom-Left Personal Info Popover */}
          {isAuthenticated && userPopoverOpen && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="fixed left-[82px] bottom-4 z-50 w-64 rounded-2xl lx-composer p-4 space-y-3.5 text-xs"
            >
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-gradient-to-br from-indigo-500 to-purple-600 text-white text-sm font-bold flex items-center justify-center shrink-0">
                  {userInitial}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="font-semibold text-sm truncate">
                      {user?.username || user?.email}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-400 text-[10px] font-semibold shrink-0">
                      {user?.tier?.displayName || 'PRO'}
                    </span>
                  </div>
                  <div className="lx-muted truncate mt-0.5">{user?.email}</div>
                </div>
              </div>

              {/* Balance + Recharge */}
              <div className="rounded-xl p-3 lx-pill flex items-center justify-between">
                <div>
                  <div className="lx-muted text-[11px]">账户余额</div>
                  <div
                    className="text-sm font-semibold tabular-nums mt-0.5"
                    style={{ color: 'var(--lx-text)' }}
                  >
                    ¥{user?.balance?.toFixed(2) ?? '0.00'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleRechargeClick}
                  className="lx-send-btn px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                >
                  充值
                </button>
              </div>

              {/* Optional Per-User Quota Override Bar */}
              {user?.tier && user.tier.dailyQuota !== -1 && (
                <div className="space-y-1 px-0.5">
                  <div className="flex justify-between text-[11px] lx-muted">
                    <span>今日用量</span>
                    <span className="tabular-nums">
                      {user.usedToday} / {user.tier.dailyQuota}
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full lx-pill overflow-hidden">
                    <div
                      className="h-full bg-indigo-500 rounded-full transition-all"
                      style={{
                        width: `${Math.min(100, (user.usedToday / user.tier.dailyQuota) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Quick Actions */}
              <div className="space-y-0.5 pt-1 border-t lx-border">
                <NavLink
                  to="/app/profile"
                  className="w-full px-2.5 py-2 rounded-lg lx-nav-btn flex items-center justify-between"
                >
                  <span className="flex items-center gap-2">
                    <User className="w-3.5 h-3.5" />
                    个人中心与账单
                  </span>
                  <span className="opacity-50">→</span>
                </NavLink>

                <NavLink
                  to="/app/docs"
                  className="w-full px-2.5 py-2 rounded-lg lx-nav-btn flex items-center justify-between"
                >
                  <span className="flex items-center gap-2">
                    <Code2 className="w-3.5 h-3.5" />
                    开发者 API 密钥
                  </span>
                  <span className="opacity-50">→</span>
                </NavLink>

                <NavLink
                  to="/app/plugins"
                  className="w-full px-2.5 py-2 rounded-lg lx-nav-btn flex items-center justify-between"
                >
                  <span className="flex items-center gap-2">
                    <Download className="w-3.5 h-3.5" />
                    插件下载
                  </span>
                  <span className="opacity-50">→</span>
                </NavLink>

                {(user?.role === 'admin' || user?.role === 'super_admin') && (
                  <NavLink
                    to="/admin"
                    className="w-full px-2.5 py-2 rounded-lg lx-nav-btn flex items-center justify-between text-amber-400"
                  >
                    <span className="flex items-center gap-2">
                      <Shield className="w-3.5 h-3.5" />
                      管理后台
                    </span>
                    <span className="opacity-50">→</span>
                  </NavLink>
                )}

                {user?.org && (user?.role === 'org_owner' || user?.role === 'org_admin') && (
                  <NavLink
                    to="/org"
                    className="w-full px-2.5 py-2 rounded-lg lx-nav-btn flex items-center justify-between text-teal-400"
                  >
                    <span className="flex items-center gap-2">
                      <Building2 className="w-3.5 h-3.5" />
                      团队管理
                    </span>
                    <span className="opacity-50">→</span>
                  </NavLink>
                )}

                {(contactInfo.contact_wechat || contactInfo.contact_qq) && (
                  <button
                    type="button"
                    onClick={() => {
                      const next = !showContact;
                      setShowContact(next);
                      if (next) localStorage.removeItem('hide_contact');
                      else localStorage.setItem('hide_contact', 'true');
                    }}
                    className="w-full px-2.5 py-2 rounded-lg lx-nav-btn flex items-center justify-between cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <MessageCircle className="w-3.5 h-3.5" />
                      在线客服
                    </span>
                    <span className="text-[10px] opacity-70">{showContact ? '已开启' : '开启'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleLogout}
                  className="w-full px-2.5 py-2 rounded-lg text-rose-400 hover:bg-rose-500/10 flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>退出登录</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* ── Main Content (Independent Vertical Scroll) ── */}
      <main
        className="earth-workspace flex-1 flex flex-col min-w-0 min-h-0 md:h-screen md:overflow-hidden relative"
        id="main-content"
      >
        {/* Studio / Tools Sub-navigation Pill Bar */}
        {activeTopTabs && (
          <div className="h-11 px-3 sm:px-5 border-b lx-border flex items-center justify-between gap-3 shrink-0 z-20">
            <div className="flex items-center gap-1.5 text-xs overflow-x-auto [&::-webkit-scrollbar]:hidden">
              {activeTopTabs.map((tab) => {
                const active =
                  location.pathname === tab.to || location.pathname.startsWith(tab.to + '/');
                return (
                  <NavLink
                    key={tab.to}
                    to={tab.to}
                    onMouseEnter={() => preloadRoute(tab.to)}
                    onFocus={() => preloadRoute(tab.to)}
                    className={`px-3 py-1 rounded-full whitespace-nowrap shrink-0 lx-pill ${active ? 'is-active' : ''}`}
                  >
                    {tab.label}
                  </NavLink>
                );
              })}
            </div>
            {isAuthenticated && (
              <span className="text-xs lx-muted tabular-nums hidden sm:inline shrink-0">
                余额 ¥{user?.balance?.toFixed(2) ?? '0.00'}
              </span>
            )}
          </div>
        )}

        <div
          className={`relative z-10 flex-1 min-h-0 md:overflow-y-auto ${
            hideMobileBottomNav ? '' : 'pb-[calc(64px+env(safe-area-inset-bottom))] md:pb-0'
          }`}
        >
          {children ?? <Outlet />}
        </div>
      </main>

      {/* ── Mobile Bottom Tab Navigation (auto-hidden on bottom-composer workspaces) ── */}
      {!hideMobileBottomNav && (
        <nav
          aria-label="移动端快捷导航"
          className="md:hidden fixed bottom-0 inset-x-0 z-40 border-t lx-border bg-[var(--lx-rail)]/95 backdrop-blur-md pb-[env(safe-area-inset-bottom)]"
        >
          <div className="grid grid-cols-5 h-14 px-1">
            {MOBILE_BOTTOM_TABS.map((tab) => {
              const active = tab.exact
                ? tab.matchPaths.includes(location.pathname)
                : tab.matchPaths.some((p) => location.pathname === p || location.pathname.startsWith(p + '/'));
              return (
                <NavLink
                  key={tab.id}
                  to={tab.to}
                  className={`flex flex-col items-center justify-center gap-0.5 text-[10px] leading-tight transition-colors ${
                    active ? 'text-indigo-400 font-semibold' : 'lx-muted'
                  }`}
                >
                  <tab.icon className={`w-[19px] h-[19px] ${active ? 'stroke-[2.2]' : 'stroke-[1.7]'}`} />
                  <span>{tab.label}</span>
                </NavLink>
              );
            })}
            <button
              type="button"
              onClick={openAssets}
              className={`flex flex-col items-center justify-center gap-0.5 text-[10px] leading-tight transition-colors ${
                isAssetsActive ? 'text-indigo-400 font-semibold' : 'lx-muted'
              }`}
            >
              <FolderOpen className={`w-[19px] h-[19px] ${isAssetsActive ? 'stroke-[2.2]' : 'stroke-[1.7]'}`} />
              <span>资产</span>
            </button>
          </div>
        </nav>
      )}

      <MascotPet visible={petVisible} onHide={() => togglePet(false)} />

      {/* ── Floating Customer Service Card (responsive mobile sheet + desktop left-anchored card) ── */}
      {showContact && (contactInfo.contact_wechat || contactInfo.contact_qq) && (
        <div
          className={`fixed z-[999] flex flex-col gap-3 items-stretch md:items-start pointer-events-none inset-x-3 md:inset-x-auto md:bottom-4 md:left-[84px] ${
            hideMobileBottomNav
              ? 'bottom-[calc(14px+env(safe-area-inset-bottom))]'
              : 'bottom-[calc(70px+env(safe-area-inset-bottom))]'
          }`}
        >
          <div className="pointer-events-auto w-full md:w-72 lx-composer rounded-2xl p-4 relative flex flex-col gap-2.5">
            <button
              type="button"
              onClick={() => {
                setShowContact(false);
                localStorage.setItem('hide_contact', 'true');
              }}
              className="absolute top-3.5 right-3.5 lx-muted hover:text-current transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-1.5">
              <MessageCircle className="w-4 h-4 text-indigo-400" />
              <span className="text-xs font-semibold">联系客服 · 充值与咨询</span>
            </div>
            <div className="flex flex-col gap-2 border-t lx-border pt-2.5 text-xs lx-muted">
              {contactInfo.contact_wechat && (
                <div className="flex items-center justify-between">
                  <span>微信</span>
                  <span
                    className="font-mono select-all px-2 py-0.5 rounded lx-pill"
                    style={{ color: 'var(--lx-text)' }}
                  >
                    {contactInfo.contact_wechat}
                  </span>
                </div>
              )}
              {contactInfo.contact_qq && (
                <div className="flex items-center justify-between">
                  <span>QQ</span>
                  <span
                    className="font-mono select-all px-2 py-0.5 rounded lx-pill"
                    style={{ color: 'var(--lx-text)' }}
                  >
                    {contactInfo.contact_qq}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
