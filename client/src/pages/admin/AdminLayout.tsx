import { api } from '../../api/client';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import BrandMark from '../../components/BrandMark';
import React, { Suspense } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../../stores/authStore';
import { LayoutDashboard, Users, Star, Cpu, ArrowLeft, LogOut, Radio, Key, Coins, Building2, Film, MessageSquareWarning, Sparkles, Radar, Ticket, ListChecks, AlertCircle, ReceiptText, Zap, Cloud } from 'lucide-react';

type AdminNavItem = { to: string; icon: typeof LayoutDashboard; label: string; end?: boolean };
type AdminNavGroup = { title: string; items: AdminNavItem[] };

const adminNavGroups: AdminNavGroup[] = [
  {
    title: '概览',
    items: [
      { to: '/admin', icon: LayoutDashboard, label: '仪表盘', end: true },
    ],
  },
  {
    title: '模型与渠道',
    items: [
      { to: '/admin/model-overview', icon: ListChecks, label: '模型总览' },
      { to: '/admin/channels', icon: Radio, label: '渠道管理' },
      { to: '/admin/models', icon: Cpu, label: '模型管理' },
      { to: '/admin/gemini-keys', icon: Sparkles, label: 'Gemini Key 池' },
    ],
  },
  {
    title: '计费与资金',
    items: [
      { to: '/admin/pricing', icon: Coins, label: '计费设置' },
      { to: '/admin/price-monitor', icon: Radar, label: '价格监控' },
      { to: '/admin/redemption-codes', icon: Ticket, label: '兑换码管理' },
      { to: '/admin/fund-ledger', icon: ReceiptText, label: '资金流水' },
      { to: '/admin/billing-review', icon: AlertCircle, label: '异常账单' },
    ],
  },
  {
    title: '用户与组织',
    items: [
      { to: '/admin/users', icon: Users, label: '用户管理' },
      { to: '/admin/tiers', icon: Star, label: '等级配置' },
      { to: '/admin/orgs', icon: Building2, label: '组织管理' },
      { to: '/admin/tokens', icon: Key, label: 'Token 管理' },
    ],
  },
  {
    title: '内容与售后',
    items: [
      { to: '/admin/contents', icon: Film, label: '内容管理' },
      { to: '/admin/skills', icon: Zap, label: 'Skill 与广场' },
      { to: '/admin/storage', icon: Cloud, label: 'R2 存储配置' },
      { to: '/admin/feedback', icon: MessageSquareWarning, label: '故障反馈' },
    ],
  },
];

const adminPagePreloads: Record<string, () => Promise<unknown>> = {
  '/admin': () => import('./DashboardPage'),
  '/admin/model-overview': () => import('./ModelOverviewPage'),
  '/admin/channels': () => import('./ChannelsPage'),
  '/admin/models': () => import('./ModelsPage'),
  '/admin/gemini-keys': () => import('./GeminiKeysPage'),
  '/admin/pricing': () => import('./PricingPage'),
  '/admin/price-monitor': () => import('./PriceMonitorPage'),
  '/admin/redemption-codes': () => import('./RedemptionCodesPage'),
  '/admin/fund-ledger': () => import('./FundLedgerPage'),
  '/admin/billing-review': () => import('./BillingReviewPage'),
  '/admin/users': () => import('./UsersPage'),
  '/admin/tiers': () => import('./TiersPage'),
  '/admin/orgs': () => import('./OrgsPage'),
  '/admin/tokens': () => import('./TokensPage'),
  '/admin/contents': () => import('./ContentsPage'),
  '/admin/skills': () => import('./AdminSkillsPage'),
  '/admin/storage': () => import('./StoragePage'),
  '/admin/feedback': () => import('./FeedbackPage'),
};

export default function AdminLayout() {
  const { user, logout } = useAuthStore();
  const navigate = useNavigate();
  const phone = usePhoneLayout();

  return (
    <div className="admin-shell min-h-screen flex flex-col md:flex-row">
      {/* Sidebar */}
      <aside className="admin-sidebar w-full md:w-60 shrink-0 flex flex-col md:h-screen sticky top-0 z-40 pt-[env(safe-area-inset-top)] md:pt-0">
        <div className="px-3.5 py-3 md:p-5 flex-1 min-h-0 flex flex-col">
          <div className="flex items-center justify-between gap-2 mb-3 md:mb-5 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="admin-brand-mark w-8 h-8 md:w-9 md:h-9 rounded-xl flex items-center justify-center shrink-0" aria-hidden="true">
                <BrandMark />
              </div>
              <div className="min-w-0">
                <h1 className="admin-brand-title text-sm font-bold truncate">管理后台</h1>
                <p className="admin-brand-subtitle text-[10px] truncate">{user?.email}</p>
              </div>
            </div>
            <div className="flex items-center gap-1 md:hidden shrink-0">
              {phone && (
                <button
                  type="button"
                  className="ph-return admin-quiet-action !min-h-[34px] px-2.5 py-1 rounded-lg text-xs inline-flex items-center gap-1"
                  onClick={() => navigate('/')}
                >
                  <ArrowLeft size={14} />返回首页
                </button>
              )}
              <button
                type="button"
                aria-label="退出登录"
                onClick={() => { logout(); navigate('/login'); }}
                className="admin-quiet-action is-danger !min-h-[34px] px-2 py-1 rounded-lg text-xs inline-flex items-center"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <nav className="admin-nav flex md:flex-col gap-1.5 md:gap-4 overflow-x-auto md:overflow-y-auto pb-1 md:pb-2 flex-1 min-h-0" aria-label="管理员导航">
            {adminNavGroups.map(group => (
              <div key={group.title} className="admin-nav-group flex md:flex-col gap-1.5 md:gap-0.5 shrink-0">
                <div className="admin-nav-group-title hidden md:block px-3 pb-1 text-[10px] font-semibold tracking-wider uppercase">{group.title}</div>
                {group.items.map(item => (
                  <NavLink key={item.to} to={item.to} end={item.end}
                    onMouseEnter={() => { void adminPagePreloads[item.to]?.(); }}
                    onFocus={() => { void adminPagePreloads[item.to]?.(); }}
                    className={({ isActive }) => `admin-nav-link flex items-center gap-2.5 md:gap-3 px-3 py-2 rounded-xl text-xs md:text-sm font-medium whitespace-nowrap shrink-0 ${isActive ? 'is-active' : ''}`}>
                    <item.icon className="w-4 h-4" />
                    {item.label}
                  </NavLink>
                ))}
              </div>
            ))}
          </nav>
        </div>

        <div className="admin-sidebar-footer hidden md:block mt-auto p-5 space-y-2 border-t">
          <button onClick={() => navigate('/app')} className="admin-quiet-action flex items-center gap-2 px-3 py-2 text-xs w-full rounded-lg">
            <ArrowLeft className="w-3.5 h-3.5" /> 返回前台
          </button>
          <button onClick={() => { logout(); navigate('/login'); }} className="admin-quiet-action is-danger flex items-center gap-2 px-3 py-2 text-xs w-full rounded-lg">
            <LogOut className="w-3.5 h-3.5" /> 退出登录
          </button>
        </div>
      </aside>

      {/* Content */}
      <main className="admin-content flex-1 min-w-0 overflow-y-auto">
        <Suspense fallback={<div className="p-8 animate-pulse" role="status">正在加载管理页面…</div>}>
          <DiskWarning />
          <Outlet />
        </Suspense>
      </main>
    </div>
  );
}

function DiskWarning() {
  const [disk, setDisk] = React.useState<{level:string; free:number; total:number} | null>(null);
  React.useEffect(() => {
    let active = true;
    const update = async () => {
      try {
        const next = await api.get<{level:string; free:number; total:number}>('/admin/storage/disk', {timeoutMs:10000});
        if (active && next?.level) setDisk(next);
      } catch { /* Keep the last known warning if the server is overloaded. */ }
    };
    void update();
    const timer = setInterval(update, 60000);
    return () => { active = false; clearInterval(timer); };
  }, []);
  if (!disk || disk.level === 'ok') return null;
  const critical = disk.level === 'critical';
  return <div role="alert" className={'mx-3 my-2 rounded-xl px-4 py-3 text-sm break-words ' + (critical ? 'bg-red-500/15 text-red-500' : 'bg-amber-500/15 text-amber-600')}>
    服务器磁盘{critical ? '空间严重不足' : '空间预警'}，剩余 {(disk.free / 1024 ** 3).toFixed(2)} GiB（{(disk.free * 100 / disk.total).toFixed(1)}%）。
    {critical ? '上传、视频保存和转码可能失败。' : '请及时释放空间。'}
    <NavLink className="underline" to="/admin/storage">查看存储配置</NavLink>
  </div>;
}
