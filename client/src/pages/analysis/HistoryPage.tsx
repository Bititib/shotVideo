import { readEditorPrompt, restoredImageSources } from './generationDraftReferences';
import { generationProblemSummary } from '../../../../shared/generationMessages';
import { zhiyingVideoDisplayName } from '../../../../shared/zhiyingVideo';
import { useAdminFilters } from '../../hooks/useAdminView';
import { formatProductDetail, isProductDetailCopy } from '../../../../shared/copywriting';
import { startPolling } from '../../utils/polling';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Film,
  History,
  Image as ImageIcon,
  Loader2,
  Music2,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useAuthStore } from '../../stores/authStore';
import { contentApi } from '../../api/content';
import { api } from '../../api/client';
import { historyMusicFile } from '../../components/HistoryMusicAudio';
import MusicContentResults from '../../components/MusicContentResults';
import { downloadGeneratedImage } from '../../api/imageGen';
import CachedVideo from '../../components/CachedVideo';
import { downloadVideoWithCache } from '../../utils/localVideoCache';
import { getContentFailureInfo } from '../../utils/contentFailure';
import { formatBeijingTime as formatDate } from '../../../../shared/time';
import { formatVideoGenerationTime } from '../../utils/videoTiming';

interface ContentItem {
  id: number;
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
}

const DEFAULT_PAGE_SIZE = 15;
const VIDEO_PAGE_SIZE = 6;

const typeOptions = [
  { value: '', label: '全部记录' },
  { value: 'video', label: '视频' },
  { value: 'image', label: '图片' },
  { value: 'analysis', label: '分析' },
  { value: 'copywriting', label: '文案' },
  { value: 'audio', label: '语音' },
  { value: 'music', label: '音乐' },
];

const statusOptions = [
  { value: '', label: '全部状态' },
  { value: 'processing', label: '生成中' },
  { value: 'completed', label: '已完成' },
  { value: 'failed', label: '失败' },
];

function parseMetadata(value: string | null | undefined): Record<string, any> {
  if (value && typeof value === 'object') return value;
  try { return JSON.parse(value || '{}'); } catch { return {}; }
}

function historyModelLabel(item: ContentItem, metadata: Record<string, any>) {
  // Keep the name used at submission even if the public model is renamed again.
  const name = metadata.publicModelName;
  if (item.type === 'video' && typeof name === 'string' && name.trim()) return name;
  return zhiyingVideoDisplayName(item.modelId) || item.modelId || '未记录';
}

function getTypeConfig(type: string) {
  switch (type) {
    case 'video': return { label: '视频', icon: Film, tone: 'is-video' };
    case 'image': return { label: '图片', icon: ImageIcon, tone: 'is-image' };
    case 'copywriting': return { label: '文案', icon: FileText, tone: 'is-copy' };
    case 'music': return { label: '音乐', icon: Music2, tone: 'is-audio' };
    case 'audio': case 'tts': return { label: '语音', icon: Music2, tone: 'is-audio' };
    default: return { label: '分析', icon: Sparkles, tone: 'is-analysis' };
  }
}

function normalizeStatus(status: string) {
  if (status === 'completed' || status === 'success') return 'completed';
  if (status === 'processing' || status === 'queued') return 'processing';
  if (status === 'failed' || status === 'error') return 'failed';
  return status;
}

function StatusBadge({ status }: { status: string }) {
  const normalized = normalizeStatus(status);
  if (normalized === 'completed') return <span className="history-status is-completed"><CheckCircle2 />已完成</span>;
  if (normalized === 'processing') return <span className="history-status is-processing"><Loader2 className="animate-spin" />生成中</span>;
  if (normalized === 'failed') return <span className="history-status is-failed"><AlertCircle />失败</span>;
  if (normalized === 'review') return <span className="history-status"><AlertCircle />待核实</span>;
  if (normalized === 'cancelled' || normalized === 'canceled') return <span className="history-status">已取消</span>;
  return <span className="history-status">{status}</span>;
}

function getMediaUrls(item: ContentItem): string[] {
  const metadata = parseMetadata(item.metadata);
  const urls = [item.resultUrl, ...(Array.isArray(metadata.imageUrls) ? metadata.imageUrls : [])]
    .filter((url): url is string => typeof url === 'string' && Boolean(url.trim()));
  return Array.from(new Set(urls));
}

function getVideoPlayUrl(url: string) {
  if (url.startsWith('/') || url.startsWith('http://localhost') || url.startsWith('http://127.0.0.1')) return url;
  return `/api/video/play?url=${encodeURIComponent(url)}`;
}

function getBillingRecord(item: ContentItem, metadata: Record<string, any>) {
  const status = normalizeStatus(item.status);
  const billingStatus = String(metadata.billingStatus || '').toLowerCase();
  const actualCost = Number(item.cost || 0);
  const reservedCost = Number(metadata.reservedCost ?? metadata.estimatedCost ?? 0);
  const explicitRefundAmount = Number(metadata.refundAmount ?? 0);
  const hasExplicitRefund = billingStatus === 'refunded' || metadata.refunded === true || metadata.queueRefunded === true || explicitRefundAmount > 0;
  const refundAmount = explicitRefundAmount > 0 ? explicitRefundAmount : (hasExplicitRefund && reservedCost > 0 ? reservedCost : 0);
  const refundedAt = metadata.refundedAt || metadata.billingRefundedAt || null;
  const refundTarget = metadata.refundTarget === 'organization_balance'
    ? '组织余额'
    : metadata.refundTarget === 'user_balance'
      ? '账户余额'
      : '原支付账户';

  if (hasExplicitRefund) {
    const amountText = refundAmount > 0 ? `¥${refundAmount.toFixed(3)}` : '';
    return {
      kind: 'refunded' as const,
      shortLabel: amountText ? `已退 ${amountText}` : '已退款',
      detailLabel: amountText ? `已退回${refundTarget}（${amountText}）` : `已退回${refundTarget}`,
      refundAmount,
      refundedAt,
      refundTarget,
    };
  }
  if (metadata.cancelledBeforeSubmission) {
    return {
      kind: 'cancelled' as const,
      shortLabel: '未扣费',
      detailLabel: '提交前已取消，未扣费',
      refundAmount: 0,
      refundedAt: null,
      refundTarget,
    };
  }
  if (metadata.requiresReview || billingStatus === 'review') {
    return {
      kind: 'review' as const,
      shortLabel: reservedCost > 0 ? `暂存 ¥${reservedCost.toFixed(3)}` : '费用暂存',
      detailLabel: reservedCost > 0 ? `费用暂存 ¥${reservedCost.toFixed(3)}，核实结果后结算或退回` : '费用暂存，等待结果核实',
      refundAmount: 0,
      refundedAt: null,
      refundTarget,
    };
  }
  if (status === 'failed') {
    if (actualCost === 0 && reservedCost > 0) {
      return {
        kind: 'refunded' as const,
        shortLabel: `已退 ¥${reservedCost.toFixed(3)}`,
        detailLabel: `失败未实扣，预扣 ¥${reservedCost.toFixed(3)} 已释放`,
        refundAmount: reservedCost,
        refundedAt,
        refundTarget,
      };
    }
    if (actualCost === 0) {
      return {
        kind: 'free' as const,
        shortLabel: '未扣费',
        detailLabel: '生成失败，实扣 ¥0.000',
        refundAmount: 0,
        refundedAt: null,
        refundTarget,
      };
    }
  }
  if (status === 'processing' && (billingStatus === 'reserved' || billingStatus === 'held' || billingStatus === 'batch_reserved' || reservedCost > 0)) {
    const frozen = reservedCost || actualCost;
    return {
      kind: 'reserved' as const,
      shortLabel: frozen > 0 ? `预扣 ¥${frozen.toFixed(3)}` : '预扣中',
      detailLabel: frozen > 0 ? `预扣冻结 ¥${frozen.toFixed(3)}（失败自动退回）` : '预扣冻结中（失败自动退回）',
      refundAmount: 0,
      refundedAt: null,
      refundTarget,
    };
  }
  return {
    kind: 'settled' as const,
    shortLabel: actualCost > 0 ? `¥${actualCost.toFixed(3)}` : '¥0.000',
    detailLabel: actualCost > 0 ? `已扣费 ¥${actualCost.toFixed(3)}` : '未产生扣费（¥0.000）',
    refundAmount: 0,
    refundedAt: null,
    refundTarget,
  };
}

export default function HistoryPage({works=false}:{works?:boolean} = {}) {
  const phone = usePhoneLayout();
  const Column = phone && works ? 'div' : Fragment;
  const canViewApi = useAuthStore(s=>s.user?.hasActiveApiKey);
  const [params,setParams] = useSearchParams();
  const [filtersOpen,setFiltersOpen] = useState(false);
  const navigate = useNavigate();
  const { values, setFilters, reset } = useAdminFilters({ type: '', status: '', search: '', dateFrom: '', dateTo: '', page: '1' });
  const { type, status, search, dateFrom, dateTo } = values;
  const page = Math.max(1, Number.parseInt(values.page, 10) || 1);
  const setPage = (next: number | ((page: number) => number)) => setFilters({ page: String(typeof next === 'function' ? next(page) : next) });
  const setType = (type: string) => setFilters({ type, page: '1' });
  const setStatus = (status: string) => setFilters({ status, page: '1' });
  const setSearch = (search: string) => setFilters({ search, page: '1' });
  const setDateFrom = (dateFrom: string) => setFilters({ dateFrom, page: '1' });
  const setDateTo = (dateTo: string) => setFilters({ dateTo, page: '1' });
  const requestVersion = useRef(0);
  const [items, setItems] = useState<ContentItem[]>([]);
  const [total, setTotal] = useState(0);
  const [debouncedSearch, setDebouncedSearch] = useState(search.trim());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<ContentItem | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [restoreError, setRestoreError] = useState('');
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [downloadingId,setDownloadingId]=useState<number|null>(null);
  const pageSize = type === 'video' ? VIDEO_PAGE_SIZE : DEFAULT_PAGE_SIZE;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const loadContents = useCallback(async (quiet = false, signal?: AbortSignal) => {
    const version = ++requestVersion.current;
    if (!quiet) setLoading(true);
    setError('');
    try {
      const data = await (works ? contentApi.getMyContents : contentApi.getMyApiHistory)({
        ...(works ? {source:'web' as const} : {}),
        page,
        pageSize,
        type: type || undefined,
        status: status || undefined,
        search: debouncedSearch || undefined,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
      }, signal);
      if (signal?.aborted || version !== requestVersion.current) return;
      setItems(data.items || []);
      setTotal(data.total || 0);
    } catch (err: any) {
      if (signal?.aborted || version !== requestVersion.current) return;
      setError(err.message || '生成记录加载失败，请稍后重试');
      if (quiet) throw err;
    } finally {
      if (!signal?.aborted && version === requestVersion.current) setLoading(false);
    }
  }, [works, page, pageSize, type, status, debouncedSearch, dateFrom, dateTo]);

  useEffect(() => { const controller = new AbortController(); void loadContents(false, controller.signal); return () => { controller.abort(); requestVersion.current++; }; }, [loadContents]);

  const hasPending = items.some(item => normalizeStatus(item.status) === 'processing');
  useEffect(() => {
    if (!hasPending) return;
    return startPolling(signal => loadContents(true, signal), 6000);
  }, [hasPending, loadContents]);

  useEffect(() => {
    if (!selected) return;
    const handleEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setSelected(null); };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [selected]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const pendingCount = useMemo(() => items.filter(item => normalizeStatus(item.status) === 'processing').length, [items]);

  const openDetail = async (item: ContentItem) => {
    setSelected(item);
    setRestoreError('');
    setCopied(false);
    setDetailLoading(true);
    try {
      const detail = await (works ? contentApi.getById : contentApi.getMyApiHistoryById)(item.id);
      setSelected(current=>current?.id===item.id?detail:current);
      if (normalizeStatus(detail.status) !== normalizeStatus(item.status)) loadContents(true).catch(() => {});
    } catch {
      // The list snapshot is still useful if refreshing the detail fails.
    } finally {
      setDetailLoading(false);
    }
  };

  useEffect(() => {
    if (!works || !params.has('open') || loading) return;
    const target = items.find(item=>item.id===Number(params.get('open')));
    if (target) void openDetail(target);
    else if(Number(params.get('open'))>0) void contentApi.getById(Number(params.get('open'))).then(setSelected).catch(()=>setError('无法打开此记录'));
    const next = new URLSearchParams(params);
    next.delete('open');
    setParams(next,{replace:true});
  },[works,loading,items,params]);
  useEffect(()=>{
    if (!works) return;
    setSelected(current=>{
      if (!current || normalizeStatus(current.status)!=='processing') return current;
      const updated=items.find(item=>item.id===current.id);
      return updated && updated.status!==current.status ? {...current,...updated} : current;
    });
  },[works,items]);

  const handleDelete = async (item: ContentItem) => {
    const title = readEditorPrompt(parseMetadata(item.metadata).editorPrompt)?.prompt.slice(0,200) || item.title;
    if (!window.confirm(`确定删除“${title || `记录 #${item.id}`}”吗？删除后无法恢复。`)) return;
    setDeletingId(item.id);
    try {
      await (works ? contentApi.delete : contentApi.deleteMyApiHistory)(item.id);
      if (selected?.id === item.id) setSelected(null);
      if (items.length === 1 && page > 1) setPage(current => current - 1);
      else await loadContents(true).catch(() => {});
    } catch (err: any) {
      setError(err.message || '删除失败，请稍后重试');
    } finally {
      setDeletingId(null);
    }
  };

  const handleCopy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = async (item: ContentItem, url: string, index = 0) => {
    if(item.type==='music') {
      setDownloadingId(item.id);setError('');
      try {
        const blob=await api.get<Blob>(historyMusicFile(item.id),{responseType:'blob',timeoutMs:60000});
        const objectUrl=URL.createObjectURL(blob),anchor=document.createElement('a');
        anchor.href=objectUrl;anchor.download=`generated-music-${item.id}.mp3`;
        document.body.appendChild(anchor);anchor.click();anchor.remove();
        window.setTimeout(()=>URL.revokeObjectURL(objectUrl),10000);
      }catch(e){setError((e as Error).message);}finally{setDownloadingId(null);}
      return;
    }
    if (item.type === 'image') {
      await downloadGeneratedImage(url, `generated-image-${item.id}-${index + 1}.png`);
      return;
    }
    if (item.type === 'video') {
      setDownloadingId(item.id);
      try {
        await downloadVideoWithCache(url, getVideoPlayUrl(url), `generated-video-${item.id}.mp4`, useAuthStore.getState().user?.id);
      } finally {
        setDownloadingId(null);
      }
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const resetFilters = () => {
    reset();
  };

  return (
    <div className={works?'history-page ph-works':'history-page'}>
      {works ? <header className="ph-work-tools">
        <strong>共 {total} 件</strong>
        {canViewApi && <button onClick={()=>navigate('/app/history')}>API 记录</button>}
        <button onClick={()=>setFiltersOpen(!filtersOpen)} aria-expanded={filtersOpen}><Search size={15}/>筛选{(status||search||dateFrom||dateTo)?' •':''}</button>
        <button onClick={()=>loadContents()} disabled={loading} aria-label="刷新作品"><RefreshCw size={16} className={loading?'animate-spin':''}/></button>
      </header> : <header className="history-header">
        <div>
          <div className="history-eyebrow"><History /> CREATION ARCHIVE</div>
          <h1>生成记录</h1>
          <p>集中查看每一次创作结果、参数、状态与费用。时间均为北京时间。</p>
        </div>
        <div className="history-summary" aria-label="记录概览">
          <div><strong>{total}</strong><span>条记录</span></div>
          {pendingCount > 0 && <div className="is-pending"><strong>{pendingCount}</strong><span>正在生成</span></div>}
          <button onClick={() => loadContents()} disabled={loading} aria-label="刷新生成记录">
            <RefreshCw className={loading ? 'animate-spin' : ''} />刷新
          </button>
        </div>
      </header>}

      {(!works || filtersOpen) && <section className="history-filter-panel" aria-label="筛选生成记录">
        <div className="history-search">
          <label htmlFor="history-search">搜索记录</label>
          <div><Search /><input id="history-search" value={search} onChange={event => setSearch(event.target.value)} placeholder="搜索标题、提示词或模型" /></div>
        </div>
        <div className="history-filter-field">
          <label htmlFor="history-status">状态</label>
          <select id="history-status" value={status} onChange={event => { setStatus(event.target.value); }}>
            {(works ? [...statusOptions,{value:'review',label:'待核实'}] : statusOptions).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </div>
        <div className="history-filter-field history-date-field">
          <label htmlFor="history-from">开始日期</label>
          <input id="history-from" type="date" value={dateFrom} max={dateTo || undefined} onChange={event => { setDateFrom(event.target.value); }} />
        </div>
        <div className="history-filter-field history-date-field">
          <label htmlFor="history-to">结束日期</label>
          <input id="history-to" type="date" value={dateTo} min={dateFrom || undefined} onChange={event => { setDateTo(event.target.value); }} />
        </div>
        {works && <button className="ph-clear" onClick={reset}>清除筛选</button>}
      </section>}

      <div className="history-type-tabs" role="tablist" aria-label="记录类型">
        {typeOptions.map(option => (
          <button key={option.value} role="tab" aria-selected={type === option.value} className={type === option.value ? 'is-active' : ''} onClick={() => { setType(option.value); }}>
            {option.label}
          </button>
        ))}
      </div>

      {error && <div className="history-error" role="alert"><AlertCircle /> <span>{generationProblemSummary(error)}</span><button onClick={() => loadContents()}>重试</button></div>}

      <section className="history-list" aria-live="polite" aria-busy={loading}>
        {!phone && !loading && items.length > 0 && (
          <div className="history-table-head" aria-hidden="true">
            <span />
            <span>标题 / 提示词</span>
            <span>类型</span>
            <span>状态</span>
            <span className="history-col-model">模型</span>
            <span>费用 / 退款</span>
            <span className="history-col-time">创建时间</span>
            <span>操作</span>
          </div>
        )}
        {loading ? (
          Array.from({ length: 6 }).map((_, index) => <div key={index} className="history-skeleton"><span /><div><i /><i /><i /></div></div>)
        ) : items.length === 0 ? (
          <div className="history-empty">
            <div><History /></div>
            <h2>{type || status || debouncedSearch || dateFrom || dateTo ? '没有匹配的生成记录' : '还没有生成记录'}</h2>
            <p>{type || status || debouncedSearch || dateFrom || dateTo ? '换一组筛选条件试试，或者清除筛选查看全部记录。' : '完成一次图片或视频生成后，结果会自动保存在这里。'}</p>
            {type || status || debouncedSearch || dateFrom || dateTo
              ? <button onClick={resetFilters}>清除筛选</button>
              : <button onClick={() => navigate('/app/image-gen')}>开始生成图片</button>}
          </div>
        ) : (phone && works && items.length > 1 ? [0,1] : [0]).map(column => (
          <Column key={column}>
          {items.filter((_,index)=>!phone || !works || index%2===column).map(item => {
          const config = getTypeConfig(item.type);
          const TypeIcon = config.icon;
          const mediaUrls = getMediaUrls(item);
          const firstUrl = mediaUrls[0];
          const isCompleted = normalizeStatus(item.status) === 'completed';
          const itemMeta = parseMetadata(item.metadata);
          const billing = getBillingRecord(item, itemMeta);
          const displayStatus = itemMeta.cancelledBeforeSubmission ? 'cancelled' : works && itemMeta.requiresReview ? 'review' : item.status;
          const modelLabel = historyModelLabel(item, itemMeta);
          const original = readEditorPrompt(itemMeta.editorPrompt)?.prompt;
          const rowTitle = original?.slice(0,200) || item.title || item.inputText || `未命名记录 #${item.id}`;
          return (
            <article key={item.id} data-media={works && firstUrl && isCompleted ? item.type : undefined} className="history-item">
              <button className={`history-thumbnail ${config.tone}`} onClick={() => openDetail(item)} aria-label={`查看${original?.slice(0,200) || item.title || `记录 ${item.id}`}详情`}>
                {item.type === 'image' && firstUrl ? <img src={firstUrl} alt={original?.slice(0,200) || item.title || '生成图片'} loading="lazy" decoding="async" /> : works && item.type==='video' && firstUrl && isCompleted ? <><video muted playsInline preload="metadata" src={getVideoPlayUrl(firstUrl)} /><Film /></> : <TypeIcon />}
                {mediaUrls.length > 1 && <span>+{mediaUrls.length - 1}</span>}
              </button>
              {phone ? (
                <button className="history-item-main" onClick={() => openDetail(item)}>
                  <span className="history-item-heading">
                    <strong>{rowTitle}</strong>
                    <StatusBadge status={displayStatus} />
                  </span>
                  <span className="history-item-meta">
                    <em className={config.tone}><TypeIcon />{config.label}</em>
                    <span><Clock3 />{formatDate(item.createdAt)}</span>
                    {item.type === 'video' && <span>生成耗时：{formatVideoGenerationTime(item)}</span>}
                    <span>{modelLabel}</span>
                    {billing.kind === 'refunded'
                      ? <span className="history-refund-pill">{billing.shortLabel}</span>
                      : item.cost > 0 && <span className="history-cost">¥{Number(item.cost).toFixed(3)}</span>}
                  </span>
                </button>
              ) : (
                <>
                  <button className="history-cell-title" onClick={() => openDetail(item)} title={original || item.inputText || rowTitle}>
                    <strong>{rowTitle}</strong>
                  </button>
                  <span className="history-cell-type"><em className={config.tone}><TypeIcon />{config.label}</em></span>
                  <span className="history-cell-status"><StatusBadge status={displayStatus} /></span>
                  <span className="history-cell-model history-col-model" title={modelLabel}>{modelLabel}</span>
                  <span className="history-cell-cost">
                    {billing.kind === 'refunded'
                      ? <span className="history-refund-pill">{billing.shortLabel}</span>
                      : billing.kind === 'review' || billing.kind === 'reserved'
                        ? <span className="history-cost-muted">{billing.shortLabel}</span>
                        : <span className="history-cost">{billing.shortLabel}</span>}
                  </span>
                  <span className="history-cell-time history-col-time" title={item.type === 'video' ? `生成耗时：${formatVideoGenerationTime(item)}` : undefined}>
                    {formatDate(item.createdAt)}
                  </span>
                </>
              )}
              <div className="history-actions">
                {isCompleted && firstUrl && <button disabled={downloadingId===item.id} onClick={() => handleDownload(item, firstUrl)}><Download />{downloadingId===item.id?'下载中…':'下载'}</button>}
                <button onClick={() => openDetail(item)}><ExternalLink />详情</button>
                {!works && <button className="is-danger" disabled={deletingId === item.id} onClick={() => handleDelete(item)}>
                  {deletingId === item.id ? <Loader2 className="animate-spin" /> : <Trash2 />}删除
                </button>}
              </div>
            </article>
          );
          })}
          </Column>
        ))}
      </section>

      {!loading && totalPages > 1 && (
        <nav className="history-pagination" aria-label="生成记录分页">
          <button onClick={() => setPage(current => Math.max(1, current - 1))} disabled={page === 1} aria-label="上一页"><ChevronLeft /></button>
          <span>第 <strong>{page}</strong> / {totalPages} 页</span>
          <button onClick={() => setPage(current => Math.min(totalPages, current + 1))} disabled={page === totalPages} aria-label="下一页"><ChevronRight /></button>
        </nav>
      )}

      {selected && (() => {
        const config = getTypeConfig(selected.type);
        const TypeIcon = config.icon;
        const mediaUrls = getMediaUrls(selected);
        const metadata = parseMetadata(selected.metadata);
        const editorPrompt = readEditorPrompt(metadata.editorPrompt);
        const inputText = editorPrompt?.prompt ?? selected.inputText;
        const detailTitle = editorPrompt?.prompt.slice(0,200) || selected.title;
        const billing = getBillingRecord(selected, metadata);
        const failure = normalizeStatus(selected.status) === 'failed' ? getContentFailureInfo(selected.metadata, selected.resultText) : null;
        return (
          <div className="history-drawer-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setSelected(null); }}>
            <aside className="history-drawer" role="dialog" aria-modal="true" aria-labelledby="history-detail-title">
              <header>
                <div className={`history-detail-icon ${config.tone}`}><TypeIcon /></div>
                <div><span>记录 #{selected.id}</span><h2 id="history-detail-title">{detailTitle || '未命名记录'}</h2></div>
                <button className="history-drawer-close" onClick={() => setSelected(null)} aria-label="关闭详情"><X /></button>
              </header>
              {detailLoading && <div className="history-detail-loading"><Loader2 className="animate-spin" />正在刷新任务状态</div>}
              <div className="history-drawer-body">
                <div className="history-detail-status"><StatusBadge status={metadata.cancelledBeforeSubmission?'cancelled':works && metadata.requiresReview?'review':selected.status} /><span><CalendarDays />{formatDate(selected.createdAt)}</span></div>

                <section className="history-detail-section">
                  <h3>任务信息</h3>
                  <dl>
                    <div><dt>内容类型</dt><dd>{config.label}</dd></div>
                    <div><dt>使用模型</dt><dd>{historyModelLabel(selected, metadata)}</dd></div>
                    <div><dt>实扣费用</dt><dd>¥{Number(selected.cost || 0).toFixed(3)}</dd></div>
                    <div><dt>计费 / 退款记录</dt><dd className={billing.kind === 'refunded' ? 'is-refunded' : undefined}>{billing.detailLabel}</dd></div>
                    {billing.kind === 'refunded' && billing.refundedAt && (
                      <div><dt>退款时间</dt><dd>{formatDate(billing.refundedAt)}</dd></div>
                    )}
                    <div><dt>调用来源</dt><dd>{metadata.source === 'api' ? 'API' : '网页工作台'}</dd></div>
                    {selected.type === 'video' && <div><dt>生成耗时（含排队和保存）</dt><dd>{formatVideoGenerationTime(selected)}</dd></div>}
                    {metadata.seconds && <div><dt>视频时长</dt><dd>{metadata.seconds} 秒</dd></div>}
                    {metadata.resolution && <div><dt>分辨率</dt><dd>{metadata.resolution}</dd></div>}
                  </dl>
                </section>

                {failure && (
                  <section className="history-failure">
                    <h3><AlertCircle />失败原因</h3>
                    <p>{generationProblemSummary(failure.message)}</p>
                    {failure && billing.kind === 'refunded' && (
                      <p className="history-failure-refund">
                        {billing.refundAmount > 0
                          ? `退款记录：¥${billing.refundAmount.toFixed(3)} 已退回至${billing.refundTarget}。`
                          : `退款记录：已退回至${billing.refundTarget}。`}
                      </p>
                    )}
                  </section>
                )}

                {selected.type==='music' ? <MusicContentResults contentId={selected.id}/> : mediaUrls.length > 0 && (
                  <section className="history-detail-media">
                    {mediaUrls.map((url, index) => (
                      <div key={url}>
                        {selected.type === 'image'
                          ? <img src={url} alt={`${detailTitle || '生成图片'} ${index + 1}`} />
                          : selected.type === 'video'
                            ? <CachedVideo cacheUrl={url} src={getVideoPlayUrl(url)} showCacheBadge controls preload="metadata" />
                            : <audio src={url} controls />}
                        <button disabled={downloadingId===selected.id} onClick={() => handleDownload(selected, url, index)}><Download />{downloadingId===selected.id?'下载中…':'下载'}{mediaUrls.length > 1 ? ` ${index + 1}` : ''}</button>
                      </div>
                    ))}
                  </section>
                )}

                <section className="history-detail-section">
                  <div className="history-detail-section-title"><h3>输入内容</h3>{inputText && <button onClick={() => handleCopy(inputText)}><Copy />{copied ? '已复制' : '复制'}</button>}</div>
                  <p className="history-detail-copy">{inputText || '未记录输入内容'}</p>
                </section>

                {selected.resultText && normalizeStatus(selected.status) !== 'failed' && (
                  <section className="history-detail-section"><h3>生成结果</h3><pre>{(() => {
                    if (selected.type === 'copywriting') try {
                      const result = JSON.parse(selected.resultText || '{}');
                      if (isProductDetailCopy(result.detailPage)) return formatProductDetail(result.detailPage, 'txt', metadata.copywritingOptions?.language === 'en' ? 'en' : 'zh-CN');
                    } catch { /* preserve legacy plain text */ }
                    return selected.resultText;
                  })()}</pre></section>
                )}
              </div>
              {restoreError && <p role="alert" className="history-error">{restoreError}</p>}
              <footer>
                {selected.type === 'copywriting' && <button className="history-secondary-action" onClick={() => navigate(`/app/copywriting?contentId=${selected.id}`)}><Copy />查看 / 编辑文案</button>}
                {selected.type === 'video' && <button className="history-secondary-action" onClick={() => navigate(`/app/video?replicate=${selected.id}&from=${works?'works':'api-history'}`)}><Copy />再次创作</button>}
                {works && selected.type === 'image' && (metadata.prompt || inputText) &&
                  <button className="history-secondary-action" disabled={detailLoading} onClick={() => {
                    try {
                      const images = restoredImageSources(metadata);
                      navigate('/app/image-gen', { state: {
                        workPrompt: editorPrompt?.prompt ?? (metadata.prompt || selected.inputText),
                        workNamedReferences: editorPrompt?.namedReferences,
                        workImages: images,
                        workModel: metadata.cancelledBeforeSubmission || images?.length ? selected.modelId : undefined,
                      } });
                    } catch (error: any) { setRestoreError(error.message); }
                  }}><Copy />{metadata.cancelledBeforeSubmission ? '恢复原稿' : metadata.reference_images?.length || metadata.referenceImages?.length ? '使用提示词和参考图' : '使用此提示词'}</button>}
                <button className="history-delete-action" disabled={deletingId === selected.id} onClick={() => handleDelete(selected)}><Trash2 />删除记录</button>
              </footer>
            </aside>
          </div>
        );
      })()}
    </div>
  );
}
