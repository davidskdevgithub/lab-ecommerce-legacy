// Lightweight First-Party Browser RUM (~3 KB gzipped with web-vitals/attribution)
// - Captures CWV + attribution (LCP 4 sub-parts, CLS shift target, INP delay breakdown)
// - Captures hydration timing, Long Animation Frames / Long Tasks, JS errors, funnel events
// - Propagates W3C traceparent on clientApiFetch so browser waterfalls correlate to Go + Postgres

const FLUSH_INTERVAL_MS = 3000;
const MAX_QUEUE_SIZE = 25;

let initialized = false;
let queue = [];
let flushTimer = null;

let currentPage = {
  traceId: "",
  spanId: "",
  route: "other",
  path: "/",
  startMs: 0,
  emittedRootSpan: false,
};

let loafStats = {
  count: 0,
  blockingMs: 0,
};

const inflightByEndpoint = new Map();

function randomHex(byteLength) {
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    const bytes = new Uint8Array(byteLength);
    crypto.getRandomValues(bytes);
    let hex = "";
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, "0");
    }
    return hex;
  }
  let hex = "";
  for (let i = 0; i < byteLength * 2; i++) {
    hex += Math.floor(Math.random() * 16).toString(16);
  }
  return hex;
}

export function normalizeRouteTemplate(pathname) {
  if (!pathname || pathname === "/") return "home";
  if (pathname === "/shop" || pathname.startsWith("/shop/")) return "plp";
  if (pathname === "/search" || pathname.startsWith("/search/")) return "search";
  if (pathname.startsWith("/products/")) return "pdp";
  if (pathname === "/checkout" || pathname.startsWith("/checkout/")) return "checkout";
  return "other";
}

export function normalizeApiEndpoint(path) {
  const clean = (path || "").split("?")[0];
  if (clean === "/api/banners") return "/api/banners";
  if (clean === "/api/categories") return "/api/categories";
  if (clean === "/api/products") return "/api/products";
  if (clean === "/api/search") return "/api/search";
  if (clean === "/api/cart") return "/api/cart";
  if (clean === "/api/cart/items") return "/api/cart/items";
  if (clean === "/api/cart/promo") return "/api/cart/promo";
  if (clean === "/api/checkout") return "/api/checkout";
  if (/^\/api\/cart\/items\/[^/]+$/.test(clean)) return "/api/cart/items/{itemId}";
  if (/^\/api\/products\/[^/]+\/variants$/.test(clean)) return "/api/products/{id}/variants";
  if (/^\/api\/products\/[^/]+\/inventory$/.test(clean)) return "/api/products/{id}/inventory";
  if (/^\/api\/products\/[^/]+\/reviews$/.test(clean)) return "/api/products/{id}/reviews";
  if (/^\/api\/products\/[^/]+\/recommendations$/.test(clean)) {
    return "/api/products/{id}/recommendations";
  }
  if (/^\/api\/products\/[^/]+$/.test(clean)) return "/api/products/{slug}";
  return "/api/other";
}

function getDeviceClass() {
  if (typeof window === "undefined") return "desktop";
  return window.innerWidth < 768 ? "mobile" : "desktop";
}

function sanitizeSelector(raw) {
  if (!raw || typeof raw !== "string") return "";
  return raw
    .replace(/[^a-zA-Z0-9_#.\- >:]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

function normalizeRating(rating) {
  if (rating === "good") return "good";
  if (rating === "needs-improvement" || rating === "needs_improvement") {
    return "needs_improvement";
  }
  return "poor";
}

function ensurePageContext() {
  if (!currentPage.traceId) {
    const pathname = typeof window !== "undefined" ? window.location.pathname : "/";
    currentPage = {
      traceId: randomHex(16),
      spanId: randomHex(8),
      route: normalizeRouteTemplate(pathname),
      path: pathname.slice(0, 120),
      startMs: Date.now(),
      emittedRootSpan: false,
    };
  }
  return currentPage;
}

function enqueue(item) {
  if (typeof window === "undefined") return;
  const page = ensurePageContext();
  queue.push({
    ...item,
    route: item.route || page.route,
    device: getDeviceClass(),
    traceId: item.traceId || page.traceId,
    spanId: item.spanId || page.spanId,
    ts: item.ts || Date.now(),
  });
  if (queue.length >= MAX_QUEUE_SIZE) {
    flushRumQueue(false);
  }
}

function flushLoafSummary() {
  if (loafStats.count <= 0) return;
  enqueue({
    type: "loaf",
    count: loafStats.count,
    blockingMs: Math.round(loafStats.blockingMs),
  });
  loafStats = { count: 0, blockingMs: 0 };
}

function emitCurrentPageRootSpan() {
  if (!currentPage.traceId || currentPage.emittedRootSpan) return;
  const endMs = Math.max(Date.now(), currentPage.startMs + 1);
  currentPage.emittedRootSpan = true;
  enqueue({
    type: "client_span",
    spanKind: "page_view",
    traceId: currentPage.traceId,
    spanId: currentPage.spanId,
    route: currentPage.route,
    path: currentPage.path,
    startMs: currentPage.startMs,
    endMs,
  });
}

export function flushRumQueue(isUnloading = false) {
  if (typeof window === "undefined") return;
  if (isUnloading) {
    flushLoafSummary();
    emitCurrentPageRootSpan();
  }
  if (queue.length === 0) return;

  const batch = queue.splice(0, 40);
  const payload = JSON.stringify({ items: batch });

  try {
    if (isUnloading && typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      const blob = new Blob([payload], { type: "application/json" });
      if (navigator.sendBeacon("/api/rum", blob)) {
        return;
      }
    }
    fetch("/api/rum", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Never surface telemetry errors to users or console
  }
}

export function onRouteNavigation(pathname) {
  if (typeof window === "undefined") return;
  const nextPath = pathname || "/";

  if (currentPage.traceId && currentPage.path !== nextPath) {
    flushLoafSummary();
    emitCurrentPageRootSpan();
    flushRumQueue(false);
    currentPage = {
      traceId: randomHex(16),
      spanId: randomHex(8),
      route: normalizeRouteTemplate(nextPath),
      path: nextPath.slice(0, 120),
      startMs: Date.now(),
      emittedRootSpan: false,
    };
  } else {
    ensurePageContext();
  }

  trackFunnelEvent("page_view");
}

export function trackFunnelEvent(eventName) {
  if (typeof window === "undefined") return;
  enqueue({
    type: "funnel",
    event: eventName,
  });
}

export function trackFrontendError(kind, message) {
  if (typeof window === "undefined") return;
  enqueue({
    type: "error",
    kind,
    message: String(message || "unknown_error").slice(0, 200),
  });
}

export function beginClientFetchSpan(path, method = "GET") {
  const page = ensurePageContext();
  const endpoint = normalizeApiEndpoint(path);
  const spanId = randomHex(8);
  const traceparent = `00-${page.traceId}-${spanId}-01`;

  const activeCount = (inflightByEndpoint.get(endpoint) || 0) + 1;
  inflightByEndpoint.set(endpoint, activeCount);

  return {
    traceId: page.traceId,
    parentSpanId: page.spanId,
    spanId,
    route: page.route,
    endpoint,
    method: (method || "GET").toUpperCase(),
    traceparent,
    startMs: Date.now(),
    overlapping: activeCount > 1,
  };
}

export function endClientFetchSpan(spanCtx, status, bytes = 0, errorMessage = "") {
  if (!spanCtx) return;
  const prev = inflightByEndpoint.get(spanCtx.endpoint) || 1;
  if (prev <= 1) {
    inflightByEndpoint.delete(spanCtx.endpoint);
  } else {
    inflightByEndpoint.set(spanCtx.endpoint, prev - 1);
  }

  const endMs = Math.max(Date.now(), spanCtx.startMs + 1);
  enqueue({
    type: "client_span",
    spanKind: "fetch",
    traceId: spanCtx.traceId,
    spanId: spanCtx.spanId,
    parentSpanId: spanCtx.parentSpanId,
    route: spanCtx.route,
    endpoint: spanCtx.endpoint,
    method: spanCtx.method,
    startMs: spanCtx.startMs,
    endMs,
    status,
    bytes,
    overlapping: spanCtx.overlapping,
  });

  if (status === 0 || status >= 500) {
    trackFrontendError("fetch", `${spanCtx.method} ${spanCtx.endpoint} failed (${status}): ${errorMessage}`);
  }
}

export function initRum() {
  if (typeof window === "undefined" || initialized) return;
  initialized = true;
  ensurePageContext();

  // Measure initial hydration duration from navigation start / domInteractive
  try {
    const nav = performance.getEntriesByType("navigation")[0];
    const hydrationMs = nav
      ? Math.max(0, Math.round(performance.now() - (nav.domInteractive || 0)))
      : Math.round(performance.now());
    enqueue({
      type: "hydration",
      durationMs: hydrationMs,
    });
  } catch {}

  // Observe Long Animation Frames (LoAF) with fallback to longtask
  try {
    const supported = PerformanceObserver.supportedEntryTypes || [];
    if (supported.includes("long-animation-frame")) {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.duration > 50) {
            loafStats.count += 1;
            loafStats.blockingMs += entry.duration - 50;
          }
        }
      }).observe({ type: "long-animation-frame", buffered: true });
    } else if (supported.includes("longtask")) {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.duration > 50) {
            loafStats.count += 1;
            loafStats.blockingMs += entry.duration - 50;
          }
        }
      }).observe({ type: "longtask", buffered: true });
    }
  } catch {}

  // Global JS error listeners
  window.addEventListener("error", (event) => {
    trackFrontendError("js", event.message || "window.error");
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    const msg = reason instanceof Error ? reason.message : String(reason || "unhandledrejection");
    trackFrontendError("unhandled_rejection", msg);
  });

  // Load web-vitals/attribution asynchronously so it never blocks rendering
  import("web-vitals/attribution")
    .then(({ onLCP, onCLS, onINP, onTTFB, onFCP }) => {
      onLCP((metric) => {
        const attr = metric.attribution || {};
        enqueue({
          type: "cwv",
          metric: "LCP",
          value: Math.round(metric.value * 10) / 10,
          rating: normalizeRating(metric.rating),
          target: sanitizeSelector(attr.element),
          subparts: {
            ttfb: Math.round((attr.timeToFirstByte || 0) * 10) / 10,
            resource_load_delay: Math.round((attr.resourceLoadDelay || 0) * 10) / 10,
            resource_load_duration: Math.round((attr.resourceLoadDuration || 0) * 10) / 10,
            element_render_delay: Math.round((attr.elementRenderDelay || 0) * 10) / 10,
          },
        });
      });

      onCLS((metric) => {
        const attr = metric.attribution || {};
        enqueue({
          type: "cwv",
          metric: "CLS",
          value: Math.round(metric.value * 10000) / 10000,
          rating: normalizeRating(metric.rating),
          target: sanitizeSelector(attr.largestShiftTarget),
        });
      });

      onINP((metric) => {
        const attr = metric.attribution || {};
        enqueue({
          type: "cwv",
          metric: "INP",
          value: Math.round(metric.value * 10) / 10,
          rating: normalizeRating(metric.rating),
          target: sanitizeSelector(attr.interactionTarget),
          interactionType: attr.interactionType || "",
          subparts: {
            input_delay: Math.round((attr.inputDelay || 0) * 10) / 10,
            processing: Math.round((attr.processingDuration || 0) * 10) / 10,
            presentation: Math.round((attr.presentationDelay || 0) * 10) / 10,
          },
        });
      });

      onTTFB((metric) => {
        enqueue({
          type: "cwv",
          metric: "TTFB",
          value: Math.round(metric.value * 10) / 10,
          rating: normalizeRating(metric.rating),
        });
      });

      onFCP((metric) => {
        enqueue({
          type: "cwv",
          metric: "FCP",
          value: Math.round(metric.value * 10) / 10,
          rating: normalizeRating(metric.rating),
        });
      });
    })
    .catch(() => {});

  flushTimer = window.setInterval(() => {
    flushLoafSummary();
    flushRumQueue(false);
  }, FLUSH_INTERVAL_MS);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushRumQueue(true);
    }
  });
  window.addEventListener("pagehide", () => {
    flushRumQueue(true);
  });
}
