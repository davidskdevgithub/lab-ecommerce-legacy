import type { ApiRunSummary, BrowserRunSummary, RunRecord } from "../types.ts";

export interface RunTraceContext {
  traceId: string;
  spanId: string;
  startTimeMs: number;
}

export interface TelemetryExporter {
  startRunTrace(): RunTraceContext;
  recordCompletedRun(record: RunRecord, traceCtx: RunTraceContext): Promise<void>;
}

export function randomHex(bytes: number): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

function toOtlpAttrs(attrs: Record<string, string | number | boolean | undefined>) {
  const out: Array<{ key: string; value: Record<string, unknown> }> = [];
  for (const [key, val] of Object.entries(attrs)) {
    if (val === undefined || val === "") continue;
    if (typeof val === "boolean") {
      out.push({ key, value: { boolValue: val } });
    } else if (typeof val === "number") {
      if (Number.isInteger(val)) {
        out.push({ key, value: { intValue: String(val) } });
      } else {
        out.push({ key, value: { doubleValue: val } });
      }
    } else {
      out.push({ key, value: { stringValue: val } });
    }
  }
  return out;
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

    const addGauge = (
      name: string,
      unit: string,
      value: number | null | undefined,
      attrs: Record<string, string | number | boolean>
    ) => {
      if (value === null || value === undefined || !Number.isFinite(value)) return;
      metrics.push({
        name,
        unit,
        gauge: {
          dataPoints: [
            {
              attributes: toOtlpAttrs(attrs),
              timeUnixNano: nowNano,
              asDouble: value,
            },
          ],
        },
      });
    };

    const addCumulativeCounter = (
      name: string,
      delta: number,
      attrs: Record<string, string | number | boolean>
    ) => {
      if (!Number.isFinite(delta) || delta < 0) return;
      const key =
        name +
        "|" +
        Object.entries(attrs)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => `${k}=${v}`)
          .join(",");
      const next = (this.cumulativeCounters.get(key) || 0) + delta;
      this.cumulativeCounters.set(key, next);
      metrics.push({
        name,
        unit: "1",
        sum: {
          aggregationTemporality: 2, // CUMULATIVE (Mimir/Prometheus native)
          isMonotonic: true,
          dataPoints: [
            {
              attributes: toOtlpAttrs(attrs),
              startTimeUnixNano: this.processStartNano,
              timeUnixNano: nowNano,
              asInt: String(Math.round(next)),
            },
          ],
        },
      });
    };

    addCumulativeCounter("synthetic.runs_total", 1, {
      mode: record.mode,
      status: record.status,
    });

    if (record.mode === "browser" && record.summary) {
      const s = record.summary as BrowserRunSummary;
      const baseAttrs = {
        network_profile: s.network_profile,
        cpu_slowdown_rate: String(s.cpu_slowdown_rate),
        "device.class": s.device || "desktop",
        scenario: s.scenario || "happy-path",
      };

      addGauge("synthetic.browser.journey.duration_ms", "ms", s.overall.journey_duration_ms.p75, baseAttrs);
      addGauge("synthetic.browser.journey.transfer_bytes", "By", s.overall.transfer_bytes_per_journey.p75, baseAttrs);
      addGauge("synthetic.browser.journey.requests", "1", s.overall.requests_per_journey.p75, baseAttrs);

      const totalErrors =
        s.overall.console_errors_total + s.overall.page_errors_total + s.overall.http_errors_total;
      addCumulativeCounter("synthetic.browser.errors_total", totalErrors, {
        ...baseAttrs,
        kind: "all",
      });
      addCumulativeCounter("synthetic.browser.iterations_total", s.iterations_succeeded, {
        ...baseAttrs,
        outcome: "succeeded",
      });
      addCumulativeCounter("synthetic.browser.iterations_total", s.iterations_failed, {
        ...baseAttrs,
        outcome: "failed",
      });

      for (const [step, agg] of Object.entries(s.by_step)) {
        const stepAttrs = { ...baseAttrs, "route.template": step };
        addGauge("synthetic.browser.step.lcp_ms", "ms", agg.lcp_ms.p75, stepAttrs);
        addGauge("synthetic.browser.step.inp_ms", "ms", agg.inp_ms.p75, stepAttrs);
        addGauge("synthetic.browser.step.cls", "1", agg.cls.p75, stepAttrs);
        addGauge("synthetic.browser.step.ttfb_ms", "ms", agg.ttfb_ms.p75, stepAttrs);
        addGauge("synthetic.browser.step.duration_ms", "ms", agg.duration_ms.p75, stepAttrs);
        addGauge("synthetic.browser.step.transfer_bytes", "By", agg.transfer_bytes.p75, stepAttrs);
        addGauge("synthetic.browser.step.request_count", "1", agg.request_count.p75, stepAttrs);
      }
    } else if (record.mode === "api" && record.summary) {
      const s = record.summary as ApiRunSummary;
      const profileAttrs = { profile: s.profile };

      addGauge("synthetic.api.throughput_rps", "1/s", s.throughput_rps, profileAttrs);
      addGauge("synthetic.api.latency_p50_ms", "ms", s.latency_ms.p50, profileAttrs);
      addGauge("synthetic.api.latency_p75_ms", "ms", s.latency_ms.p75, profileAttrs);
      addGauge("synthetic.api.latency_p95_ms", "ms", s.latency_ms.p95, profileAttrs);
      addGauge("synthetic.api.total_bytes", "By", s.total_bytes, profileAttrs);
      addCumulativeCounter("synthetic.api.requests_total", s.requests_completed, profileAttrs);
      addCumulativeCounter("synthetic.api.errors_total", s.error_count, profileAttrs);

      for (const [endpoint, ep] of Object.entries(s.by_endpoint)) {
        addGauge("synthetic.api.endpoint.latency_p95_ms", "ms", ep.latency_ms.p95, {
          ...profileAttrs,
          endpoint,
        });
      }
    }

    const metricsPayload = {
      resourceMetrics: [
        {
          resource: { attributes: resourceAttrs },
          scopeMetrics: [
            {
              scope: { name: "traffic-simulator", version: "0.1.0" },
              metrics,
            },
          ],
        },
      ],
    };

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
                  kind: 1, // INTERNAL
                  startTimeUnixNano: String(traceCtx.startTimeMs * 1_000_000),
                  endTimeUnixNano: String(endMs * 1_000_000),
                  attributes: toOtlpAttrs({
                    "run.id": record.id,
                    "run.mode": record.mode,
                    "run.status": record.status,
                    "traffic.type": "synthetic",
                  }),
                  status: {
                    code: record.status === "failed" ? 2 : 1,
                    message: record.error || "",
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    await Promise.all([
      this.postJson(`${base}/v1/metrics`, metricsPayload),
      this.postJson(`${base}/v1/traces`, tracePayload),
    ]);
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
      // Non-fatal: simulator must remain resilient if collector is temporarily unavailable
    }
  }
}

export class NoopSimulatorTelemetry implements TelemetryExporter {
  startRunTrace(): RunTraceContext {
    return { traceId: randomHex(16), spanId: randomHex(8), startTimeMs: Date.now() };
  }
  async recordCompletedRun(): Promise<void> {}
}
