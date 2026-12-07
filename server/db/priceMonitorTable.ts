import type Database from 'better-sqlite3';

export function ensurePriceMonitorTables(sqlite: Database.Database) {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS upstream_price_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel_id INTEGER NOT NULL,
      channel_name TEXT NOT NULL DEFAULT '',
      channel_type TEXT NOT NULL DEFAULT '',
      model_id TEXT NOT NULL,
      upstream_model TEXT NOT NULL DEFAULT '',
      monitor_status TEXT NOT NULL DEFAULT 'monitored',
      reason TEXT NOT NULL DEFAULT '',
      billing_type TEXT NOT NULL DEFAULT 'per_call',
      upstream_cost REAL,
      upstream_output_cost REAL,
      previous_cost REAL,
      current_sell_price REAL,
      current_output_sell_price REAL,
      checked_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(channel_id, model_id)
    );
    CREATE INDEX IF NOT EXISTS idx_upstream_price_snapshots_model
      ON upstream_price_snapshots(model_id);

    CREATE TABLE IF NOT EXISTS upstream_price_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel_id INTEGER NOT NULL,
      channel_name TEXT NOT NULL DEFAULT '',
      model_id TEXT NOT NULL,
      upstream_model TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL,
      billing_type TEXT NOT NULL DEFAULT 'per_call',
      old_cost REAL,
      new_cost REAL,
      old_sell_price REAL,
      new_sell_price REAL,
      old_output_sell_price REAL,
      new_output_sell_price REAL,
      markup_amount REAL,
      reason TEXT NOT NULL DEFAULT '',
      rolled_back_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_upstream_price_logs_created
      ON upstream_price_logs(created_at DESC, id DESC);
  `);
}
