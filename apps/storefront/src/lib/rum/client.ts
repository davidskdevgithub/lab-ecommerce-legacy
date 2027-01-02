// Browser RUM orchestrator: page-view trace context, funnel events, and clientApiFetch spans.
import { normalizeApiEndpoint, normalizeRouteTemplate } from "./contract.ts";
import type {
  DeviceClass,
  FunnelEvent,
  RouteTemplate,
  RumClientItem,
  RumErrorKind,
} from "./contract.ts";
import {
  createLongFrameTracker,
  measureHydration,
  observeGlobalErrors,
  observeWebVitals,
} from "./browserObservers.ts";
import { createRumTransport } from "./transport.ts";

export interface DeviceClassWindow {
  innerWidth?: number;
  visualViewport?: { width?: number } | null;
}

interface PageContext {
  traceId: string;
  spanId: string;
  route: RouteTemplate;
  path: string;
  startMs: number;
  emittedRootSpan: boolean;
}

export interface ClientFetchSpanContext {
  traceId: string;
  parentSpanId: string;
  spanId: string;
  route: RouteTemplate;
  endpoint: string;
  method: string;
  traceparent: string;
  startMs: number;
  overlapping: boolean;
  finished: boolean;
}

let initialized = false;
let currentPage: PageContext | null = null;
const inflightByEndpoint = new Map<string, number>();
const longFrames = createLongFrameTracker();

function randomHex(byteLength: number): string {
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    const bytes = new Uint8Array(byteLength);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return Array.from({ length: byteLength * 2 }, () =>
    Math.floor(Math.random() * 16).toString(16)
  ).join("");
}

export function getDeviceClass(
  win: DeviceClassWindow | undefined = typeof window !== "undefined"
    ? window
    : undefined
): DeviceClass {
  if (!win) return "desktop";
  const innerWidth =
    typeof win.innerWidth === "number" && win.innerWidth > 0
      ? win.innerWidth
      : Infinity;
  const visualWidth =
    typeof win.visualViewport?.width === "number" && win.visualViewport.width > 0
      ? win.visualViewport.width
      : Infinity;
  return Math.min(innerWidth, visualWidth) < 768 ? "mobile" : "desktop";
}

function createPageContext(pathname: string): PageContext {
  return {
    traceId: randomHex(16),
    spanId: randomHex(8),
    route: normalizeRouteTemplate(pathname),
    path: (pathname || "/").slice(0, 120),
    startMs: Date.now(),
    emittedRootSpan: false,
  };
}

function ensurePageContext(): PageContext {
  if (!currentPage) {
    const pathname =
      typeof window !== "undefined" ? window.location.pathname : "/";
    currentPage = createPageContext(pathname);
  }
  return currentPage;
}

const transport = createRumTransport<RumClientItem>({
  onBeforeFlush(isUnloading) {
    longFrames.drain(emit);
    if (isUnloading) {
      emitCurrentPageRootSpan();
    }
  },
});

function emit(item: RumClientItem): void {
  if (typeof window === "undefined") return;
  const page = ensurePageContext();
  transport.enqueue({
    ...item,
    route: item.route || page.route,
    device: getDeviceClass(),
    traceId: item.traceId || page.traceId,
    spanId: item.spanId || page.spanId,
    ts: item.ts || Date.now(),
  });
}

function emitCurrentPageRootSpan(): void {
  if (!currentPage || currentPage.emittedRootSpan) return;
  currentPage.emittedRootSpan = true;
  emit({
    type: "client_span",
    spanKind: "page_view",
    traceId: currentPage.traceId,
    spanId: currentPage.spanId,
    route: currentPage.route,
    path: currentPage.path,
    startMs: currentPage.startMs,
    endMs: Math.max(Date.now(), currentPage.startMs + 1),
  });
}

export function initRum(): void {
  if (typeof window === "undefined" || initialized) return;
  initialized = true;
  ensurePageContext();

  measureHydration(emit);
  longFrames.start();
  observeGlobalErrors(trackFrontendError);
  observeWebVitals(emit);
  transport.start();
}

export function onRouteNavigation(pathname: string): void {
  if (typeof window === "undefined") return;
  const nextPath = pathname || "/";

  if (currentPage && currentPage.path !== nextPath) {
    longFrames.drain(emit);
    emitCurrentPageRootSpan();
    transport.flush(false);
    currentPage = createPageContext(nextPath);
  } else {
    ensurePageContext();
  }

  trackFunnelEvent("page_view");
}

export function trackFunnelEvent(event: FunnelEvent): void {
  if (typeof window === "undefined") return;
  emit({ type: "funnel", event });
}

export function trackFrontendError(kind: RumErrorKind, message: unknown): void {
  if (typeof window === "undefined") return;
  emit({
    type: "error",
    kind,
    message: String(message || "unknown_error").slice(0, 200),
  });
  // Flush immediately so fatal render crashes still report before unmount/teardown
  transport.flush(false);
}

function releaseInflightEndpoint(spanCtx: ClientFetchSpanContext): void {
  const remaining = (inflightByEndpoint.get(spanCtx.endpoint) || 1) - 1;
  if (remaining <= 0) {
    inflightByEndpoint.delete(spanCtx.endpoint);
  } else {
    inflightByEndpoint.set(spanCtx.endpoint, remaining);
  }
}

export function beginClientFetchSpan(
  path: string,
  method = "GET"
): ClientFetchSpanContext {
  const page = ensurePageContext();
  const endpoint = normalizeApiEndpoint(path);
  const spanId = randomHex(8);
  const activeCount = (inflightByEndpoint.get(endpoint) || 0) + 1;
  inflightByEndpoint.set(endpoint, activeCount);

  return {
    traceId: page.traceId,
    parentSpanId: page.spanId,
    spanId,
    route: page.route,
    endpoint,
    method: (method || "GET").toUpperCase(),
    traceparent: `00-${page.traceId}-${spanId}-01`,
    startMs: Date.now(),
    overlapping: activeCount > 1,
    finished: false,
  };
}

export function cancelClientFetchSpan(
  spanCtx: ClientFetchSpanContext | null | undefined
): void {
  if (!spanCtx || spanCtx.finished) return;
  spanCtx.finished = true;
  releaseInflightEndpoint(spanCtx);
}

export function endClientFetchSpan(
  spanCtx: ClientFetchSpanContext | null | undefined,
  status: number,
  bytes = 0,
  errorMessage = ""
): void {
  if (!spanCtx || spanCtx.finished) return;
  spanCtx.finished = true;
  releaseInflightEndpoint(spanCtx);

  emit({
    type: "client_span",
    spanKind: "fetch",
    traceId: spanCtx.traceId,
    spanId: spanCtx.spanId,
    parentSpanId: spanCtx.parentSpanId,
    route: spanCtx.route,
    endpoint: spanCtx.endpoint,
    method: spanCtx.method,
    startMs: spanCtx.startMs,
    endMs: Math.max(Date.now(), spanCtx.startMs + 1),
    status,
    bytes,
    overlapping: spanCtx.overlapping,
  });

  if (status === 0 || status >= 500) {
    trackFrontendError(
      "fetch",
      `${spanCtx.method} ${spanCtx.endpoint} failed (${status}): ${errorMessage}`
    );
  }
}
