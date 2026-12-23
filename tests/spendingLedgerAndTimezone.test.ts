import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import { ensureFundLedger } from '../server/db/fundLedger.js';
import { beijingDateKey, beijingDayBounds } from '../shared/time.js';

const { testDb, testDrizzle } = vi.hoisted(() => {
  const Database = require('better-sqlite3');
  const { drizzle } = require('drizzle-orm/better-sqlite3');
  const db = new Database(':memory:');
  return { testDb: db, testDrizzle: drizzle(db) };
});

vi.mock('../server/middleware/auth.js', () => ({
  authMiddleware: (req: any, _res: any, next: any) => {
    req.userId = Number(req.headers['x-test-user'] || 1);
    next();
  },
}));

vi.mock('../server/db/index.js', () => ({
  sqlite: testDb,
  db: testDrizzle,
}));

import spendingRouter from '../server/routes/spending.js';

function setupTables() {
  testDb.exec(`
    DROP TABLE IF EXISTS billing_reservations;
    DROP TABLE IF EXISTS video_batch_items;
    DROP TABLE IF EXISTS fund_ledger_content_links;
    DROP TABLE IF EXISTS fund_ledger;
    DROP TABLE IF EXISTS fund_ledger_context;
    DROP TABLE IF EXISTS fund_ledger_meta;
    DROP TABLE IF EXISTS contents;
    DROP TABLE IF EXISTS users;
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, balance REAL NOT NULL DEFAULT 0);
    CREATE TABLE contents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      type TEXT NOT NULL,
      title TEXT,
      model_id TEXT, metadata TEXT,
      cost REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'completed',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO users (id, username, balance) VALUES (1, 'tester', 100);
  `);
  ensureFundLedger(testDb);
}

describe('spending routes: fund_ledger source & Beijing timezone', () => {
  let server: ReturnType<express.Express['listen']>;
  let baseUrl: string;

  beforeEach(async () => {
    setupTables();
    const app = express();
    app.use('/api/spending', spendingRouter);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as any).port}/api/spending`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it('distinguishes equal holds, settled charges, batch and refund without duplicating any debit',async()=>{
    testDb.exec(`
      CREATE TABLE billing_reservations(context TEXT,state TEXT,actual REAL,amount REAL);
      CREATE TABLE video_batch_items(user_id INTEGER,receipt TEXT,billing_state TEXT);
      INSERT INTO contents(id,user_id,type,status,metadata) VALUES(1,1,'video','processing','{"billingStatus":"reserved"}');
      INSERT INTO fund_ledger(id,account_type,account_id,account_name,user_id,kind,delta,balance_before,balance_after,operation,content_id)
      VALUES (10,'user',1,'tester',1,'charge',-5,100,95,'api_call',1),
             (11,'user',1,'tester',1,'charge',-5,95,90,'api_call',NULL),
             (12,'user',1,'tester',1,'charge',-5,90,85,'specification_generate_prededuct',NULL),
             (13,'user',1,'tester',1,'refund',5,85,90,'refund',NULL),
             (14,'user',1,'tester',1,'charge',-5,90,85,'video_batch_prededuct',NULL);
      INSERT INTO billing_reservations VALUES
        ('{"userId":1,"fundLedgerEntryIds":[11]}','settled',5,5),
        ('{"userId":1,"fundLedgerEntryIds":[12,13]}','refunded',0,5);
      INSERT INTO video_batch_items VALUES(1,'{"fundLedgerEntryIds":[14]}','reserved'),(1,'{"fundLedgerEntryIds":[14]}','charged');
    `);
    const read=async()=> (await (await fetch(baseUrl+'/balance-history')).json() as any).items;
    const first=await read();
    expect(first.map((i:any)=>i.kindLabel)).toEqual(['部分扣费，部分预扣','退款','预扣已退','扣费','预扣']);
    testDb.exec("UPDATE contents SET status='completed',metadata=NULL; UPDATE video_batch_items SET billing_state='charged'");
    const last=await read();
    expect(last.map((i:any)=>i.kindLabel)).toEqual(['扣费','退款','预扣已退','扣费','扣费']);
    expect(last.map((i:any)=>[i.id,i.delta,i.balanceAfter])).toEqual(first.map((i:any)=>[i.id,i.delta,i.balanceAfter]));
  });

  it('computes net spending from fund_ledger (charge - refund), ignoring contents.cost drift and recharges', async () => {
    const todayKey = beijingDateKey();
    const todayBounds = beijingDayBounds(todayKey)!;

    // 1. Unlinked contents record with cost=99 (e.g. processing/stale) should NOT count as spent
    testDb.prepare(
      `INSERT INTO contents (id, user_id, type, title, cost, status, created_at) VALUES (10, 1, 'video', 'stale', 99, 'processing', ?)`
    ).run(todayBounds.start);

    // 2. Real contents rows for video (id=11) and image (id=12) and fully refunded audio (id=13)
    testDb.prepare(`INSERT INTO contents (id, user_id, type, title, cost, status, created_at) VALUES (11, 1, 'video', 'v1', 3.5, 'completed', ?)`).run(todayBounds.start);
    testDb.prepare(`INSERT INTO contents (id, user_id, type, title, cost, status, created_at) VALUES (12, 1, 'image', 'i1', 1.5, 'completed', ?)`).run(todayBounds.start);
    testDb.prepare(`INSERT INTO contents (id, user_id, type, title, cost, status, created_at) VALUES (13, 1, 'tts', 't1', 5.0, 'failed', ?)`).run(todayBounds.start);

    const insertLedger = testDb.prepare(
      `INSERT INTO fund_ledger (account_type, account_id, account_name, user_id, kind, delta, balance_before, balance_after, content_id, created_at)
       VALUES ('user', 1, 'tester', 1, ?, ?, 100, 100, ?, ?)`
    );

    // Recharge +100 (must not count as spend)
    insertLedger.run('recharge', 100, null, todayBounds.start);
    // Video charge -3.5 and partial refund +0.5 => net 3.0
    insertLedger.run('charge', -3.5, 11, todayBounds.start);
    insertLedger.run('refund', 0.5, 11, todayBounds.start);
    // Image charge -1.5 => net 1.5
    insertLedger.run('charge', -1.5, 12, todayBounds.start);
    // TTS charge -5.0 and full refund +5.0 => net 0 (excluded from by-type)
    insertLedger.run('charge', -5.0, 13, todayBounds.start);
    insertLedger.run('refund', 5.0, 13, todayBounds.start);

    const summary = await (await fetch(`${baseUrl}/summary`)).json();
    expect(summary.totalSpent).toBe(4.5);
    expect(summary.todaySpent).toBe(4.5);
    expect(summary.last7DaysSpent).toBe(4.5);
    expect(summary.last30DaysSpent).toBe(4.5);

    const byType = await (await fetch(`${baseUrl}/by-type?days=30`)).json();
    expect(byType).toEqual([
      { type: 'video', total: 3, count: 1 },
      { type: 'image', total: 1.5, count: 1 },
    ]);
  });

  it('buckets spending by Beijing calendar day boundary instead of UTC', async () => {
    const todayKey = beijingDateKey();
    const todayBounds = beijingDayBounds(todayKey)!;
    const todayStartMs = Date.parse(todayBounds.start.replace(' ', 'T') + 'Z');
    const yesterdayEndUtc = new Date(todayStartMs - 1000).toISOString().slice(0, 19).replace('T', ' ');
    const yesterdayKey = beijingDateKey(todayStartMs - 1000);

    const insertLedger = testDb.prepare(
      `INSERT INTO fund_ledger (account_type, account_id, account_name, user_id, kind, delta, balance_before, balance_after, content_id, created_at)
       VALUES ('user', 1, 'tester', 1, 'charge', ?, 100, 90, NULL, ?)`
    );

    // 00:00:00 Beijing today (= 16:00:00 UTC previous UTC day) => belongs to Beijing today
    insertLedger.run(-2.5, todayBounds.start);
    // 23:59:59 Beijing yesterday (= 15:59:59 UTC previous UTC day) => belongs to Beijing yesterday
    insertLedger.run(-4.0, yesterdayEndUtc);

    const summary = await (await fetch(`${baseUrl}/summary`)).json();
    expect(summary.todaySpent).toBe(2.5);
    expect(summary.totalSpent).toBe(6.5);
    expect(summary.last7DaysSpent).toBe(6.5);

    const trend: Array<{ date: string; total: number; count: number }> = await (
      await fetch(`${baseUrl}/daily-trend?days=7`)
    ).json();
    expect(trend).toHaveLength(7);
    expect(trend[trend.length - 1].date).toBe(todayKey);
    expect(trend[trend.length - 1].total).toBe(2.5);
    const yesterdayPoint = trend.find(p => p.date === yesterdayKey);
    expect(yesterdayPoint?.total).toBe(4);
  });
});
