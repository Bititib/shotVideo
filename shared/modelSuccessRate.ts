export type SuccessRateWindow = '1h' | '6h' | '24h' | '7d';

export interface SuccessRateBucket {
  startAt: string;
  endAt: string;
  label: string;
  total: number;
  succeeded: number;
  failed: number;
  rate: number | null;
}

export interface ModelSuccessRateSummary {
  modelId: string;
  window: SuccessRateWindow;
  total: number;
  succeeded: number;
  failed: number;
  rate: number | null;
  buckets: SuccessRateBucket[];
}

export interface ModelSuccessRateResponse {
  window: SuccessRateWindow;
  checkedAt: string;
  models: Record<string, ModelSuccessRateSummary>;
}

export const SUCCESS_RATE_WINDOWS: Array<{ id: SuccessRateWindow; label: string; shortLabel: string }> = [
  { id: '1h', label: '近 1 小时', shortLabel: '1h' },
  { id: '6h', label: '近 6 小时', shortLabel: '6h' },
  { id: '24h', label: '近 24 小时', shortLabel: '24h' },
  { id: '7d', label: '近 7 天', shortLabel: '7d' },
];

export function normalizeSuccessRateWindow(value: unknown): SuccessRateWindow {
  if (value === '1h' || value === '6h' || value === '24h' || value === '7d') return value;
  return '24h';
}
