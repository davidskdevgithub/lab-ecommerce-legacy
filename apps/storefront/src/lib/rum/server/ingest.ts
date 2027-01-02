// Declarative RUM batch ingestion -> OTel metrics, browser spans, and attribution logs.
import {
  ALLOWED_CWV_METRICS,
  ALLOWED_DEVICES,
  ALLOWED_ENDPOINT_TEMPLATES,
  ALLOWED_ERROR_KINDS,
  ALLOWED_FUNNEL_EVENTS,
  ALLOWED_HTTP_METHODS,
  ALLOWED_RATINGS,
  ALLOWED_ROUTES,
  HEX_16,
  HEX_32,
  finiteNumber,
  normalizeExpVariant,
  sanitizeMessage,
  sanitizeSelector,
} from "../contract.ts";
import type {
  CwvMetricName,
  CwvRating,
  DeviceClass,
  ExpVariant,
  RouteTemplate,
  RumErrorKind,
  RumHttpMethod,
  TrafficType,
} from "../contract.ts";
import { normalizeExpActive } from "../../experiments.ts";
import type { ExpActive } from "../../experiments.ts";
import { getRumInstruments } from "./otelMetrics.ts";
import type { RumInstruments } from "./otelMetrics.ts";
import { exportBrowserLogs, exportBrowserSpans } from "./otlpExport.ts";
import type { BrowserLogRecord, BrowserSpanRecord } from "./otlpExport.ts";

type HistogramInstrumentKey =
  | "lcpMs"
  | "lcpSubpartMs"
  | "inpMs"
  | "inpSubpartMs"
  | "cls"
  | "ttfbMs"
  | "fcpMs";

interface CwvSpec {
  instrument: HistogramInstrumentKey;
  includeExpVariant: boolean;
  subpartInstrument?: HistogramInstrumentKey;
  includeExpVariantOnSubpart?: boolean;
  subparts?: readonly string[];
  max: number;
  logAttribution: boolean;
}

type RawRumItem = Record<string, unknown>;

interface BaseMetricLabels {
  [key: string]: string;
  "route.template": RouteTemplate;
  "traffic.type": TrafficType;
  "device.class": DeviceClass;
}

interface DecisionMetricLabels extends BaseMetricLabels {
  "exp.variant": ExpVariant;
}

interface TelemetryLabels extends DecisionMetricLabels {
  "exp.active": ExpActive;
}

interface IngestItemContext {
  instruments: RumInstruments;
  spans: BrowserSpanRecord[];
  logs: BrowserLogRecord[];
  route: RouteTemplate;
  traceId: string;
  spanId: string;
  ts: number;
  expActive: ExpActive;
  expVariant: ExpVariant;
  baseLabels: BaseMetricLabels;
  decisionLabels: DecisionMetricLabels;
  telemetryLabels: TelemetryLabels;
}

export interface IngestExpContext {
  expActive?: unknown;
  expVariant?: unknown;
}

export interface IngestDeps {
  instruments?: RumInstruments;
  exportBrowserSpans?: (spans: BrowserSpanRecord[]) => Promise<void>;
  exportBrowserLogs?: (logs: BrowserLogRecord[]) => Promise<void>;
}

// Strict Mimir cardinality budget (ADR 0002 §3):
// `exp.variant` is attached ONLY to the 7 key decision metrics:
// lcpMs, cls, inpMs, ttfbMs, lcpSubpartMs, funnelEventsTotal, errorsTotal.
// `exp.active` is NEVER attached to any Mimir metric (only Tempo spans & Loki logs).
const CWV_CONFIG: Record<CwvMetricName, CwvSpec> = {
  LCP: {
    instrument: "lcpMs",
    includeExpVariant: true,
    subpartInstrument: "lcpSubpartMs",
    includeExpVariantOnSubpart: true,
    subparts: [
      "ttfb",
      "resource_load_delay",
      "resource_load_duration",
      "element_render_delay",
    ],
    max: 120000,
    logAttribution: true,
  },
  INP: {
    instrument: "inpMs",
    includeExpVariant: true,
    subpartInstrument: "inpSubpartMs",
    includeExpVariantOnSubpart: false,
    subparts: ["input_delay", "processing", "presentation"],
    max: 60000,
    logAttribution: true,
  },
  CLS: {
    instrument: "cls",
    includeExpVariant: true,
    max: 10,
    logAttribution: true,
  },
  TTFB: {
    instrument: "ttfbMs",
    includeExpVariant: true,
    max: 120000,
    logAttribution: false,
  },
  FCP: {
    instrument: "fcpMs",
    includeExpVariant: false,
    max: 120000,
    logAttribution: false,
  },
};

function handleCwv(item: RawRumItem, ctx: IngestItemContext): void {
  if (typeof item.metric !== "string" || !ALLOWED_CWV_METRICS.has(item.metric)) {
    return;
  }
  const metric = item.metric as CwvMetricName;
  const spec = CWV_CONFIG[metric];
  const val = finiteNumber(item.value, 0, spec.max);
  if (val === null) return;

  const rating: CwvRating =
    typeof item.rating === "string" && ALLOWED_RATINGS.has(item.rating)
      ? (item.rating as CwvRating)
      : "poor";
  ctx.instruments.cwvSamplesTotal.add(1, {
    ...ctx.baseLabels,
    "cwv.metric": metric,
    "cwv.rating": rating,
  });
  ctx.instruments[spec.instrument].record(
    val,
    spec.includeExpVariant ? ctx.decisionLabels : ctx.baseLabels
  );

  if (
    spec.subparts &&
    spec.subpartInstrument &&
    item.subparts &&
    typeof item.subparts === "object"
  ) {
    const subInst = ctx.instruments[spec.subpartInstrument];
    const subpartBaseLabels = spec.includeExpVariantOnSubpart
      ? ctx.decisionLabels
      : ctx.baseLabels;
    const rawSubparts = item.subparts as Record<string, unknown>;
    for (const subpart of spec.subparts) {
      const sv = finiteNumber(rawSubparts[subpart], 0, spec.max);
      if (sv !== null) {
        subInst.record(sv, { ...subpartBaseLabels, subpart });
      }
    }
  }

  if (spec.logAttribution) {
    const target = sanitizeSelector(item.target) || "unknown";
    ctx.logs.push({
      timestampMs: ctx.ts,
      severityNumber: rating === "poor" ? 13 : 9,
      severityText: rating === "poor" ? "WARN" : "INFO",
      body: `cwv.${metric.toLowerCase()} route=${ctx.route} value=${val} rating=${rating} target=${target}`,
      traceId: ctx.traceId,
      spanId: ctx.spanId,
      attributes: {
        ...ctx.telemetryLabels,
        "event.name": "rum.cwv_attribution",
        "cwv.metric": metric,
        "cwv.value": val,
        "cwv.rating": rating,
        "cwv.target_selector": target,
        "cwv.interaction_type":
          typeof item.interactionType === "string"
            ? item.interactionType.replace(/[^a-z_-]/gi, "").slice(0, 24)
            : "",
      },
    });
  }
}

function handleHydration(item: RawRumItem, ctx: IngestItemContext): void {
  const ms = finiteNumber(item.durationMs, 0, 60000);
  if (ms !== null) ctx.instruments.hydrationMs.record(ms, ctx.baseLabels);
}

function handleLoaf(item: RawRumItem, ctx: IngestItemContext): void {
  const count = finiteNumber(item.count, 1, 500);
  const blockingMs = finiteNumber(item.blockingMs, 0, 60000);
  if (count !== null) {
    ctx.instruments.longTasksTotal.add(Math.round(count), ctx.baseLabels);
  }
  if (blockingMs !== null && blockingMs > 0) {
    ctx.instruments.blockingTimeMs.record(blockingMs, ctx.baseLabels);
  }
}

function handleFunnel(item: RawRumItem, ctx: IngestItemContext): void {
  if (typeof item.event !== "string" || !ALLOWED_FUNNEL_EVENTS.has(item.event)) {
    return;
  }
  ctx.instruments.funnelEventsTotal.add(1, {
    ...ctx.decisionLabels,
    "funnel.event": item.event,
  });
}

function handleError(item: RawRumItem, ctx: IngestItemContext): void {
  const kind: RumErrorKind =
    typeof item.kind === "string" && ALLOWED_ERROR_KINDS.has(item.kind)
      ? (item.kind as RumErrorKind)
      : "js";
  const msg = sanitizeMessage(item.message);
  ctx.instruments.errorsTotal.add(1, {
    ...ctx.decisionLabels,
    "error.kind": kind,
  });
  ctx.logs.push({
    timestampMs: ctx.ts,
    severityNumber: 17,
    severityText: "ERROR",
    body: `frontend.error kind=${kind} route=${ctx.route} msg=${msg}`,
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    attributes: {
      ...ctx.telemetryLabels,
      "event.name": "rum.error",
      "error.kind": kind,
      "error.message": msg,
    },
  });
}

function handleClientSpan(item: RawRumItem, ctx: IngestItemContext): void {
  const startMs = finiteNumber(item.startMs, 1700000000000, Date.now() + 60000);
  const endMs = finiteNumber(item.endMs, 1700000000000, Date.now() + 60000);
  if (
    startMs === null ||
    endMs === null ||
    endMs < startMs ||
    !ctx.traceId ||
    !ctx.spanId
  ) {
    return;
  }

  if (item.spanKind === "page_view") {
    ctx.spans.push({
      traceId: ctx.traceId,
      spanId: ctx.spanId,
      parentSpanId: "",
      name: `browser.page_view ${ctx.route}`,
      kind: 1,
      startTimeMs: startMs,
      endTimeMs: endMs,
      isError: false,
      attributes: {
        ...ctx.telemetryLabels,
        "url.path":
          typeof item.path === "string" ? item.path.slice(0, 120) : "/",
      },
    });
    return;
  }

  const parentSpanId =
    typeof item.parentSpanId === "string" && HEX_16.test(item.parentSpanId)
      ? item.parentSpanId
      : "";
  const endpoint =
    typeof item.endpoint === "string" &&
    ALLOWED_ENDPOINT_TEMPLATES.has(item.endpoint)
      ? item.endpoint
      : "/api/other";
  const rawMethod =
    typeof item.method === "string" ? item.method.toUpperCase() : "GET";
  const method: RumHttpMethod = ALLOWED_HTTP_METHODS.has(rawMethod)
    ? (rawMethod as RumHttpMethod)
    : "GET";
  const status = finiteNumber(item.status, 0, 599) ?? 0;
  const bytes = finiteNumber(item.bytes, 0, 5 * 1024 * 1024) ?? 0;
  const overlapping = Boolean(item.overlapping);

  const fetchLabels = {
    ...ctx.baseLabels,
    "http.request.method": method,
    "http.route": endpoint,
  };
  ctx.instruments.clientFetchDurationMs.record(endMs - startMs, fetchLabels);
  if (bytes > 0) ctx.instruments.clientFetchBytes.record(bytes, fetchLabels);
  if (overlapping) {
    ctx.instruments.clientFetchOverlappingTotal.add(1, fetchLabels);
  }

  ctx.spans.push({
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    parentSpanId,
    name: `${method} ${endpoint}`,
    kind: 3,
    startTimeMs: startMs,
    endTimeMs: endMs,
    isError: status === 0 || status >= 400,
    errorMessage:
      status >= 400
        ? `HTTP ${status}`
        : status === 0
          ? "network_error"
          : "",
    attributes: {
      ...fetchLabels,
      "exp.variant": ctx.expVariant,
      "exp.active": ctx.expActive,
      "http.response.status_code": Math.round(status),
      "http.response.body.size": Math.round(bytes),
      "rum.fetch.overlapping": overlapping,
    },
  });
}

type ItemHandler = (item: RawRumItem, ctx: IngestItemContext) => void;

const ITEM_HANDLERS: ReadonlyMap<string, ItemHandler> = new Map<
  string,
  ItemHandler
>([
  ["cwv", handleCwv],
  ["hydration", handleHydration],
  ["loaf", handleLoaf],
  ["funnel", handleFunnel],
  ["error", handleError],
  ["client_span", handleClientSpan],
]);

export async function ingestRumBatch(
  items: readonly unknown[],
  trafficType: TrafficType,
  expContext: IngestExpContext = {},
  deps: IngestDeps | null = null
): Promise<void> {
  const instruments = deps?.instruments || getRumInstruments();
  const exportSpans = deps?.exportBrowserSpans || exportBrowserSpans;
  const exportLogs = deps?.exportBrowserLogs || exportBrowserLogs;
  const expActive = normalizeExpActive(
    expContext && expContext.expActive !== undefined
      ? expContext.expActive
      : process.env.EXP_ACTIVE
  );
  // Server-authoritative variant from middleware-sanitized x-exp-variant header.
  // Never let client-supplied item.expVariant override it (protects instant kill-switch
  // rollback on open tabs and prevents unauthenticated metric poisoning in ab mode).
  const serverExpVariant = normalizeExpVariant(expContext?.expVariant);
  const expVariant: ExpVariant =
    expActive === "none" ? "none" : serverExpVariant;

  const spans: BrowserSpanRecord[] = [];
  const logs: BrowserLogRecord[] = [];

  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const item = rawItem as RawRumItem;
    const itemType = typeof item.type === "string" ? item.type : "";
    const handler = ITEM_HANDLERS.get(itemType);
    if (!handler) continue;

    const route: RouteTemplate =
      typeof item.route === "string" && ALLOWED_ROUTES.has(item.route)
        ? (item.route as RouteTemplate)
        : "other";
    const device: DeviceClass =
      typeof item.device === "string" && ALLOWED_DEVICES.has(item.device)
        ? (item.device as DeviceClass)
        : "desktop";
    const traceId =
      typeof item.traceId === "string" && HEX_32.test(item.traceId)
        ? item.traceId
        : "";
    const spanId =
      typeof item.spanId === "string" && HEX_16.test(item.spanId)
        ? item.spanId
        : "";
    const ts =
      finiteNumber(item.ts, 1700000000000, Date.now() + 60000) || Date.now();

    const baseLabels: BaseMetricLabels = {
      "route.template": route,
      "traffic.type": trafficType,
      "device.class": device,
    };
    const decisionLabels: DecisionMetricLabels = {
      ...baseLabels,
      "exp.variant": expVariant,
    };
    const telemetryLabels: TelemetryLabels = {
      ...decisionLabels,
      "exp.active": expActive,
    };

    handler(item, {
      instruments,
      spans,
      logs,
      route,
      traceId,
      spanId,
      ts,
      expActive,
      expVariant,
      baseLabels,
      decisionLabels,
      telemetryLabels,
    });
  }

  if (spans.length > 0 || logs.length > 0) {
    await Promise.all([exportSpans(spans), exportLogs(logs)]);
  }
}
