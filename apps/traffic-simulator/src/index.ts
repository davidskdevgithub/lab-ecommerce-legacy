import { createApp } from "./app.ts";
import type { SimulatorConfig } from "./types.ts";

// Thin Bun runtime entrypoint.
// To switch to Node if ever needed on VPS, replace Bun.serve below with:
//   import { serve } from "@hono/node-server";
//   serve({ fetch: app.fetch, port: cfg.port });

const cfg: SimulatorConfig = {
  port: Number(process.env.PORT || process.env.SIMULATOR_PORT || 3001),
  storefrontUrl: process.env.STOREFRONT_URL || "http://storefront:3000",
  apiUrl: process.env.INTERNAL_API_URL || process.env.API_URL || "http://api:8080",
  syntheticTrafficKey: process.env.SYNTHETIC_TRAFFIC_KEY || "dev-synthetic-key-change-me",
  maxBrowserConcurrency: Math.max(1, Number(process.env.SIMULATOR_MAX_CONCURRENCY || 1)),
};

const app = createApp(cfg);

console.log(
  `traffic-simulator listening on :${cfg.port} (storefront=${cfg.storefrontUrl}, api=${cfg.apiUrl}, maxBrowserConcurrency=${cfg.maxBrowserConcurrency})`
);

Bun.serve({
  port: cfg.port,
  fetch: app.fetch,
  idleTimeout: 255,
});
