import { createApp } from "./app.ts";
import { normalizeExpVariantMode } from "./experiments.ts";
import type { SimulatorConfig } from "./types.ts";
import { SqliteRunStore } from "./store/sqliteRunStore.ts";
import { MemoryRunStore } from "./store/runStore.ts";
import { NoopSimulatorTelemetry, OtlpSimulatorTelemetry } from "./telemetry/otlp.ts";

// Thin Bun runtime entrypoint.
// To switch to Node if ever needed on VPS, swap SqliteRunStore/Bun.serve with @hono/node-server.

const cfg: SimulatorConfig = {
  port: Number(process.env.PORT || process.env.SIMULATOR_PORT || 3001),
  storefrontUrl: process.env.STOREFRONT_URL || "http://storefront:3000",
  apiUrl: process.env.INTERNAL_API_URL || process.env.API_URL || "http://api:8080",
  syntheticTrafficKey: process.env.SYNTHETIC_TRAFFIC_KEY || "dev-synthetic-key-change-me",
  maxBrowserConcurrency: Math.max(1, Number(process.env.SIMULATOR_MAX_CONCURRENCY || 1)),
  defaultExpVariant: normalizeExpVariantMode(process.env.DEFAULT_EXP_VARIANT),
  dbPath: process.env.SIMULATOR_DB_PATH || "/data/simulator.db",
  otlpEndpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT || "",
  appVersion: process.env.APP_VERSION || "v0",
  deployEnv: process.env.DEPLOY_ENV || "production",
};

const store = cfg.dbPath ? new SqliteRunStore(cfg.dbPath) : new MemoryRunStore();
const telemetry = cfg.otlpEndpoint
  ? new OtlpSimulatorTelemetry(cfg.otlpEndpoint, cfg.appVersion || "v0", cfg.deployEnv || "production")
  : new NoopSimulatorTelemetry();

const app = createApp(cfg, { store, telemetry });

console.log(
  `traffic-simulator listening on :${cfg.port} (storefront=${cfg.storefrontUrl}, api=${cfg.apiUrl}, db=${cfg.dbPath}, otlp=${cfg.otlpEndpoint || "disabled"}, default_exp_variant=${cfg.defaultExpVariant})`
);

Bun.serve({
  port: cfg.port,
  fetch: app.fetch,
  idleTimeout: 255,
});
