import MusicOrderRecovery from '../../components/MusicOrderRecovery';
import AdminMusicSources, { useAdminMusicSources } from '../../components/AdminMusicSources';
import { videoTaskPhase } from '../../../../shared/videoTaskPhase';
import { isTaskIdPlaceholder } from '../../../../shared/upstreamTaskId';
import { canDownloadV6kOriginal, canWithdrawTaskSupplement } from '../../../../shared/videoTaskSupplement';
import { videoReviewKind, videoReviewLabel } from '../../../../shared/videoReview';
import React, { useState, useEffect, useCallback } from 'react';
import { PidoiImageReviewActions } from '../../components/PidoiImageReviewActions';
import { MjImageReviewActions } from '../../components/MjImageReviewActions';
import { useNavigate } from 'react-router-dom';
import { Search, Film, Copy, ChevronLeft, ChevronRight, Image, Video, Music, Eye, X, CircleAlert, Loader2, RefreshCw } from 'lucide-react';
import { adminApi } from '../../api/admin';
import { getVideoReferenceAssets } from '../../utils/videoPromptRefs';
import { getContentFailureInfo } from '../../utils/contentFailure';
import { formatBeijingTime } from '../../../../shared/time';
import type { SiYueTianSubmissionTrace } from '../../../../shared/siYueTianSubmissionTrace';
import { formatContentGenerationTime } from '../../utils/videoTiming';
import './ContentsPage.css';

interface ContentItem {
  id: number;
  userId: number;
  type: string;
  title: string;
  inputText: string | null;
  resultUrl: string | null;
  resultText: string | null;
  modelId: string | null;
  cost: number;
  metadata: string;
  status: string;
  createdAt: string;
  userEmail: string | null;
  userName: string | null;
  canCancelLegacyPidoiImage?: boolean;
  siYueTianTrace?: SiYueTianSubmissionTrace;
}

function SubmissionTrace({trace}: {trace: SiYueTianSubmissionTrace}) {
  const title = {
    local_block: '本地已拦截，本次未发送', dispatch_started: '已开始提交，尚无响应记录',
    transport_error: '连接异常，无法确认是否受理', response_unreadable: '已收到响应，无法解析',
    response_uncertain: '已收到响应，受理结果待核实', rejected: '接口已明确拒绝本次提交',
    task_received: '接口已返回任务编号',
  }[trace.stage];
  const reason = trace.localReason && {
    route:'线路检查未通过', capacity:'线路暂不可用', preparation:'请求准备失败',
    batch_guard:'批次状态阻止提交', submission_guard:'订单提交保护',
  }[trace.localReason];
  return <section aria-label="四月天提交记录" className="rounded-xl border p-4 text-xs space-y-1 break-words">
    <div className="font-semibold">四月天提交记录</div>
    <p>{title}{reason && ' · ' + reason}</p>
    <p>北京时间 {formatBeijingTime(trace.at)}{trace.elapsedMs != null && ' · 耗时 ' + trace.elapsedMs + ' ms'}</p>
    {trace.endpoint && <p className="font-mono break-all">POST {trace.endpoint}</p>}
    {trace.bodySentMs != null && <p>已观测到请求体发出 · {trace.bodySentMs} ms</p>}
    {(trace.httpStatus || trace.code) && <p className="font-mono break-all">
      {[trace.httpStatus && 'HTTP ' + trace.httpStatus, trace.code].filter(Boolean).join(' · ')}</p>}
    {trace.requestId && <p className="break-all">接口请求 ID（非任务编号） {trace.requestId}</p>}
    {!!trace.replayCount && <p>API 在本地复用原订单 {trace.replayCount} 次，未重复提交
      {trace.lastReplayAt && ' · 最近一次 ' + formatBeijingTime(trace.lastReplayAt)}</p>}
  </section>;
}

type AdminRoutingInfo = {
  routed: boolean;
  requestedModel: string;
  actualModel: string;
  actualChannel: string;
  reason: string;
  fallbackAt: string;
};

function ReferenceImagePreview({ src, index }: { src: string; index: number; key?: React.Key }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);

  if (failed) {
    return (
      <div className="flex aspect-square w-full flex-col items-center justify-center rounded-lg border border-red-400/25 bg-red-500/10 px-1 text-center text-[10px] text-red-300" title={src}>
        <CircleAlert className="mb-1 h-4 w-4" />
        参考图 {index + 1} 无法加载
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={`ref_${index}`}
      onError={() => setFailed(true)}
      className="w-full aspect-square rounded-lg object-cover border border-white/10 hover:border-indigo-500/50 transition-colors cursor-pointer"
    />
  );
}

const channelDisplayName = (channel: string) => {
  if (channel === 'siyuetian') return '四月天';
  if (channel === 'wx-haidiyue') return 'wx-海底月';
  if (channel === 'hmstudio') return 'HM Studio';
  if (channel === 'mjnewapi') return 'MJNewAPI';
  if (channel === 'julun') return 'Julun';
  return channel || '未知';
};

const routingReasonDisplayName = (reason: string) => {
  if (reason === 'siyuetian_disabled') return '四月天后台已停用';
  if (reason === 'siyuetian_round_robin') return '四月天 / Julun 请求平分';
  if (reason === 'siyuetian_upstream_concurrency') return '四月天上游返回并发错误';
  if (reason === 'hmstudio_disabled') return 'HM 后台已停用';
  if (reason === 'hmstudio_capacity') return 'HM 并发池满载';
  if (reason === 'hmstudio_upstream_concurrency') return 'HM 上游返回并发错误';
  return reason || '—';
};

const getAdminRoutingInfo = (item: ContentItem, metadata: Record<string, any>): AdminRoutingInfo | null => {
  const requestedModel = String(metadata.requestedModel || metadata.model || item.modelId || '');
  const routed = Boolean(
    metadata.fallbackFrom
    || metadata.fallbackReason
    || metadata.actualChannel === 'wx-haidiyue'
    || (metadata.actualModel && metadata.actualModel !== requestedModel)
  );
  const isHmStudioTask = requestedModel === 'seedance_v2.5'
    || metadata.actualChannel === 'hmstudio'
    || metadata.fallbackFrom === 'hmstudio';
  if (!routed && !isHmStudioTask) return null;

  return {
    routed,
    requestedModel: requestedModel || '未知',
    actualModel: String(metadata.actualModel || requestedModel || '未知'),
    actualChannel: String(metadata.channelName || '').trim() || channelDisplayName(String(metadata.actualChannel || (routed ? '' : 'hmstudio'))),
    reason: routingReasonDisplayName(String(metadata.fallbackReason || '')),
    fallbackAt: String(metadata.fallbackAt || ''),
  };
};

export default function ContentsPage() {
  const navigate = useNavigate();
  const [items, setItems] = useState<ContentItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [previewItem, setPreviewItem] = useState<ContentItem | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [recoveringId, setRecoveringId] = useState<number | null>(null);
  const [recoveryTaskIdInput, setRecoveryTaskIdInput] = useState('');
  const [downloadingOriginalId, setDownloadingOriginalId] = useState<number | null>(null);
  const [confirmingUnacceptedId, setConfirmingUnacceptedId] = useState<number | null>(null);
  const [bulkPreviewing, setBulkPreviewing] = useState(false);
  const [bulkRecovering, setBulkRecovering] = useState(false);
  const [previewTab, setPreviewTab] = useState<'video' | 'refs'>('video');
  const pageSize = 20;

  const fetchContents = useCallback(async (silent = false, stillCurrent = () => true) => {
    if (!silent) { setLoading(true); setLoadError(null); }
    try {
      const data = await adminApi.getContents({
        page,
        pageSize,
        search: search || undefined,
        status: statusFilter || undefined,
        type: typeFilter || undefined
      });
      if (!stillCurrent()) return;
      setItems(data.items || []);
      setTotal(data.total || 0);
    } catch (e) {
      console.error(e);
      if (!silent && stillCurrent()) setLoadError(e instanceof Error ? e.message : '无法获取内容列表，请稍后重试');
    } finally {
      if (!silent && stillCurrent()) setLoading(false);
    }
  }, [page, pageSize, search, statusFilter, typeFilter]);

  useEffect(() => { let active = true; void fetchContents(false, () => active); return () => { active = false; }; }, [fetchContents]);
  const hasPendingRecords = items.some(item => ['processing','queued','review'].includes(item.status));
  const pendingPreviewId = previewItem && ['processing','queued','review'].includes(previewItem.status) ? previewItem.id : null;
  const shouldRefreshPending = hasPendingRecords || pendingPreviewId !== null;
  useEffect(() => {
    if (loading || !shouldRefreshPending) return;
    let active = true, inFlight = false;
    const refresh = async () => {
      if (!active || inFlight || document.hidden) return;
      inFlight = true;
      try {
        await fetchContents(true, () => active);
        if (pendingPreviewId) {
          const detail = await adminApi.getContent(pendingPreviewId);
          if (active) setPreviewItem(current => current?.id === pendingPreviewId ? {...current,...detail} : current);
        }
      } catch { /* Retain the last visible result and retry on the next interval. */ }
      finally { inFlight = false; }
    };
    const timer = window.setInterval(() => { void refresh(); }, 5000);
    const onVisible = () => { if (!document.hidden) void refresh(); };
    window.addEventListener('focus', onVisible); document.addEventListener('visibilitychange', onVisible);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', onVisible); document.removeEventListener('visibilitychange', onVisible); };
  }, [fetchContents, loading, shouldRefreshPending, pendingPreviewId]);

  useEffect(() => {
    if (!previewItem) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPreviewItem(null);
    };
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', handleEscape);
    };
  }, [previewItem]);

  const totalPages = Math.ceil(total / pageSize);

  const loadFullContent = async (item: ContentItem): Promise<ContentItem> => {
    const metadata = parseMeta(item.metadata);
    const needsLegacyRefundCheck = item.type === 'image' && item.modelId === 'gpt-image-2' && !metadata.imageProtocol
      && ['processing', 'queued', 'review'].includes(item.status);
    if (!needsLegacyRefundCheck && !metadata.listAssetsCompacted && !metadata.listResultCompacted) return item;
    return adminApi.getContent(item.id);
  };

  const openPreview = async (item: ContentItem) => {
    setRecoveryTaskIdInput(getUpstreamTaskId(parseMeta(item.metadata)));
    setPreviewItem(item);
    setPreviewTab('video');
    setPreviewLoading(true);
    try {
      const full = await loadFullContent(item);
      setPreviewItem(full);
      setRecoveryTaskIdInput(getUpstreamTaskId(parseMeta(full.metadata)));
    } catch (error) {
      console.error('Failed to load content detail:', error);
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleReplicate = async (item: ContentItem) => {
    // Fetch the complete record on the destination page, without browser storage limits.
    navigate('/app/video?replicate=' + item.id);
  };

  const handleConfirmNotAccepted = async (item: ContentItem, forceAdminRefund = false) => {
    const confirmText = forceAdminRefund
      ? `确认已核对上游对记录 #${item.id} 无记录或已失效？将强制标记失败并把 ¥${Number(item.cost).toFixed(2)} 全额退回原扣款来源。`
      : `确认记录 #${item.id} 的上游已明确拒绝或未接单？将标记失败并把 ¥${Number(item.cost).toFixed(2)} 退回原扣款来源。若上游实际已接单，请先补录并查询原任务。`;
    if (!window.confirm(confirmText)) return;
    setConfirmingUnacceptedId(item.id);
    try {
      const result = await adminApi.failReviewedContentAndRefund(item.id, forceAdminRefund);
      const refreshed = await adminApi.getContent(item.id);
      setPreviewItem(current => current?.id === item.id ? { ...current, ...refreshed } : current);
      await fetchContents();
      window.alert(result.alreadyResolved ? '该记录已处理，未重复退款' : `已标记失败，已退回 ¥${Number(result.refundedAmount).toFixed(2)}`);
    } catch (error: any) { window.alert(error.message || '标记失败并退款失败'); }
    finally { setConfirmingUnacceptedId(null); }
  };

  const handleDownloadOriginalV6k = async (item: ContentItem, taskId: string) => {
    setDownloadingOriginalId(item.id);
    try {
      const blob = await adminApi.downloadContentOriginalV6k(item.id, taskId);
      const href = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = href;
      link.download = `original-video-${item.id}.mp4`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    } catch (error: any) {
      window.alert(error.message || '原视频下载失败');
    } finally {
      setDownloadingOriginalId(null);
    }
  };

  const handleRecoverUpstream = async (item: ContentItem, supplementedTaskId = '') => {
    const isBatch = Boolean(parseMeta(item.metadata).batchItemId);
    if (!window.confirm(isBatch
      ? '将查询批量任务的原上游结果；成功使用原预扣费用结算，不重复扣费；确认失败按批次设置重试或退款。是否继续？'
      : `${supplementedTaskId ? `将补录上游任务 ID“${supplementedTaskId}”并查询原任务。` : '将查询原上游任务。'}已扣费且未退款的任务不再扣费；已退款任务确认仍在生成或已成功后，按原退款金额补扣原账户。余额不足或查询失败不扣费；不会重新生成。是否继续？`)) return;
    setRecoveringId(item.id);
    try {
      if (supplementedTaskId) await adminApi.saveContentRecoveryTaskId(item.id, supplementedTaskId);
      const result = await adminApi.recoverContentUpstream(item.id);
      if (result.status === 'processing') {
        window.alert(`${result.message}${result.progress ? `（${result.progress}%）` : ''}`);
        const refreshed = await adminApi.getContent(item.id);
        setPreviewItem(current => current?.id === item.id ? { ...current, ...refreshed } : current);
        await fetchContents();
        return;
      }
      if (result.status === 'failed') {
        window.alert(`上游任务确认失败：${result.message}`);
        return;
      }
      window.alert(result.message || '任务已恢复');
    } catch (error: any) {
      window.alert(error.message || '重新获取上游结果失败');
    } finally {
      try {
        const refreshed = await adminApi.getContent(item.id);
        setPreviewItem(current => current?.id === item.id ? { ...current, ...refreshed } : current);
        setRecoveryTaskIdInput(getUpstreamTaskId(parseMeta(refreshed.metadata)));
        await fetchContents();
      } catch { /* Keep the last visible record; reopening the detail retries loading it. */ }
      setRecoveringId(null);
    }
  };

  const handleWithdrawSupplement = async (item: ContentItem) => {
    const meta = parseMeta(item.metadata);
    const audit = Array.isArray(meta.recoveryAudit) ? [...meta.recoveryAudit].reverse().find(a=>a?.action === 'supplement_task_id') : null;
    const taskId = getUpstreamTaskId(meta) || String(audit?.taskId || '');
    if (!window.confirm(`撤销记录 #${item.id} 未核实的手工补录编号？这不会取消上游任务或退款。撤销后可以重新补录；只有确认上游未接单，才能执行失败退款。`)) return;
    setRecoveringId(item.id);
    try {
      const result = await adminApi.withdrawContentRecoveryTaskId(item.id, taskId);
      const refreshed = await adminApi.getContent(item.id);
      setPreviewItem(current => current?.id === item.id ? {...current,...refreshed} : current);
      setRecoveryTaskIdInput('');
      await fetchContents();
      window.alert(result.message);
    } catch (error: any) { window.alert(error.message || '撤销补录失败'); }
    finally { setRecoveringId(null); }
  };

  const handleRecoverRecentFailed = async () => {
    let preview: any;
    setBulkPreviewing(true);
    try {
      preview = await adminApi.previewRecentFailedVideoRecovery(3);
    } catch (error: any) {
      window.alert(error.message || '统计近三天失败视频失败');
      return;
    } finally {
      setBulkPreviewing(false);
    }

    if (!preview.eligibleCount) {
      window.alert(
        `近三天共有 ${preview.failedCount || 0} 条失败视频，没有可重新获取的记录。\n`
        + `缺少上游任务 / 请求 ID：${preview.missingTaskIdCount || 0} 条。`,
      );
      return;
    }

    const confirmed = window.confirm(
      `近三天共有 ${preview.failedCount} 条失败视频，其中 ${preview.eligibleCount} 条可以查询原上游。\n\n`
      + '上游仍在生成或已成功的任务，将按原退款金额补扣原账户并恢复；上游失败、查询异常或余额不足不扣费。\n\n'
      + '是否开始批量恢复？',
    );
    if (!confirmed) return;

    setBulkRecovering(true);
    try {
      const result = await adminApi.recoverRecentFailedVideos(3);
      window.alert([
        '近三天失败视频处理完成：',
        `检查：${result.checkedCount || 0} 条`,
        `已完成恢复：${result.recoveredCount || 0} 条`,
        `已恢复轮询：${result.processingCount || 0} 条`,
        `本次补扣合计：¥${Number(result.chargedAmount || 0).toFixed(2)}`,
        `上游失败：${result.upstreamFailedCount || 0} 条`,
        `余额不足：${result.insufficientBalanceCount || 0} 条`,
        `重复跳过：${result.skippedCount || 0} 条`,
        `查询异常：${result.errorCount || 0} 条`,
      ].join('\n'));
      await fetchContents();
    } catch (error: any) {
      window.alert(error.message || '批量恢复近三天失败视频失败');
    } finally {
      setBulkRecovering(false);
    }
  };

  const parseMeta = (metaStr: string) => {
    try { return JSON.parse(metaStr || '{}'); } catch { return {}; }
  };
  const previewMusicId=previewItem?.type==='music'&&parseMeta(previewItem.metadata).musicOperation
    ?parseMeta(previewItem.metadata).musicTaskId as string|undefined:undefined;
  const musicSources=useAdminMusicSources(previewMusicId);

  const parseRefAssets = (metaStr: string) => {
    const assets = getVideoReferenceAssets(metaStr);
    return { refImgs: assets.images, refVids: assets.videos, refAuds: assets.audios };
  };

  const getVideoPlayUrl = (url: string | null) => {
    if (!url) return '';
    if (url.startsWith('/') || url.startsWith('http://localhost') || url.startsWith('http://127.0.0.1')) {
      return url;
    }
    return `/api/video/play?url=${encodeURIComponent(url)}`;
  };

  const displayStatus = (item: ContentItem) => {
    const meta = parseMeta(item.metadata);
    if (!['processing', 'queued', 'review'].includes(item.status)) return item.status;
    if (meta.imageProtocol === 'pidoi-async-v1') return item.status; // Worker owns recovery/settlement, not a browser timer.
    if (item.type === 'image' && (meta.serverTracksImage || meta.hussImage || meta.actualChannel === 'image2pro')) return meta.requiresReview ? 'review' : item.status;
    const overdue = item.type === 'image' && Date.now() - new Date(item.createdAt).getTime()
      > Math.max(30 * 60_000, Number(meta.requestTimeoutMs || 0) + 60_000);
    return meta.requiresReview || overdue ? 'review' : item.status;
  };

  const getStatusBadge = (status: string, metadata?: unknown, type?: string) => {
    if (type === 'video' && !['completed', 'success', 'failed', 'error'].includes(status) && videoReviewKind(metadata)) {
      const label = status === 'review' ? videoReviewLabel(metadata) : videoReviewKind(metadata) === 'query' ? '查询重试中' : videoReviewLabel(metadata);
      return <span role="status" className="inline-flex rounded-full border border-amber-500/20 bg-amber-500/10 px-2 py-1 text-xs text-amber-400">{label}</span>;
    }
    if (status === 'processing' && parseMeta(typeof metadata === 'string' ? metadata : JSON.stringify(metadata || {})).recoveryStage === 'download') return <span className="text-xs text-amber-400">保存重试中</span>;
    const phase = videoTaskPhase(status, metadata);
    if (phase === 'awaiting_delivery' || phase === 'saving') return <span className="inline-flex rounded-full border border-amber-500/20 bg-amber-500/10 px-2 py-1 text-xs text-amber-400">{phase === 'awaiting_delivery' ? '等待交付' : '保存中'}</span>;
    switch (status) {
      case 'completed': case 'success':
        return <span className="inline-flex min-w-12 justify-center rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-1 text-xs font-medium text-emerald-400">成功</span>;
      case 'processing': case 'queued':
        return <span className="inline-flex min-w-12 justify-center rounded-full border border-amber-500/20 bg-amber-500/10 px-2 py-1 text-xs font-medium text-amber-400">生成中</span>;
      case 'failed': case 'error':
        return <span className="inline-flex min-w-12 justify-center rounded-full border border-red-500/20 bg-red-500/10 px-2 py-1 text-xs font-medium text-red-400">失败</span>;
      case 'review':
        return <span className="inline-flex min-w-12 justify-center rounded-full border border-amber-500/20 bg-amber-500/10 px-2 py-1 text-xs font-medium text-amber-400">待核实</span>;
      default:
        return <span className="inline-flex min-w-12 justify-center rounded-full border border-zinc-500/20 bg-zinc-500/10 px-2 py-1 text-xs font-medium text-zinc-400">{status || '未知'}</span>;
    }
  };

  const getTypeLabel = (type: string) => {
    if (type === 'video') return '视频';
    if (type === 'image') return '图片';
    if (type === 'analysis') return '分析';
    if (type === 'audio') return '音频';
    if (type === 'music') return '音乐';
    return type || '未知';
  };

  const getRowChannel = (item: ContentItem, meta: Record<string, any>, routingInfo: AdminRoutingInfo | null) => {
    if (routingInfo) return routingInfo.actualChannel;
    const model = String(item.modelId || meta.model || '');
    const channelName = String(meta.channelName || '').trim();
    const actualChannel = String(meta.actualChannel || '');
    if (channelName) return channelName;
    if (actualChannel && actualChannel !== 'openai') return channelDisplayName(actualChannel);
    if (model === 'wan3.0th' || model.startsWith('Minimax-H3-768p')) return 'Julun';
    if (model === 'sd2.5-haidiyue-face') return 'wx-海底月';
    if (model === 'sd2.5') return '四月天';
    if (model.startsWith('seedance_v2.')) return 'HM Studio';
    return channelDisplayName(String(meta.upstream_channel || actualChannel || ''));
  };

  const getUpstreamTaskId = (meta: Record<string, any>) => {
    return [meta.upstreamTaskId, meta.upstream_task_id, meta.videoId, meta.requestId,
      meta.request_id, meta.taskId, meta.task_id, ...(Array.isArray(meta.upstreamTaskIds) ? meta.upstreamTaskIds : [])]
      .map(value => typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '')
      .find(value => value && !isTaskIdPlaceholder(value)) || '';
  };

  const canFailReviewedVideoAndRefund = (item: ContentItem) => {
    const metadata = parseMeta(item.metadata);
    const taskIds = [metadata.upstreamTaskIds, metadata.recoveryTaskIds]
      .flatMap(value => Array.isArray(value) ? value : []).filter(value => !isTaskIdPlaceholder(value));
    const resultUrls = [item.resultUrl, metadata.upstreamResultUrl, ...(Array.isArray(metadata.recoverySourceUrls) ? metadata.recoverySourceUrls : [])];
    const reviewableType = item.type === 'video'
      ? videoReviewKind(metadata) === 'submission'
      : item.type === 'image';
    return reviewableType && (item.status === 'review' || ['queued', 'pending', 'processing'].includes(item.status) && metadata.requiresReview === true)
      && !getUpstreamTaskId(metadata) && taskIds.length === 0
      && !resultUrls.some(url => typeof url === 'string' && url.trim())
      && !metadata.batchItemId && (!metadata.managedSpecification || Boolean(metadata.billingReservationId))
      && !metadata.queueRefunded && !['refunded', 'settled'].includes(metadata.billingStatus);
  };

  const canForceFailReviewedAndRefund = (item: ContentItem) => {
    const metadata = parseMeta(item.metadata);
    return ['video', 'image'].includes(item.type)
      && (item.status === 'review' || ['queued', 'pending', 'processing'].includes(item.status) && metadata.requiresReview === true)
      && !canFailReviewedVideoAndRefund(item)
      && !(typeof item.resultUrl === 'string' && item.resultUrl.trim())
      && !metadata.batchItemId && (!metadata.managedSpecification || Boolean(metadata.billingReservationId))
      && !metadata.queueRefunded && !['refunded', 'settled'].includes(metadata.billingStatus);
  };

  const missingUpstreamId = (meta: Record<string, any>) => {
    const responses = Array.isArray(meta.upstreamResponses) ? meta.upstreamResponses : [];
    if (responses.some((item: any) => item.state === 'response_without_id')) return '响应未解析到任务/请求 ID';
    if (responses.some((item: any) => item.state === 'response_unreadable' || item.state === 'headers_received')) return '响应读取中断，未取得 ID';
    if (responses.some((item: any) => item.state === 'no_response')) return '未收到上游响应';
    if (responses.some((item: any) => item.state === 'awaiting_response')) return '等待上游响应';
    return '未取得上游任务 ID';
  };

  const getSpecification = (meta: Record<string, any>) => [
    meta.seconds ? `${meta.seconds}秒` : '',
    meta.resolution || '',
    meta.aspect_ratio || meta.ratio || '',
  ].filter(Boolean).join(' · ') || '—';

  const previewMeta = previewItem ? parseMeta(previewItem.metadata) : {};
  const showV6kOriginalDownload = previewItem && canDownloadV6kOriginal(previewItem, previewMeta);

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-white flex items-center gap-2">
            <Film className="w-5 h-5 text-indigo-400" />
            内容管理
          </h1>
          <p className="text-sm text-zinc-500 mt-1">以任务列表查看所有用户内容，点击任务可查看视频详情</p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={bulkPreviewing || bulkRecovering}
            onClick={() => { void handleRecoverRecentFailed(); }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/25 bg-cyan-500/10 px-3 py-2 text-xs font-medium text-cyan-200 transition-colors hover:bg-cyan-500/20 disabled:cursor-wait disabled:opacity-60"
          >
            {bulkPreviewing || bulkRecovering
              ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
              : <RefreshCw className="h-3.5 w-3.5" />}
            {bulkPreviewing ? '正在统计…' : bulkRecovering ? '正在批量恢复…' : '一键恢复近三天失败视频'}
          </button>
          <div className="text-xs text-zinc-500">
            {loading ? '正在加载…' : loadError ? '记录数暂不可用' : `共 ${total} 条记录`}
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px] max-w-[320px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500" />
          <input
            type="text"
            placeholder="搜索提示词、任务 ID..."
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            className="w-full pl-9 pr-3 py-2 bg-white/5 border border-white/10 rounded-lg text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-indigo-500/50"
          />
        </div>

        <select
          value={typeFilter}
          onChange={(e) => { setTypeFilter(e.target.value); setPage(1); }}
          className="px-3 py-2 bg-[#1a1a1a] border border-white/10 rounded-lg text-sm text-white focus:outline-none focus:border-indigo-500/50 appearance-none cursor-pointer"
          style={{ backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23888' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'%3E%3C/polyline%3E%3C/svg%3E")`, backgroundRepeat: 'no-repeat', backgroundPosition: 'right 10px center', paddingRight: '28px' }}
        >
          <option value="" className="bg-[#1a1a1a] text-white">全部类型</option>
          <option value="video" className="bg-[#1a1a1a] text-white">视频</option>
          <option value="music" className="bg-[#1a1a1a] text-white">音乐</option>
          <option value="image" className="bg-[#1a1a1a] text-white">图片</option>
          <option value="analysis" className="bg-[#1a1a1a] text-white">分析</option>
        </select>

        <select
          value={statusFilter}
          onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
          className="px-3 py-2 bg-[#1a1a1a] border border-white/10 rounded-lg text-sm text-white focus:outline-none focus:border-indigo-500/50 appearance-none cursor-pointer"
          style={{ backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23888' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'%3E%3C/polyline%3E%3C/svg%3E")`, backgroundRepeat: 'no-repeat', backgroundPosition: 'right 10px center', paddingRight: '28px' }}
        >
          <option value="" className="bg-[#1a1a1a] text-white">全部状态</option>
          <option value="completed" className="bg-[#1a1a1a] text-white">成功</option>
          <option value="processing" className="bg-[#1a1a1a] text-white">生成中</option>
          <option value="failed" className="bg-[#1a1a1a] text-white">失败</option>
          <option value="review" className="bg-[#1a1a1a] text-white">待核实</option>
        </select>
      </div>

      {/* Content Table */}
      {loading ? (
        <div className="flex items-center justify-center h-64 text-zinc-500">
          <div className="animate-spin w-6 h-6 border-2 border-indigo-500 border-t-transparent rounded-full" />
        </div>
      ) : loadError ? (
        <div role="alert" className="flex flex-col items-center justify-center h-64 gap-3 text-center">
          <CircleAlert className="w-10 h-10 text-red-400" />
          <p className="text-sm text-red-400">内容加载失败：{loadError}</p>
          <button
            type="button"
            onClick={() => { void fetchContents(); }}
            className="rounded-lg border border-current px-4 py-2 text-sm text-indigo-400"
          >
            重新加载
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-64 text-zinc-500">
          <Film className="w-10 h-10 mb-3 opacity-30" />
          <p className="text-sm">暂无内容</p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-white/10 bg-white/[0.02] shadow-sm">
          <div className="contents-table-scroll overflow-x-auto" role="region" aria-label="内容任务列表" tabIndex={0}>
            <table className="contents-table w-full border-collapse text-left">
              <colgroup>
                <col className="contents-col-time" />
                <col className="contents-col-time" />
                <col className="contents-col-status" />
                <col className="contents-col-channel" />
                <col className="contents-col-model" />
                <col />
                <col className="contents-col-cost" />
                <col className="contents-col-user" />
                <col className="contents-col-spec" />
                <col className="contents-col-upstream" />
                <col className="contents-col-record" />
                <col className="contents-col-actions" />
              </colgroup>
              <thead className="bg-black/20 text-xs text-zinc-500">
                <tr className="border-b border-white/10">
                  <th className="px-4 py-3 font-medium">提交时间（北京时间）</th>
                  <th className="px-3 py-3 font-medium" title="从提交到完成，包含排队和保存时间">生成耗时</th>
                  <th className="px-3 py-3 font-medium">状态</th>
                  <th className="px-3 py-3 font-medium">渠道</th>
                  <th className="px-3 py-3 font-medium">模型</th>
                  <th className="px-3 py-3 font-medium">任务</th>
                  <th className="px-3 py-3 font-medium">金额</th>
                  <th className="px-3 py-3 font-medium">用户</th>
                  <th className="px-3 py-3 font-medium">规格</th>
                  <th className="px-3 py-3 font-medium">上游任务 / 请求 ID</th>
                  <th className="px-3 py-3 font-medium">本地记录 ID</th>
                  <th className="px-4 py-3 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.07]">
                {items.map(item => {
                  const meta = parseMeta(item.metadata);
                  const routingInfo = getAdminRoutingInfo(item, meta);
                  const upstreamTaskId = getUpstreamTaskId(meta);
                  const title = item.title || item.inputText || '(无提示词)';
                  const isVideo = item.type === 'video';
                  const modelLabel = isVideo && typeof meta.publicModelName === 'string' && meta.publicModelName || item.modelId || '未知模型';
                  const channel = getRowChannel(item, meta, routingInfo);
                  const specification = getSpecification(meta);

                  return (
                    <tr key={item.id} className="group transition-colors hover:bg-white/[0.04]">
                      <td className="whitespace-nowrap px-4 py-3 text-sm text-zinc-400">
                        {formatBeijingTime(item.createdAt, {
                          month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
                        })}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-sm text-zinc-400">{formatContentGenerationTime(item)}</td>
                      <td className="px-3 py-3">{getStatusBadge(displayStatus(item), item.metadata, item.type)}</td>
                      <td className="px-3 py-3">
                        <div className="truncate text-sm font-medium text-zinc-200" title={channel}>{channel}</div>
                        {routingInfo?.routed && <div className="mt-0.5 text-xs text-cyan-400">已分流</div>}
                      </td>
                      <td className="px-3 py-3 text-sm text-zinc-200">
                        <span className="block truncate" title={modelLabel}>{modelLabel}</span>
                      </td>
                      <td className="px-3 py-3">
                        <div className="text-sm font-medium text-zinc-200">{getTypeLabel(item.type)}{meta.source === 'api' ? ' · API' : ''}</div>
                        <div className="mt-0.5 truncate text-xs text-zinc-500" title={title}>{title}</div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-sm font-semibold text-amber-400">¥{item.cost.toFixed(2)}</td>
                      <td className="px-3 py-3 text-sm text-zinc-400">
                        <span className="block truncate" title={item.userName || item.userEmail || `用户#${item.userId}`}>
                          {item.userName || item.userEmail || `用户#${item.userId}`}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-sm text-zinc-400">
                        <span className="block truncate" title={specification}>{specification}</span>
                      </td>
                      <td className="px-3 py-3">
                        {upstreamTaskId ? (
                          <button
                            type="button"
                            onClick={() => { void openPreview(item); }}
                            className="block max-w-full truncate font-mono text-xs text-violet-400 transition-colors hover:text-violet-300 hover:underline"
                            title={upstreamTaskId}
                            aria-label={`查看上游任务 ${upstreamTaskId} 详情`}
                          >
                            {upstreamTaskId}
                          </button>
                        ) : (
                          <span className="text-xs text-zinc-500">{missingUpstreamId(meta)}</span>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <button
                          type="button"
                          onClick={() => { void openPreview(item); }}
                          className="font-mono text-xs text-zinc-400 transition-colors hover:text-violet-300 hover:underline"
                          aria-label={`查看本地记录 ${item.id} 详情`}
                        >
                          #{item.id}
                        </button>
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => { void openPreview(item); }}
                            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-indigo-500/20 bg-indigo-500/10 px-3 py-2 text-xs font-medium text-indigo-400 transition-colors hover:bg-indigo-500/20 hover:text-indigo-300"
                          >
                            <Eye className="h-3.5 w-3.5" /> {isVideo ? '视频详情' : '查看详情'}
                          </button>
                          {isVideo && (
                            <button
                              type="button"
                              onClick={() => { void handleReplicate(item); }}
                              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
                            >
                              <Copy className="h-3.5 w-3.5" /> 复刻
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-2 pt-4">
          <button
            onClick={() => setPage(p => Math.max(1, p - 1))}
            disabled={page === 1}
            className="p-2 rounded-lg bg-white/5 hover:bg-white/10 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
          >
            <ChevronLeft className="w-4 h-4 text-zinc-400" />
          </button>
          <span className="text-sm text-zinc-400">
            {page} / {totalPages}
          </span>
          <button
            onClick={() => setPage(p => Math.min(totalPages, p + 1))}
            disabled={page === totalPages}
            className="p-2 rounded-lg bg-white/5 hover:bg-white/10 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
          >
            <ChevronRight className="w-4 h-4 text-zinc-400" />
          </button>
        </div>
      )}

      {/* Preview Modal */}
      {previewItem && (
        <div className="content-detail-backdrop fixed inset-0 z-50" onClick={() => setPreviewItem(null)}>
          <div role="dialog" aria-modal="true" aria-labelledby="content-detail-title" className="content-detail-dialog" onClick={(e) => e.stopPropagation()}>
            {/* Modal header */}
            <div className="content-detail-header">
              <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-3">
                <h3 id="content-detail-title" className="text-sm font-medium text-white">{previewItem.type === 'video' ? '视频详情' : '内容详情'} #{previewItem.id}</h3>
                {getStatusBadge(displayStatus(previewItem), previewItem.metadata, previewItem.type)}
                {previewLoading && <span className="text-[10px] text-zinc-500">正在按需加载完整素材…</span>}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {previewItem.type !== 'image' && previewItem.type !== 'music' && (
                  <button
                    onClick={() => { void handleReplicate(previewItem); }}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-500/10 hover:bg-indigo-500/20 text-xs text-indigo-400 border border-indigo-500/20 transition-colors"
                  >
                    <Copy className="w-3 h-3" /> 一键复刻
                  </button>
                )}
                <button onClick={() => setPreviewItem(null)} aria-label="关闭详情" className="p-1.5 rounded-lg hover:bg-white/10 transition-colors">
                  <X className="w-4 h-4 text-zinc-400" />
                </button>
              </div>
            </div>

            {/* Tabs */}
            <div className="content-detail-tabs flex gap-1 p-2 border-b border-white/5">
              <button
                onClick={() => setPreviewTab('video')}
                className={`px-3 py-1.5 rounded-lg text-xs transition-colors ${previewTab === 'video' ? 'bg-white/10 text-white' : 'text-zinc-500 hover:text-zinc-300'}`}
              >
                {previewItem.type === 'image' ? '图片与详情' : previewItem.type === 'music' ? '音乐与详情' : '视频与详情'}
              </button>
              <button
                onClick={() => setPreviewTab('refs')}
                className={`px-3 py-1.5 rounded-lg text-xs transition-colors ${previewTab === 'refs' ? 'bg-white/10 text-white' : 'text-zinc-500 hover:text-zinc-300'}`}
              >
                参考素材 ({(() => {
                  if(previewMusicId)return musicSources.loading?'加载中':musicSources.error?'读取失败':musicSources.items.length;
                  const { refImgs, refVids, refAuds } = parseRefAssets(previewItem.metadata);
                  return refImgs.length + refVids.length + refAuds.length;
                })()})
              </button>
            </div>

            {/* Content */}
            <div className="content-detail-body">
              {previewTab === 'video' ? (
                <div className="content-detail-layout">
                  <section className="content-detail-preview" aria-label="生成结果预览">
                  <div className="content-detail-section-heading"><span>生成结果</span><span>#{previewItem.id}</span></div>
                  {previewMusicId&&<button className="mb-3 text-sm underline" onClick={()=>setPreviewTab('refs')}>查看用户上传音频</button>}
                  {/* Generated asset */}
                  {previewItem.resultUrl && previewItem.resultUrl.trim() !== '' && !previewMusicId && (
                    previewItem.type === 'image'
                      ? <img src={previewItem.resultUrl} alt={previewItem.title || '生成图片'} className="content-detail-media" />
                      : previewItem.type === 'music' ? <audio controls preload="none" src={previewItem.resultUrl} className="w-full" />
                      : <video src={getVideoPlayUrl(previewItem.resultUrl)} controls playsInline preload="metadata" className="content-detail-media" />
                  )}
                  {previewItem.type==='music' && parseMeta(previewItem.metadata).musicOperation && parseMeta(previewItem.metadata).musicTaskId &&
                    <MusicOrderRecovery id={parseMeta(previewItem.metadata).musicTaskId} onChange={()=>{void fetchContents();}}/>}
                  {!previewItem.resultUrl?.trim() && <div className="content-detail-empty">
                    <Film className="h-8 w-8" />
                    <span>{['failed', 'error'].includes(previewItem.status) ? '本次生成未获得结果' : '生成结果暂未就绪'}</span>
                  </div>}

                  {previewItem.type === 'video' && previewItem.siYueTianTrace && <SubmissionTrace trace={previewItem.siYueTianTrace} />}
                  {previewItem.type === 'video' && ['queued', 'processing'].includes(displayStatus(previewItem)) && (() => {
                    const meta = parseMeta(previewItem.metadata);
                    const details = [...new Set([meta.progressText, meta.upstreamQueryError, meta.resultSaveError]
                      .filter((value): value is string => typeof value === 'string' && !!value.trim()))];
                    return <section aria-label="原任务查询与保存状态" className="rounded-xl border p-4 text-xs">
                      <div className="mb-2 font-semibold">原任务查询与保存状态</div>
                      {details.length ? details.map(detail => <p key={detail} className="whitespace-pre-wrap break-words">{detail}</p>)
                        : <p>尚未记录查询进展；“生成中”仅为本地状态，不能确认上游仍在生成。</p>}
                      {meta.lastQueryAt && <p className="mt-2">最近查询（北京时间）：{formatBeijingTime(meta.lastQueryAt)}</p>}
                      {meta.lastQueryStatus != null && <p>查询 HTTP 状态：{meta.lastQueryStatus}</p>}
                      {meta.upstreamStatus && <p>最近成功读取的上游状态：{meta.upstreamStatus}</p>}
                    </section>;
                  })()}

                  {previewItem.type === 'image' && <MjImageReviewActions key={'mj-' + previewItem.id}
                    id={previewItem.id} metadata={parseMeta(previewItem.metadata)} hasResult={Boolean(previewItem.resultUrl)}
                    onResolved={async () => {
                      const refreshed = await adminApi.getContent(previewItem.id);
                      setPreviewItem(current => current?.id === refreshed.id ? { ...current, ...refreshed } : current);
                      await fetchContents();
                    }} />}
                  {previewItem.type === 'image' && <PidoiImageReviewActions key={previewItem.id}
                    id={previewItem.id} status={previewItem.status} cost={previewItem.cost}
                    canCancelLegacy={previewItem.canCancelLegacyPidoiImage}
                    metadata={parseMeta(previewItem.metadata)} hasResult={Boolean(previewItem.resultUrl)}
                    onResolved={async () => {
                      const refreshed = await adminApi.getContent(previewItem.id);
                      setPreviewItem(current => current?.id === refreshed.id ? { ...current, ...refreshed } : current);
                      await fetchContents();
                    }} />}
                  {(['failed', 'error', 'review'].includes(displayStatus(previewItem))) && (() => {
                    const failure = getContentFailureInfo(previewItem.metadata, previewItem.resultText);
                    return (
                      <div className={`rounded-xl border p-4 ${failure.hasRecordedReason ? 'border-red-500/25 bg-red-500/10' : 'border-amber-500/25 bg-amber-500/10'}`}>
                        <div className={`mb-2 flex items-center gap-2 text-xs font-semibold ${failure.hasRecordedReason ? 'text-red-300' : 'text-amber-300'}`}>
                          <CircleAlert className="h-4 w-4" />
                          {displayStatus(previewItem) === 'review' ? previewItem.type === 'video' ? videoReviewLabel(previewItem.metadata) : '结果待核实' : '失败原因'}
                        </div>
                        <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-zinc-200">
                          {displayStatus(previewItem) === 'review' && !failure.hasRecordedReason ? '后台尚未确认最终结果，请核查原上游请求，勿重复提交' : failure.message}
                        </pre>
                        {canFailReviewedVideoAndRefund(previewItem) && (
                            <button type="button" disabled={confirmingUnacceptedId === previewItem.id || recoveringId === previewItem.id}
                              onClick={() => { void handleConfirmNotAccepted(previewItem, false); }}
                              className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500 px-3.5 py-2 text-xs font-medium text-white shadow-sm transition-colors hover:bg-amber-600 disabled:opacity-50 cursor-pointer">
                              {confirmingUnacceptedId === previewItem.id ? '正在处理退款…' : '一键失败并退款'}
                            </button>
                          )}
                        {canForceFailReviewedAndRefund(previewItem) && (
                            <button type="button" disabled={confirmingUnacceptedId === previewItem.id || recoveringId === previewItem.id}
                              onClick={() => { void handleConfirmNotAccepted(previewItem, true); }}
                              className="mt-3 rounded-lg border border-red-400/30 bg-red-500/10 px-3 py-2 text-xs text-red-200 disabled:opacity-50">
                              {confirmingUnacceptedId === previewItem.id ? '正在处理退款…' : '人工确认失败并退款'}
                            </button>
                          )}
                        {failure.failedAt && (
                          <div className="mt-2 text-[10px] text-zinc-500">
                            失败时间（北京时间）：{formatBeijingTime(failure.failedAt)}
                          </div>
                        )}
                        {failure.billingStatus && (
                          <div className="mt-3 rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-xs text-zinc-300">
                            <div>
                              计费处理：{failure.billingStatus === 'refunded'
                                ? '已退款'
                                : failure.billingStatus === 'not_charged'
                                  ? '未扣款'
                                  : failure.billingStatus === 'batch_reserved'
                                    ? '批次预扣保留，重试不重复扣费'
                                  : failure.billingStatus === 'review' ? '费用暂存，等待结果确认'
                                  : failure.billingStatus === 'reserved' ? '已预扣，尚未结算'
                                  : failure.billingStatus === 'settled' ? '已结算'
                                  : failure.billingStatus}
                            </div>
                            {failure.refunded && failure.refundAmount !== undefined && (
                              <div className="mt-1 text-emerald-300">
                                退款金额：¥{failure.refundAmount.toFixed(2)}
                                {failure.refundTarget === 'api_token'
                                  ? '（退回 API Token）'
                                  : failure.refundTarget === 'organization_balance'
                                    ? '（退回组织余额）'
                                    : failure.refundTarget === 'user_balance'
                                      ? '（退回个人余额）'
                                      : ''}
                              </div>
                            )}
                            {failure.refundedAt && (
                              <div className="mt-1 text-[10px] text-zinc-500">
                                退款时间（北京时间）：{formatBeijingTime(failure.refundedAt)}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                  {previewItem.type === 'video'
                    && ['queued', 'processing', 'failed', 'error', 'review'].includes(previewItem.status)
                    && getUpstreamTaskId(parseMeta(previewItem.metadata)) && (
                      <button
                        type="button"
                        disabled={recoveringId === previewItem.id || confirmingUnacceptedId === previewItem.id}
                        aria-busy={recoveringId === previewItem.id}
                        onClick={() => { void handleRecoverUpstream(previewItem); }}
                        className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/25 bg-cyan-500/10 px-3 py-2 text-xs font-medium text-cyan-200 transition-colors hover:bg-cyan-500/20 focus-visible:ring-2 focus-visible:ring-cyan-400 disabled:cursor-wait disabled:opacity-60"
                      >
                        {recoveringId === previewItem.id
                          ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
                          : <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />}
                        {recoveringId === previewItem.id ? '正在重新获取…' : '重新获取上游结果'}
                      </button>
                    )}
                  </section>

                  <section className="content-detail-information" aria-label="任务信息与提示词">
                  <div className="content-detail-section-heading"><span>任务信息</span><span>北京时间</span></div>
                  {/* Info grid */}
                  <div className="content-detail-fields grid grid-cols-2 gap-2 text-xs">
                    <div className="bg-white/[0.03] rounded-lg p-3">
                      <div className="text-zinc-500 mb-1">用户</div>
                      <div className="text-white">{previewItem.userName || previewItem.userEmail || `#${previewItem.userId}`}</div>
                    </div>
                    <div className="bg-white/[0.03] rounded-lg p-3">
                      <div className="text-zinc-500 mb-1">模型</div>
                      <div className="text-white break-all">{previewItem.type === 'video' && typeof previewMeta.publicModelName === 'string'
                        && previewMeta.publicModelName || previewItem.modelId || '未知'}</div>
                    </div>
                    <div className="bg-white/[0.03] rounded-lg p-3">
                      <div className="text-zinc-500 mb-1">渠道</div>
                      <div className="text-white">
                        {(() => {
                          const metadata = parseMeta(previewItem.metadata);
                          return getRowChannel(previewItem, metadata, getAdminRoutingInfo(previewItem, metadata));
                        })()}
                      </div>
                    </div>
                    <div className="bg-white/[0.03] rounded-lg p-3">
                      <div className="text-zinc-500 mb-1">费用</div>
                      <div className="text-amber-400">¥{previewItem.cost.toFixed(2)}</div>
                    </div>
                    <div className="bg-white/[0.03] rounded-lg p-3">
                      <div className="text-zinc-500 mb-1">提交时间（北京时间）</div>
                      <div className="text-white">{formatBeijingTime(previewItem.createdAt)}</div>
                    </div>
                    <div className="bg-white/[0.03] rounded-lg p-3">
                      <div className="text-zinc-500 mb-1">生成耗时</div>
                      <div className="text-white">{formatContentGenerationTime(previewItem)}</div>
                      <div className="mt-1 text-xs text-zinc-500">从提交到完成，包含排队和保存时间</div>
                    </div>
                    <div className="col-span-2 bg-white/[0.03] rounded-lg p-3">
                      <div className="text-zinc-500 mb-1">上游任务 / 请求 ID</div>
                      <div className="break-all font-mono text-white">{getUpstreamTaskId(parseMeta(previewItem.metadata)) || missingUpstreamId(parseMeta(previewItem.metadata))}</div>
                      {canWithdrawTaskSupplement(previewItem, parseMeta(previewItem.metadata)) && (
                        <button type="button" disabled={recoveringId === previewItem.id || confirmingUnacceptedId === previewItem.id}
                          onClick={() => { void handleWithdrawSupplement(previewItem); }}
                          className="mt-2 rounded-lg border border-amber-400/30 px-3 py-2 text-xs text-amber-500 disabled:opacity-40">
                          撤销未核实补录
                        </button>
                      )}
                      {previewItem.type === 'image' && (() => {
                        const metadata = parseMeta(previewItem.metadata);
                        const fallbacks = Object.values(metadata.pidoiFallbacks || {}) as any[];
                        if (!fallbacks.length) return metadata.pidoiSubmissionProtocol === 'openai-compatible'
                          || metadata.pidoiRequestMode === 'sync' ? <div className="mt-2 text-xs text-zinc-400">同步生成</div> : null;
                        const labels: Record<string, string> = { submitting: '执行中', accepted: '生成中', completed: '已返回结果', failed: '失败', unknown: '待核对' };
                        return <div className="mt-2 space-y-1 text-xs text-zinc-400">{fallbacks.map((fallback, index) => <div key={index}>
                          <span>{fallback.protocol === 'async' ? '异步备用' : '同步备用'} · {labels[fallback.status] || '待核对'}</span>
                          {fallback.taskId && <div className="break-all font-mono">{fallback.taskId}</div>}
                        </div>)}</div>;
                      })()}
                      {showV6kOriginalDownload && !getUpstreamTaskId(previewMeta) && (
                        <div className="mt-3 space-y-2 rounded-lg border border-indigo-400/20 bg-indigo-500/[0.06] p-3">
                          <div className="font-medium text-indigo-300">只读取回 V6K 原视频</div>
                          <p className="text-[11px] leading-relaxed text-zinc-400">请填写 V6K 确认属于原订单的任务编号。只下载已完成的成品，不绑定编号或更改账务。</p>
                          <input aria-label="V6K 原任务 ID" placeholder="task_…"
                            value={recoveryTaskIdInput}
                            onChange={event => setRecoveryTaskIdInput(event.target.value)}
                            disabled={downloadingOriginalId !== null}
                            className="w-full rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-sm" />
                          <button type="button"
                            disabled={downloadingOriginalId !== null || !/^task_[A-Za-z0-9_-]{1,250}$/.test(recoveryTaskIdInput.trim())}
                            onClick={() => { void handleDownloadOriginalV6k(previewItem, recoveryTaskIdInput.trim()); }}
                            className="rounded-lg border border-indigo-400/25 bg-indigo-500/15 px-3 py-2 text-xs text-indigo-300 disabled:opacity-40">
                            {downloadingOriginalId === previewItem.id ? '正在查询和下载…' : '只下载原视频'}
                          </button>
                        </div>
                      )}
                      {!showV6kOriginalDownload && previewItem.type === 'video'
                        && ['failed', 'error', 'review'].includes(previewItem.status)
                        && !getUpstreamTaskId(parseMeta(previewItem.metadata)) && (
                          <div className="mt-3 space-y-2 rounded-lg border border-indigo-400/20 bg-indigo-500/[0.06] p-3">
                            <div className="font-medium text-indigo-300">管理员补录与恢复</div>
                            <p className="text-[11px] leading-relaxed text-zinc-400">从上游任务记录复制对应任务 ID。系统先查询核验，成功后才保存编号；查询失败不写入、不扣费，不会重新生成。</p>
                            <input
                              aria-label="补录上游任务 ID"
                              value={recoveryTaskIdInput}
                              onChange={event => setRecoveryTaskIdInput(event.target.value)}
                              disabled={recoveringId === previewItem.id}
                              placeholder="粘贴上游任务 ID"
                              className="w-full rounded-lg border border-white/10 bg-black/20 p-2 text-xs text-white placeholder:text-zinc-600"
                            />
                            <button
                              type="button"
                              disabled={recoveringId === previewItem.id || confirmingUnacceptedId === previewItem.id || !recoveryTaskIdInput.trim() || isTaskIdPlaceholder(recoveryTaskIdInput)}
                              onClick={() => { void handleRecoverUpstream(previewItem, recoveryTaskIdInput.trim()); }}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-400/25 bg-indigo-500/15 px-3 py-1.5 text-xs font-medium text-indigo-300 transition-colors hover:bg-indigo-500/25 disabled:opacity-40"
                            >
                              {recoveringId === previewItem.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                              {recoveringId === previewItem.id ? '正在查询…' : '补录并重新获取'}
                            </button>
                          </div>
                        )}
                    </div>
                    <div className="bg-white/[0.03] rounded-lg p-3">
                      <div className="text-zinc-500 mb-1">本地记录 ID</div>
                      <div className="break-all font-mono text-white">#{previewItem.id}</div>
                    </div>
                    {(() => {
                      const m = parseMeta(previewItem.metadata);
                      const routingInfo = getAdminRoutingInfo(previewItem, m);
                      return (
                        <>
                          {m.resolution && (
                            <div className="bg-white/[0.03] rounded-lg p-3">
                              <div className="text-zinc-500 mb-1">分辨率</div>
                              <div className="text-white">{m.resolution}</div>
                            </div>
                          )}
                          {m.seconds && (
                            <div className="bg-white/[0.03] rounded-lg p-3">
                              <div className="text-zinc-500 mb-1">视频时长</div>
                              <div className="text-white">{m.seconds}秒</div>
                            </div>
                          )}
                          {m.aspect_ratio && (
                            <div className="bg-white/[0.03] rounded-lg p-3">
                              <div className="text-zinc-500 mb-1">宽高比</div>
                              <div className="text-white">{m.aspect_ratio}</div>
                            </div>
                          )}
                          {routingInfo && (
                            <details className="content-detail-routing col-span-2">
                              <summary>渠道与分流详情<span>{routingInfo.routed ? '已分流' : '未分流'}</span></summary>
                              <div className="grid grid-cols-2 gap-2 pt-2">
                              <div className="bg-white/[0.03] rounded-lg p-3">
                                <div className="text-zinc-500 mb-1">分流状态</div>
                                <div className={routingInfo.routed ? 'text-cyan-300' : 'text-emerald-300'}>
                                  {routingInfo.routed ? '已分流' : '未分流'}
                                </div>
                              </div>
                              <div className="bg-white/[0.03] rounded-lg p-3">
                                <div className="text-zinc-500 mb-1">实际渠道</div>
                                <div className="text-white">{routingInfo.actualChannel}</div>
                              </div>
                              <div className="bg-white/[0.03] rounded-lg p-3">
                                <div className="text-zinc-500 mb-1">请求模型</div>
                                <div className="text-white break-all">{routingInfo.requestedModel}</div>
                              </div>
                              <div className="bg-white/[0.03] rounded-lg p-3">
                                <div className="text-zinc-500 mb-1">实际模型</div>
                                <div className="text-white break-all">{routingInfo.actualModel}</div>
                              </div>
                              {routingInfo.routed && (
                                <div className="col-span-2 bg-cyan-500/[0.06] border border-cyan-400/15 rounded-lg p-3">
                                  <div className="text-cyan-300/70 mb-1">分流原因</div>
                                  <div className="text-cyan-100">{routingInfo.reason}</div>
                                  {routingInfo.fallbackAt && (
                                    <div className="mt-1 text-[10px] text-zinc-500">
                                      分流时间（北京时间）：{formatBeijingTime(routingInfo.fallbackAt)}
                                    </div>
                                  )}
                                </div>
                              )}
                              </div>
                            </details>
                          )}
                        </>
                      );
                    })()}
                  </div>

                  {/* Prompt */}
                  <div className="content-detail-prompt bg-white/[0.03] rounded-lg p-3">
                    <div className="text-zinc-500 text-xs mb-2">提示词</div>
                    <pre className="text-xs text-zinc-300 whitespace-pre-wrap break-words leading-relaxed">
                      {previewItem.inputText || previewItem.title || '(无)'}
                    </pre>
                  </div>
                  </section>
                </div>
              ) : previewMusicId ? <div className="content-detail-references"><AdminMusicSources {...musicSources}/></div> : (
                /* Reference Assets Tab */
                (() => {
                  const { refImgs, refVids, refAuds } = parseRefAssets(previewItem.metadata);
                  return (
                    <div className="content-detail-references space-y-4">
                      {/* Reference Images */}
                      {refImgs.length > 0 && (
                        <div>
                          <h4 className="text-xs text-zinc-400 mb-2 flex items-center gap-1">
                            <Image className="w-3.5 h-3.5" /> 参考图片 ({refImgs.length})
                          </h4>
                          <div className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-8 gap-2">
                            {refImgs.map((img, i) => (
                              <ReferenceImagePreview key={`${i}:${img}`} src={img} index={i} />
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Reference Videos */}
                      {refVids.length > 0 && (
                        <div>
                          <h4 className="text-xs text-zinc-400 mb-2 flex items-center gap-1">
                            <Video className="w-3.5 h-3.5" /> 参考视频 ({refVids.length})
                          </h4>
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                            {refVids.map((vid, i) => (
                              <video key={i} src={vid} controls className="w-full rounded-lg border border-white/10" />
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Reference Audios */}
                      {refAuds.length > 0 && (
                        <div>
                          <h4 className="text-xs text-zinc-400 mb-2 flex items-center gap-1">
                            <Music className="w-3.5 h-3.5" /> 参考音频 ({refAuds.length})
                          </h4>
                          <div className="space-y-2">
                            {refAuds.map((aud, i) => (
                              <audio key={i} src={aud} controls className="w-full" />
                            ))}
                          </div>
                        </div>
                      )}

                      {refImgs.length === 0 && refVids.length === 0 && refAuds.length === 0 && (
                        <div className="text-center text-zinc-500 text-sm py-8">该任务没有参考素材</div>
                      )}
                    </div>
                  );
                })()
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
