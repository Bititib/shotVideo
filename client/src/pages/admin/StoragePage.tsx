import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  CloudUpload,
  Eye,
  EyeOff,
  HardDrive,
  Loader2,
  PlugZap,
  RefreshCw,
  Save,
  ShieldCheck,
  Square,
  XCircle,
} from 'lucide-react';
import {
  adminApi,
  type R2BackfillJobStatus,
  type R2ConnectionTestResult,
  type R2StoragePublicConfig,
} from '../../api/admin';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export default function StoragePage() {
  const [config, setConfig] = useState<R2StoragePublicConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [testResult, setTestResult] = useState<R2ConnectionTestResult | null>(null);

  const [enabled, setEnabled] = useState(false);
  const [accountId, setAccountId] = useState('');
  const [bucket, setBucket] = useState('');
  const [accessKeyId, setAccessKeyId] = useState('');
  const [secretAccessKey, setSecretAccessKey] = useState('');
  const [publicBaseUrl, setPublicBaseUrl] = useState('');
  const [keyPrefix, setKeyPrefix] = useState('');
  const [storeReferences, setStoreReferences] = useState(true);
  const [storeUploads, setStoreUploads] = useState(true);

  const [syncJob, setSyncJob] = useState<R2BackfillJobStatus | null>(null);
  const [localSummary, setLocalSummary] = useState<{ fileCount: number; totalBytes: number } | null>(null);
  const [deleteLocalAfterUpload, setDeleteLocalAfterUpload] = useState(false);
  const [minAgeHours, setMinAgeHours] = useState(24);
  const [syncBusy, setSyncBusy] = useState(false);

  const loadSyncStatus = async () => {
    try {
      const data = await adminApi.getR2SyncStatus();
      setSyncJob(data.job);
      setLocalSummary(data.localSummary);
    } catch {
      // Non-critical status poll error
    }
  };

  const applyLoaded = (data: R2StoragePublicConfig) => {
    setConfig(data);
    setEnabled(Boolean(data.enabled));
    setAccountId(data.accountId || '');
    setBucket(data.bucket || '');
    setAccessKeyId(data.accessKeyId || '');
    setSecretAccessKey('');
    setPublicBaseUrl(data.publicBaseUrl || '');
    setKeyPrefix(data.keyPrefix || '');
    setStoreReferences(data.storeReferences !== false);
    setStoreUploads(data.storeUploads !== false);
  };

  useEffect(() => {
    let active = true;
    adminApi
      .getR2StorageConfig()
      .then((data) => {
        if (active) applyLoaded(data);
      })
      .catch((err) => {
        if (active) setError(err?.message || '读取 R2 存储配置失败');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    void loadSyncStatus();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (syncJob?.status !== 'running') return;
    const timer = window.setInterval(() => {
      void loadSyncStatus();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [syncJob?.status]);

  const handleStartSync = async () => {
    if (syncBusy) return;
    if (deleteLocalAfterUpload && !window.confirm(`确认将本地历史文件同步到 R2，并自动删除超过 ${minAgeHours} 小时且已确认上云的服务器本地副本？`)) {
      return;
    }
    setSyncBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await adminApi.startR2Sync({ deleteLocalAfterUpload, minAgeHours });
      setSyncJob(res.job);
      setNotice(res.message);
      window.setTimeout(() => void loadSyncStatus(), 600);
    } catch (err: any) {
      setError(err?.message || '启动历史文件同步失败');
    } finally {
      setSyncBusy(false);
    }
  };

  const handleStopSync = async () => {
    try {
      const res = await adminApi.stopR2Sync();
      setSyncJob(res.job);
      setNotice(res.message);
    } catch (err: any) {
      setError(err?.message || '停止同步失败');
    }
  };

  const buildPayload = () => ({
    enabled,
    accountId: accountId.trim(),
    bucket: bucket.trim(),
    accessKeyId: accessKeyId.trim(),
    ...(secretAccessKey.trim() ? { secretAccessKey: secretAccessKey.trim() } : {}),
    publicBaseUrl: publicBaseUrl.trim(),
    keyPrefix: keyPrefix.trim(),
    storeReferences,
    storeUploads,
  });

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const res = await adminApi.updateR2StorageConfig(buildPayload());
      applyLoaded(res.config);
      setNotice(res.message || 'R2 存储配置已保存并立即生效');
    } catch (err: any) {
      setError(err?.message || '保存 R2 配置失败');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    if (testing) return;
    setTesting(true);
    setError('');
    setNotice('');
    setTestResult(null);
    try {
      const res = await adminApi.testR2StorageConfig(buildPayload());
      setTestResult(res);
    } catch (err: any) {
      setTestResult({
        ok: false,
        bucketOk: false,
        uploadOk: false,
        publicUrlOk: null,
        latencyMs: 0,
        message: err?.message || '连接测试失败',
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="max-w-[1160px] mx-auto space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-[20px] font-semibold tracking-tight text-[var(--lx-text)] flex items-center gap-2">
            <Cloud className="w-5 h-5 text-[var(--earth-primary)]" />
            R2 对象存储配置
          </h1>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
              config?.enabled && config?.configured
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500'
                : 'border-[var(--lx-border)] bg-[var(--lx-pill)] text-[var(--lx-muted)]'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                config?.enabled && config?.configured ? 'bg-emerald-500' : 'bg-zinc-400'
              }`}
            />
            {config?.enabled && config?.configured ? 'Cloudflare R2 已启用' : '当前使用本地磁盘存储'}
          </span>
        </div>

        <button
          type="button"
          onClick={() => void handleTest()}
          disabled={loading || testing}
          className="admin-btn-ghost admin-compact-btn inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
        >
          {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PlugZap className="w-3.5 h-3.5" />}
          {testing ? '正在检测连通性…' : '测试连接与上传'}
        </button>
      </header>

      {error && (
        <div role="alert" className="admin-panel border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-400 flex items-center gap-2">
          <XCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div role="status" className="admin-panel border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-400 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {testResult && (
        <section
          className={`admin-panel px-4 py-3.5 text-xs space-y-2 ${
            testResult.ok
              ? 'border-emerald-500/30 bg-emerald-500/10'
              : 'border-amber-500/30 bg-amber-500/10'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-medium text-[var(--lx-text)]">
              {testResult.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-500" />
              ) : (
                <XCircle className="w-4 h-4 text-amber-500" />
              )}
              <span>{testResult.message}</span>
            </div>
            {testResult.latencyMs > 0 && (
              <span className="text-[11px] text-[var(--lx-muted)] tabular-nums">耗时 {testResult.latencyMs} ms</span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--lx-muted)]">
            <span>Bucket 鉴权：{testResult.bucketOk ? '✅ 通过' : '❌ 失败'}</span>
            <span>写入上传：{testResult.uploadOk ? '✅ 通过' : '❌ 未通过'}</span>
            <span>
              公网域名可达：
              {testResult.publicUrlOk === null ? '—' : testResult.publicUrlOk ? '✅ 200 可达' : '❌ 不可达'}
            </span>
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
        <form onSubmit={handleSave} className="lg:col-span-2 admin-panel p-5 space-y-5">
          {loading ? (
            <div className="py-12 text-center text-xs text-[var(--lx-muted)]">正在加载存储配置…</div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-4 pb-4 border-b border-[var(--lx-border)]">
                <div>
                  <h2 className="text-sm font-semibold text-[var(--lx-text)]">启用 Cloudflare R2 存储</h2>
                  <p className="text-xs text-[var(--lx-muted)] mt-0.5">
                    开启后参考图直传 R2（彻底解决上游网关连不上 VPS 拉图失败），生成视频自动后台同步并支持本地删除后 302 回源。
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                    className="h-4 w-4 rounded accent-[var(--earth-primary)]"
                  />
                  <span className="text-xs font-medium text-[var(--lx-text)]">{enabled ? '已开启' : '未开启'}</span>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[var(--lx-text)] mb-1.5">Cloudflare Account ID</label>
                  <input
                    type="text"
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                    placeholder="例如：a1b2c3d4e5f67890..."
                    className="admin-input w-full px-3 py-2 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--lx-text)] mb-1.5">Bucket 名称</label>
                  <input
                    type="text"
                    value={bucket}
                    onChange={(e) => setBucket(e.target.value)}
                    placeholder="例如：shotvideo-media"
                    className="admin-input w-full px-3 py-2 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--lx-text)] mb-1.5">Access Key ID</label>
                  <input
                    type="text"
                    value={accessKeyId}
                    onChange={(e) => setAccessKeyId(e.target.value)}
                    placeholder="R2 API Token Access Key ID"
                    className="admin-input w-full px-3 py-2 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--lx-text)] mb-1.5 flex items-center justify-between">
                    <span>Secret Access Key</span>
                    {config?.hasSecretAccessKey && (
                      <span className="text-[11px] font-normal text-emerald-500">
                        已保存 ({config.secretAccessKeyMasked})
                      </span>
                    )}
                  </label>
                  <div className="relative">
                    <input
                      type={showSecret ? 'text' : 'password'}
                      value={secretAccessKey}
                      onChange={(e) => setSecretAccessKey(e.target.value)}
                      placeholder={config?.hasSecretAccessKey ? '留空则保留当前已保存密钥' : '粘贴 Secret Access Key'}
                      autoComplete="new-password"
                      className="admin-input w-full pl-3 pr-9 py-2 text-xs font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setShowSecret((v) => !v)}
                      aria-label={showSecret ? '隐藏密钥' : '显示密钥'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--lx-muted)] hover:text-[var(--lx-text)]"
                    >
                      {showSecret ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[var(--lx-text)] mb-1.5">公开访问域名 (Public Base URL)</label>
                  <input
                    type="url"
                    value={publicBaseUrl}
                    onChange={(e) => setPublicBaseUrl(e.target.value)}
                    placeholder="https://media.zhubo.asia 或 https://pub-xxxx.r2.dev"
                    className="admin-input w-full px-3 py-2 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--lx-text)] mb-1.5">对象路径前缀（可选）</label>
                  <input
                    type="text"
                    value={keyPrefix}
                    onChange={(e) => setKeyPrefix(e.target.value)}
                    placeholder="留空或填 prod"
                    className="admin-input w-full px-3 py-2 text-xs font-mono"
                  />
                </div>
              </div>

              <div className="admin-panel-subtle p-3.5 space-y-2.5">
                <div className="text-xs font-semibold text-[var(--lx-text)]">存储策略</div>
                <label className="flex items-start gap-2.5 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={storeReferences}
                    onChange={(e) => setStoreReferences(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 rounded accent-[var(--earth-primary)]"
                  />
                  <span>
                    <strong className="text-[var(--lx-text)]">参考素材优先上传 R2</strong>
                    <span className="block text-[11px] text-[var(--lx-muted)] mt-0.5">
                      首尾帧/参考图直接生成 R2 公网直链提交给上游渠道，避免上游网关连不上 VPS 报「首帧图片下载失败」。
                    </span>
                  </span>
                </label>
                <label className="flex items-start gap-2.5 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={storeUploads}
                    onChange={(e) => setStoreUploads(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 rounded accent-[var(--earth-primary)]"
                  />
                  <span>
                    <strong className="text-[var(--lx-text)]">生成成品自动镜像至 R2</strong>
                    <span className="block text-[11px] text-[var(--lx-muted)] mt-0.5">
                      新生成的视频、图片与音乐落盘后自动后台同步到 R2；当服务器清理本地旧文件后，原 `/uploads/...` 链接会自动 302 跳转至 R2 播放。
                    </span>
                  </span>
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--lx-border)]">
                <span className="text-[11px] text-[var(--lx-muted)]">
                  配置来源：{config?.activeSource === 'db' ? '后台数据库' : config?.activeSource === 'env' ? '环境变量 (.env)' : '未配置'}
                  {config?.updatedAt ? ` · 更新于 ${config.updatedAt}` : ''}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleTest()}
                    disabled={testing || saving}
                    className="admin-btn-ghost admin-compact-btn inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
                  >
                    <PlugZap className="w-3.5 h-3.5" />
                    测试连接
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="admin-btn-primary admin-compact-btn inline-flex items-center gap-1.5 px-4 py-1.5 text-xs"
                  >
                    {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    {saving ? '保存中…' : '保存配置'}
                  </button>
                </div>
              </div>
            </>
          )}
        </form>

        <aside className="space-y-4">
          <section className="admin-panel p-4 space-y-2.5 text-xs">
            <h3 className="font-semibold text-[var(--lx-text)] flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[var(--earth-primary)]" />
              如何获取 Cloudflare R2 参数
            </h3>
            <ol className="list-decimal pl-4 space-y-2 text-[var(--lx-muted)] leading-relaxed">
              <li>登录 Cloudflare 控制台 → 左侧进入 <strong>R2 Object Storage</strong>，新建一个 Bucket（如 <code className="font-mono">shotvideo-media</code>）。</li>
              <li>在 Bucket 的 <strong>Settings → Public Access</strong> 中绑定自定义域名（如 <code className="font-mono">https://media.zhubo.asia</code>，推荐免出口流量费），或开启 <code className="font-mono">r2.dev</code> 公开访问。</li>
              <li>回到 R2 概览页右上角点击 <strong>Manage R2 API Tokens → Create API Token</strong>，权限选择 <strong>Object Read &amp; Write</strong>，复制生成的 <strong>Access Key ID</strong> 与 <strong>Secret Access Key</strong>。</li>
              <li>在左侧填写并先点「<strong>测试连接</strong>」，三项均绿勾后再勾选「启用」并保存。</li>
            </ol>
          </section>

          <section className="admin-panel p-4 space-y-2 text-xs">
            <h3 className="font-semibold text-[var(--lx-text)] flex items-center gap-1.5">
              <HardDrive className="w-4 h-4 text-[var(--earth-primary)]" />
              安全与降级保障
            </h3>
            <p className="text-[var(--lx-muted)] leading-relaxed">
              R2 密钥保存在独立数据表中，绝不会暴露到前端公开设置接口；若 R2 临时网络波动，参考素材会自动回退至源站链接，不会中断正常生成。
            </p>
          </section>
        </aside>
      </div>
      <section className="admin-panel p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[var(--lx-text)] flex items-center gap-2">
              <CloudUpload className="w-4 h-4 text-[var(--earth-primary)]" />
              历史文件一键迁移与本地磁盘释放
            </h2>
            <p className="text-xs text-[var(--lx-muted)] mt-0.5">
              将开启 R2 之前已保存在服务器 <code className="font-mono">data/uploads/</code> 中的视频、图片与音乐批量同步到 R2（已存在的文件自动跳过）。
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs text-[var(--lx-muted)] tabular-nums">
            <span>
              当前本地占用：{localSummary ? `${localSummary.fileCount} 个文件 · ${formatBytes(localSummary.totalBytes)}` : '统计中…'}
            </span>
            <button
              type="button"
              onClick={() => void loadSyncStatus()}
              className="admin-quiet-action p-1.5 rounded-lg"
              title="刷新本地占用统计"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="admin-panel-subtle p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={deleteLocalAfterUpload}
                onChange={(e) => setDeleteLocalAfterUpload(e.target.checked)}
                disabled={syncJob?.status === 'running'}
                className="h-3.5 w-3.5 rounded accent-[var(--earth-primary)]"
              />
              <span className="text-[var(--lx-text)] font-medium">确认上传 R2 后自动删除本地旧副本（释放服务器硬盘）</span>
            </label>
            {deleteLocalAfterUpload && (
              <label className="inline-flex items-center gap-1.5 text-[var(--lx-muted)]">
                <span>仅清理早于</span>
                <select
                  value={minAgeHours}
                  onChange={(e) => setMinAgeHours(Number(e.target.value))}
                  disabled={syncJob?.status === 'running'}
                  className="admin-input px-2 py-1 text-xs"
                >
                  <option value={0}>不限时间（立即清理）</option>
                  <option value={1}>1 小时</option>
                  <option value={24}>24 小时</option>
                  <option value={72}>3 天</option>
                  <option value={168}>7 天</option>
                </select>
              </label>
            )}
          </div>

          <div className="flex items-center gap-2">
            {syncJob?.status === 'running' ? (
              <button
                type="button"
                onClick={() => void handleStopSync()}
                className="admin-btn-ghost admin-compact-btn inline-flex items-center gap-1.5 px-3 py-1.5 text-xs text-rose-400"
              >
                <Square className="w-3.5 h-3.5" />
                停止同步
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleStartSync()}
                disabled={syncBusy || !config?.enabled || !config?.configured}
                className="admin-btn-primary admin-compact-btn inline-flex items-center gap-1.5 px-4 py-1.5 text-xs"
              >
                {syncBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CloudUpload className="w-3.5 h-3.5" />}
                一键同步历史文件到 R2
              </button>
            )}
          </div>
        </div>

        {syncJob && syncJob.status !== 'idle' && (
          <div className="space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[var(--lx-muted)] tabular-nums">
              <span>
                任务状态：
                <strong className="text-[var(--lx-text)]">
                  {syncJob.status === 'running'
                    ? '同步进行中…'
                    : syncJob.status === 'completed'
                      ? '已完成'
                      : syncJob.status === 'stopped'
                        ? '已手动停止'
                        : '异常终止'}
                </strong>
                {' · '}
                进度 {syncJob.scanned} / {syncJob.total}
              </span>
              <span>
                新上传 {syncJob.uploaded} ({formatBytes(syncJob.bytesUploaded)}) · 已跳过 {syncJob.skipped}
                {syncJob.deletedLocal > 0 ? ` · 已释放本地 ${syncJob.deletedLocal} 个 (${formatBytes(syncJob.bytesFreed)})` : ''}
                {syncJob.failed > 0 ? ` · 失败 ${syncJob.failed}` : ''}
              </span>
            </div>
            <div className="w-full h-2 rounded-full bg-[var(--lx-pill)] overflow-hidden">
              <div
                className="h-full bg-[var(--earth-primary)] transition-all duration-300"
                style={{ width: `${syncJob.total > 0 ? Math.min(100, Math.round((syncJob.scanned / syncJob.total) * 100)) : 0}%` }}
              />
            </div>
            {syncJob.lastError && (
              <p className="text-[11px] text-amber-500">最近错误：{syncJob.lastError}</p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
