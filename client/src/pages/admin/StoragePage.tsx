import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpToLine,
  CheckCircle2,
  Cloud,
  CloudUpload,
  Database,
  Eye,
  EyeOff,
  Loader2,
  Pencil,
  PlugZap,
  Plus,
  Power,
  PowerOff,
  RefreshCw,
  Save,
  ShieldCheck,
  Square,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  adminApi,
  type R2AllocationStrategy,
  type R2BackfillJobStatus,
  type R2BucketPublic,
  type R2ConnectionTestResult,
  type R2StoragePublicConfig,
} from '../../api/admin';

const STRATEGY_OPTIONS: Array<{
  value: R2AllocationStrategy;
  label: string;
  desc: string;
}> = [
  {
    value: 'lowest_usage_ratio',
    label: '使用率最低均衡',
    desc: '优先使用已用容量占配额比例较低的桶',
  },
  {
    value: 'most_free',
    label: '剩余空间最大优先',
    desc: '每次优先写入剩余 GB 最多的健康桶',
  },
  {
    value: 'priority_fill',
    label: '按优先级顺序填满',
    desc: '按优先级从小到大依次填满，达安全水位线后自动切下一桶',
  },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

interface BucketFormState {
  id: number | null;
  name: string;
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  hasExistingSecret: boolean;
  secretMasked: string;
  publicBaseUrl: string;
  keyPrefix: string;
  quotaGb: number;
  priority: string;
  isActive: boolean;
}

const emptyBucketForm = (nextPriority = 0): BucketFormState => ({
  id: null,
  name: '',
  accountId: '',
  bucket: '',
  accessKeyId: '',
  secretAccessKey: '',
  hasExistingSecret: false,
  secretMasked: '',
  publicBaseUrl: '',
  keyPrefix: '',
  quotaGb: 10,
  priority: String(nextPriority),
  isActive: true,
});

export default function StoragePage() {
  const [config, setConfig] = useState<R2StoragePublicConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingGlobal, setSavingGlobal] = useState(false);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [busyBucketId, setBusyBucketId] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [testResult, setTestResult] = useState<R2ConnectionTestResult | null>(null);

  const [enabled, setEnabled] = useState(false);
  const [storeReferences, setStoreReferences] = useState(true);
  const [storeUploads, setStoreUploads] = useState(true);
  const [deleteLocalAfterNewUpload, setDeleteLocalAfterNewUpload] = useState(true);
  const [allocationStrategy, setAllocationStrategy] = useState<R2AllocationStrategy>('lowest_usage_ratio');
  const [safetyThresholdPercent, setSafetyThresholdPercent] = useState(95);
  const [autoFailover, setAutoFailover] = useState(true);

  const [bucketModal, setBucketModal] = useState<BucketFormState | null>(null);
  const [showSecret, setShowSecret] = useState(false);
  const [modalSaving, setModalSaving] = useState(false);
  const [modalTesting, setModalTesting] = useState(false);
  const [modalTestResult, setModalTestResult] = useState<R2ConnectionTestResult | null>(null);

  const [syncJob, setSyncJob] = useState<R2BackfillJobStatus | null>(null);
  const [localSummary, setLocalSummary] = useState<{ fileCount: number; totalBytes: number } | null>(null);
  const [deleteLocalAfterUpload, setDeleteLocalAfterUpload] = useState(false);
  const [minAgeHours, setMinAgeHours] = useState(24);
  const [syncBusy, setSyncBusy] = useState(false);

  const applyConfig = (data: R2StoragePublicConfig) => {
    setConfig(data);
    setEnabled(Boolean(data.enabled));
    setStoreReferences(data.storeReferences !== false);
    setStoreUploads(data.storeUploads !== false);
    setDeleteLocalAfterNewUpload(Boolean(data.deleteLocalAfterUpload));
    setAllocationStrategy(data.allocationStrategy || 'lowest_usage_ratio');
    setSafetyThresholdPercent(data.safetyThresholdPercent || 95);
    setAutoFailover(data.autoFailover !== false);
  };

  const loadSyncStatus = async () => {
    try {
      const data = await adminApi.getR2SyncStatus();
      setSyncJob(data.job);
      setLocalSummary(data.localSummary);
    } catch {
      // Non-critical status poll
    }
  };

  useEffect(() => {
    let active = true;
    adminApi
      .getR2StorageConfig()
      .then((data) => {
        if (active) applyConfig(data);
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

  const handleSaveGlobal = async () => {
    if (savingGlobal) return;
    setSavingGlobal(true);
    setError('');
    setNotice('');
    try {
      const res = await adminApi.updateR2StorageConfig({
        enabled,
        storeReferences,
        storeUploads,
        deleteLocalAfterUpload: deleteLocalAfterNewUpload,
        allocationStrategy,
        safetyThresholdPercent,
        autoFailover,
      });
      applyConfig(res.config);
      setNotice(res.message || 'R2 全局存储与智能分配策略已保存并生效');
    } catch (err: any) {
      if (config) applyConfig(config);
      setError(err?.message || '保存全局策略失败');
    } finally {
      setSavingGlobal(false);
    }
  };

  const openAddModal = () => {
    setModalTestResult(null);
    setShowSecret(false);
    setBucketModal(emptyBucketForm(config?.buckets.length || 0));
  };

  const openEditModal = (b: R2BucketPublic) => {
    setModalTestResult(null);
    setShowSecret(false);
    setBucketModal({
      id: b.id,
      name: b.name,
      accountId: b.accountId,
      bucket: b.bucket,
      accessKeyId: b.accessKeyId,
      secretAccessKey: '',
      hasExistingSecret: b.hasSecretAccessKey,
      secretMasked: b.secretAccessKeyMasked,
      publicBaseUrl: b.publicBaseUrl,
      keyPrefix: b.keyPrefix,
      quotaGb: b.quotaGb,
      priority: String(b.priority),
      isActive: b.isActive,
    });
  };

  const handleModalTest = async () => {
    if (!bucketModal || modalTesting) return;
    setModalTesting(true);
    setModalTestResult(null);
    try {
      const payload = {
        accountId: bucketModal.accountId.trim(),
        bucket: bucketModal.bucket.trim(),
        accessKeyId: bucketModal.accessKeyId.trim(),
        ...(bucketModal.secretAccessKey.trim() ? { secretAccessKey: bucketModal.secretAccessKey.trim() } : {}),
        publicBaseUrl: bucketModal.publicBaseUrl.trim(),
        keyPrefix: bucketModal.keyPrefix.trim(),
        ...(bucketModal.id ? { bucketId: bucketModal.id } : {}),
      };
      const res = await adminApi.testR2StorageConfig(payload);
      setModalTestResult(res);
    } catch (err: any) {
      setModalTestResult({
        ok: false,
        bucketOk: false,
        uploadOk: false,
        publicUrlOk: null,
        latencyMs: 0,
        message: err?.message || '连接测试失败',
      });
    } finally {
      setModalTesting(false);
    }
  };

  const handleModalSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bucketModal || modalSaving) return;
    setModalSaving(true);
    setError('');
    setNotice('');
    try {
      const payload = {
        name: bucketModal.name.trim() || bucketModal.bucket.trim(),
        accountId: bucketModal.accountId.trim(),
        bucket: bucketModal.bucket.trim(),
        accessKeyId: bucketModal.accessKeyId.trim(),
        ...(bucketModal.secretAccessKey.trim() ? { secretAccessKey: bucketModal.secretAccessKey.trim() } : {}),
        publicBaseUrl: bucketModal.publicBaseUrl.trim(),
        keyPrefix: bucketModal.keyPrefix.trim(),
        quotaGb: Number(bucketModal.quotaGb) > 0 ? Number(bucketModal.quotaGb) : 10,
        priority: (() => {
          const parsed = bucketModal.priority.trim() === '' ? 0 : Number(bucketModal.priority);
          return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : 0;
        })(),
        isActive: bucketModal.isActive,
      };
      const res = bucketModal.id
        ? await adminApi.updateR2Bucket(bucketModal.id, payload)
        : await adminApi.createR2Bucket(payload);
      applyConfig(res.config);
      setBucketModal(null);
      setNotice(res.message);
    } catch (err: any) {
      setModalTestResult({
        ok: false,
        bucketOk: false,
        uploadOk: false,
        publicUrlOk: null,
        latencyMs: 0,
        message: err?.message || '保存 R2 桶失败',
      });
    } finally {
      setModalSaving(false);
    }
  };

  const handleRefreshBucketUsage = async (bucketId: number) => {
    if (busyBucketId !== null) return;
    setBusyBucketId(bucketId);
    setError('');
    setNotice('');
    try {
      const res = await adminApi.refreshR2BucketUsage(bucketId);
      applyConfig(res.config);
      setNotice(
        `已更新桶空间：已用 ${formatBytes(res.usage.usedBytes)}（${res.usage.objectCount} 个对象），剩余 ${formatBytes(res.usage.remainingBytes)}`,
      );
    } catch (err: any) {
      setError(err?.message || '查询 R2 空间失败');
    } finally {
      setBusyBucketId(null);
    }
  };

  const handleRefreshAllUsage = async () => {
    if (refreshingAll) return;
    setRefreshingAll(true);
    setError('');
    setNotice('');
    try {
      const res = await adminApi.refreshAllR2BucketsUsage();
      applyConfig(res.config);
      const okCount = res.results.filter((r) => r.ok).length;
      const failCount = res.results.length - okCount;
      setNotice(`已刷新 ${okCount} 个 R2 桶的实时空间占用${failCount > 0 ? `（${failCount} 个查询失败）` : ''}`);
    } catch (err: any) {
      setError(err?.message || '批量刷新空间失败');
    } finally {
      setRefreshingAll(false);
    }
  };

  const handleTestBucket = async (bucket: R2BucketPublic) => {
    if (busyBucketId !== null) return;
    setBusyBucketId(bucket.id);
    setError('');
    setNotice('');
    setTestResult(null);
    try {
      const res = await adminApi.testR2Bucket(bucket.id);
      setTestResult({ ...res, message: `[${bucket.name}] ${res.message}` });
    } catch (err: any) {
      setTestResult({
        ok: false,
        bucketOk: false,
        uploadOk: false,
        publicUrlOk: null,
        latencyMs: 0,
        message: `[${bucket.name}] ${err?.message || '连接测试失败'}`,
      });
    } finally {
      setBusyBucketId(null);
    }
  };

  const handleToggleBucket = async (bucket: R2BucketPublic) => {
    if (busyBucketId !== null) return;
    setBusyBucketId(bucket.id);
    setError('');
    try {
      const res = await adminApi.updateR2Bucket(bucket.id, { isActive: !bucket.isActive });
      applyConfig(res.config);
    } catch (err: any) {
      setError(err?.message || '切换桶状态失败');
    } finally {
      setBusyBucketId(null);
    }
  };

  const handleReorderBuckets = async (bucketId: number, mode: 'top' | 'up' | 'down') => {
    if (!config?.buckets.length || busyBucketId !== null) return;
    const ids = config.buckets.map((b) => b.id);
    const idx = ids.indexOf(bucketId);
    if (idx < 0) return;
    const nextIds = [...ids];
    if (mode === 'top') {
      if (idx === 0) return;
      nextIds.splice(idx, 1);
      nextIds.unshift(bucketId);
    } else if (mode === 'up') {
      if (idx === 0) return;
      [nextIds[idx - 1], nextIds[idx]] = [nextIds[idx], nextIds[idx - 1]];
    } else {
      if (idx >= nextIds.length - 1) return;
      [nextIds[idx], nextIds[idx + 1]] = [nextIds[idx + 1], nextIds[idx]];
    }
    setBusyBucketId(bucketId);
    setError('');
    setNotice('');
    try {
      const res = await adminApi.reorderR2Buckets(nextIds);
      applyConfig(res.config);
      setNotice(res.message || 'R2 存储桶优先级顺序已更新');
    } catch (err: any) {
      setError(err?.message || '调整桶优先级失败');
    } finally {
      setBusyBucketId(null);
    }
  };

  const handleDeleteBucket = async (bucket: R2BucketPublic) => {
    if (busyBucketId !== null) return;
    if (!window.confirm(`确定删除 R2 桶「${bucket.name}」(${bucket.bucket})？仅删除本系统配置，不会删除 Cloudflare 上的实际文件。`)) {
      return;
    }
    setBusyBucketId(bucket.id);
    setError('');
    setNotice('');
    try {
      const res = await adminApi.deleteR2Bucket(bucket.id);
      applyConfig(res.config);
      setNotice(res.message);
    } catch (err: any) {
      setError(err?.message || '删除 R2 桶失败');
    } finally {
      setBusyBucketId(null);
    }
  };

  const handleStartSync = async () => {
    if (syncBusy) return;
    if (
      !window.confirm(deleteLocalAfterUpload ? `确认将本地历史文件同步到 R2，并自动删除超过 ${minAgeHours} 小时且已确认上云的服务器本地副本？` : '确认要单独把历史文件复制到 R2 吗？切换新作品存储位置无需此操作。')
    ) {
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

  const totalQuota = config?.totalQuotaBytes || 0;
  const totalUsed = config?.totalUsedBytes || 0;
  const totalRemaining = config?.totalRemainingBytes || 0;
  const totalPct = totalQuota > 0 ? Math.min(100, Math.round((totalUsed / totalQuota) * 1000) / 10) : 0;
  const activeStrategy = config?.allocationStrategy || allocationStrategy;
  const activeThreshold = config?.safetyThresholdPercent || safetyThresholdPercent;
  const activePriorityCounts = new Map<number, number>();
  for (const bucket of config?.buckets || []) {
    if (bucket.isActive) {
      activePriorityCounts.set(bucket.priority, (activePriorityCounts.get(bucket.priority) || 0) + 1);
    }
  }
  const bucketOrderHint =
    activeStrategy === 'priority_fill'
      ? `当前按优先级顺序填满：数字越小越优先写入；单桶达 ${activeThreshold}% 水位线后自动切下一桶`
      : activeStrategy === 'most_free'
        ? `当前按剩余空间最大优先分配（优先级仅在平局时兜底）；单桶达 ${activeThreshold}% 水位线后自动切桶`
        : `当前按使用率最低均衡分配（优先级仅在平局时兜底）；单桶达 ${activeThreshold}% 水位线后自动切桶`;

  return (
    <div className="max-w-[1240px] mx-auto space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-[20px] font-semibold tracking-tight text-[var(--lx-text)] flex items-center gap-2">
            <Cloud className="w-5 h-5 text-[var(--earth-primary)]" />
            R2 多桶对象存储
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
            {config?.enabled && config?.configured
              ? `新作品通过 Worker 存入 R2 · ${config.buckets.filter((b) => b.isActive).length} 个活跃桶`
              : '新作品保存在网站服务器，历史作品仍从原位置读取'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRefreshAllUsage()}
            disabled={loading || refreshingAll || !config?.buckets.length}
            className="admin-btn-ghost admin-compact-btn inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshingAll ? 'animate-spin' : ''}`} />
            {refreshingAll ? '刷新空间中…' : '刷新全部空间'}
          </button>
          <button
            type="button"
            onClick={openAddModal}
            className="admin-btn-primary admin-compact-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs"
          >
            <Plus className="w-3.5 h-3.5" />
            添加 R2 桶
          </button>
        </div>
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
            testResult.ok ? 'border-emerald-500/30 bg-emerald-500/10' : 'border-amber-500/30 bg-amber-500/10'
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

      {/* Pool Overview + Global Switches */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <section className="admin-panel p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--lx-text)] flex items-center gap-1.5">
              <Database className="w-4 h-4 text-[var(--earth-primary)]" />
              R2 存储池总空间
            </span>
            <span className="text-[11px] text-[var(--lx-muted)] tabular-nums">
              {config?.buckets.filter((b) => b.isActive).length || 0} 个启用桶
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2 tabular-nums">
            <strong className="text-xl font-bold text-[var(--lx-text)]">{formatBytes(totalRemaining)}</strong>
            <span className="text-xs text-[var(--lx-muted)]">
              剩余 / 总配额 {formatBytes(totalQuota)}
            </span>
          </div>
          <div className="w-full h-2 rounded-full bg-[var(--lx-pill)] overflow-hidden">
            <div
              className={`h-full transition-all ${
                totalPct >= 95 ? 'bg-rose-500' : totalPct >= 80 ? 'bg-amber-500' : 'bg-emerald-500'
              }`}
              style={{ width: `${totalPct}%` }}
            />
          </div>
          <p className="text-[11px] text-[var(--lx-muted)] tabular-nums">
            已用 {formatBytes(totalUsed)} ({totalPct}%) · 满额后自动切换到下一个有余量的 R2 桶
          </p>
        </section>

        <section className="lg:col-span-2 admin-panel p-4 flex flex-col justify-between gap-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[var(--lx-text)]">全局开关与智能分配策略</h2>
              <p className="text-xs text-[var(--lx-muted)] mt-0.5">
                按策略为新文件选择存储桶，优先使用低于安全水位的桶。后台每 6 小时校准一次实际用量。
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleSaveGlobal()}
              disabled={loading || savingGlobal}
              className="admin-btn-primary admin-compact-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs"
            >
              {savingGlobal ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              {savingGlobal ? '保存中…' : '保存策略'}
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
            <label className="admin-panel-subtle px-3 py-2.5 flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-[var(--earth-primary)]"
              />
              <span className="font-medium text-[var(--lx-text)]">新作品使用 Cloudflare R2</span>
            </label>
            <label className="admin-panel-subtle px-3 py-2.5 flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                disabled={!enabled}
                checked={storeReferences}
                onChange={(e) => setStoreReferences(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-[var(--earth-primary)]"
              />
              <span className="text-[var(--lx-text)]">备份新产生的本地参考素材</span>
            </label>
            <label className="admin-panel-subtle px-3 py-2.5 flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                disabled={!enabled}
                checked={storeUploads}
                onChange={(e) => setStoreUploads(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-[var(--earth-primary)]"
              />
              <span className="text-[var(--lx-text)]">备份新产生的本地附件和预览</span>
            </label>
          </div>

          <p className="text-xs text-[var(--lx-muted)]">
            保存策略后，新作品按开始保存时的设置写入。开启时由 Worker 直存 R2，关闭时保存在网站服务器。切换不会迁移或删除旧文件。请保留原有桶、域名和 Worker 配置，以便读取历史作品。
          </p>
          {/* Smart Allocation Strategy Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {STRATEGY_OPTIONS.map((opt) => {
              const selected = allocationStrategy === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setAllocationStrategy(opt.value)}
                  className={`text-left px-3 py-2.5 rounded-xl border transition-all ${
                    selected
                      ? 'border-[var(--earth-primary)] bg-[var(--earth-primary)]/10'
                      : 'border-[var(--lx-border)] bg-[var(--lx-surface-subtle)] hover:border-[var(--lx-muted)]/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--lx-text)]">{opt.label}</span>
                    <span
                      className={`w-2 h-2 rounded-full ${
                        selected ? 'bg-[var(--earth-primary)]' : 'bg-[var(--lx-border)]'
                      }`}
                    />
                  </div>
                  <p className="text-[11px] text-[var(--lx-muted)] mt-1 leading-relaxed">{opt.desc}</p>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-[var(--lx-border)] text-xs">
            <div className="flex flex-col gap-1.5">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoFailover}
                  onChange={(e) => setAutoFailover(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-[var(--earth-primary)]"
                />
                <span className="text-[var(--lx-text)]">故障自动切换（单桶报错时自动顺延下一个健康桶并冷却 2 分钟）</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!enabled}
                  checked={deleteLocalAfterNewUpload}
                  onChange={(e) => setDeleteLocalAfterNewUpload(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-[var(--earth-primary)]"
                />
                <span className="text-[var(--lx-text)]">校验后清理新备份的本地副本和临时文件</span>
              </label>
            </div>
            <label className="inline-flex items-center gap-2 text-[var(--lx-muted)]">
              <span>安全水位线</span>
              <select
                value={safetyThresholdPercent}
                onChange={(e) => setSafetyThresholdPercent(Number(e.target.value))}
                className="admin-input !w-auto !py-1 !px-2 text-xs"
              >
                <option value={85}>85%（提前切桶）</option>
                <option value={90}>90%</option>
                <option value={95}>95%（推荐）</option>
                <option value={98}>98%</option>
                <option value={100}>100%（用满配额）</option>
              </select>
            </label>
          </div>
        </section>
      </div>

      {/* Multi-Bucket List */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[var(--lx-text)]">已配置的 R2 存储桶 ({config?.buckets.length || 0})</h2>
          <span className="text-[11px] text-[var(--lx-muted)]">{bucketOrderHint}</span>
        </div>

        {loading ? (
          <div className="admin-panel py-12 text-center text-xs text-[var(--lx-muted)]">正在加载 R2 存储桶…</div>
        ) : !config?.buckets.length ? (
          <div className="admin-panel py-12 px-4 text-center space-y-3">
            <Cloud className="w-8 h-8 text-[var(--lx-muted)] mx-auto opacity-60" />
            <div className="text-xs text-[var(--lx-muted)]">点击「添加 R2 桶」即可接入当前或其他 Cloudflare 账号的公开桶。</div>
            <button
              type="button"
              onClick={openAddModal}
              className="admin-btn-primary admin-compact-btn inline-flex items-center gap-1.5 px-4 py-1.5 text-xs"
            >
              <Plus className="w-3.5 h-3.5" />
              添加第一个 R2 桶
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {config.buckets.map((b, idx) => {
              const busy = busyBucketId === b.id;
              const duplicatePriority = b.isActive && (activePriorityCounts.get(b.priority) || 0) > 1;
              const barColor =
                b.usagePercent >= 95 ? 'bg-rose-500' : b.usagePercent >= 80 ? 'bg-amber-500' : 'bg-emerald-500';
              return (
                <article key={b.id} className="admin-panel p-4 space-y-3.5 flex flex-col justify-between">
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h3 className="text-sm font-semibold text-[var(--lx-text)] truncate">{b.name}</h3>
                          <span className="px-1.5 py-0.5 rounded bg-[var(--lx-pill)] text-[10px] text-[var(--lx-muted)] tabular-nums shrink-0">
                            优先级 {b.priority}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0 ${
                              b.isActive
                                ? 'bg-emerald-500/15 text-emerald-500'
                                : 'bg-[var(--lx-pill)] text-[var(--lx-muted)]'
                            }`}
                          >
                            {b.isActive ? '已启用' : '已停用'}
                          </span>
                          {config.enabled && b.isActive && config.recommendedBucketId === b.id && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0 bg-indigo-500/15 text-indigo-400">
                              当前优先写入
                            </span>
                          )}
                          {b.inCooldown && (
                            <span
                              title={
                                b.cooldownUntil
                                  ? `该桶最近写入报错，冷却至 ${new Date(b.cooldownUntil).toLocaleTimeString('zh-CN', { hour12: false })}`
                                  : '该桶最近写入报错，正在自动冷却'
                              }
                              className="px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0 bg-rose-500/15 text-rose-400"
                            >
                              故障冷却中
                            </span>
                          )}
                          {b.usagePercent >= (config.safetyThresholdPercent || 95) && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0 bg-amber-500/15 text-amber-500">
                              已达水位
                            </span>
                          )}
                          {duplicatePriority && activeStrategy === 'priority_fill' && (
                            <span
                              title="多个启用桶优先级相同，系统将按创建顺序兜底；可点击下方排序按钮调整"
                              className="px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0 bg-amber-500/10 text-amber-500"
                            >
                              优先级并列
                            </span>
                          )}
                        </div>
                        <div className="mt-1 text-[11px] font-mono text-[var(--lx-muted)] truncate">
                          {b.bucket} · {b.publicBaseUrl}
                          {b.keyPrefix ? `/${b.keyPrefix}` : ''}
                        </div>
                      </div>
                    </div>

                    {/* Space Usage Meter */}
                    <div className="admin-panel-subtle p-3 space-y-2">
                      <div className="flex items-center justify-between text-xs tabular-nums">
                        <span className="text-[var(--lx-text)] font-medium">
                          剩余 <strong className={b.usagePercent >= 90 ? 'text-rose-500' : 'text-emerald-500'}>{formatBytes(b.remainingBytes)}</strong>
                        </span>
                        <span className="text-[var(--lx-muted)]">
                          已用 {formatBytes(b.usedBytes)} / {b.quotaGb} GB ({b.usagePercent}%)
                        </span>
                      </div>
                      <div className="w-full h-2 rounded-full bg-[var(--lx-surface)] overflow-hidden border border-[var(--lx-border)]">
                        <div className={`h-full transition-all ${barColor}`} style={{ width: `${b.usagePercent}%` }} />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-[var(--lx-muted)] tabular-nums">
                        <span>对象数：{b.objectCount.toLocaleString()} 个</span>
                        <span>
                          {b.lastUsageCheckedAt
                            ? `上次统计：${new Date(b.lastUsageCheckedAt).toLocaleString('zh-CN', { hour12: false })}`
                            : '尚未查询实际占用（点击刷新空间）'}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--lx-border)]">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRefreshBucketUsage(b.id)}
                        className="admin-btn-ghost admin-action-btn inline-flex items-center gap-1 px-2.5 py-1 text-[11px]"
                      >
                        <RefreshCw className={`w-3 h-3 ${busy ? 'animate-spin' : ''}`} />
                        刷新空间
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleTestBucket(b)}
                        className="admin-btn-ghost admin-action-btn inline-flex items-center gap-1 px-2.5 py-1 text-[11px]"
                      >
                        <PlugZap className="w-3 h-3" />
                        测活
                      </button>
                    </div>
                    <div className="flex items-center gap-1">
                      {config.buckets.length > 1 && (
                        <>
                          {idx > 0 && (
                            <button
                              type="button"
                              disabled={busyBucketId !== null}
                              onClick={() => void handleReorderBuckets(b.id, 'top')}
                              title="设为最优先（置顶为优先级 0）"
                              className="admin-quiet-action admin-action-btn inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px]"
                            >
                              <ArrowUpToLine className="w-3 h-3" />
                              设为优先
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busyBucketId !== null || idx === 0}
                            onClick={() => void handleReorderBuckets(b.id, 'up')}
                            title="提高优先级"
                            aria-label={`提高 ${b.name} 优先级`}
                            className="admin-quiet-action admin-action-btn p-1.5 rounded-md disabled:opacity-35"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={busyBucketId !== null || idx === config.buckets.length - 1}
                            onClick={() => void handleReorderBuckets(b.id, 'down')}
                            title="降低优先级"
                            aria-label={`降低 ${b.name} 优先级`}
                            className="admin-quiet-action admin-action-btn p-1.5 rounded-md disabled:opacity-35"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => openEditModal(b)}
                        className="admin-quiet-action admin-action-btn inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs"
                      >
                        <Pencil className="w-3 h-3" />
                        编辑
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleToggleBucket(b)}
                        title={b.isActive ? '停用' : '启用'}
                        className="admin-quiet-action admin-action-btn p-1.5 rounded-md"
                      >
                        {b.isActive ? (
                          <Power className="w-3.5 h-3.5 text-emerald-500" />
                        ) : (
                          <PowerOff className="w-3.5 h-3.5 text-[var(--lx-muted)]" />
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDeleteBucket(b)}
                        title="删除桶配置"
                        className="admin-quiet-action is-danger admin-action-btn p-1.5 rounded-md"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Historical Backfill + Setup Guide */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
        <section className="lg:col-span-2 admin-panel p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[var(--lx-text)] flex items-center gap-2">
                <CloudUpload className="w-4 h-4 text-[var(--earth-primary)]" />
                手动迁移历史文件（独立操作）
              </h2>
              <p className="text-xs text-[var(--lx-muted)] mt-0.5">
                仅在手动确认后，将服务器 <code className="font-mono">data/uploads/</code> 中的历史视频、图片与音乐批量同步到活跃 R2 桶（满额自动切下一桶）。
              </p>
            </div>
            <div className="flex items-center gap-2 text-xs text-[var(--lx-muted)] tabular-nums">
              <span>
                本地占用：{localSummary ? `${localSummary.fileCount} 个文件 · ${formatBytes(localSummary.totalBytes)}` : '统计中…'}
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
                <span className="text-[var(--lx-text)] font-medium">校验 R2 原件和公网文件完整后清理本地旧副本</span>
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
                disabled={syncBusy || !enabled || !config?.enabled || !config?.configured}
                className="admin-btn-primary admin-compact-btn inline-flex items-center gap-1.5 px-4 py-1.5 text-xs"
              >
                {syncBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CloudUpload className="w-3.5 h-3.5" />}
                一键同步历史文件到 R2
              </button>
            )}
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
                  {syncJob.deletedLocal > 0 ? ` · 已释放 ${syncJob.deletedLocal} 个 (${formatBytes(syncJob.bytesFreed)})` : ''}
                  {syncJob.failed > 0 ? ` · 失败 ${syncJob.failed}` : ''}
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-[var(--lx-pill)] overflow-hidden">
                <div
                  className="h-full bg-[var(--earth-primary)] transition-all duration-300"
                  style={{ width: `${syncJob.total > 0 ? Math.min(100, Math.round((syncJob.scanned / syncJob.total) * 100)) : 0}%` }}
                />
              </div>
              {syncJob.lastError && <p className="text-[11px] text-amber-500">最近错误：{syncJob.lastError}</p>}
            </div>
          )}
        </section>

        <section className="admin-panel p-4 space-y-2.5 text-xs">
          <h3 className="font-semibold text-[var(--lx-text)] flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-[var(--earth-primary)]" />
            多桶额度说明
          </h3>
          <ul className="list-disc pl-4 space-y-1.5 text-[var(--lx-muted)] leading-relaxed">
            <li>同一 Cloudflare 账号下的桶共享 R2 免费额度。本站配额用于分配写入，无法限制 Cloudflare 账单。</li>
            <li>跨账号添加公开桶无需修改 Worker。请保留历史桶的绑定和域名，私有桶请保持非公开。</li>
            <li>历史链接保持不变。公开成片优先从 CDN 播放，受保护文件需先通过本站权限校验。请备份数据库和存储配置，私有素材解密需要原数据库。</li>
          </ul>
        </section>
      </div>

      {/* Add / Edit Bucket Modal */}
      {bucketModal && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !modalSaving && setBucketModal(null)}
        >
          <form
            role="dialog"
            aria-modal="true"
            onSubmit={handleModalSave}
            onClick={(e) => e.stopPropagation()}
            className="admin-panel w-full max-w-2xl p-6 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between pb-3 border-b border-[var(--lx-border)]">
              <h3 className="text-base font-semibold text-[var(--lx-text)]">
                {bucketModal.id ? `编辑 R2 存储桶：${bucketModal.name}` : '添加 Cloudflare R2 存储桶'}
              </h3>
              <button
                type="button"
                onClick={() => setBucketModal(null)}
                className="admin-quiet-action p-1 rounded-lg"
                aria-label="关闭弹窗"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-[var(--lx-muted)]">
              可使用其他 Cloudflare 账号。填写该桶的账号 ID、R2 对象读写凭据和 HTTPS 域名后点「测试连接」。Worker 将写入、读取并清理测试文件。
            </p>
            {modalTestResult && (
              <div
                className={`rounded-xl border px-3.5 py-2.5 text-xs space-y-1 ${
                  modalTestResult.ok
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-500'
                }`}
              >
                <div className="font-medium">{modalTestResult.message}</div>
                {modalTestResult.ok && modalTestResult.latencyMs > 0 && (
                  <div className="text-[11px] opacity-80">
                    Bucket 鉴权：{modalTestResult.bucketOk ? '✅' : '❌'} · 写入：{modalTestResult.uploadOk ? '✅' : '❌'} · 公网域名：
                    {modalTestResult.publicUrlOk === null ? '—' : modalTestResult.publicUrlOk ? '✅' : '❌'} · {modalTestResult.latencyMs}ms
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-medium text-[var(--lx-text)] mb-1">显示名称</label>
                <input
                  type="text"
                  value={bucketModal.name}
                  onChange={(e) => setBucketModal({ ...bucketModal, name: e.target.value })}
                  placeholder="例如：主账号 R2 #1"
                  className="admin-input w-full px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--lx-text)] mb-1">Bucket 名称 *</label>
                <input
                  type="text"
                  required
                  value={bucketModal.bucket}
                  onChange={(e) => setBucketModal({ ...bucketModal, bucket: e.target.value })}
                  placeholder="例如：shotvideo-media"
                  className="admin-input w-full px-3 py-2 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--lx-text)] mb-1">Cloudflare Account ID *</label>
                <input
                  type="text"
                  required
                  value={bucketModal.accountId}
                  onChange={(e) => setBucketModal({ ...bucketModal, accountId: e.target.value })}
                  placeholder="32 位账号 ID"
                  className="admin-input w-full px-3 py-2 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--lx-text)] mb-1">Access Key ID *</label>
                <input
                  type="text"
                  required
                  value={bucketModal.accessKeyId}
                  onChange={(e) => setBucketModal({ ...bucketModal, accessKeyId: e.target.value })}
                  placeholder="R2 API Token Access Key ID"
                  className="admin-input w-full px-3 py-2 text-xs font-mono"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-[var(--lx-text)] mb-1 flex items-center justify-between">
                  <span>Secret Access Key {bucketModal.hasExistingSecret ? '' : '*'}</span>
                  {bucketModal.hasExistingSecret && (
                    <span className="text-[11px] font-normal text-emerald-500">已保存 ({bucketModal.secretMasked})</span>
                  )}
                </label>
                <div className="relative">
                  <input
                    type={showSecret ? 'text' : 'password'}
                    required={!bucketModal.hasExistingSecret}
                    value={bucketModal.secretAccessKey}
                    onChange={(e) => setBucketModal({ ...bucketModal, secretAccessKey: e.target.value })}
                    placeholder={bucketModal.hasExistingSecret ? '留空保留原密钥' : '粘贴 Secret Access Key'}
                    autoComplete="new-password"
                    className="admin-input w-full pl-3 pr-9 py-2 text-xs font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSecret((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--lx-muted)] hover:text-[var(--lx-text)]"
                  >
                    {showSecret ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-[var(--lx-text)] mb-1">公开访问域名 (Public Base URL) *</label>
                <input
                  type="url"
                  required
                  value={bucketModal.publicBaseUrl}
                  onChange={(e) => setBucketModal({ ...bucketModal, publicBaseUrl: e.target.value })}
                  placeholder="https://media.zhubo.asia 或 https://pub-xxxx.r2.dev"
                  className="admin-input w-full px-3 py-2 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--lx-text)] mb-1">配额上限 (GB)</label>
                <input
                  type="number"
                  min={1}
                  max={10000}
                  step={0.5}
                  value={bucketModal.quotaGb}
                  onChange={(e) => setBucketModal({ ...bucketModal, quotaGb: Number(e.target.value) })}
                  className="admin-input w-full px-3 py-2 text-xs tabular-nums"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-medium text-[var(--lx-text)] mb-1">
                    优先级 <span className="font-normal text-[var(--lx-muted)]">（越小越优先，0 最高）</span>
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={999}
                    value={bucketModal.priority}
                    onChange={(e) => setBucketModal({ ...bucketModal, priority: e.target.value })}
                    className="admin-input w-full px-3 py-2 text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--lx-text)] mb-1">路径前缀</label>
                  <input
                    type="text"
                    value={bucketModal.keyPrefix}
                    onChange={(e) => setBucketModal({ ...bucketModal, keyPrefix: e.target.value })}
                    placeholder="可选"
                    className="admin-input w-full px-3 py-2 text-xs font-mono"
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[var(--lx-border)]">
              <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={bucketModal.isActive}
                  onChange={(e) => setBucketModal({ ...bucketModal, isActive: e.target.checked })}
                  className="h-3.5 w-3.5 rounded accent-[var(--earth-primary)]"
                />
                <span className="text-[var(--lx-text)]">保存后立即启用该桶</span>
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleModalTest()}
                  disabled={modalTesting || modalSaving}
                  className="admin-btn-ghost admin-compact-btn inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
                >
                  {modalTesting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PlugZap className="w-3.5 h-3.5" />}
                  测试连接
                </button>
                <button
                  type="submit"
                  disabled={modalSaving}
                  className="admin-btn-primary admin-compact-btn inline-flex items-center gap-1.5 px-4 py-1.5 text-xs"
                >
                  {modalSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  {modalSaving ? '保存中…' : '保存'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
