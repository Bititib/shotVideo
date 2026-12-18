export type RedemptionCodeStatus = 'unused' | 'used' | 'void';
export type RedemptionCodeDisplayStatus = RedemptionCodeStatus | 'expired';

export interface RedemptionCodeItem {
  id: number;
  code: string;
  batchId: string;
  amount: number;
  status: RedemptionCodeStatus;
  displayStatus: RedemptionCodeDisplayStatus;
  note: string;
  createdBy: number;
  createdByEmail?: string | null;
  expiresAt: string | null;
  redeemedBy: number | null;
  redeemedByUsername?: string | null;
  redeemedByEmail?: string | null;
  redeemedAt: string | null;
  fundLedgerEntryId: number | null;
  voidedBy: number | null;
  voidedAt: string | null;
  createdAt: string;
}

export interface RedemptionCodeSummary {
  totalCount: number;
  unusedCount: number;
  unusedAmount: number;
  usedCount: number;
  usedAmount: number;
  voidCount: number;
  expiredCount: number;
}

export interface RedemptionCodeListResponse {
  items: RedemptionCodeItem[];
  total: number;
  page: number;
  pageSize: number;
  summary: RedemptionCodeSummary;
}

export interface CreateRedemptionBatchRequest {
  count: number;
  amount: number;
  prefix?: string;
  note?: string;
  expiresAt?: string | null;
}

export interface CreateRedemptionBatchResponse {
  batchId: string;
  count: number;
  amount: number;
  totalAmount: number;
  expiresAt: string | null;
  note: string;
  codes: string[];
}

export interface RedeemCodeResponse {
  code: string;
  amount: number;
  balanceBefore: number;
  balanceAfter: number;
  redeemedAt: string;
  fundLedgerEntryId: number | null;
}

export interface UserRedemptionHistoryItem {
  id: number;
  code: string;
  amount: number;
  redeemedAt: string;
  fundLedgerEntryId: number | null;
}

export interface RedemptionStoreConfig {
  storeUrl: string;
  storeNotice: string;
}

export const REDEMPTION_MAX_BATCH_COUNT = 500;
export const REDEMPTION_MIN_AMOUNT = 0.01;
export const REDEMPTION_MAX_AMOUNT = 100000;

/** 标准化兑换码：去除 BOM/零宽隐藏字符、空白和各类横杠后转大写，避免从发卡网复制或导入时带入不可见字符 */
export function normalizeRedemptionCode(raw: string): string {
  return String(raw || '')
    .replace(/[\uFEFF\u200B-\u200D\u2060]/g, '')
    .trim()
    .replace(/[\s\-_—–]+/g, '')
    .toUpperCase();
}

export function normalizeCodePrefix(raw?: string): string {
  const cleaned = String(raw || 'LX')
    .trim()
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase();
  if (!cleaned) return 'LX';
  return cleaned.slice(0, 6);
}
