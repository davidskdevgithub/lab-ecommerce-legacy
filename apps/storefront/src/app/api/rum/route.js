import crypto from "node:crypto";
import { NextResponse } from "next/server";
import {
  exportBrowserLogs,
  exportBrowserSpans,
  getRumInstruments,
} from "../../../lib/serverOtel";

export const runtime = "nodejs";

const MAX_BODY_BYTES = 16 * 1024;
const MAX_ITEMS_PER_BATCH = 50;
const RATE_LIMIT_RPM = 180;
const RATE_LIMIT_BURST = 40;

const ALLOWED_ROUTES = new Set(["home", "plp", "search", "pdp", "checkout", "other"]);
const ALLOWED_DEVICES = new Set(["mobile", "desktop"]);
const ALLOWED_RATINGS = new Set(["good", "needs_improvement", "poor"]);
const ALLOWED_CWV = new Set(["LCP", "INP", "CLS", "TTFB", "FCP"]);
const ALLOWED_FUNNEL_EVENTS = new Set([
  "page_view",
  "search_performed",
  "variant_selected",
  "add_to_cart",
  "sidecart_opened",
  "promo_applied",
  "checkout_started",
  "checkout_completed",
  "checkout_failed",
]);
const ALLOWED_ERROR_KINDS = new Set(["js", "unhandled_rejection", "fetch"]);
const ALLOWED_ENDPOINT_TEMPLATES = new Set([
  "/api/banners",
  "/api/categories",
  "/api/products",
  "/api/products/{slug}",
  "/api/products/{id}/variants",
  "/api/products/{id}/inventory",
  "/api/products/{id}/reviews",
  "/api/products/{id}/recommendations",
  "/api/search",
  "/api/cart",
  "/api/cart/items",
  "/api/cart/items/{itemId}",
  "/api/cart/promo",
  "/api/checkout",
  "/api/other",
]);

const HEX_32 = /^[0-9a-f]{32}$/;
const HEX_16 = /^[0-9a-f]{16}$/;

// Lightweight per-IP token bucket (in-memory, pruned periodically)
const ipBuckets = new Map();
let lastPruneMs = Date.now();

function allowIp(ip) {
  const now = Date.now();
  if (now - lastPruneMs > 5 * 60 * 1000) {
    for (const [key, b] of ipBuckets.entries()) {
      if (now - b.lastMs > 10 * 60 * 1000) {
        ipBuckets.delete(key);
      }
    }
    lastPruneMs = now;
  }

  let bucket = ipBuckets.get(ip);
  if (!bucket) {
    bucket = { tokens: RATE_LIMIT_BURST, lastMs: now };
    ipBuckets.set(ip, bucket);
  }
  const elapsedSec = (now - bucket.lastMs) / 1000;
  bucket.tokens = Math.min(RATE_LIMIT_BURST, bucket.tokens + elapsedSec * (RATE_LIMIT_RPM / 60));
  bucket.lastMs = now;
  if (bucket.tokens < 1) {
    return false;
  }
  bucket.tokens -= 1;
  return true;
}

function isAuthorizedSynthetic(request) {
  const expected = process.env.SYNTHETIC_TRAFFIC_KEY || "";
  const provided = request.headers.get("x-synthetic-traffic-key") || "";
  if (!expected || !provided || expected.length !== provided.length) {
    return false;
  }
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(provided));
  } catch {
    return false;
  }
}

function extractIp(request) {
  const xff = request.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

function sanitizeSelector(val) {
  if (typeof val !== "string" || !val) return "";
  return val
    .replace(/[^a-zA-Z0-9_#.\- >:]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

function sanitizeMessage(val) {
  if (typeof val !== "string" || !val) return "";
  // Strip anything resembling an email address to preserve zero-PII guarantee
  return val
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

function finiteNumber(val, min = 0, max = 120000) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

function safeRoute(val) {
  return ALLOWED_ROUTES.has(val) ? val : "other";
}

function safeDevice(val) {
  return ALLOWED_DEVICES.has(val) ? val : "desktop";
}

function safeEndpoint(val) {
  return ALLOWED_ENDPOINT_TEMPLATES.has(val) ? val : "/api/other";
}

export async function POST(request) {
  const isSynthetic = isAuthorizedSynthetic(request);
  const trafficType = isSynthetic ? "synthetic" : "real";

  if (!isSynthetic) {
    const ip = extractIp(request);
    if (!allowIp(ip)) {
      return NextResponse.json({ error: "rate_limit_exceeded" }, { status: 429 });
    }
  }

  const contentLength = Number(request.headers.get("content-length") || "0");
  if (contentLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "payload_too_large" }, { status: 413 });
  }

  let rawText;
  try {
    rawText = await request.text();
  } catch {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }

  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "payload_too_large" }, { status: 413 });
  }

  let body;
  try {
    body = JSON.parse(rawText);
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  if (!body || !Array.isArray(body.items) || body.items.length === 0) {
    return new NextResponse(null, { status: 204 });
  }

  const items = body.items.slice(0, MAX_ITEMS_PER_BATCH);
  const instruments = getRumInstruments();
  const spansToExport = [];
  const logsToExport = [];

  for (const item of items) {
    if (!item || typeof item !== "object") continue;

    const route = safeRoute(item.route);
    const device = safeDevice(item.device);
    const traceId = typeof item.traceId === "string" && HEX_32.test(item.traceId) ? item.traceId : "";
    const spanId = typeof item.spanId === "string" && HEX_16.test(item.spanId) ? item.spanId : "";
    const ts = finiteNumber(item.ts, 1700000000000, Date.now() + 60000) || Date.now();

    const baseLabels = {
      "route.template": route,
      "traffic.type": trafficType,
      "device.class": device,
    };

    switch (item.type) {
      case "cwv": {
        if (!ALLOWED_CWV.has(item.metric)) break;
        const rating = ALLOWED_RATINGS.has(item.rating) ? item.rating : "poor";
        const maxVal = item.metric === "CLS" ? 10 : 120000;
        const val = finiteNumber(item.value, 0, maxVal);
        if (val === null) break;

        instruments.cwvSamplesTotal.add(1, {
          ...baseLabels,
          "cwv.metric": item.metric,
          "cwv.rating": rating,
        });

        if (item.metric === "LCP") {
          instruments.lcpMs.record(val, baseLabels);
          const sub = item.subparts || {};
          for (const [k, keyName] of [
            ["ttfb", "ttfb"],
            ["resource_load_delay", "resource_load_delay"],
            ["resource_load_duration", "resource_load_duration"],
            ["element_render_delay", "element_render_delay"],
          ]) {
            const sv = finiteNumber(sub[k], 0, 120000);
            if (sv !== null) {
              instruments.lcpSubpartMs.record(sv, { ...baseLabels, subpart: keyName });
            }
          }
        } else if (item.metric === "INP") {
          instruments.inpMs.record(val, baseLabels);
          const sub = item.subparts || {};
          for (const [k, keyName] of [
            ["input_delay", "input_delay"],
            ["processing", "processing"],
            ["presentation", "presentation"],
          ]) {
            const sv = finiteNumber(sub[k], 0, 60000);
            if (sv !== null) {
              instruments.inpSubpartMs.record(sv, { ...baseLabels, subpart: keyName });
            }
          }
        } else if (item.metric === "CLS") {
          instruments.cls.record(val, baseLabels);
        } else if (item.metric === "TTFB") {
          instruments.ttfbMs.record(val, baseLabels);
        } else if (item.metric === "FCP") {
          instruments.fcpMs.record(val, baseLabels);
        }

        // High-cardinality CWV attribution (exact DOM selector, sub-parts) goes to Logs (Loki)
        const targetSelector = sanitizeSelector(item.target);
        if (item.metric === "LCP" || item.metric === "CLS" || item.metric === "INP") {
          logsToExport.push({
            timestampMs: ts,
            severityNumber: rating === "poor" ? 13 : 9,
            severityText: rating === "poor" ? "WARN" : "INFO",
            body: `cwv.${item.metric.toLowerCase()} route=${route} value=${val} rating=${rating} target=${targetSelector || "unknown"}`,
            traceId,
            spanId,
            attributes: {
              ...baseLabels,
              "event.name": "rum.cwv_attribution",
              "cwv.metric": item.metric,
              "cwv.value": val,
              "cwv.rating": rating,
              "cwv.target_selector": targetSelector || "unknown",
              "cwv.interaction_type":
                typeof item.interactionType === "string"
                  ? item.interactionType.replace(/[^a-z_-]/gi, "").slice(0, 24)
                  : "",
            },
          });
        }
        break;
      }

      case "hydration": {
        const ms = finiteNumber(item.durationMs, 0, 60000);
        if (ms !== null) {
          instruments.hydrationMs.record(ms, baseLabels);
        }
        break;
      }

      case "loaf": {
        const count = finiteNumber(item.count, 1, 500);
        const blockingMs = finiteNumber(item.blockingMs, 0, 60000);
        if (count !== null) {
          instruments.longTasksTotal.add(Math.round(count), baseLabels);
        }
        if (blockingMs !== null && blockingMs > 0) {
          instruments.blockingTimeMs.record(blockingMs, baseLabels);
        }
        break;
      }

      case "funnel": {
        if (!ALLOWED_FUNNEL_EVENTS.has(item.event)) break;
        instruments.funnelEventsTotal.add(1, {
          ...baseLabels,
          "funnel.event": item.event,
        });
        break;
      }

      case "error": {
        const kind = ALLOWED_ERROR_KINDS.has(item.kind) ? item.kind : "js";
        instruments.errorsTotal.add(1, {
          ...baseLabels,
          "error.kind": kind,
        });
        logsToExport.push({
          timestampMs: ts,
          severityNumber: 17,
          severityText: "ERROR",
          body: `frontend.error kind=${kind} route=${route} msg=${sanitizeMessage(item.message)}`,
          traceId,
          spanId,
          attributes: {
            ...baseLabels,
            "event.name": "rum.error",
            "error.kind": kind,
            "error.message": sanitizeMessage(item.message),
          },
        });
        break;
      }

      case "client_span": {
        const startMs = finiteNumber(item.startMs, 1700000000000, Date.now() + 60000);
        const endMs = finiteNumber(item.endMs, 1700000000000, Date.now() + 60000);
        if (startMs === null || endMs === null || endMs < startMs) break;
        if (!traceId || !spanId) break;

        const parentSpanId =
          typeof item.parentSpanId === "string" && HEX_16.test(item.parentSpanId)
            ? item.parentSpanId
            : "";
        const durationMs = endMs - startMs;

        if (item.spanKind === "page_view") {
          spansToExport.push({
            traceId,
            spanId,
            parentSpanId: "",
            name: `browser.page_view ${route}`,
            kind: 1, // INTERNAL
            startTimeMs: startMs,
            endTimeMs: endMs,
            isError: false,
            attributes: {
              ...baseLabels,
              "url.path": typeof item.path === "string" ? item.path.slice(0, 120) : "/",
            },
          });
        } else {
          const endpoint = safeEndpoint(item.endpoint);
          const method =
            typeof item.method === "string" &&
            ["GET", "POST", "PATCH", "PUT", "DELETE"].includes(item.method.toUpperCase())
              ? item.method.toUpperCase()
              : "GET";
          const status = finiteNumber(item.status, 0, 599) ?? 0;
          const bytes = finiteNumber(item.bytes, 0, 5 * 1024 * 1024) ?? 0;
          const overlapping = Boolean(item.overlapping);

          const fetchLabels = {
            ...baseLabels,
            "http.request.method": method,
            "http.route": endpoint,
          };

          instruments.clientFetchDurationMs.record(durationMs, fetchLabels);
          if (bytes > 0) {
            instruments.clientFetchBytes.record(bytes, fetchLabels);
          }
          if (overlapping) {
            instruments.clientFetchOverlappingTotal.add(1, fetchLabels);
          }

          spansToExport.push({
            traceId,
            spanId,
            parentSpanId,
            name: `${method} ${endpoint}`,
            kind: 3, // CLIENT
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
        break;
      }

      default:
        break;
    }
  }

  // Forward browser spans and attribution/error logs to OTel Collector in parallel
  if (spansToExport.length > 0 || logsToExport.length > 0) {
    await Promise.all([
      exportBrowserSpans(spansToExport),
      exportBrowserLogs(logsToExport),
    ]);
  }

  return new NextResponse(null, { status: 204 });
}
