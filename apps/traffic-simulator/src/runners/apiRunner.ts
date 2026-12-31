import type { ApiProfile, ApiRunOptions, ApiRunSummary, SimulatorConfig } from "../types.ts";
import { normalizeExpVariantMode, resolveIterationExpVariant } from "../experiments.ts";
import { summarizeNumbers } from "../stats.ts";
import { randomHex, type RunTraceContext } from "../telemetry/otlp.ts";

interface EndpointTarget {
  label: string;
  path: string;
}

const PROFILES: Record<ApiProfile, EndpointTarget[]> = {
  mixed: [
    { label: "GET /api/banners", path: "/api/banners" },
    { label: "GET /api/categories", path: "/api/categories" },
    { label: "GET /api/products", path: "/api/products" },
    { label: "GET /api/products/:slug", path: "/api/products/ethiopia-yirgacheffe-kochere" },
    { label: "GET /api/products/:id/variants", path: "/api/products/1/variants" },
    { label: "GET /api/products/:id/inventory", path: "/api/products/1/inventory" },
    { label: "GET /api/products/:id/reviews", path: "/api/products/1/reviews" },
    { label: "GET /api/products/:id/recommendations", path: "/api/products/1/recommendations" },
    { label: "GET /api/search?q=ethiopia", path: "/api/search?q=ethiopia" },
    { label: "GET /api/search?q=espresso", path: "/api/search?q=espresso" },
  ],
  catalog: [
    { label: "GET /api/banners", path: "/api/banners" },
    { label: "GET /api/categories", path: "/api/categories" },
    { label: "GET /api/products", path: "/api/products" },
  ],
  "pdp-waterfall": [
    { label: "GET /api/products/:slug", path: "/api/products/ethiopia-yirgacheffe-kochere" },
    { label: "GET /api/products/:id/variants", path: "/api/products/1/variants" },
    { label: "GET /api/products/:id/inventory", path: "/api/products/1/inventory" },
    { label: "GET /api/products/:id/reviews", path: "/api/products/1/reviews" },
    { label: "GET /api/products/:id/recommendations", path: "/api/products/1/recommendations" },
  ],
  search: [
    { label: "GET /api/search?q=eth", path: "/api/search?q=eth" },
    { label: "GET /api/search?q=ethiopia", path: "/api/search?q=ethiopia" },
    { label: "GET /api/search?q=colombia", path: "/api/search?q=colombia" },
    { label: "GET /api/search?q=espresso", path: "/api/search?q=espresso" },
    { label: "GET /api/search?q=grinder", path: "/api/search?q=grinder" },
  ],
};

export async function runApiBurst(
  cfg: SimulatorConfig,
  opts: ApiRunOptions = {},
  signal?: AbortSignal,
  traceCtx?: RunTraceContext
): Promise<ApiRunSummary> {
  const profile: ApiProfile = opts.profile && PROFILES[opts.profile] ? opts.profile : "mixed";
  const anonymous = Boolean(opts.anonymous);
  const expVariantMode = normalizeExpVariantMode(opts.expVariant ?? cfg.defaultExpVariant);
  const totalRequests = Math.min(Math.max(1, opts.requests ?? 40), 2000);
  const concurrency = Math.min(Math.max(1, opts.concurrency ?? 8), 50);
  const baseUrl = (opts.apiUrl || cfg.apiUrl).replace(/\/$/, "");
  const targets = PROFILES[profile];

  // Security: only send x-synthetic-traffic-key to our configured API origin (and never when anonymous=true)
  let allowSyntheticHeader = false;
  if (!anonymous) {
    try {
      allowSyntheticHeader = new URL(baseUrl).origin === new URL(cfg.apiUrl).origin;
    } catch {}
  }

  const latencies: number[] = [];
  const statusCodes: Record<string, number> = {};
  const byEndpoint = new Map<string, { latencies: number[]; errors: number }>();
  let totalBytes = 0;
  let errorCount = 0;
  let nextIndex = 0;

  const startedAt = performance.now();

  async function worker() {
    while (true) {
      if (signal?.aborted) break;
      const idx = nextIndex++;
      if (idx >= totalRequests) break;

      const target = targets[idx % targets.length];
      const t0 = performance.now();
      let bucket = byEndpoint.get(target.label);
      if (!bucket) {
        bucket = { latencies: [], errors: 0 };
        byEndpoint.set(target.label, bucket);
      }

      try {
        const expVariant = resolveIterationExpVariant(expVariantMode, idx + 1);
        const reqHeaders: Record<string, string> = {};
        if (allowSyntheticHeader) {
          reqHeaders["x-synthetic-traffic-key"] = cfg.syntheticTrafficKey;
          if (expVariant === "control" || expVariant === "treatment") {
            reqHeaders["x-exp-variant"] = expVariant;
          }
        }
        if (traceCtx) {
          reqHeaders["traceparent"] = `00-${traceCtx.traceId}-${randomHex(8)}-01`;
        }
        const res = await fetch(baseUrl + target.path, {
          headers: reqHeaders,
          signal,
        });
        const buf = await res.arrayBuffer();
        const elapsed = performance.now() - t0;

        latencies.push(elapsed);
        bucket.latencies.push(elapsed);
        totalBytes += buf.byteLength;

        const codeKey = String(res.status);
        statusCodes[codeKey] = (statusCodes[codeKey] || 0) + 1;
        if (res.status >= 400) {
          errorCount++;
          bucket.errors++;
        }
      } catch (err) {
        if (signal?.aborted) break;
        const elapsed = performance.now() - t0;
        latencies.push(elapsed);
        bucket.latencies.push(elapsed);
        errorCount++;
        bucket.errors++;
        statusCodes["network_error"] = (statusCodes["network_error"] || 0) + 1;
      }
    }
  }

  const workerCount = Math.min(concurrency, totalRequests);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const durationMs = Math.max(1, performance.now() - startedAt);
  const endpointSummary: ApiRunSummary["by_endpoint"] = {};
  for (const [label, data] of byEndpoint.entries()) {
    endpointSummary[label] = {
      count: data.latencies.length,
      errors: data.errors,
      latency_ms: summarizeNumbers(data.latencies, 1),
    };
  }

  return {
    profile,
    anonymous,
    exp_variant_mode: expVariantMode,
    requests_completed: latencies.length,
    concurrency: workerCount,
    duration_ms: Math.round(durationMs),
    throughput_rps: Math.round((latencies.length / (durationMs / 1000)) * 100) / 100,
    error_count: errorCount,
    status_codes: statusCodes,
    total_bytes: totalBytes,
    latency_ms: summarizeNumbers(latencies, 1),
    by_endpoint: endpointSummary,
  };
}
