import type { Counter, Histogram } from "@opentelemetry/api";
import { Resource } from "@opentelemetry/resources";
import {
  ExplicitBucketHistogramAggregation,
  InstrumentType,
  MeterProvider,
  PeriodicExportingMetricReader,
  View,
} from "@opentelemetry/sdk-metrics";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { getOtlpBase, getResourceAttributes } from "./otlpExport.ts";

export interface RumInstruments {
  lcpMs: Histogram;
  lcpSubpartMs: Histogram;
  inpMs: Histogram;
  inpSubpartMs: Histogram;
  cls: Histogram;
  ttfbMs: Histogram;
  fcpMs: Histogram;
  cwvSamplesTotal: Counter;
  hydrationMs: Histogram;
  longTasksTotal: Counter;
  blockingTimeMs: Histogram;
  clientFetchDurationMs: Histogram;
  clientFetchBytes: Histogram;
  clientFetchOverlappingTotal: Counter;
  funnelEventsTotal: Counter;
  errorsTotal: Counter;
}

const HISTOGRAM_BUCKETS: Record<string, number[]> = {
  "rum.cwv.lcp_ms": [500, 1000, 1500, 2000, 2500, 3000, 4000, 5000, 6000, 8000, 10000, 15000],
  "rum.cwv.lcp_subpart_ms": [50, 150, 300, 600, 1000, 1500, 2500, 4000, 6000, 10000],
  "rum.cwv.inp_ms": [25, 50, 100, 150, 200, 300, 500, 750, 1000, 2000],
  "rum.cwv.inp_subpart_ms": [10, 25, 50, 100, 200, 350, 500, 1000],
  "rum.cwv.cls": [0.01, 0.05, 0.1, 0.2, 0.25, 0.4, 0.6, 0.8, 1.0, 1.5],
  "rum.cwv.ttfb_ms": [50, 100, 200, 400, 800, 1200, 1800, 3000, 5000],
  "rum.cwv.fcp_ms": [250, 500, 1000, 1500, 1800, 2500, 3500, 5000, 8000],
  "rum.hydration_ms": [50, 100, 200, 400, 800, 1500, 3000, 6000],
  "rum.blocking_time_ms": [50, 100, 200, 350, 500, 1000, 2000, 4000],
  "rum.client_fetch.duration_ms": [25, 50, 100, 150, 250, 400, 600, 1000, 2000, 4000],
  "rum.client_fetch.bytes": [512, 2048, 8192, 32768, 65536, 131072, 262144, 524288],
};

export function getRumInstruments(): RumInstruments {
  if (globalThis.__STOREFRONT_RUM_OTEL__) {
    return globalThis.__STOREFRONT_RUM_OTEL__;
  }

  const endpoint = getOtlpBase();
  const readers = endpoint
    ? [
        new PeriodicExportingMetricReader({
          exporter: new OTLPMetricExporter({
            url: `${endpoint}/v1/metrics`,
            timeoutMillis: 5000,
          }),
          exportIntervalMillis: 10000,
          exportTimeoutMillis: 5000,
        }),
      ]
    : [];

  const views = Object.entries(HISTOGRAM_BUCKETS).map(
    ([instrumentName, boundaries]) =>
      new View({
        instrumentName,
        instrumentType: InstrumentType.HISTOGRAM,
        aggregation: new ExplicitBucketHistogramAggregation(boundaries),
      })
  );

  const meterProvider = new MeterProvider({
    resource: new Resource(getResourceAttributes()),
    readers,
    views,
  });

  const meter = meterProvider.getMeter("storefront-rum", "0.1.0");

  const instruments: RumInstruments = {
    lcpMs: meter.createHistogram("rum.cwv.lcp_ms", { unit: "ms" }),
    lcpSubpartMs: meter.createHistogram("rum.cwv.lcp_subpart_ms", { unit: "ms" }),
    inpMs: meter.createHistogram("rum.cwv.inp_ms", { unit: "ms" }),
    inpSubpartMs: meter.createHistogram("rum.cwv.inp_subpart_ms", { unit: "ms" }),
    cls: meter.createHistogram("rum.cwv.cls", { unit: "1" }),
    ttfbMs: meter.createHistogram("rum.cwv.ttfb_ms", { unit: "ms" }),
    fcpMs: meter.createHistogram("rum.cwv.fcp_ms", { unit: "ms" }),
    cwvSamplesTotal: meter.createCounter("rum.cwv.samples_total"),
    hydrationMs: meter.createHistogram("rum.hydration_ms", { unit: "ms" }),
    longTasksTotal: meter.createCounter("rum.long_tasks_total"),
    blockingTimeMs: meter.createHistogram("rum.blocking_time_ms", { unit: "ms" }),
    clientFetchDurationMs: meter.createHistogram("rum.client_fetch.duration_ms", {
      unit: "ms",
    }),
    clientFetchBytes: meter.createHistogram("rum.client_fetch.bytes", {
      unit: "By",
    }),
    clientFetchOverlappingTotal: meter.createCounter(
      "rum.client_fetch.overlapping_total"
    ),
    funnelEventsTotal: meter.createCounter("rum.funnel.events_total"),
    errorsTotal: meter.createCounter("rum.errors_total"),
  };

  globalThis.__STOREFRONT_RUM_OTEL__ = instruments;
  return instruments;
}
