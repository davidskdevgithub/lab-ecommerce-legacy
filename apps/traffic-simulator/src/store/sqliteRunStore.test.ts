import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteRunStore } from "./sqliteRunStore.ts";
import type { RunRecord } from "../types.ts";

let tempDir = "";

afterEach(() => {
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = "";
  }
});

function makeRecord(id: string, mode: "browser" | "api", createdAt: string): RunRecord {
  return {
    id,
    mode,
    status: "completed",
    created_at: createdAt,
    started_at: createdAt,
    finished_at: createdAt,
    config: { sample: true },
  };
}

describe("SqliteRunStore", () => {
  it("persists runs across database reopens and filters exports by mode", () => {
    tempDir = mkdtempSync(join(tmpdir(), "sim-store-"));
    const dbPath = join(tempDir, "simulator.db");

    const store1 = new SqliteRunStore(dbPath, 10);
    store1.save(makeRecord("run_1", "api", "2026-12-23T10:00:00.000Z"));
    store1.save(makeRecord("run_2", "browser", "2026-12-23T10:01:00.000Z"));
    store1.close();

    const store2 = new SqliteRunStore(dbPath, 10);
    expect(store2.list(10).map((r) => r.id)).toEqual(["run_2", "run_1"]);
    expect(store2.exportRuns({ mode: "browser" }).map((r) => r.id)).toEqual(["run_2"]);
    expect(store2.get("run_1")?.status).toBe("completed");
    store2.close();
  });

  it("prunes oldest runs beyond configured maxRuns", () => {
    tempDir = mkdtempSync(join(tmpdir(), "sim-prune-"));
    const store = new SqliteRunStore(join(tempDir, "simulator.db"), 2);
    store.save(makeRecord("run_a", "api", "2026-12-23T10:00:00.000Z"));
    store.save(makeRecord("run_b", "api", "2026-12-23T10:01:00.000Z"));
    store.save(makeRecord("run_c", "api", "2026-12-23T10:02:00.000Z"));

    expect(store.list(10).map((r) => r.id)).toEqual(["run_c", "run_b"]);
    expect(store.get("run_a")).toBeUndefined();
    store.close();
  });
});
