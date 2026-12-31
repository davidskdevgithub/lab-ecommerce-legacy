import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteRunStore } from "./sqliteRunStore.ts";
import { buildByVariantSummary, summarizeBrowserIterations } from "../experiments.ts";
import type { BrowserIterationResult, BrowserRunSummary, RunRecord } from "../types.ts";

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

  it("round-trips exp_variant_mode, per-iteration exp_variant, and by_variant summaries across reopen", () => {
    tempDir = mkdtempSync(join(tmpdir(), "sim-ab-store-"));
    const dbPath = join(tempDir, "simulator.db");

    const iterations: BrowserIterationResult[] = [
      {
        iteration: 1,
        exp_variant: "control",
        ok: true,
        total_duration_ms: 3100,
        steps: [
          {
            step: "pdp",
            url: "http://storefront:3000/products/ethiopia-yirgacheffe-kochere",
            duration_ms: 1900,
            ttfb_ms: 220,
            lcp_ms: 2500,
            cls: 0.12,
            inp_ms: 190,
            transfer_bytes: 98000,
            request_count: 10,
            console_errors: [],
            page_errors: [],
            http_errors: 0,
          },
        ],
      },
      {
        iteration: 2,
        exp_variant: "treatment",
        ok: true,
        total_duration_ms: 1650,
        steps: [
          {
            step: "pdp",
            url: "http://storefront:3000/products/ethiopia-yirgacheffe-kochere",
            duration_ms: 850,
            ttfb_ms: 110,
            lcp_ms: 1150,
            cls: 0.01,
            inp_ms: 75,
            transfer_bytes: 42000,
            request_count: 5,
            console_errors: [],
            page_errors: [],
            http_errors: 0,
          },
        ],
      },
    ];

    const agg = summarizeBrowserIterations(iterations, 2);
    const summary: BrowserRunSummary = {
      iterations_requested: agg.iterations_requested,
      iterations_succeeded: agg.iterations_succeeded,
      iterations_failed: agg.iterations_failed,
      concurrency: 1,
      network_profile: "4g",
      cpu_slowdown_rate: 4,
      device: "desktop",
      scenario: "happy-path",
      exp_variant_mode: "ab",
      orders_created: [],
      overall: agg.overall,
      by_step: agg.by_step,
      by_variant: buildByVariantSummary(iterations),
      iterations,
    };

    const store1 = new SqliteRunStore(dbPath, 10);
    store1.save({
      ...makeRecord("run_ab_1", "browser", "2026-12-31T00:00:00.000Z"),
      summary,
    });
    store1.close();

    const store2 = new SqliteRunStore(dbPath, 10);
    const loaded = store2.get("run_ab_1");
    expect(loaded).toBeDefined();
    const loadedSummary = loaded?.summary as BrowserRunSummary;
    expect(loadedSummary.exp_variant_mode).toBe("ab");
    expect(loadedSummary.iterations.map((i) => i.exp_variant)).toEqual(["control", "treatment"]);
    expect(loadedSummary.by_variant?.control.overall.lcp_ms.p50).toBe(2500);
    expect(loadedSummary.by_variant?.treatment.overall.lcp_ms.p50).toBe(1150);
    expect(loadedSummary.by_variant?.treatment.by_step.pdp.transfer_bytes.p50).toBe(42000);
    store2.close();
  });
});
