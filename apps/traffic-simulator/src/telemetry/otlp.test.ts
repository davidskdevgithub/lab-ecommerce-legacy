import { describe, expect, it } from "bun:test";
import { OtlpSimulatorTelemetry } from "./otlp.ts";
import type {
  BrowserOverallAggregate,
  BrowserRunSummary,
  BrowserStepAggregate,
  ExpVariantMode,
  PercentileStats,
  RunRecord,
} from "../types.ts";

function stats(value: number): PercentileStats {
  return { count: 4, min: value, p50: value, p75: value, p95: value, max: value, avg: value };
}

function overall(lcp: number, inp: number, cls: number): BrowserOverallAggregate {
  return {
    journey_duration_ms: stats(9000),
    ttfb_ms: stats(120),
    lcp_ms: stats(lcp),
    cls: stats(cls),
    inp_ms: stats(inp),
    transfer_bytes_per_journey: stats(600000),
    requests_per_journey: stats(20),
    console_errors_total: 0,
    page_errors_total: 0,
    http_errors_total: 0,
  };
}

function stepAggregate(lcp: number, inp: number, cls: number): BrowserStepAggregate {
  return {
    duration_ms: stats(900),
    ttfb_ms: stats(120),
    lcp_ms: stats(lcp),
    cls: stats(cls),
    inp_ms: stats(inp),
    transfer_bytes: stats(400000),
    request_count: stats(10),
    console_errors_total: 0,
    page_errors_total: 0,
    http_errors_total: 0,
  };
}

function buildSummary(expVariantMode: ExpVariantMode): BrowserRunSummary {
  const control = {
    iterations_requested: 2,
    iterations_succeeded: 2,
    iterations_failed: 0,
    overall: overall(2400, 260, 0.25),
    by_step: { pdp: stepAggregate(2400, 260, 0.25) },
  };
  const treatment = {
    iterations_requested: 2,
    iterations_succeeded: 2,
    iterations_failed: 0,
    overall: overall(1100, 90, 0.01),
    by_step: { pdp: stepAggregate(1100, 90, 0.01) },
  };

  const byVariant =
    expVariantMode === "ab"
      ? { control, treatment }
      : expVariantMode === "none"
        ? {}
        : { [expVariantMode]: expVariantMode === "control" ? control : treatment };

  return {
    iterations_requested: 4,
    iterations_succeeded: 4,
    iterations_failed: 0,
    concurrency: 1,
    network_profile: "4g",
    cpu_slowdown_rate: 4,
    device: "desktop",
    scenario: "happy-path",
    exp_variant_mode: expVariantMode,
    orders_created: [],
    overall: overall(2000, 200, 0.2),
    by_step: { pdp: stepAggregate(2000, 200, 0.2) },
    by_variant: byVariant,
    iterations: [],
  };
}

interface OtlpDataPoint {
  attributes: Array<{ key: string; value: Record<string, unknown> }>;
  asDouble?: number;
  asInt?: string;
}

interface OtlpMetric {
  name: string;
  gauge?: { dataPoints: OtlpDataPoint[] };
  sum?: { dataPoints: OtlpDataPoint[] };
}

function attrsToRecord(attrs: OtlpDataPoint["attributes"]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const attr of attrs) {
    const raw = Object.values(attr.value)[0];
    out[attr.key] = String(raw);
  }
  return out;
}

async function emitMetricsForSummary(summary: BrowserRunSummary): Promise<OtlpMetric[]> {
  const captured: Array<{ url: string; body: Record<string, unknown> }> = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    captured.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
    return { ok: true } as Response;
  }) as unknown as typeof fetch;

  try {
    const telemetry = new OtlpSimulatorTelemetry("http://otel.test", "v1-rc", "production");
    const record: RunRecord = {
      id: "run-1",
      mode: "browser",
      status: "completed",
      created_at: new Date().toISOString(),
      config: {},
      summary,
    };
    await telemetry.recordCompletedRun(record, telemetry.startRunTrace());
  } finally {
    globalThis.fetch = originalFetch;
  }

  const metricsPayload = captured.find((c) => c.url.endsWith("/v1/metrics"));
  const resourceMetrics = (metricsPayload?.body.resourceMetrics ?? []) as Array<{
    scopeMetrics: Array<{ metrics: OtlpMetric[] }>;
  }>;
  return resourceMetrics[0]?.scopeMetrics[0]?.metrics ?? [];
}

async function emitMetricsFor(expVariantMode: ExpVariantMode): Promise<OtlpMetric[]> {
  return emitMetricsForSummary(buildSummary(expVariantMode));
}

function gaugeSeries(
  metrics: OtlpMetric[],
  name: string
): Array<{ attrs: Record<string, string>; value: number }> {
  return metrics
    .filter((m) => m.name === name && m.gauge)
    .map((m) => ({
      attrs: attrsToRecord(m.gauge!.dataPoints[0].attributes),
      value: m.gauge!.dataPoints[0].asDouble ?? Number.NaN,
    }));
}

describe("traffic-simulator OTLP — per-arm (`exp.variant`) browser gauges", () => {
  it("emits ONLY per-arm step/journey gauges for real A/B runs (no duplicate aggregate series)", async () => {
    const metrics = await emitMetricsFor("ab");

    for (const name of [
      "synthetic.browser.step.inp_ms",
      "synthetic.browser.step.cls",
      "synthetic.browser.step.lcp_ms",
      "synthetic.browser.step.transfer_bytes",
      "synthetic.browser.journey.transfer_bytes",
    ]) {
      const series = gaugeSeries(metrics, name);
      const variants = series.map((s) => s.attrs["exp.variant"] ?? "(aggregate)").sort();
      expect(variants).toEqual(["control", "treatment"]);
    }

    const inpSeries = gaugeSeries(metrics, "synthetic.browser.step.inp_ms");
    const byVariant = Object.fromEntries(
      inpSeries.map((s) => [s.attrs["exp.variant"] ?? "(aggregate)", s.value])
    );
    expect(byVariant["control"]).toBe(260);
    expect(byVariant["treatment"]).toBe(90);
    expect("(aggregate)" in byVariant).toBe(false);

    // `route.template` must survive alongside `exp.variant`.
    for (const series of inpSeries) {
      expect(series.attrs["route.template"]).toBe("pdp");
    }
  });

  it("enforces the closed allowlist (control|treatment) on by_variant keys in A/B runs", async () => {
    const summary = buildSummary("ab");
    (summary.by_variant as Record<string, unknown>)["none"] = summary.by_variant!.control;
    (summary.by_variant as Record<string, unknown>)["unexpected_arm"] = summary.by_variant!.treatment;

    const metrics = await emitMetricsForSummary(summary);
    const series = gaugeSeries(metrics, "synthetic.browser.step.inp_ms");
    const variants = series.map((s) => s.attrs["exp.variant"] ?? "(aggregate)").sort();
    expect(variants).toEqual(["control", "treatment"]);
  });

  it("never attaches exp.variant to simulator counters (avoids double counting on sum())", async () => {
    const metrics = await emitMetricsFor("ab");

    for (const name of ["synthetic.browser.iterations_total", "synthetic.browser.errors_total"]) {
      const counterSeries = metrics
        .filter((m) => m.name === name && m.sum)
        .map((m) => attrsToRecord(m.sum!.dataPoints[0].attributes));
      expect(counterSeries.length).toBeGreaterThan(0);
      for (const attrs of counterSeries) {
        expect("exp.variant" in attrs).toBe(false);
      }
    }
  });

  it("keeps the pre-existing series shape for non-A/B modes", async () => {
    for (const mode of ["control", "treatment", "none"] as const) {
      const metrics = await emitMetricsFor(mode);
      const series = gaugeSeries(metrics, "synthetic.browser.step.inp_ms");
      expect(series.length).toBeGreaterThan(0);
      for (const s of series) {
        expect("exp.variant" in s.attrs).toBe(false);
      }
    }
  });
});
