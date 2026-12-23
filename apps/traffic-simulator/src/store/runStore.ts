import type { RunMode, RunRecord } from "../types.ts";

export interface RunExportFilter {
  mode?: RunMode;
  limit?: number;
}

export interface RunStore {
  save(record: RunRecord): void;
  get(id: string): RunRecord | undefined;
  list(limit?: number): RunRecord[];
  exportRuns(filter?: RunExportFilter): RunRecord[];
  close?(): void;
}

export class MemoryRunStore implements RunStore {
  private runs = new Map<string, RunRecord>();
  private order: string[] = [];

  constructor(private readonly maxRuns = 100) {}

  save(record: RunRecord): void {
    const exists = this.runs.has(record.id);
    this.runs.set(record.id, structuredClone(record));
    if (!exists) {
      this.order.push(record.id);
      while (this.order.length > this.maxRuns) {
        const oldest = this.order.shift();
        if (oldest) this.runs.delete(oldest);
      }
    }
  }

  get(id: string): RunRecord | undefined {
    const rec = this.runs.get(id);
    return rec ? structuredClone(rec) : undefined;
  }

  list(limit = 50): RunRecord[] {
    return [...this.order]
      .reverse()
      .slice(0, limit)
      .map((id) => this.runs.get(id))
      .filter((r): r is RunRecord => Boolean(r))
      .map((r) => structuredClone(r));
  }

  exportRuns(filter: RunExportFilter = {}): RunRecord[] {
    const limit = Math.min(Math.max(1, filter.limit ?? 200), 2000);
    return this.list(this.order.length)
      .filter((r) => (!filter.mode || r.mode === filter.mode))
      .slice(0, limit);
  }
}
