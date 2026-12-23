import type { Page } from "playwright";

// Standards-aligned CWV observer injected before document scripts:
// - CLS uses W3C/Google session windows (max 1s gap, max 5s duration)
// - INP groups by interactionId and computes p98 (exact web-vitals heuristic)
// - TTFB uses nav.responseStart - nav.startTime (W3C Navigation Timing)
export const CWV_INIT_SCRIPT = `
(() => {
  window.__cwv = {
    lcp: null,
    clsMaxWindow: 0,
    clsCurrentWindow: 0,
    clsFirstShift: 0,
    clsPrevShift: 0,
    interactionsById: {},
  };

  try {
    new PerformanceObserver((list) => {
      const entries = list.getEntries();
      const last = entries[entries.length - 1];
      if (last) {
        window.__cwv.lcp = last.startTime;
      }
    }).observe({ type: "largest-contentful-paint", buffered: true });
  } catch {}

  try {
    new PerformanceObserver((list) => {
      const s = window.__cwv;
      for (const entry of list.getEntries()) {
        if (entry.hadRecentInput) continue;
        const start = entry.startTime;
        if (
          s.clsCurrentWindow === 0 ||
          start - s.clsPrevShift > 1000 ||
          start - s.clsFirstShift > 5000
        ) {
          s.clsFirstShift = start;
          s.clsCurrentWindow = entry.value;
        } else {
          s.clsCurrentWindow += entry.value;
        }
        s.clsPrevShift = start;
        if (s.clsCurrentWindow > s.clsMaxWindow) {
          s.clsMaxWindow = s.clsCurrentWindow;
        }
      }
    }).observe({ type: "layout-shift", buffered: true });
  } catch {}

  try {
    new PerformanceObserver((list) => {
      const byId = window.__cwv.interactionsById;
      for (const entry of list.getEntries()) {
        if (entry.interactionId && entry.interactionId > 0) {
          const prev = byId[entry.interactionId] || 0;
          if (entry.duration > prev) {
            byId[entry.interactionId] = entry.duration;
          }
        }
      }
    }).observe({ type: "event", durationThreshold: 16, buffered: true });
  } catch {}
})();
`;

export interface PageVitalsSnapshot {
  ttfb: number | null;
  lcp: number | null;
  cls: number;
  inp: number | null;
}

export async function readPageVitals(
  page: Page,
  isDocumentNavigation: boolean
): Promise<PageVitalsSnapshot> {
  return page.evaluate((includeDocVitals) => {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    const ttfb = includeDocVitals && nav ? Math.max(0, nav.responseStart - nav.startTime) : null;
    const cwv = (
      window as unknown as {
        __cwv?: {
          lcp: number | null;
          clsMaxWindow: number;
          interactionsById: Record<string, number>;
        };
      }
    ).__cwv;

    let inp: number | null = null;
    if (cwv && cwv.interactionsById) {
      const durations = Object.values(cwv.interactionsById).sort((a, b) => b - a);
      if (durations.length > 0) {
        const idx = Math.min(durations.length - 1, Math.floor(durations.length / 50));
        inp = durations[idx];
      }
    }

    return {
      ttfb: ttfb !== null ? Math.round(ttfb * 10) / 10 : null,
      lcp: includeDocVitals && cwv && cwv.lcp !== null ? Math.round(cwv.lcp * 10) / 10 : null,
      cls: cwv ? Math.round(cwv.clsMaxWindow * 10000) / 10000 : 0,
      inp: inp !== null ? Math.round(inp * 10) / 10 : null,
    };
  }, isDocumentNavigation);
}

export async function resetInPageMetrics(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as {
      __cwv?: {
        clsMaxWindow: number;
        clsCurrentWindow: number;
        clsFirstShift: number;
        clsPrevShift: number;
        interactionsById: Record<string, number>;
      };
    };
    if (w.__cwv) {
      w.__cwv.clsMaxWindow = 0;
      w.__cwv.clsCurrentWindow = 0;
      w.__cwv.clsFirstShift = 0;
      w.__cwv.clsPrevShift = 0;
      w.__cwv.interactionsById = {};
    }
  });
}
