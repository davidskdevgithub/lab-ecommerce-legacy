// Browser performance & error observers (web-vitals/attribution, LoAF/longtask, hydration, errors).
import { normalizeRating, sanitizeSelector } from "./contract.ts";
import type { RumClientItem, RumErrorKind } from "./contract.ts";

export type RumEmitter = (item: RumClientItem) => void;
export type RumErrorCallback = (kind: RumErrorKind, message: string) => void;

export interface LongFrameTracker {
  start: () => void;
  drain: (emit: RumEmitter) => void;
}

const round1 = (n: number | undefined): number => Math.round((n || 0) * 10) / 10;
const round4 = (n: number | undefined): number =>
  Math.round((n || 0) * 10000) / 10000;

export function measureHydration(emit: RumEmitter): void {
  try {
    const nav = performance.getEntriesByType("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined;
    const durationMs = nav
      ? Math.max(0, Math.round(performance.now() - (nav.domInteractive || 0)))
      : Math.round(performance.now());
    emit({ type: "hydration", durationMs });
  } catch {}
}

export function createLongFrameTracker(): LongFrameTracker {
  let stats = { count: 0, blockingMs: 0 };

  function start(): void {
    try {
      const supported = PerformanceObserver.supportedEntryTypes || [];
      const entryType = ["long-animation-frame", "longtask"].find((t) =>
        supported.includes(t)
      );
      if (!entryType) return;

      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.duration > 50) {
            stats.count += 1;
            stats.blockingMs += entry.duration - 50;
          }
        }
      }).observe({ type: entryType, buffered: true });
    } catch {}
  }

  function drain(emit: RumEmitter): void {
    if (stats.count <= 0) return;
    emit({
      type: "loaf",
      count: stats.count,
      blockingMs: Math.round(stats.blockingMs),
    });
    stats = { count: 0, blockingMs: 0 };
  }

  return { start, drain };
}

export function observeGlobalErrors(onError: RumErrorCallback): void {
  window.addEventListener("error", (event) => {
    onError("js", event.message || "window.error");
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason: unknown = event.reason;
    const message =
      reason instanceof Error
        ? reason.message
        : String(reason || "unhandledrejection");
    onError("unhandled_rejection", message);
  });
}

export function observeWebVitals(emit: RumEmitter): void {
  // Dynamically loaded after hydration to keep First Load JS untouched
  import("web-vitals/attribution")
    .then(({ onLCP, onCLS, onINP, onTTFB, onFCP }) => {
      onLCP((metric) => {
        const attr = metric.attribution;
        emit({
          type: "cwv",
          metric: "LCP",
          value: round1(metric.value),
          rating: normalizeRating(metric.rating),
          target: sanitizeSelector(attr?.element),
          subparts: {
            ttfb: round1(attr?.timeToFirstByte),
            resource_load_delay: round1(attr?.resourceLoadDelay),
            resource_load_duration: round1(attr?.resourceLoadDuration),
            element_render_delay: round1(attr?.elementRenderDelay),
          },
        });
      });

      onCLS((metric) => {
        const attr = metric.attribution;
        emit({
          type: "cwv",
          metric: "CLS",
          value: round4(metric.value),
          rating: normalizeRating(metric.rating),
          target: sanitizeSelector(attr?.largestShiftTarget),
        });
      });

      onINP((metric) => {
        const attr = metric.attribution;
        emit({
          type: "cwv",
          metric: "INP",
          value: round1(metric.value),
          rating: normalizeRating(metric.rating),
          target: sanitizeSelector(attr?.interactionTarget),
          interactionType: attr?.interactionType || "",
          subparts: {
            input_delay: round1(attr?.inputDelay),
            processing: round1(attr?.processingDuration),
            presentation: round1(attr?.presentationDelay),
          },
        });
      });

      onTTFB((metric) => {
        emit({
          type: "cwv",
          metric: "TTFB",
          value: round1(metric.value),
          rating: normalizeRating(metric.rating),
        });
      });

      onFCP((metric) => {
        emit({
          type: "cwv",
          metric: "FCP",
          value: round1(metric.value),
          rating: normalizeRating(metric.rating),
        });
      });
    })
    .catch(() => {});
}
