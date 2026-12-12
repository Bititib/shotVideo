import React from 'react';
import {
  SUCCESS_RATE_WINDOWS,
  type ModelSuccessRateSummary,
  type SuccessRateWindow,
} from '../../../shared/modelSuccessRate';

interface ModelSuccessRateBarProps {
  summary?: ModelSuccessRateSummary | null;
  window: SuccessRateWindow;
  compact?: boolean;
  state?: 'loading' | 'ready' | 'error';
}

function rateColorClass(rate: number | null): string {
  if (rate === null) return 'text-slate-500';
  if (rate >= 95) return 'text-emerald-600';
  if (rate >= 85) return 'text-lime-600';
  if (rate >= 70) return 'text-amber-600';
  return 'text-rose-600';
}

function bucketBarColor(rate: number | null): string {
  if (rate === null) return 'bg-slate-300';
  if (rate >= 95) return 'bg-emerald-500';
  if (rate >= 85) return 'bg-lime-500';
  if (rate >= 70) return 'bg-amber-400';
  return 'bg-rose-500';
}

export default function ModelSuccessRateBar({
  summary,
  window,
  compact = false,
  state = 'ready',
}: ModelSuccessRateBarProps) {
  const windowLabel = SUCCESS_RATE_WINDOWS.find(w => w.id === window)?.label || '近 24 小时';
  if (state !== 'ready') return (
    <div className="text-[11px] lx-muted" role="status">
      {windowLabel}成功率 · {state === 'loading' ? '加载中' : '读取失败，请刷新'}
    </div>
  );
  const bucketCount = window === '7d' ? 14 : 12;
  const buckets = summary?.buckets?.length
    ? summary.buckets
    : Array.from({ length: bucketCount }, (_, i) => ({
        startAt: String(i),
        endAt: String(i),
        label: windowLabel,
        total: 0,
        succeeded: 0,
        failed: 0,
        rate: null,
      }));

  const hasData = Boolean(summary && summary.total > 0 && summary.rate !== null);
  const rateText = hasData ? `${summary!.rate!.toFixed(1).replace(/\.0$/, '')}%` : '暂无数据';

  return (
    <div
      className={compact ? 'space-y-1 min-w-[128px]' : 'space-y-1.5 pt-1'}
      aria-label={`${windowLabel}成功率 ${rateText}`}
    >
      <div className="flex items-center justify-between gap-2 text-[11px] leading-none">
        <span className="lx-muted opacity-85">{windowLabel}成功率</span>
        <span className={`font-semibold tabular-nums ${rateColorClass(hasData ? summary!.rate : null)}`}>
          {rateText}
          {hasData && (
            <span className="ml-1 font-normal text-[10px] opacity-70">
              ({summary!.succeeded}/{summary!.total})
            </span>
          )}
        </span>
      </div>
      <div
        className={`flex items-center gap-[3px] ${compact ? 'h-2' : 'h-2.5'}`}
        role="img"
        aria-label={`${windowLabel}分时段成功率分布`}
      >
        {buckets.map((bucket, idx) => {
          const tip =
            bucket.total > 0 && bucket.rate !== null
              ? `${bucket.label}（北京时间）：成功率 ${bucket.rate}%（成功 ${bucket.succeeded} / 失败 ${bucket.failed}）`
              : `${bucket.label}（北京时间）：该时段暂无已结束任务`;
          return (
            <span
              key={`${bucket.startAt}-${idx}`}
              title={tip}
              className={`flex-1 h-full rounded-[2px] transition-opacity hover:opacity-80 ${bucketBarColor(bucket.rate)}`}
            />
          );
        })}
      </div>
    </div>
  );
}
