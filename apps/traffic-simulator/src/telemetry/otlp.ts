import type { ApiRunSummary, BrowserRunSummary, RunRecord } from "../types.ts";
import {
  buildCumulativeSumMetric,
  buildGaugeMetric,
  counterKey,
  randomHex,
  toOtlpAttrs,
  type PrimitiveAttrValue,
} from "./otlpEncode.ts";

export { randomHex };

export interface RunTraceContext {
  traceId: string;
  spanId: string;
  startTimeMs: number;
}

export interface TelemetryExporter {
  startRunTrace(): RunTraceContext;
  recordCompletedRun(record: RunRecord, traceCtx: RunTraceContext): Promise<void>;
}

export class OtlpSimulatorTelemetry implements TelemetryExporter {
  private readonly processStartNano = String(Date.now() * 1_000_000);
  private readonly cumulativeCounters = new Map<string, number>();

  constructor(
    private readonly endpoint: string,
    private readonly appVersion: string,
    private readonly deployEnv: string
  ) {}

  startRunTrace(): RunTraceContext {
    return {
      traceId: randomHex(16),
      spanId: randomHex(8),
      startTimeMs: Date.now(),
    };
  }

  async recordCompletedRun(record: RunRecord, traceCtx: RunTraceContext): Promise<void> {
    const base = this.endpoint.replace(/\/$/, "");
    if (!base) return;

    const nowNano = String(Date.now() * 1_000_000);
    const resourceAttrs = toOtlpAttrs({
      "service.name": "traffic-simulator",
      "service.version": this.appVersion,
      "deployment.environment.name": this.deployEnv,
    });

    const metrics: Array<Record<string, unknown>> = [];
    const pushGauge = (
      name: string,
      unit: string,
      value: number | null | undefined,
      attrs: Record<string, PrimitiveAttrValue>
    ) => {
      if (value === null || value === undefined || !Number.isFinite(value)) return;
      metrics.push(buildGaugeMetric(name, unit, value, nowNano, attrs));
    };
    const pushCounter = (name: string, delta: number, attrs: Record<string, PrimitiveAttrValue>) => {
      if (!Number.isFinite(delta) || delta < 0) return;
      const key = counterKey(name, attrs);
      const next = (this.cumulativeCounters.get(key) || 0) + delta;
      this.cumulativeCounters.set(key, next);
      metrics.push(buildCumulativeSumMetric(name, next, this.processStartNano, nowNano, attrs));
    };

    pushCounter("synthetic.runs_total", 1, { mode: record.mode, status: record.status });

    if (record.mode === "browser" && record.summary) {
      this.collectBrowserMetrics(record.summary as BrowserRunSummary, pushGauge, pushCounter);
    } else if (record.mode === "api" && record.summary) {
      this.collectApiMetrics(record.summary as ApiRunSummary, pushGauge, pushCounter);
    }

    const metricsPayload = {
      resourceMetrics: [
        {
          resource: { attributes: resourceAttrs },
          scopeMetrics: [{ scope: { name: "traffic-simulator", version: "0.1.0" }, metrics }],
        },
      ],
    };

    const expVariantMode =
      record.summary && "exp_variant_mode" in record.summary
        ? record.summary.exp_variant_mode
        : undefined;
    const endMs = Math.max(Date.now(), traceCtx.startTimeMs + 1);
    const tracePayload = {
      resourceSpans: [
        {
          resource: { attributes: resourceAttrs },
          scopeSpans: [
            {
              scope: { name: "traffic-simulator", version: "0.1.0" },
              spans: [
                {
                  traceId: traceCtx.traceId,
                  spanId: traceCtx.spanId,
                  parentSpanId: "",
                  name: `synthetic.run ${record.mode}`,
                  kind: 1,
                  startTimeUnixNano: String(traceCtx.startTimeMs * 1_000_000),
                  endTimeUnixNano: String(endMs * 1_000_000),
                  attributes: toOtlpAttrs({
                    "run.id": record.id,
                    "run.mode": record.mode,
                    "run.status": record.status,
                    "exp.variant_mode": expVariantMode,
                    "traffic.type": "synthetic",
                  }),
                  status: { code: record.status === "failed" ? 2 : 1, message: record.error || "" },
                },
              ],
            },
          ],
        },
      ],
    };

    const logRecords: Array<Record<string, unknown>> = [];
    if (record.mode === "browser" && record.summary) {
      const s = record.summary as BrowserRunSummary;
      for (const iter of s.iterations) {
        if (iter.ok) continue;
        const lastStep = iter.steps[iter.steps.length - 1]?.step || "init";
        const errSummary = (iter.error || "iteration_failed").replace(/\s+/g, " ").slice(0, 300);
        logRecords.push({
          timeUnixNano: nowNano,
          severityNumber: 17,
          severityText: "ERROR",
          body: {
            stringValue: `synthetic.browser.iteration_failed device=${s.device} scenario=${s.scenario} after_step=${lastStep} error=${errSummary}`,
          },
          traceId: traceCtx.traceId,
          spanId: traceCtx.spanId,
          attributes: toOtlpAttrs({
            "run.id": record.id,
            "device.class": s.device,
            scenario: s.scenario,
            "last.completed_step": lastStep,
            "exp.variant": iter.exp_variant || "none",
            "traffic.type": "synthetic",
          }),
        });
      }
    }

    const exports: Array<Promise<void>> = [
      this.postJson(`${base}/v1/metrics`, metricsPayload),
      this.postJson(`${base}/v1/traces`, tracePayload),
    ];
    if (logRecords.length > 0) {
      exports.push(
        this.postJson(`${base}/v1/logs`, {
          resourceLogs: [
            {
              resource: { attributes: resourceAttrs },
              scopeLogs: [{ scope: { name: "traffic-simulator", version: "0.1.0" }, logRecords }],
            },
          ],
        })
      );
    }

    await Promise.all(exports);
  }

  private collectBrowserMetrics(
    s: BrowserRunSummary,
    pushGauge: (name: string, unit: string, v: number | null | undefined, attrs: Record<string, PrimitiveAttrValue>) => void,
    pushCounter: (name: string, delta: number, attrs: Record<string, PrimitiveAttrValue>) => void
  ) {
    const baseAttrs = {
      network_profile: s.network_profile,
      cpu_slowdown_rate: String(s.cpu_slowdown_rate),
      "device.class": s.device || "desktop",
      scenario: s.scenario || "happy-path",
    };

    const emitSteps = (
      attrs: Record<string, PrimitiveAttrValue>,
      byStep: BrowserRunSummary["by_step"]
    ) => {
      for (const [step, agg] of Object.entries(byStep)) {
        const stepAttrs = { ...attrs, "route.template": step };
        if (agg.lcp_ms.count > 0) pushGauge("synthetic.browser.step.lcp_ms", "ms", agg.lcp_ms.p75, stepAttrs);
        if (agg.inp_ms.count > 0) pushGauge("synthetic.browser.step.inp_ms", "ms", agg.inp_ms.p75, stepAttrs);
        if (agg.ttfb_ms.count > 0) pushGauge("synthetic.browser.step.ttfb_ms", "ms", agg.ttfb_ms.p75, stepAttrs);
        pushGauge("synthetic.browser.step.cls", "1", agg.cls.p75, stepAttrs);
        pushGauge("synthetic.browser.step.duration_ms", "ms", agg.duration_ms.p75, stepAttrs);
        pushGauge("synthetic.browser.step.transfer_bytes", "By", agg.transfer_bytes.p75, stepAttrs);
        pushGauge("synthetic.browser.step.request_count", "1", agg.request_count.p75, stepAttrs);
      }
    };

    const emitJourneyGauges = (
      attrs: Record<string, PrimitiveAttrValue>,
      overall: BrowserRunSummary["overall"]
    ) => {
      pushGauge("synthetic.browser.journey.duration_ms", "ms", overall.journey_duration_ms.p75, attrs);
      pushGauge("synthetic.browser.journey.transfer_bytes", "By", overall.transfer_bytes_per_journey.p75, attrs);
      pushGauge("synthetic.browser.journey.requests", "1", overall.requests_per_journey.p75, attrs);
    };

    const abEntries =
      s.exp_variant_mode === "ab" && s.by_variant
        ? Object.entries(s.by_variant).filter(
            ([variant]) => variant === "control" || variant === "treatment"
          )
        : [];

    // 1) Browser gauges:
    // - In paired A/B runs (`exp_variant_mode="ab"`), emit ONLY per-arm series (`control`/`treatment`)
    //   so existing unfiltered `avg(...)` dashboard panels average the two arms cleanly instead of
    //   mixing `(aggregate + control + treatment) / 3`, and to save ~119 active Mimir series.
    //   Exact pooled aggregates remain persisted in the simulator SQLite `overall`/`by_step` summary.
    // - In non-A/B modes (`control`, `treatment`, `none`), keep the exact pre-existing aggregate shape.
    if (abEntries.length > 0) {
      for (const [variant, vs] of abEntries) {
        const variantAttrs = { ...baseAttrs, "exp.variant": variant };
        emitJourneyGauges(variantAttrs, vs.overall);
        emitSteps(variantAttrs, vs.by_step);
      }
    } else {
      emitJourneyGauges(baseAttrs, s.overall);
      emitSteps(baseAttrs, s.by_step);
    }

    // 2) Counters stay aggregate-only across all modes to avoid double-counting `sum(...)`.
    // Per-arm iteration/error counts live in the simulator SQLite `by_variant` summary.
    const totalErrors =
      s.overall.console_errors_total + s.overall.page_errors_total + s.overall.http_errors_total;
    pushCounter("synthetic.browser.errors_total", totalErrors, { ...baseAttrs, kind: "all" });
    pushCounter("synthetic.browser.iterations_total", s.iterations_succeeded, { ...baseAttrs, outcome: "succeeded" });
    pushCounter("synthetic.browser.iterations_total", s.iterations_failed, { ...baseAttrs, outcome: "failed" });
  }

  private collectApiMetrics(
    s: ApiRunSummary,
    pushGauge: (name: string, unit: string, v: number | null | undefined, attrs: Record<string, PrimitiveAttrValue>) => void,
    pushCounter: (name: string, delta: number, attrs: Record<string, PrimitiveAttrValue>) => void
  ) {
    const profileAttrs = { profile: s.profile };
    pushGauge("synthetic.api.throughput_rps", "1/s", s.throughput_rps, profileAttrs);
    pushGauge("synthetic.api.latency_p50_ms", "ms", s.latency_ms.p50, profileAttrs);
    pushGauge("synthetic.api.latency_p75_ms", "ms", s.latency_ms.p75, profileAttrs);
    pushGauge("synthetic.api.latency_p95_ms", "ms", s.latency_ms.p95, profileAttrs);
    pushGauge("synthetic.api.total_bytes", "By", s.total_bytes, profileAttrs);
    pushCounter("synthetic.api.requests_total", s.requests_completed, profileAttrs);
    pushCounter("synthetic.api.errors_total", s.error_count, profileAttrs);

    for (const [endpoint, ep] of Object.entries(s.by_endpoint)) {
      pushGauge("synthetic.api.endpoint.latency_p95_ms", "ms", ep.latency_ms.p95, { ...profileAttrs, endpoint });
    }
  }

  private async postJson(url: string, body: unknown): Promise<void> {
    try {
      await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(3000),
      });
    } catch {
      // Non-fatal: simulator stays resilient when collector is unavailable
    }
  }
}

export class NoopSimulatorTelemetry implements TelemetryExporter {
  startRunTrace(): RunTraceContext {
    return { traceId: randomHex(16), spanId: randomHex(8), startTimeMs: Date.now() };
  }
  async recordCompletedRun(): Promise<void> {}
}
