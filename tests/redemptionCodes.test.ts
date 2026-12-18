import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { ensureFundLedger } from '../server/db/fundLedger.js';
import {
  createRedemptionCodeBatch,
  ensureRedemptionCodesTable,
  exportUnusedRedemptionCodes,
  getRedemptionStoreConfig,
  listRedemptionCodes,
  listUserRedemptions,
  redeemPersonalBalanceCode,
  saveRedemptionStoreConfig,
  voidRedemptionCodes,
} from '../server/services/redemptionCodeService.js';
import { normalizeRedemptionCode } from '../shared/redemptionCodes.js';

function createTestDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE organizations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      balance REAL NOT NULL DEFAULT 0,
      updated_at TEXT
    );
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      balance REAL NOT NULL DEFAULT 0,
      org_id INTEGER,
      is_active INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT
    );
    INSERT INTO organizations (id, name, balance) VALUES (1, '测试组织', 100);
    INSERT INTO users (id, username, email, balance, org_id, is_active) VALUES (1, 'admin', 'admin@example.com', 0, NULL, 1);
    INSERT INTO users (id, username, email, balance, org_id, is_active) VALUES (2, 'alice', 'alice@example.com', 12.5, 1, 1);
    INSERT INTO users (id, username, email, balance, org_id, is_active) VALUES (3, 'bob', 'bob@example.com', 0, NULL, 1);
    INSERT INTO users (id, username, email, balance, org_id, is_active) VALUES (4, 'disabled', 'off@example.com', 0, NULL, 0);
  `);
  ensureFundLedger(db);
  ensureRedemptionCodesTable(db);
  return db;
}

describe('Redemption Codes (Personal Balance Top-Up)', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = createTestDb();
  });

  afterEach(() => {
    db.close();
  });

  it('normalizes user-typed codes ignoring whitespace, case, BOM/zero-width chars, and hyphens', () => {
    expect(normalizeRedemptionCode('  lx-ab23-cd45-ef67 ')).toBe('LXAB23CD45EF67');
    expect(normalizeRedemptionCode('\uFEFFlx\u200B ab23—cd45\u200D ef67\u2060')).toBe('LXAB23CD45EF67');
  });

  it('creates batch codes, redeems strictly into personal balance (never org), logs fund_ledger, and blocks double redemption', () => {
    const batch = createRedemptionCodeBatch(1, {
      count: 3,
      amount: 50.25,
      prefix: 'VIP',
      note: '发卡网测试批次',
    }, db);

    expect(batch.count).toBe(3);
    expect(batch.totalAmount).toBe(150.75);
    expect(batch.codes).toHaveLength(3);
    expect(batch.codes[0]).toMatch(/^VIP-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);

    // Redeem with lowercase and stripped dashes
    const sloppyInput = batch.codes[0].toLowerCase().replace(/-/g, ' ');
    const res = redeemPersonalBalanceCode(2, sloppyInput, db);

    expect(res.code).toBe(batch.codes[0]);
    expect(res.amount).toBe(50.25);
    expect(res.balanceBefore).toBe(12.5);
    expect(res.balanceAfter).toBe(62.75);
    expect(res.fundLedgerEntryId).toBeGreaterThan(0);

    // Personal balance updated; organization balance MUST remain untouched!
    const alice = db.prepare('SELECT balance FROM users WHERE id = 2').get() as { balance: number };
    const org = db.prepare('SELECT balance FROM organizations WHERE id = 1').get() as { balance: number };
    expect(alice.balance).toBe(62.75);
    expect(org.balance).toBe(100);

    // Verify fund_ledger entry recorded accurately
    const ledger = db.prepare('SELECT * FROM fund_ledger WHERE id = ?').get(res.fundLedgerEntryId) as any;
    expect(ledger.account_type).toBe('user');
    expect(ledger.account_id).toBe(2);
    expect(ledger.kind).toBe('recharge');
    expect(ledger.delta).toBeCloseTo(50.25, 6);
    expect(ledger.balance_before).toBe(12.5);
    expect(ledger.balance_after).toBe(62.75);
    expect(ledger.operation).toBe(`redeem_code:${batch.codes[0]}`);

    // Second redemption attempt by same or another user MUST fail without changing balance
    expect(() => redeemPersonalBalanceCode(2, batch.codes[0], db)).toThrow('已被使用');
    expect(() => redeemPersonalBalanceCode(3, batch.codes[0], db)).toThrow('已被使用');
    const bob = db.prepare('SELECT balance FROM users WHERE id = 3').get() as { balance: number };
    expect(bob.balance).toBe(0);

    // User history lists the redeemed code
    const history = listUserRedemptions(2, 10, db);
    expect(history).toHaveLength(1);
    expect(history[0].code).toBe(batch.codes[0]);
    expect(history[0].amount).toBe(50.25);
  });

  it('rejects expired, voided, nonexistent codes and disabled accounts', () => {
    const now = Date.UTC(2026, 11, 18, 3, 0, 0);
    const expiresIso = new Date(now + 10 * 60_000).toISOString();
    const batch = createRedemptionCodeBatch(
      1,
      { count: 2, amount: 20, expiresAt: expiresIso, note: '限时码' },
      db,
      now,
    );

    // Nonexistent code
    expect(() => redeemPersonalBalanceCode(3, 'LX-AAAA-BBBB-CCCC', db, now)).toThrow('不存在');

    // Disabled user
    expect(() => redeemPersonalBalanceCode(4, batch.codes[0], db, now)).toThrow('不可用');

    // Void first code
    const listed = listRedemptionCodes({ batchId: batch.batchId }, db, now);
    const firstId = listed.items.find(i => i.code === batch.codes[0])!.id;
    const voidRes = voidRedemptionCodes(1, { ids: [firstId] }, db, now);
    expect(voidRes.voidedCount).toBe(1);
    expect(() => redeemPersonalBalanceCode(3, batch.codes[0], db, now)).toThrow('已作废');

    // Expire second code by advancing clock past expiresAt
    const afterExpiry = now + 20 * 60_000;
    expect(() => redeemPersonalBalanceCode(3, batch.codes[1], db, afterExpiry)).toThrow('已过期');

    // Summary reflects expired and voided accurately
    const summaryAfter = listRedemptionCodes({}, db, afterExpiry).summary;
    expect(summaryAfter.voidCount).toBe(1);
    expect(summaryAfter.expiredCount).toBe(1);
    expect(summaryAfter.unusedCount).toBe(0);
  });

  it('batch void only voids unused codes and leaves already redeemed codes intact', () => {
    const batch = createRedemptionCodeBatch(1, { count: 3, amount: 10 }, db);
    redeemPersonalBalanceCode(3, batch.codes[0], db);

    const res = voidRedemptionCodes(1, { batchId: batch.batchId }, db);
    expect(res.voidedCount).toBe(2);

    const list = listRedemptionCodes({ batchId: batch.batchId }, db);
    expect(list.summary.usedCount).toBe(1);
    expect(list.summary.usedAmount).toBe(10);
    expect(list.summary.voidCount).toBe(2);
    expect(list.summary.unusedCount).toBe(0);
  });

  it('rejects invalid batch count or fractional sub-cent amounts', () => {
    expect(() => createRedemptionCodeBatch(1, { count: 0, amount: 10 }, db)).toThrow();
    expect(() => createRedemptionCodeBatch(1, { count: 501, amount: 10 }, db)).toThrow();
    expect(() => createRedemptionCodeBatch(1, { count: 1, amount: 10.005 }, db)).toThrow('两位小数');
    expect(() => createRedemptionCodeBatch(1, { count: 1, amount: -5 }, db)).toThrow();
  });

  it('validates and persists storefront config while blocking unsafe URL protocols', () => {
    expect(getRedemptionStoreConfig(db)).toEqual({ storeUrl: '', storeNotice: '' });
    expect(() => saveRedemptionStoreConfig({ storeUrl: 'javascript:alert(1)' }, db)).toThrow('http:// 或 https://');
    expect(() => saveRedemptionStoreConfig({ storeUrl: 'not-a-url' }, db)).toThrow('格式无效');

    const saved = saveRedemptionStoreConfig({
      storeUrl: 'https://www.ldxp.cn/shop/demo',
      storeNotice: 'QQ内若打不开请复制到浏览器打开',
    }, db);
    expect(saved.storeUrl).toBe('https://www.ldxp.cn/shop/demo');
    expect(getRedemptionStoreConfig(db)).toEqual(saved);
  });

  it('exports only unused and non-expired codes for storefront TXT import', () => {
    const now = Date.UTC(2026, 11, 18, 4, 0, 0);
    const activeBatch = createRedemptionCodeBatch(1, { count: 3, amount: 20, note: '正常批次' }, db, now);
    const expiredBatch = createRedemptionCodeBatch(
      1,
      { count: 2, amount: 10, expiresAt: new Date(now + 5 * 60_000).toISOString(), note: '短效批次' },
      db,
      now,
    );

    // Redeem 1 and void 1 from activeBatch
    redeemPersonalBalanceCode(2, activeBatch.codes[0], db, now);
    const listed = listRedemptionCodes({ batchId: activeBatch.batchId }, db, now);
    const voidTarget = listed.items.find(i => i.code === activeBatch.codes[1])!.id;
    voidRedemptionCodes(1, { ids: [voidTarget] }, db, now);

    // Advance time past expiredBatch expiry
    const later = now + 10 * 60_000;
    const exportedAll = exportUnusedRedemptionCodes({}, db, later);
    expect(exportedAll.codes).toEqual([activeBatch.codes[2]]);

    const exportedExpired = exportUnusedRedemptionCodes({ batchId: expiredBatch.batchId }, db, later);
    expect(exportedExpired.codes).toEqual([]);
  });
});
