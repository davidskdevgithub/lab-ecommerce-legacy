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
  sanitizeMessage,
  sanitizeSelector,
} from "../contract";
import { getRumInstruments } from "./otelMetrics";
import { exportBrowserLogs, exportBrowserSpans } from "./otlpExport";

const CWV_CONFIG = {
  LCP: {
    instrument: "lcpMs",
    subpartInstrument: "lcpSubpartMs",
    subparts: ["ttfb", "resource_load_delay", "resource_load_duration", "element_render_delay"],
    max: 120000,
    logAttribution: true,
  },
  INP: {
    instrument: "inpMs",
    subpartInstrument: "inpSubpartMs",
    subparts: ["input_delay", "processing", "presentation"],
    max: 60000,
    logAttribution: true,
  },
  CLS: { instrument: "cls", max: 10, logAttribution: true },
  TTFB: { instrument: "ttfbMs", max: 120000, logAttribution: false },
  FCP: { instrument: "fcpMs", max: 120000, logAttribution: false },
};

function handleCwv(item, ctx) {
  if (!ALLOWED_CWV_METRICS.has(item.metric)) return;
  const spec = CWV_CONFIG[item.metric];
  const val = finiteNumber(item.value, 0, spec.max);
  if (val === null) return;

  const rating = ALLOWED_RATINGS.has(item.rating) ? item.rating : "poor";
  ctx.instruments.cwvSamplesTotal.add(1, {
    ...ctx.baseLabels,
    "cwv.metric": item.metric,
    "cwv.rating": rating,
  });
  ctx.instruments[spec.instrument].record(val, ctx.baseLabels);

  if (spec.subparts && item.subparts) {
    const subInst = ctx.instruments[spec.subpartInstrument];
    for (const subpart of spec.subparts) {
      const sv = finiteNumber(item.subparts[subpart], 0, spec.max);
      if (sv !== null) {
        subInst.record(sv, { ...ctx.baseLabels, subpart });
      }
    }
  }

  if (spec.logAttribution) {
    const target = sanitizeSelector(item.target) || "unknown";
    ctx.logs.push({
      timestampMs: ctx.ts,
      severityNumber: rating === "poor" ? 13 : 9,
      severityText: rating === "poor" ? "WARN" : "INFO",
      body: `cwv.${item.metric.toLowerCase()} route=${ctx.route} value=${val} rating=${rating} target=${target}`,
      traceId: ctx.traceId,
      spanId: ctx.spanId,
      attributes: {
        ...ctx.baseLabels,
        "event.name": "rum.cwv_attribution",
        "cwv.metric": item.metric,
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

function handleHydration(item, ctx) {
  const ms = finiteNumber(item.durationMs, 0, 60000);
  if (ms !== null) ctx.instruments.hydrationMs.record(ms, ctx.baseLabels);
}

function handleLoaf(item, ctx) {
  const count = finiteNumber(item.count, 1, 500);
  const blockingMs = finiteNumber(item.blockingMs, 0, 60000);
  if (count !== null) ctx.instruments.longTasksTotal.add(Math.round(count), ctx.baseLabels);
  if (blockingMs !== null && blockingMs > 0) ctx.instruments.blockingTimeMs.record(blockingMs, ctx.baseLabels);
}

function handleFunnel(item, ctx) {
  if (!ALLOWED_FUNNEL_EVENTS.has(item.event)) return;
  ctx.instruments.funnelEventsTotal.add(1, { ...ctx.baseLabels, "funnel.event": item.event });
}

function handleError(item, ctx) {
  const kind = ALLOWED_ERROR_KINDS.has(item.kind) ? item.kind : "js";
  const msg = sanitizeMessage(item.message);
  ctx.instruments.errorsTotal.add(1, { ...ctx.baseLabels, "error.kind": kind });
  ctx.logs.push({
    timestampMs: ctx.ts,
    severityNumber: 17,
    severityText: "ERROR",
    body: `frontend.error kind=${kind} route=${ctx.route} msg=${msg}`,
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    attributes: { ...ctx.baseLabels, "event.name": "rum.error", "error.kind": kind, "error.message": msg },
  });
}

function handleClientSpan(item, ctx) {
  const startMs = finiteNumber(item.startMs, 1700000000000, Date.now() + 60000);
  const endMs = finiteNumber(item.endMs, 1700000000000, Date.now() + 60000);
  if (startMs === null || endMs === null || endMs < startMs || !ctx.traceId || !ctx.spanId) return;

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
        ...ctx.baseLabels,
        "url.path": typeof item.path === "string" ? item.path.slice(0, 120) : "/",
      },
    });
    return;
  }

  const parentSpanId = typeof item.parentSpanId === "string" && HEX_16.test(item.parentSpanId) ? item.parentSpanId : "";
  const endpoint = ALLOWED_ENDPOINT_TEMPLATES.has(item.endpoint) ? item.endpoint : "/api/other";
  const rawMethod = typeof item.method === "string" ? item.method.toUpperCase() : "GET";
  const method = ALLOWED_HTTP_METHODS.has(rawMethod) ? rawMethod : "GET";
  const status = finiteNumber(item.status, 0, 599) ?? 0;
  const bytes = finiteNumber(item.bytes, 0, 5 * 1024 * 1024) ?? 0;
  const overlapping = Boolean(item.overlapping);

  const fetchLabels = { ...ctx.baseLabels, "http.request.method": method, "http.route": endpoint };
  ctx.instruments.clientFetchDurationMs.record(endMs - startMs, fetchLabels);
  if (bytes > 0) ctx.instruments.clientFetchBytes.record(bytes, fetchLabels);
  if (overlapping) ctx.instruments.clientFetchOverlappingTotal.add(1, fetchLabels);

  ctx.spans.push({
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    parentSpanId,
    name: `${method} ${endpoint}`,
    kind: 3,
    startTimeMs: startMs,
    endTimeMs: endMs,
    isError: status === 0 || status >= 400,
    errorMessage: status >= 400 ? `HTTP ${status}` : status === 0 ? "network_error" : "",
    attributes: {
      ...fetchLabels,
      "http.response.status_code": Math.round(status),
      "http.response.body.size": Math.round(bytes),
      "rum.fetch.overlapping": overlapping,
    },
  });
}

const ITEM_HANDLERS = {
  cwv: handleCwv,
  hydration: handleHydration,
  loaf: handleLoaf,
  funnel: handleFunnel,
  error: handleError,
  client_span: handleClientSpan,
};

export async function ingestRumBatch(items, trafficType) {
  const instruments = getRumInstruments();
  const spans = [];
  const logs = [];

  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const handler = ITEM_HANDLERS[item.type];
    if (!handler) continue;

    const route = ALLOWED_ROUTES.has(item.route) ? item.route : "other";
    const device = ALLOWED_DEVICES.has(item.device) ? item.device : "desktop";
    const traceId = typeof item.traceId === "string" && HEX_32.test(item.traceId) ? item.traceId : "";
    const spanId = typeof item.spanId === "string" && HEX_16.test(item.spanId) ? item.spanId : "";
    const ts = finiteNumber(item.ts, 1700000000000, Date.now() + 60000) || Date.now();

    handler(item, {
      instruments,
      spans,
      logs,
      route,
      traceId,
      spanId,
      ts,
      baseLabels: {
        "route.template": route,
        "traffic.type": trafficType,
        "device.class": device,
      },
    });
  }

  if (spans.length > 0 || logs.length > 0) {
    await Promise.all([exportBrowserSpans(spans), exportBrowserLogs(logs)]);
  }
}
