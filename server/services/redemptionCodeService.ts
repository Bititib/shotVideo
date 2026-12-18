import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { sqlite as defaultSqlite } from '../db/index.js';
import { captureFundEntries, ensureFundLedger, withFundContext } from '../db/fundLedger.js';
import { parseUtcTimestamp } from '../../shared/time.js';
import {
  normalizeCodePrefix,
  normalizeRedemptionCode,
  REDEMPTION_MAX_AMOUNT,
  REDEMPTION_MAX_BATCH_COUNT,
  REDEMPTION_MIN_AMOUNT,
  type CreateRedemptionBatchRequest,
  type CreateRedemptionBatchResponse,
  type RedeemCodeResponse,
  type RedemptionCodeDisplayStatus,
  type RedemptionCodeItem,
  type RedemptionCodeListResponse,
  type RedemptionCodeStatus,
  type RedemptionStoreConfig,
  type UserRedemptionHistoryItem,
} from '../../shared/redemptionCodes.js';

// 去混淆字符集：排除 0/O/1/I，避免手工输入看错
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function randomChunk(length: number): string {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

function generateFormattedCode(prefix: string): { code: string; normalizedCode: string } {
  const p1 = randomChunk(4);
  const p2 = randomChunk(4);
  const p3 = randomChunk(4);
  const code = `${prefix}-${p1}-${p2}-${p3}`;
  return { code, normalizedCode: normalizeRedemptionCode(code) };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toUtcSqliteDateTime(date: Date): string {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())} ${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}:${pad2(date.getUTCSeconds())}`;
}

function parseExpiresAtInput(raw: string | null | undefined, nowMs: number): string | null {
  if (raw == null || String(raw).trim() === '') return null;
  const text = String(raw).trim();
  const parsed = new Date(text);
  const ms = parsed.getTime();
  if (!Number.isFinite(ms)) {
    throw Object.assign(new Error('过期时间格式无效'), { status: 400 });
  }
  if (ms <= nowMs + 60_000) {
    throw Object.assign(new Error('过期时间必须晚于当前时间至少 1 分钟'), { status: 400 });
  }
  return toUtcSqliteDateTime(parsed);
}

function isRowExpired(status: string, expiresAt: string | null, nowMs: number): boolean {
  if (status !== 'unused' || !expiresAt) return false;
  const ts = parseUtcTimestamp(expiresAt);
  return Number.isFinite(ts) && ts <= nowMs;
}

function computeDisplayStatus(status: RedemptionCodeStatus, expiresAt: string | null, nowMs: number): RedemptionCodeDisplayStatus {
  if (isRowExpired(status, expiresAt, nowMs)) return 'expired';
  return status;
}

export function ensureRedemptionCodesTable(db: Database.Database = defaultSqlite): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS redemption_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      normalized_code TEXT NOT NULL UNIQUE,
      batch_id TEXT NOT NULL,
      amount_fen INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'unused',
      note TEXT NOT NULL DEFAULT '',
      created_by INTEGER NOT NULL,
      expires_at TEXT,
      redeemed_by INTEGER,
      redeemed_at TEXT,
      fund_ledger_entry_id INTEGER,
      voided_by INTEGER,
      voided_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_redemption_codes_status ON redemption_codes(status, id);
    CREATE INDEX IF NOT EXISTS idx_redemption_codes_batch ON redemption_codes(batch_id, id);
    CREATE INDEX IF NOT EXISTS idx_redemption_codes_user ON redemption_codes(redeemed_by, redeemed_at);
  `);
}

export function createRedemptionCodeBatch(
  adminId: number,
  input: CreateRedemptionBatchRequest,
  db: Database.Database = defaultSqlite,
  nowMs = Date.now(),
): CreateRedemptionBatchResponse {
  ensureRedemptionCodesTable(db);

  const count = Number(input?.count);
  if (!Number.isInteger(count) || count < 1 || count > REDEMPTION_MAX_BATCH_COUNT) {
    throw Object.assign(new Error(`生成数量需为 1–${REDEMPTION_MAX_BATCH_COUNT} 之间的整数`), { status: 400 });
  }

  const rawAmount = Number(input?.amount);
  if (!Number.isFinite(rawAmount) || rawAmount < REDEMPTION_MIN_AMOUNT || rawAmount > REDEMPTION_MAX_AMOUNT) {
    throw Object.assign(new Error(`单张面额需在 ¥${REDEMPTION_MIN_AMOUNT}–¥${REDEMPTION_MAX_AMOUNT} 之间`), { status: 400 });
  }
  const amountFen = Math.round(rawAmount * 100);
  if (Math.abs(rawAmount * 100 - amountFen) > 1e-6 || amountFen <= 0) {
    throw Object.assign(new Error('面额最多支持两位小数（精确到分）'), { status: 400 });
  }
  const amount = amountFen / 100;

  const prefix = normalizeCodePrefix(input?.prefix);
  if (prefix.length < 2) {
    throw Object.assign(new Error('兑换码前缀需为 2–6 位字母或数字'), { status: 400 });
  }

  const note = typeof input?.note === 'string' ? input.note.trim().slice(0, 120) : '';
  const expiresAt = parseExpiresAtInput(input?.expiresAt, nowMs);

  const nowDate = new Date(nowMs);
  const batchId = `B${nowDate.getUTCFullYear()}${pad2(nowDate.getUTCMonth() + 1)}${pad2(nowDate.getUTCDate())}-${randomChunk(6)}`;
  const createdAt = toUtcSqliteDateTime(nowDate);

  const insertStmt = db.prepare(`
    INSERT INTO redemption_codes (code, normalized_code, batch_id, amount_fen, status, note, created_by, expires_at, created_at)
    VALUES (?, ?, ?, ?, 'unused', ?, ?, ?, ?)
  `);

  const codes: string[] = [];
  const runBatch = db.transaction(() => {
    for (let i = 0; i < count; i += 1) {
      let inserted = false;
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const candidate = generateFormattedCode(prefix);
        try {
          insertStmt.run(candidate.code, candidate.normalizedCode, batchId, amountFen, note, adminId, expiresAt, createdAt);
          codes.push(candidate.code);
          inserted = true;
          break;
        } catch (error: any) {
          if (error?.code === 'SQLITE_CONSTRAINT_UNIQUE') continue;
          throw error;
        }
      }
      if (!inserted) {
        throw Object.assign(new Error('生成兑换码冲突重试超限，请重试'), { status: 500 });
      }
    }
  });
  runBatch.immediate();

  return {
    batchId,
    count: codes.length,
    amount,
    totalAmount: Math.round(amountFen * codes.length) / 100,
    expiresAt,
    note,
    codes,
  };
}

/**
 * 原子核销兑换码并仅充值个人余额（绝不动用组织余额）。
 * 使用 SQLite IMMEDIATE 事务锁 + 条件更新 status='unused'，杜绝并发双花。
 */
export function redeemPersonalBalanceCode(
  userId: number,
  rawCode: string,
  db: Database.Database = defaultSqlite,
  nowMs = Date.now(),
): RedeemCodeResponse {
  ensureRedemptionCodesTable(db);
  ensureFundLedger(db);

  const normalized = normalizeRedemptionCode(rawCode);
  if (normalized.length < 8 || normalized.length > 48) {
    throw Object.assign(new Error('请输入有效的兑换码'), { status: 400 });
  }

  const nowIso = new Date(nowMs).toISOString();
  const redeemedAt = toUtcSqliteDateTime(new Date(nowMs));

  const tx = db.transaction((): RedeemCodeResponse => {
    const user = db
      .prepare('SELECT id, balance, is_active FROM users WHERE id = ?')
      .get(userId) as { id: number; balance: number; is_active: number } | undefined;
    if (!user || !user.is_active) {
      throw Object.assign(new Error('当前账户不可用，无法兑换'), { status: 403 });
    }

    const row = db
      .prepare('SELECT id, code, amount_fen, status, expires_at FROM redemption_codes WHERE normalized_code = ?')
      .get(normalized) as {
        id: number;
        code: string;
        amount_fen: number;
        status: RedemptionCodeStatus;
        expires_at: string | null;
      } | undefined;

    if (!row) {
      throw Object.assign(new Error('兑换码不存在，请检查输入是否正确'), { status: 404 });
    }
    if (row.status === 'used') {
      throw Object.assign(new Error('该兑换码已被使用'), { status: 409 });
    }
    if (row.status === 'void') {
      throw Object.assign(new Error('该兑换码已作废'), { status: 409 });
    }
    if (isRowExpired(row.status, row.expires_at, nowMs)) {
      throw Object.assign(new Error('该兑换码已过期'), { status: 410 });
    }

    const claim = db
      .prepare("UPDATE redemption_codes SET status = 'used', redeemed_by = ?, redeemed_at = ? WHERE id = ? AND status = 'unused'")
      .run(userId, redeemedAt, row.id);
    if (claim.changes !== 1) {
      throw Object.assign(new Error('该兑换码已被使用'), { status: 409 });
    }

    const amount = row.amount_fen / 100;
    const balanceBefore = Number(user.balance || 0);

    const captured = captureFundEntries(db, () =>
      withFundContext(
        db,
        { kind: 'recharge', actorId: userId, operation: `redeem_code:${row.code}` },
        () => {
          db.prepare('UPDATE users SET balance = round(balance + ?, 6), updated_at = ? WHERE id = ?')
            .run(amount, nowIso, userId);
        },
      ),
    );

    const ledgerEntryId = captured.entryIds[0] ?? null;
    if (ledgerEntryId !== null) {
      db.prepare('UPDATE redemption_codes SET fund_ledger_entry_id = ? WHERE id = ?').run(ledgerEntryId, row.id);
    }

    const updated = db.prepare('SELECT balance FROM users WHERE id = ?').get(userId) as { balance: number };

    return {
      code: row.code,
      amount,
      balanceBefore,
      balanceAfter: Number(updated?.balance ?? balanceBefore + amount),
      redeemedAt,
      fundLedgerEntryId: ledgerEntryId,
    };
  });

  return tx.immediate();
}

export function listUserRedemptions(
  userId: number,
  limit = 30,
  db: Database.Database = defaultSqlite,
): UserRedemptionHistoryItem[] {
  ensureRedemptionCodesTable(db);
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit || 30)));
  const rows = db
    .prepare(`
      SELECT id, code, amount_fen, redeemed_at, fund_ledger_entry_id
      FROM redemption_codes
      WHERE redeemed_by = ? AND status = 'used'
      ORDER BY redeemed_at DESC, id DESC
      LIMIT ?
    `)
    .all(userId, safeLimit) as Array<{
      id: number;
      code: string;
      amount_fen: number;
      redeemed_at: string;
      fund_ledger_entry_id: number | null;
    }>;

  return rows.map(r => ({
    id: r.id,
    code: r.code,
    amount: r.amount_fen / 100,
    redeemedAt: r.redeemed_at,
    fundLedgerEntryId: r.fund_ledger_entry_id,
  }));
}

export function voidRedemptionCodes(
  adminId: number,
  options: { ids?: number[]; batchId?: string },
  db: Database.Database = defaultSqlite,
  nowMs = Date.now(),
): { voidedCount: number } {
  ensureRedemptionCodesTable(db);
  const voidedAt = toUtcSqliteDateTime(new Date(nowMs));

  const tx = db.transaction(() => {
    if (typeof options.batchId === 'string' && options.batchId.trim()) {
      const res = db
        .prepare("UPDATE redemption_codes SET status = 'void', voided_by = ?, voided_at = ? WHERE batch_id = ? AND status = 'unused'")
        .run(adminId, voidedAt, options.batchId.trim());
      return { voidedCount: res.changes };
    }

    const ids = Array.isArray(options.ids)
      ? [...new Set(options.ids.map(Number).filter(n => Number.isInteger(n) && n > 0))]
      : [];
    if (!ids.length) {
      throw Object.assign(new Error('请指定要作废的兑换码或批次号'), { status: 400 });
    }
    const stmt = db.prepare(
      "UPDATE redemption_codes SET status = 'void', voided_by = ?, voided_at = ? WHERE id = ? AND status = 'unused'",
    );
    let voidedCount = 0;
    for (const id of ids) {
      voidedCount += stmt.run(adminId, voidedAt, id).changes;
    }
    return { voidedCount };
  });

  return tx.immediate();
}

export function listRedemptionCodes(
  filters: {
    status?: string;
    search?: string;
    batchId?: string;
    page?: number;
    pageSize?: number;
  } = {},
  db: Database.Database = defaultSqlite,
  nowMs = Date.now(),
): RedemptionCodeListResponse {
  ensureRedemptionCodesTable(db);
  const nowStr = toUtcSqliteDateTime(new Date(nowMs));
  const page = Math.max(1, Math.floor(Number(filters.page) || 1));
  const pageSize = Math.max(1, Math.min(100, Math.floor(Number(filters.pageSize) || 30)));
  const offset = (page - 1) * pageSize;

  const where: string[] = [];
  const params: any[] = [];

  const statusFilter = typeof filters.status === 'string' ? filters.status.trim() : '';
  if (statusFilter === 'unused') {
    where.push("rc.status = 'unused' AND (rc.expires_at IS NULL OR rc.expires_at > ?)");
    params.push(nowStr);
  } else if (statusFilter === 'expired') {
    where.push("rc.status = 'unused' AND rc.expires_at IS NOT NULL AND rc.expires_at <= ?");
    params.push(nowStr);
  } else if (statusFilter === 'used' || statusFilter === 'void') {
    where.push('rc.status = ?');
    params.push(statusFilter);
  }

  if (typeof filters.batchId === 'string' && filters.batchId.trim()) {
    where.push('rc.batch_id = ?');
    params.push(filters.batchId.trim());
  }

  if (typeof filters.search === 'string' && filters.search.trim()) {
    const q = filters.search.trim();
    const norm = normalizeRedemptionCode(q);
    where.push('(rc.code LIKE ? OR rc.normalized_code LIKE ? OR rc.batch_id LIKE ? OR rc.note LIKE ? OR ru.email LIKE ? OR ru.username LIKE ?)');
    params.push(`%${q}%`, `%${norm || q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const totalRow = db
    .prepare(`
      SELECT COUNT(*) as total
      FROM redemption_codes rc
      LEFT JOIN users ru ON ru.id = rc.redeemed_by
      ${whereSql}
    `)
    .get(...params) as { total: number };

  const rows = db
    .prepare(`
      SELECT
        rc.*,
        cu.email AS created_by_email,
        ru.username AS redeemed_by_username,
        ru.email AS redeemed_by_email
      FROM redemption_codes rc
      LEFT JOIN users cu ON cu.id = rc.created_by
      LEFT JOIN users ru ON ru.id = rc.redeemed_by
      ${whereSql}
      ORDER BY rc.id DESC
      LIMIT ? OFFSET ?
    `)
    .all(...params, pageSize, offset) as any[];

  const summaryRow = db
    .prepare(`
      SELECT
        COUNT(*) AS total_count,
        SUM(CASE WHEN status = 'unused' AND (expires_at IS NULL OR expires_at > ?) THEN 1 ELSE 0 END) AS unused_count,
        COALESCE(SUM(CASE WHEN status = 'unused' AND (expires_at IS NULL OR expires_at > ?) THEN amount_fen ELSE 0 END), 0) AS unused_fen,
        SUM(CASE WHEN status = 'used' THEN 1 ELSE 0 END) AS used_count,
        COALESCE(SUM(CASE WHEN status = 'used' THEN amount_fen ELSE 0 END), 0) AS used_fen,
        SUM(CASE WHEN status = 'void' THEN 1 ELSE 0 END) AS void_count,
        SUM(CASE WHEN status = 'unused' AND expires_at IS NOT NULL AND expires_at <= ? THEN 1 ELSE 0 END) AS expired_count
      FROM redemption_codes
    `)
    .get(nowStr, nowStr, nowStr) as any;

  const items: RedemptionCodeItem[] = rows.map(row => ({
    id: row.id,
    code: row.code,
    batchId: row.batch_id,
    amount: row.amount_fen / 100,
    status: row.status as RedemptionCodeStatus,
    displayStatus: computeDisplayStatus(row.status as RedemptionCodeStatus, row.expires_at, nowMs),
    note: row.note || '',
    createdBy: row.created_by,
    createdByEmail: row.created_by_email || null,
    expiresAt: row.expires_at || null,
    redeemedBy: row.redeemed_by ?? null,
    redeemedByUsername: row.redeemed_by_username || null,
    redeemedByEmail: row.redeemed_by_email || null,
    redeemedAt: row.redeemed_at || null,
    fundLedgerEntryId: row.fund_ledger_entry_id ?? null,
    voidedBy: row.voided_by ?? null,
    voidedAt: row.voided_at || null,
    createdAt: row.created_at,
  }));

  return {
    items,
    total: Number(totalRow?.total || 0),
    page,
    pageSize,
    summary: {
      totalCount: Number(summaryRow?.total_count || 0),
      unusedCount: Number(summaryRow?.unused_count || 0),
      unusedAmount: Number(summaryRow?.unused_fen || 0) / 100,
      usedCount: Number(summaryRow?.used_count || 0),
      usedAmount: Number(summaryRow?.used_fen || 0) / 100,
      voidCount: Number(summaryRow?.void_count || 0),
      expiredCount: Number(summaryRow?.expired_count || 0),
    },
  };
}

const STORE_URL_KEY = 'redemption_store_url';
const STORE_NOTICE_KEY = 'redemption_store_notice';

function ensureSettingsTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL UNIQUE,
      value TEXT NOT NULL DEFAULT '',
      label TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

export function getRedemptionStoreConfig(db: Database.Database = defaultSqlite): RedemptionStoreConfig {
  ensureSettingsTable(db);
  const rows = db
    .prepare('SELECT key, value FROM settings WHERE key IN (?, ?)')
    .all(STORE_URL_KEY, STORE_NOTICE_KEY) as Array<{ key: string; value: string }>;
  const map = new Map(rows.map(r => [r.key, r.value || '']));
  return {
    storeUrl: map.get(STORE_URL_KEY) || '',
    storeNotice: map.get(STORE_NOTICE_KEY) || '',
  };
}

export function saveRedemptionStoreConfig(
  input: Partial<RedemptionStoreConfig>,
  db: Database.Database = defaultSqlite,
): RedemptionStoreConfig {
  ensureSettingsTable(db);
  const rawUrl = typeof input.storeUrl === 'string' ? input.storeUrl.trim() : '';
  if (rawUrl) {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw Object.assign(new Error('发卡店铺链接格式无效，请输入完整的 http:// 或 https:// 网址'), { status: 400 });
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw Object.assign(new Error('发卡店铺链接仅支持 http:// 或 https:// 协议'), { status: 400 });
    }
    if (rawUrl.length > 500) {
      throw Object.assign(new Error('发卡店铺链接不能超过 500 个字符'), { status: 400 });
    }
  }
  const storeNotice = typeof input.storeNotice === 'string' ? input.storeNotice.trim().slice(0, 300) : '';
  const nowStr = toUtcSqliteDateTime(new Date());

  const upsert = db.prepare(`
    INSERT INTO settings (key, value, label, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `);
  db.transaction(() => {
    upsert.run(STORE_URL_KEY, rawUrl, '兑换码发卡店铺链接', nowStr);
    upsert.run(STORE_NOTICE_KEY, storeNotice, '兑换码购卡提示', nowStr);
  })();

  return { storeUrl: rawUrl, storeNotice };
}

/** 导出未使用的有效兑换码（一行一个，纯 UTF-8 无 BOM，适配链动小铺等发卡平台 TXT 批量导入） */
export function exportUnusedRedemptionCodes(
  filters: { batchId?: string; search?: string } = {},
  db: Database.Database = defaultSqlite,
  nowMs = Date.now(),
): { codes: string[]; batchId: string | null } {
  ensureRedemptionCodesTable(db);
  const nowStr = toUtcSqliteDateTime(new Date(nowMs));
  const where: string[] = ["status = 'unused'", '(expires_at IS NULL OR expires_at > ?)'];
  const params: any[] = [nowStr];

  const batchId = typeof filters.batchId === 'string' && filters.batchId.trim() ? filters.batchId.trim() : null;
  if (batchId) {
    where.push('batch_id = ?');
    params.push(batchId);
  }
  if (typeof filters.search === 'string' && filters.search.trim()) {
    const q = filters.search.trim();
    const norm = normalizeRedemptionCode(q);
    where.push('(code LIKE ? OR normalized_code LIKE ? OR batch_id LIKE ? OR note LIKE ?)');
    params.push(`%${q}%`, `%${norm || q}%`, `%${q}%`, `%${q}%`);
  }

  const rows = db
    .prepare(`
      SELECT code
      FROM redemption_codes
      WHERE ${where.join(' AND ')}
      ORDER BY id ASC
      LIMIT 50000
    `)
    .all(...params) as Array<{ code: string }>;

  return { codes: rows.map(r => r.code), batchId };
}
