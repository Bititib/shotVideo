import { api } from './client';

export interface SpendingSummary {
  totalSpent: number;
  totalCount: number;
  todaySpent: number;
  todayCount: number;
  last7DaysSpent: number;
  last30DaysSpent: number;
}

export interface DailyTrend {
  date: string;
  total: number;
  count: number;
}

export interface TypeBreakdown {
  type: string;
  total: number;
  count: number;
}

export interface RecentSpending {
  id: number;
  type: string;
  title: string;
  modelId: string | null;
  cost: number;
  status: string;
  createdAt: string;
}

export interface BalanceHistoryItem {
  id: number;
  kind: string;
  kindLabel: string;
  delta: number | null;
  balanceBefore: number;
  balanceAfter: number;
  operation: string | null;
  contentId: number | null;
  contentType: string | null;
  contentTitle: string | null;
  contentModel: string | null;
  createdAt: string;
}

export interface BalanceHistoryResult {
  items: BalanceHistoryItem[];
  total: number;
  page: number;
  pageSize: number;
}

export const spendingApi = {
  getSummary() {
    return api.get<SpendingSummary>('/spending/summary');
  },
  getDailyTrend(days = 30) {
    return api.get<DailyTrend[]>(`/spending/daily-trend?days=${days}`);
  },
  getByType(days = 30) {
    return api.get<TypeBreakdown[]>(`/spending/by-type?days=${days}`);
  },
  getRecent(limit = 20) {
    return api.get<RecentSpending[]>(`/spending/recent?limit=${limit}`);
  },
  getBalanceHistory(page = 1, pageSize = 20) {
    return api.get<BalanceHistoryResult>(`/spending/balance-history?page=${page}&pageSize=${pageSize}`);
  },
};
