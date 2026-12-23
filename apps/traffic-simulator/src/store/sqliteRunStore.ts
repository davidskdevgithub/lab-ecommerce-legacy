import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { RunRecord } from "../types.ts";
import type { RunExportFilter, RunStore } from "./runStore.ts";

const DEFAULT_MAX_STORED_RUNS = 2000;

export class SqliteRunStore implements RunStore {
  private db: Database;

  constructor(
    dbPath: string,
    private readonly maxRuns = DEFAULT_MAX_STORED_RUNS
  ) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA busy_timeout = 3000;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS synthetic_runs (
        id TEXT PRIMARY KEY,
        mode TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        config_json TEXT NOT NULL,
        error TEXT,
        summary_json TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_synthetic_runs_created_at
        ON synthetic_runs (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_synthetic_runs_mode_created
        ON synthetic_runs (mode, created_at DESC);
    `);
  }

  save(record: RunRecord): void {
    const stmt = this.db.prepare(`
      INSERT INTO synthetic_runs (
        id, mode, status, created_at, started_at, finished_at, config_json, error, summary_json
      ) VALUES (
        $id, $mode, $status, $created_at, $started_at, $finished_at, $config_json, $error, $summary_json
      )
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status,
        started_at = excluded.started_at,
        finished_at = excluded.finished_at,
        error = excluded.error,
        summary_json = excluded.summary_json
    `);

    stmt.run({
      $id: record.id,
      $mode: record.mode,
      $status: record.status,
      $created_at: record.created_at,
      $started_at: record.started_at ?? null,
      $finished_at: record.finished_at ?? null,
      $config_json: JSON.stringify(record.config ?? {}),
      $error: record.error ?? null,
      $summary_json: record.summary ? JSON.stringify(record.summary) : null,
    });

    this.pruneOldRuns();
  }

  get(id: string): RunRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM synthetic_runs WHERE id = ?")
      .get(id) as Record<string, string | null> | null;
    return row ? this.deserialize(row) : undefined;
  }

  list(limit = 50): RunRecord[] {
    const safeLimit = Math.min(Math.max(1, limit), 500);
    const rows = this.db
      .prepare("SELECT * FROM synthetic_runs ORDER BY created_at DESC LIMIT ?")
      .all(safeLimit) as Record<string, string | null>[];
    return rows.map((r) => this.deserialize(r));
  }

  exportRuns(filter: RunExportFilter = {}): RunRecord[] {
    const safeLimit = Math.min(Math.max(1, filter.limit ?? 200), 2000);
    const rows = filter.mode
      ? (this.db
          .prepare(
            "SELECT * FROM synthetic_runs WHERE mode = ? ORDER BY created_at DESC LIMIT ?"
          )
          .all(filter.mode, safeLimit) as Record<string, string | null>[])
      : (this.db
          .prepare("SELECT * FROM synthetic_runs ORDER BY created_at DESC LIMIT ?")
          .all(safeLimit) as Record<string, string | null>[]);
    return rows.map((r) => this.deserialize(r));
  }

  close(): void {
    this.db.close();
  }

  private pruneOldRuns(): void {
    this.db
      .prepare(`
        DELETE FROM synthetic_runs
        WHERE id NOT IN (
          SELECT id FROM synthetic_runs ORDER BY created_at DESC LIMIT ?
        )
      `)
      .run(this.maxRuns);
  }

  private deserialize(row: Record<string, string | null>): RunRecord {
    return {
      id: String(row.id),
      mode: row.mode as RunRecord["mode"],
      status: row.status as RunRecord["status"],
      created_at: String(row.created_at),
      started_at: row.started_at ?? undefined,
      finished_at: row.finished_at ?? undefined,
      config: row.config_json ? (JSON.parse(row.config_json) as Record<string, unknown>) : {},
      error: row.error ?? undefined,
      summary: row.summary_json ? JSON.parse(row.summary_json) : undefined,
    };
  }
}
