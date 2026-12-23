import { Hono } from "hono";
import type { CreateRunRequest, RunMode, SimulatorConfig } from "./types.ts";
import { RunManager } from "./runManager.ts";
import { MemoryRunStore, type RunStore } from "./store/runStore.ts";
import { NoopSimulatorTelemetry, type TelemetryExporter } from "./telemetry/otlp.ts";

export interface AppDependencies {
  store?: RunStore;
  telemetry?: TelemetryExporter;
}

// Runtime-agnostic Hono app: zero Bun-specific APIs used here.
// Can be served by Bun (src/index.ts) or @hono/node-server in ~3 lines.
export function createApp(cfg: SimulatorConfig, deps: AppDependencies = {}) {
  const app = new Hono();
  const manager = new RunManager(
    cfg,
    deps.store ?? new MemoryRunStore(),
    deps.telemetry ?? new NoopSimulatorTelemetry()
  );

  app.get("/", (c) => {
    return c.json({
      service: "lab-ecommerce-legacy-traffic-simulator",
      version: "0.2.0",
      endpoints: [
        "GET /health",
        "POST /api/runs",
        "GET /api/runs",
        "GET /api/runs/export",
        "GET /api/runs/:id",
        "POST /api/runs/:id/cancel",
        "POST /api/synthetic/cleanup",
      ],
    });
  });

  app.get("/health", (c) => {
    return c.json({
      status: "ok",
      service: "lab-ecommerce-legacy-traffic-simulator",
      version: "0.2.0",
      storefront_url: cfg.storefrontUrl,
      api_url: cfg.apiUrl,
      max_browser_concurrency: cfg.maxBrowserConcurrency,
      persistence: cfg.dbPath ? "sqlite" : "memory",
      otlp_enabled: Boolean(cfg.otlpEndpoint),
      timestamp: new Date().toISOString(),
    });
  });

  app.get("/api/runs", (c) => {
    const limitParam = Number(c.req.query("limit") || "50");
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(1, limitParam), 500) : 50;
    const runs = manager.listRuns(limit).map((r) => ({
      id: r.id,
      mode: r.mode,
      status: r.status,
      created_at: r.created_at,
      started_at: r.started_at,
      finished_at: r.finished_at,
      config: r.config,
      error: r.error,
    }));
    return c.json({ runs, total: runs.length });
  });

  app.get("/api/runs/export", (c) => {
    const modeQuery = c.req.query("mode");
    const mode: RunMode | undefined =
      modeQuery === "browser" || modeQuery === "api" ? modeQuery : undefined;
    const limitParam = Number(c.req.query("limit") || "200");
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(1, limitParam), 2000) : 200;
    const runs = manager.exportRuns({ mode, limit });
    return c.json({
      exported_at: new Date().toISOString(),
      app_version: cfg.appVersion || "v0",
      mode: mode || "all",
      total: runs.length,
      runs,
    });
  });

  app.get("/api/runs/:id", (c) => {
    const run = manager.getRun(c.req.param("id"));
    if (!run) {
      return c.json({ error: "run_not_found" }, 404);
    }
    return c.json({ run });
  });

  app.post("/api/runs", async (c) => {
    let body: CreateRunRequest;
    try {
      body = (await c.req.json()) as CreateRunRequest;
    } catch {
      return c.json({ error: "invalid_json_body" }, 400);
    }

    if (body.mode !== "browser" && body.mode !== "api") {
      return c.json({ error: "mode must be 'browser' or 'api'" }, 400);
    }

    try {
      const { record, done } = await manager.startRun(body);
      if (body.sync) {
        const finished = await done;
        return c.json({ run: finished }, 200);
      }
      return c.json({ run: record }, 202);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "failed to start run" },
        409
      );
    }
  });

  app.post("/api/runs/:id/cancel", (c) => {
    const run = manager.cancelRun(c.req.param("id"));
    if (!run) {
      return c.json({ error: "run_not_found" }, 404);
    }
    return c.json({ run });
  });

  app.post("/api/synthetic/cleanup", async (c) => {
    const apiBase = cfg.apiUrl.replace(/\/$/, "");
    const res = await fetch(apiBase + "/api/synthetic/cleanup", {
      method: "DELETE",
      headers: {
        "x-synthetic-traffic-key": cfg.syntheticTrafficKey,
      },
    });
    const text = await res.text();
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { raw: text };
    }
    return c.json(payload as Record<string, unknown>, res.status as 200 | 401 | 500);
  });

  return app;
}
