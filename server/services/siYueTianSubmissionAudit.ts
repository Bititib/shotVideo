import type Database from 'better-sqlite3';
import type { SiYueTianSubmissionTrace } from '../../shared/siYueTianSubmissionTrace.js';

// One small record per order. Neither a later blocked attempt nor a local API
// replay should overwrite the first attempt's transmission evidence.
export function saveSiYueTianTrace(db: Database.Database, id: number, trace: SiYueTianSubmissionTrace) {
  try {
    console.info('[siyuetian-submit]', JSON.stringify({contentId:id, ...trace}));
    db.exec(`CREATE TABLE IF NOT EXISTS siyuetian_video_trace (
      content_id INTEGER PRIMARY KEY REFERENCES contents(id) ON DELETE CASCADE,
      evidence TEXT NOT NULL, replays INTEGER NOT NULL DEFAULT 0, last_replay TEXT
    )`);
    db.prepare(`INSERT INTO siyuetian_video_trace(content_id,evidence) VALUES (?,?)
      ON CONFLICT(content_id) DO UPDATE SET evidence=excluded.evidence
      WHERE json_extract(evidence,'$.stage')='local_block'
      OR (json_extract(evidence,'$.stage')='dispatch_started' AND ? NOT IN ('local_block','dispatch_started'))`)
      .run(id, JSON.stringify(trace), trace.stage);
  } catch { console.warn('[siyuetian-submit] trace unavailable', id); }
}

// Read the actual ledger after settlement. Do not infer a refund from a rejection.
export function logSiYueTianSettlement(db: Database.Database, id: number) {
  try {
    if (!hasTable(db) || !db.prepare('SELECT 1 FROM siyuetian_video_trace WHERE content_id=?').get(id)) return;
    const row = db.prepare('SELECT metadata FROM contents WHERE id=?').get(id) as {metadata:string}|undefined;
    if (!row) return;
    const meta = JSON.parse(row.metadata);
    const ledger = (meta.batchItemId
      ? db.prepare('SELECT billing_state AS state FROM video_batch_items WHERE id=? AND content_id=?').get(meta.batchItemId,id)
      : db.prepare('SELECT state FROM billing_reservations WHERE id=?').get(meta.billingReservationId)) as {state:string}|undefined;
    if (ledger && ['reserved','review','settled','charged','refunded'].includes(ledger.state)) {
      console.info('[siyuetian-submit]', JSON.stringify({contentId:id,stage:'billing',state:ledger.state,at:new Date().toISOString()}));
    }
  } catch { console.warn('[siyuetian-submit] settlement trace unavailable', id); }
}

export function noteSiYueTianReplay(db: Database.Database, id: number) {
  try {
    if (!hasTable(db)) return;
    const at = new Date().toISOString();
    const result = db.prepare('UPDATE siyuetian_video_trace SET replays=replays+1,last_replay=? WHERE content_id=?').run(at,id);
    if (result.changes) console.info('[siyuetian-submit]', JSON.stringify({contentId:id, stage:'api_replay', at}));
  } catch { console.warn('[siyuetian-submit] replay trace unavailable', id); }
}

function hasTable(db: Database.Database) {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='siyuetian_video_trace'").get();
}

export function attachAdminSiYueTianTraces(db: Database.Database, items: {id:number; type:string; siYueTianTrace?:SiYueTianSubmissionTrace}[]) {
  const videos = items.filter(item => item.type === 'video');
  if (!videos.length) return;
  try {
    if (!hasTable(db)) return;
    const index = new Map(videos.map(item => [item.id, item]));
    const rows = db.prepare(`SELECT * FROM siyuetian_video_trace WHERE content_id IN (${videos.map(() => '?').join(',')})`)
      .all(...videos.map(item => item.id)) as {content_id:number; evidence:string; replays:number; last_replay:string|null}[];
    for (const row of rows) {
      const item = index.get(row.content_id);
      if (item) item.siYueTianTrace = {...JSON.parse(row.evidence), replayCount:row.replays, lastReplayAt:row.last_replay || undefined};
    }
  } catch { console.warn('[siyuetian-submit] cannot load admin diagnostics'); }
}
