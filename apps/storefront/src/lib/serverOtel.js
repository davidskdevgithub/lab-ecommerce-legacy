import { Resource } from "@opentelemetry/resources";
import {
  ExplicitBucketHistogramAggregation,
  InstrumentType,
  MeterProvider,
  PeriodicExportingMetricReader,
  View,
} from "@opentelemetry/sdk-metrics";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";

const GLOBAL_KEY = "__STOREFRONT_RUM_OTEL__";

function getOtlpBase() {
  return (process.env.OTEL_EXPORTER_OTLP_ENDPOINT || "").replace(/\/$/, "");
}

function getResourceAttributes() {
  return {
    "service.name": "storefront-web",
    "service.version": process.env.APP_VERSION || "v0",
    "deployment.environment.name": process.env.DEPLOY_ENV || "production",
  };
}

function toOtlpAttributes(obj) {
  const out = [];
  for (const [key, value] of Object.entries(obj || {})) {
    if (value === undefined || value === null || value === "") continue;
    if (typeof value === "boolean") {
      out.push({ key, value: { boolValue: value } });
    } else if (typeof value === "number" && Number.isFinite(value)) {
      if (Number.isInteger(value)) {
        out.push({ key, value: { intValue: String(value) } });
      } else {
        out.push({ key, value: { doubleValue: value } });
      }
    } else {
      out.push({ key, value: { stringValue: String(value) } });
    }
  }
  return out;
}

export function getRumInstruments() {
  if (globalThis[GLOBAL_KEY]) {
    return globalThis[GLOBAL_KEY];
  }

  const endpoint = getOtlpBase();
  const readers = [];

  if (endpoint) {
    const exporter = new OTLPMetricExporter({
      url: `${endpoint}/v1/metrics`,
      timeoutMillis: 5000,
    });
    readers.push(
      new PeriodicExportingMetricReader({
        exporter,
        exportIntervalMillis: 10000,
        exportTimeoutMillis: 5000,
      })
    );
  }

  const meterProvider = new MeterProvider({
    resource: new Resource(getResourceAttributes()),
    readers,
    views: [
      new View({
        instrumentName: "rum.cwv.lcp_ms",
        instrumentType: InstrumentType.HISTOGRAM,
        aggregation: new ExplicitBucketHistogramAggregation([
          500, 1000, 1500, 2000, 2500, 3000, 4000, 5000, 6000, 8000, 10000, 15000,
        ]),
      }),
      new View({
        instrumentName: "rum.cwv.lcp_subpart_ms",
        instrumentType: InstrumentType.HISTOGRAM,
        aggregation: new ExplicitBucketHistogramAggregation([
          50, 150, 300, 600, 1000, 1500, 2500, 4000, 6000, 10000,
        ]),
      }),
      new View({
        instrumentName: "rum.cwv.inp_ms",
        instrumentType: InstrumentType.HISTOGRAM,
        aggregation: new ExplicitBucketHistogramAggregation([
          25, 50, 100, 150, 200, 300, 500, 750, 1000, 2000,
        ]),
      }),
      new View({
        instrumentName: "rum.cwv.inp_subpart_ms",
        instrumentType: InstrumentType.HISTOGRAM,
        aggregation: new ExplicitBucketHistogramAggregation([
          10, 25, 50, 100, 200, 350, 500, 1000,
        ]),
      }),
      new View({
        instrumentName: "rum.cwv.cls",
        instrumentType: InstrumentType.HISTOGRAM,
        aggregation: new ExplicitBucketHistogramAggregation([
          0.01, 0.05, 0.1, 0.2, 0.25, 0.4, 0.6, 0.8, 1.0, 1.5,
        ]),
      }),
      new View({
        instrumentName: "rum.cwv.ttfb_ms",
        instrumentType: InstrumentType.HISTOGRAM,
        aggregation: new ExplicitBucketHistogramAggregation([
          50, 100, 200, 400, 800, 1200, 1800, 3000, 5000,
        ]),
      }),
      new View({
        instrumentName: "rum.cwv.fcp_ms",
        instrumentType: InstrumentType.HISTOGRAM,
        aggregation: new ExplicitBucketHistogramAggregation([
          250, 500, 1000, 1500, 1800, 2500, 3500, 5000, 8000,
        ]),
      }),
      new View({
        instrumentName: "rum.hydration_ms",
        instrumentType: InstrumentType.HISTOGRAM,
        aggregation: new ExplicitBucketHistogramAggregation([
          50, 100, 200, 400, 800, 1500, 3000, 6000,
        ]),
      }),
      new View({
        instrumentName: "rum.blocking_time_ms",
        instrumentType: InstrumentType.HISTOGRAM,
        aggregation: new ExplicitBucketHistogramAggregation([
          50, 100, 200, 350, 500, 1000, 2000, 4000,
        ]),
      }),
      new View({
        instrumentName: "rum.client_fetch.duration_ms",
        instrumentType: InstrumentType.HISTOGRAM,
        aggregation: new ExplicitBucketHistogramAggregation([
          25, 50, 100, 150, 250, 400, 600, 1000, 2000, 4000,
        ]),
      }),
      new View({
        instrumentName: "rum.client_fetch.bytes",
        instrumentType: InstrumentType.HISTOGRAM,
        aggregation: new ExplicitBucketHistogramAggregation([
          512, 2048, 8192, 32768, 65536, 131072, 262144, 524288,
        ]),
      }),
    ],
  });

  const meter = meterProvider.getMeter("storefront-rum", "0.1.0");

  const instruments = {
    lcpMs: meter.createHistogram("rum.cwv.lcp_ms", {
      description: "Browser Largest Contentful Paint in milliseconds",
      unit: "ms",
    }),
    lcpSubpartMs: meter.createHistogram("rum.cwv.lcp_subpart_ms", {
      description: "LCP attribution sub-part duration in milliseconds",
      unit: "ms",
    }),
    inpMs: meter.createHistogram("rum.cwv.inp_ms", {
      description: "Browser Interaction to Next Paint in milliseconds",
      unit: "ms",
    }),
    inpSubpartMs: meter.createHistogram("rum.cwv.inp_subpart_ms", {
      description: "INP attribution sub-part duration in milliseconds",
      unit: "ms",
    }),
    cls: meter.createHistogram("rum.cwv.cls", {
      description: "Browser Cumulative Layout Shift score",
      unit: "1",
    }),
    ttfbMs: meter.createHistogram("rum.cwv.ttfb_ms", {
      description: "Browser Time to First Byte in milliseconds",
      unit: "ms",
    }),
    fcpMs: meter.createHistogram("rum.cwv.fcp_ms", {
      description: "Browser First Contentful Paint in milliseconds",
      unit: "ms",
    }),
    cwvSamplesTotal: meter.createCounter("rum.cwv.samples_total", {
      description: "Count of Core Web Vitals samples by metric and Google rating",
    }),
    hydrationMs: meter.createHistogram("rum.hydration_ms", {
      description: "Client hydration timing in milliseconds",
      unit: "ms",
    }),
    longTasksTotal: meter.createCounter("rum.long_tasks_total", {
      description: "Count of browser long animation frames / long tasks",
    }),
    blockingTimeMs: meter.createHistogram("rum.blocking_time_ms", {
      description: "Main-thread blocking duration (>50ms) per flush window",
      unit: "ms",
    }),
    clientFetchDurationMs: meter.createHistogram("rum.client_fetch.duration_ms", {
      description: "Browser fetch duration to API endpoints",
      unit: "ms",
    }),
    clientFetchBytes: meter.createHistogram("rum.client_fetch.bytes", {
      description: "Browser fetch payload size in bytes",
      unit: "By",
    }),
    clientFetchOverlappingTotal: meter.createCounter("rum.client_fetch.overlapping_total", {
      description: "Count of overlapping concurrent browser fetches to the same endpoint",
    }),
    funnelEventsTotal: meter.createCounter("rum.funnel.events_total", {
      description: "E-commerce storefront funnel event count",
    }),
    errorsTotal: meter.createCounter("rum.errors_total", {
      description: "Frontend JS, promise rejection, and API fetch errors",
    }),
  };

  globalThis[GLOBAL_KEY] = instruments;
  return instruments;
}

export async function exportBrowserSpans(spans) {
  const endpoint = getOtlpBase();
  if (!endpoint || !spans || spans.length === 0) return;

  const payload = {
    resourceSpans: [
      {
        resource: {
          attributes: toOtlpAttributes(getResourceAttributes()),
        },
        scopeSpans: [
          {
            scope: { name: "storefront-browser-rum", version: "0.1.0" },
            spans: spans.map((s) => ({
              traceId: s.traceId,
              spanId: s.spanId,
              parentSpanId: s.parentSpanId || "",
              name: s.name,
              kind: s.kind || 3, // SPAN_KIND_CLIENT (3) or INTERNAL (1)
              startTimeUnixNano: String(Math.round(s.startTimeMs * 1e6)),
              endTimeUnixNano: String(Math.round(s.endTimeMs * 1e6)),
              attributes: toOtlpAttributes(s.attributes),
              status: {
                code: s.isError ? 2 : 1,
                message: s.errorMessage || "",
              },
            })),
          },
        ],
      },
    ],
  };

  try {
    await fetch(`${endpoint}/v1/traces`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(1500),
    });
  } catch {
    // Non-fatal: observability must never impact storefront availability
  }
}

export async function exportBrowserLogs(records) {
  const endpoint = getOtlpBase();
  if (!endpoint || !records || records.length === 0) return;

  const payload = {
    resourceLogs: [
      {
        resource: {
          attributes: toOtlpAttributes(getResourceAttributes()),
        },
        scopeLogs: [
          {
            scope: { name: "storefront-browser-rum", version: "0.1.0" },
            logRecords: records.map((r) => ({
              timeUnixNano: String(Math.round((r.timestampMs || Date.now()) * 1e6)),
              severityNumber: r.severityNumber || 9, // INFO=9, WARN=13, ERROR=17
              severityText: r.severityText || "INFO",
              body: { stringValue: r.body },
              traceId: r.traceId || "",
              spanId: r.spanId || "",
              attributes: toOtlpAttributes(r.attributes),
            })),
          },
        ],
      },
    ],
  };

  try {
    await fetch(`${endpoint}/v1/logs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(1500),
    });
  } catch {
    // Non-fatal
  }
}
