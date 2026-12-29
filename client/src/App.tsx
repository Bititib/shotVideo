import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from 'react';
import { cancelImageUpload, imageUploadProgress, subscribeImageUpload } from './api/referenceImageUpload';
import { Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { ProtectedRoute, ApiKeyRoute, AdminRoute, OrgAdminRoute } from './components/ProtectedRoute';
import { useAuthStore } from './stores/authStore';
import { useThemeStore, applyDocumentTheme } from './stores/themeStore';
import { usePhoneLayout } from './hooks/usePhoneLayout';
import GenerationUndo from './components/GenerationUndo';
import Layout from './components/Layout';
import LoginModal from './components/LoginModal';

// Keep the shell small: each page is downloaded only when its route is opened.
const ExploreHubPage = lazy(() => import('./pages/ExploreHubPage'));
const EcommerceHubPage = lazy(() => import('./pages/EcommerceHubPage'));
const SkillsPage = lazy(() => import('./pages/SkillsPage'));
const CommunityPage = lazy(() => import('./pages/CommunityPage'));
const ModelHubPage = lazy(() => import('./pages/ModelHubPage'));
const LandingPage = lazy(() => import('./pages/LandingPage'));
const CanvasPage = lazy(() => import('./pages/CanvasPage'));
const GeneralPage = lazy(() => import('./pages/analysis/GeneralPage'));
const PredictionPage = lazy(() => import('./pages/prediction/PredictionPage'));
const ChatPage = lazy(() => import('./pages/ChatPage'));
const EcommercePage = lazy(() => import('./pages/analysis/EcommercePage'));
const ImagePage = lazy(() => import('./pages/analysis/ImagePage'));
const CopywritingPage = lazy(() => import('./pages/analysis/CopywritingPage'));
const AccountPage = lazy(() => import('./pages/analysis/AccountPage'));
const VideoPage = lazy(() => import('./pages/analysis/VideoPage'));
const VideoReconstructionPage = lazy(() => import('./pages/analysis/VideoReconstructionPage'));
const VideoBatchPage = lazy(() => import('./pages/analysis/VideoBatchPage'));
const VideoStudioPage = lazy(() => import('./pages/analysis/VideoStudioPage'));
const ComicDramaPage = lazy(() => import('./pages/analysis/ComicDramaPage'));
const ImageGenPage = lazy(() => import('./pages/analysis/ImageGenPage'));
const MusicPage = lazy(() => import('./pages/analysis/MusicPage'));
const TtsPage = lazy(() => import('./pages/analysis/TtsPage'));
const HistoryPage = lazy(() => import('./pages/analysis/HistoryPage'));
const ProfilePage = lazy(() => import('./pages/analysis/ProfilePage'));
const DeveloperPage = lazy(() => import('./pages/DeveloperPage'));
const ApiModelsPage = lazy(() => import('./pages/ApiModelsPage'));
const PluginDownloadPage = lazy(() => import('./pages/PluginDownloadPage'));
const AdminLayout = lazy(() => import('./pages/admin/AdminLayout'));
const DashboardPage = lazy(() => import('./pages/admin/DashboardPage'));
const UsersPage = lazy(() => import('./pages/admin/UsersPage'));
const TiersPage = lazy(() => import('./pages/admin/TiersPage'));
const ModelsPage = lazy(() => import('./pages/admin/ModelsPage'));
const ModelOverviewPage = lazy(() => import('./pages/admin/ModelOverviewPage'));
const ChannelsPage = lazy(() => import('./pages/admin/ChannelsPage'));
const GeminiKeysPage = lazy(() => import('./pages/admin/GeminiKeysPage'));
const TokensPage = lazy(() => import('./pages/admin/TokensPage'));
const PricingPage = lazy(() => import('./pages/admin/PricingPage'));
const PriceMonitorPage = lazy(() => import('./pages/admin/PriceMonitorPage'));
const OrgsPage = lazy(() => import('./pages/admin/OrgsPage'));
const ContentsPage = lazy(() => import('./pages/admin/ContentsPage'));
const AdminSkillsPage = lazy(() => import('./pages/admin/AdminSkillsPage'));
const FundLedgerPage = lazy(() => import('./pages/admin/FundLedgerPage'));
const BillingReviewPage = lazy(() => import('./pages/admin/BillingReviewPage'));
const RedemptionCodesPage = lazy(() => import('./pages/admin/RedemptionCodesPage'));
const StoragePage = lazy(() => import('./pages/admin/StoragePage'));
const FeedbackPage = lazy(() => import('./pages/admin/FeedbackPage'));
const OrgLayout = lazy(() => import('./pages/org/OrgLayout'));
const OrgDashboard = lazy(() => import('./pages/org/OrgDashboard'));
const OrgMembersPage = lazy(() => import('./pages/org/OrgMembersPage'));
const OrgContentsPage = lazy(() => import('./pages/org/OrgContentsPage'));

function PageLoading() {
  return (
    <div className="min-h-screen lx-bg flex items-center justify-center" role="status" aria-live="polite">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-zinc-700 border-t-indigo-500" />
      <span className="sr-only">页面加载中</span>
    </div>
  );
}

/** /login 路由 → 已登录跳原页面或首页创作台，未登录保留目标路径并弹登录框 */
function LoginRedirect() {
  const navigate = useNavigate();
  const location = useLocation();
  const { isAuthenticated, isLoading, openLoginModal } = useAuthStore();

  useEffect(() => {
    if (isLoading) return; // 等 checkAuth 完成
    const rawFrom = (location.state as { from?: string } | null)?.from;
    const target =
      typeof rawFrom === 'string' && rawFrom.startsWith('/') && !rawFrom.startsWith('//') && rawFrom !== '/login'
        ? rawFrom
        : '/';
    if (isAuthenticated) {
      navigate(target, { replace: true });
    } else {
      openLoginModal(target !== '/' ? target : undefined);
      navigate('/', { replace: true });
    }
  }, [isLoading, isAuthenticated]);

  return null;
}

function ImageWorkspace() {
  const {state,pathname,search}=useLocation();
  const navigate = useNavigate();
  const phone = usePhoneLayout();
  useEffect(() => {
    // Consume an explicit re-use once. A subsequent Back should open the edited draft.
    if (phone && state?.workPrompt) navigate(pathname + search, {replace:true, state:null});
  }, [phone,state,pathname,search,navigate]);
  return <ImageGenPage initialImages={Array.isArray(state?.workImages)?state.workImages:[]} initialModel={state?.workModel}
    initialPrompt={typeof state?.workPrompt==='string' ? state.workPrompt : ''} initialNamedReferences={state?.workNamedReferences}
    routeModel={new URLSearchParams(search).get('model')}/>;
}

function DownloadStatus() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const notify = () => {
      clearTimeout(timer);
      setVisible(true);
      timer = setTimeout(() => setVisible(false), 3500);
    };
    window.addEventListener('video-download-requested', notify);
    return () => { clearTimeout(timer); window.removeEventListener('video-download-requested', notify); };
  }, []);
  return visible ? <div role="status" className="fixed left-1/2 -translate-x-1/2 z-[10000] rounded-xl lx-pill px-4 py-2 shadow-lg text-sm whitespace-nowrap pointer-events-none" style={{top:'calc(env(safe-area-inset-top, 0px) + 12px)'}}>已请求下载，请查看浏览器下载列表</div> : null;
}

function ImageUploadStatus() {
  const percent = useSyncExternalStore(subscribeImageUpload, imageUploadProgress);
  if (percent == null) return null;
  return <div role="status" className="fixed left-1/2 -translate-x-1/2 z-[10000] rounded-xl lx-pill px-4 py-2 shadow-lg text-sm whitespace-nowrap pointer-events-none"
    style={{ top: 'calc(env(safe-area-inset-top, 0px) + 12px)' }}>
    {percent >= 99 ? '正在处理大图…' : '正在上传参考图 ' + percent + '%'}
    <button type="button" className="pointer-events-auto ml-3 underline py-1" onClick={cancelImageUpload}>取消</button>
  </div>;
}

export default function App() {
  const { checkAuth } = useAuthStore();
  const theme = useThemeStore((s) => s.theme);

  useEffect(() => { checkAuth(); }, []);
  useEffect(() => { applyDocumentTheme(theme); }, [theme]);

  return (
    <>
      {/* 全局登录弹窗 */}
      <LoginModal />
      <GenerationUndo />
      <ImageUploadStatus /><DownloadStatus />

      <Suspense fallback={<PageLoading />}>
      <Routes>
        {/* Public */}
        <Route path="/login" element={<LoginRedirect />} />
        <Route path="/welcome" element={<LandingPage />} />
        <Route path="/models" element={<Navigate to="/app/models" replace />} />

        {/* Commercial Studio Shell — root `/` and `/app/*` share the same persistent Layout */}
        <Route element={<Layout />}>
          <Route path="/" element={<ExploreHubPage />} />
          <Route path="/app" element={<ExploreHubPage />} />
          <Route path="/app/ecom-hub" element={<EcommerceHubPage />} />
          <Route path="/app/skills" element={<SkillsPage />} />
          <Route path="/app/community" element={<CommunityPage />} />
          <Route path="/app/general" element={<GeneralPage />} />
          <Route path="/app/predictions" element={<PredictionPage />} />
          <Route path="/app/chat" element={<ChatPage />} />
          <Route path="/app/ecommerce" element={<EcommercePage />} />
          <Route path="/app/image" element={<ImagePage />} />
          <Route path="/app/copywriting" element={<CopywritingPage />} />
          <Route path="/app/account" element={<AccountPage />} />
          <Route path="/app/video" element={<VideoPage />} />
          <Route path="/app/video-batch" element={<VideoBatchPage />} />
          <Route path="/app/comic-drama" element={<ComicDramaPage />} />
          <Route path="/app/comic-drama/:projectId" element={<ComicDramaPage />} />
          <Route path="/app/comic-drama/:projectId/episodes/:episodeId" element={<ComicDramaPage />} />
          <Route path="/app/image-gen" element={<ImageWorkspace />} />
          <Route path="/app/music" element={<ProtectedRoute><MusicPage /></ProtectedRoute>} />
          <Route path="/app/tts" element={<TtsPage />} />
          <Route path="/app/works" element={<ProtectedRoute><HistoryPage works /></ProtectedRoute>} />
          <Route path="/app/history" element={<ApiKeyRoute><HistoryPage /></ApiKeyRoute>} />
          <Route path="/app/docs" element={<DeveloperPage />} />
          <Route path="/app/plugins" element={<PluginDownloadPage />} />
          <Route path="/app/models" element={<ModelHubPage />} />
          <Route path="/app/api-models" element={<ApiModelsPage />} />
          <Route path="/app/profile" element={<ProtectedRoute><ProfilePage /></ProtectedRoute>} />
        </Route>
        <Route path="/app/video/studio" element={<VideoStudioPage />} />
        <Route path="/app/video-reconstruction/*" element={<ProtectedRoute><VideoReconstructionPage /></ProtectedRoute>} />
        <Route path="/app/canvas" element={<CanvasPage />} />

        {/* Admin — 仍需登录+超级管理员权限 */}
        <Route path="/admin" element={<AdminRoute><AdminLayout /></AdminRoute>}>
          <Route index element={<DashboardPage />} />
          <Route path="channels" element={<ChannelsPage />} />
          <Route path="gemini-keys" element={<GeminiKeysPage />} />
          <Route path="tokens" element={<TokensPage />} />
          <Route path="pricing" element={<PricingPage />} />
          <Route path="price-monitor" element={<PriceMonitorPage />} />
          <Route path="users" element={<UsersPage />} />
          <Route path="tiers" element={<TiersPage />} />
          <Route path="models" element={<ModelsPage />} />
          <Route path="model-overview" element={<ModelOverviewPage />} />
          <Route path="model-routing" element={<Navigate to="/admin/models" replace />} />
          <Route path="orgs" element={<OrgsPage />} />
          <Route path="contents" element={<ContentsPage />} />
          <Route path="skills" element={<AdminSkillsPage />} />
          <Route path="feedback" element={<FeedbackPage />} />
          <Route path="fund-ledger" element={<FundLedgerPage />} />
          <Route path="billing-review" element={<BillingReviewPage />} />
          <Route path="redemption-codes" element={<RedemptionCodesPage />} />
          <Route path="storage" element={<StoragePage />} />
        </Route>

        {/* Org — 组织管理员面板 */}
        <Route path="/org" element={<OrgAdminRoute><OrgLayout /></OrgAdminRoute>}>
          <Route index element={<OrgDashboard />} />
          <Route path="members" element={<OrgMembersPage />} />
          <Route path="contents" element={<OrgContentsPage />} />
        </Route>

        {/* Fallback */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
    </>
  );
}
