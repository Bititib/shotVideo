import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth.js';
import { db, sqlite } from '../db/index.js';
import { contents } from '../db/schema.js';
import { eq, sql } from 'drizzle-orm';
import { ensureFundLedger } from '../db/fundLedger.js';
import { FUND_KINDS } from '../../shared/fundLedger.js';
import { beijingDateKey, beijingDayBounds, recentBeijingDateKeys } from '../../shared/time.js';

const router = Router();

router.use(authMiddleware);

function roundMoney(value: unknown): number {
  const num = Number(value || 0);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 10000) / 10000;
}

function getBeijingRangeBounds(days: number): { keys: string[]; start: string; end: string } {
  const keys = recentBeijingDateKeys(days);
  const firstBounds = beijingDayBounds(keys[0])!;
  const lastBounds = beijingDayBounds(keys[keys.length - 1])!;
  return { keys, start: firstBounds.start, end: lastBounds.end };
}

/** GET /api/spending/summary — 用户消费概览（总消费、今日消费、近7天/30天，按北京时间 + 资金流水净额统计） */
router.get('/summary', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    ensureFundLedger(sqlite);

    const todayBounds = beijingDayBounds(beijingDateKey())!;
    const last7Bounds = getBeijingRangeBounds(7);
    const last30Bounds = getBeijingRangeBounds(30);

    // 累计净消费（charge - refund）
    const totalRow = sqlite.prepare(
      `SELECT COALESCE(SUM(-delta), 0) AS total,
              COALESCE(SUM(CASE WHEN kind = 'charge' THEN 1 ELSE 0 END), 0) AS count
       FROM fund_ledger
       WHERE account_type = 'user' AND account_id = ?
         AND kind IN ('charge', 'refund')`
    ).get(userId) as { total: number; count: number } | undefined;

    // 今日净消费（北京时间）
    const todayRow = sqlite.prepare(
      `SELECT COALESCE(SUM(-delta), 0) AS total,
              COALESCE(SUM(CASE WHEN kind = 'charge' THEN 1 ELSE 0 END), 0) AS count
       FROM fund_ledger
       WHERE account_type = 'user' AND account_id = ?
         AND kind IN ('charge', 'refund')
         AND created_at >= ? AND created_at < ?`
    ).get(userId, todayBounds.start, todayBounds.end) as { total: number; count: number } | undefined;

    // 近7天净消费（含今日共7个北京自然日）
    const week7Row = sqlite.prepare(
      `SELECT COALESCE(SUM(-delta), 0) AS total
       FROM fund_ledger
       WHERE account_type = 'user' AND account_id = ?
         AND kind IN ('charge', 'refund')
         AND created_at >= ? AND created_at < ?`
    ).get(userId, last7Bounds.start, last7Bounds.end) as { total: number } | undefined;

    // 近30天净消费（含今日共30个北京自然日）
    const month30Row = sqlite.prepare(
      `SELECT COALESCE(SUM(-delta), 0) AS total
       FROM fund_ledger
       WHERE account_type = 'user' AND account_id = ?
         AND kind IN ('charge', 'refund')
         AND created_at >= ? AND created_at < ?`
    ).get(userId, last30Bounds.start, last30Bounds.end) as { total: number } | undefined;

    res.json({
      totalSpent: Math.max(0, roundMoney(totalRow?.total)),
      totalCount: Number(totalRow?.count ?? 0),
      todaySpent: Math.max(0, roundMoney(todayRow?.total)),
      todayCount: Number(todayRow?.count ?? 0),
      last7DaysSpent: Math.max(0, roundMoney(week7Row?.total)),
      last30DaysSpent: Math.max(0, roundMoney(month30Row?.total)),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || '获取消费概览失败' });
  }
});

/** GET /api/spending/daily-trend?days=30 — 每日消费趋势（北京时间，按资金流水净额） */
router.get('/daily-trend', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    ensureFundLedger(sqlite);
    const days = Math.min(Math.max(parseInt(req.query.days as string) || 30, 7), 90);
    const { keys, start, end } = getBeijingRangeBounds(days);

    const rows = sqlite.prepare(
      `SELECT date(created_at, '+8 hours') AS date,
              COALESCE(SUM(-delta), 0) AS total,
              COALESCE(SUM(CASE WHEN kind = 'charge' THEN 1 ELSE 0 END), 0) AS count
       FROM fund_ledger
       WHERE account_type = 'user' AND account_id = ?
         AND kind IN ('charge', 'refund')
         AND created_at >= ? AND created_at < ?
       GROUP BY date(created_at, '+8 hours')
       ORDER BY date ASC`
    ).all(userId, start, end) as Array<{ date: string; total: number; count: number }>;

    const map = new Map(rows.map(r => [r.date, r]));
    const filled = keys.map(dateStr => {
      const existing = map.get(dateStr);
      return {
        date: dateStr,
        total: Math.max(0, roundMoney(existing?.total)),
        count: Number(existing?.count ?? 0),
      };
    });

    res.json(filled);
  } catch (err: any) {
    res.status(500).json({ error: err.message || '获取每日趋势失败' });
  }
});

/** GET /api/spending/by-type?days=30 — 按类型分布（北京时间，按资金流水净额） */
router.get('/by-type', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    ensureFundLedger(sqlite);
    const days = Math.min(Math.max(parseInt(req.query.days as string) || 30, 7), 90);
    const { start, end } = getBeijingRangeBounds(days);

    const rows = sqlite.prepare(
      `SELECT COALESCE(c.type, 'other') AS type,
              COALESCE(SUM(-l.delta), 0) AS total,
              COALESCE(SUM(CASE WHEN l.kind = 'charge' THEN 1 ELSE 0 END), 0) AS count
       FROM fund_ledger l
       LEFT JOIN contents c ON c.id = COALESCE(
         l.content_id,
         (SELECT content_id FROM fund_ledger_content_links WHERE entry_id = l.id LIMIT 1)
       )
       WHERE l.account_type = 'user' AND l.account_id = ?
         AND l.kind IN ('charge', 'refund')
         AND l.created_at >= ? AND l.created_at < ?
       GROUP BY COALESCE(c.type, 'other')
       HAVING total > 0
       ORDER BY total DESC`
    ).all(userId, start, end) as Array<{ type: string; total: number; count: number }>;

    res.json(rows.map(r => ({
      type: r.type,
      total: roundMoney(r.total),
      count: Number(r.count ?? 0),
    })));
  } catch (err: any) {
    res.status(500).json({ error: err.message || '获取类型分布失败' });
  }
});

/** GET /api/spending/recent?limit=20 — 最近生成记录（展示生成了什么） */
router.get('/recent', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 20, 5), 100);

    const rows = db.select({
      id: contents.id,
      type: contents.type,
      title: contents.title,
      modelId: contents.modelId,
      cost: contents.cost,
      status: contents.status,
      createdAt: contents.createdAt,
    })
      .from(contents)
      .where(eq(contents.userId, userId))
      .orderBy(sql`${contents.createdAt} DESC`)
      .limit(limit)
      .all();

    res.json(rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message || '获取消费记录失败' });
  }
});

// Only use explicit ledger IDs. Neither a shared model nor matching amounts identify a reservation.
function chargeLabels(rows: any[], userId: number) {
  const ids = rows.filter(row => row.kind === 'charge').map(row => row.id);
  const labels = new Map<number,string>();
  if (!ids.length) return labels;
  const has = (name:string) => sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const list = ids.map(() => '?').join(',');
  if (has('billing_reservations')) {
    const matches = sqlite.prepare(`SELECT e.value AS entry, r.state, r.actual, r.amount
      FROM billing_reservations r, json_each(CASE WHEN json_valid(r.context) THEN r.context END,'$.fundLedgerEntryIds') e
      WHERE e.value IN (${list}) AND (CASE WHEN json_valid(r.context) THEN json_extract(r.context,'$.userId') END IS NULL
        OR CAST(json_extract(r.context,'$.userId') AS INTEGER)=?)`).all(...ids,userId) as any[];
    for (const r of matches) {
      const label = r.state==='reserved' ? '预扣' : r.state==='review' ? '预扣待核实'
        : r.state==='refunded' ? '预扣已退' : r.state==='settled' ? (r.actual < r.amount ? '扣费（部分退回）' : '扣费') : '待核实';
      labels.set(r.entry,label);
    }
  }
  if (has('video_batch_items') && rows.some(r=>r.operation==='video_batch_prededuct')) {
    const batches = sqlite.prepare(`SELECT e.value AS entry,
      SUM(i.billing_state='reserved') AS held, SUM(i.billing_state='charged') AS charged,
      SUM(i.billing_state='refunded') AS refunded
      FROM video_batch_items i, json_each(CASE WHEN json_valid(i.receipt) THEN i.receipt END,'$.fundLedgerEntryIds') e
      WHERE i.user_id=? AND e.value IN (${list}) GROUP BY e.value`).all(userId,...ids) as any[];
    for (const b of batches) labels.set(b.entry,b.held ? (b.charged ? '部分扣费，部分预扣' : '预扣')
      : b.charged ? (b.refunded ? '扣费（部分退回）' : '扣费') : b.refunded ? '预扣已退' : '待核实');
  }
  return labels;
}

function historyLabel(row:any,labels:Map<number,string>) {
  if (row.kind!=='charge') return FUND_KINDS[row.kind] || row.kind;
  if (labels.has(row.id)) return labels.get(row.id);
  // Legacy tasks can predate reservation receipts.
  if (row.operation?.endsWith('_prededuct') || row.operation==='api_call') {
    if (row.billing==='refunded') return '预扣已退';
    if (['charged','settled'].includes(row.billing)) return '扣费';
    if (row.billing==='review' || row.task_status==='review') return '预扣待核实';
    if (['reserved','batch_reserved'].includes(row.billing) || ['processing','queued','pending','undo_wait'].includes(row.task_status)) return '预扣';
    if (row.task_status==='completed') return '扣费';
    if (row.operation?.endsWith('_prededuct') || row.task_status) return '待核实';
  }
  return '扣费';
}

/** GET /api/spending/balance-history?page=1&pageSize=20 — 用户余额变动流水 */
router.get('/balance-history', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    ensureFundLedger(sqlite);

    const page = Math.max(parseInt(req.query.page as string) || 1, 1);
    const pageSize = Math.min(Math.max(parseInt(req.query.pageSize as string) || 20, 5), 50);
    const offset = (page - 1) * pageSize;

    // 只查该用户的个人余额变动（account_type='user', account_id=userId），
    // 排除 opening/initial 等系统初始化记录
    const countRow = sqlite.prepare(
      `SELECT COUNT(*) AS n FROM fund_ledger
       WHERE account_type='user' AND account_id=?
         AND kind NOT IN ('opening','initial')`
    ).get(userId) as any;
    const total = countRow?.n ?? 0;

    const rows = sqlite.prepare(
      `SELECT l.id, l.kind, l.delta, l.balance_before, l.balance_after,
              l.operation, l.content_id, l.created_at, c.status AS task_status,
              CASE WHEN json_valid(c.metadata) THEN json_extract(c.metadata,'$.billingStatus') END AS billing,
              c.type AS content_type, c.title AS content_title, c.model_id AS content_model
       FROM fund_ledger l
       LEFT JOIN contents c ON c.id = l.content_id AND c.user_id=l.account_id
       WHERE l.account_type='user' AND l.account_id=?
         AND l.kind NOT IN ('opening','initial')
       ORDER BY l.id DESC
       LIMIT ? OFFSET ?`
    ).all(userId, pageSize, offset) as any[];

    const labels = chargeLabels(rows,userId);
    const items = rows.map(row => ({
      id: row.id,
      kind: row.kind,
      kindLabel: historyLabel(row,labels),
      delta: row.delta,
      balanceBefore: row.balance_before,
      balanceAfter: row.balance_after,
      operation: row.operation,
      contentId: row.content_id,
      contentType: row.content_type,
      contentTitle: row.content_title,
      contentModel: row.content_model,
      createdAt: row.created_at,
    }));

    res.json({ items, total, page, pageSize });
  } catch (err: any) {
    res.status(500).json({ error: err.message || '获取余额变动记录失败' });
  }
});

export default router;
