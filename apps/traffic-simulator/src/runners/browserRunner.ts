import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type {
  BrowserIterationResult,
  BrowserRunOptions,
  BrowserRunSummary,
  BrowserScenario,
  BrowserStepAggregate,
  BrowserStepSample,
  DeviceProfile,
  NetworkProfile,
  SimulatorConfig,
} from "../types.ts";
import { summarizeNumbers } from "../stats.ts";

const NETWORK_PRESETS: Record<
  Exclude<NetworkProfile, "none">,
  { offline: boolean; downloadThroughput: number; uploadThroughput: number; latency: number }
> = {
  "4g": {
    offline: false,
    downloadThroughput: Math.floor((4.0 * 1024 * 1024) / 8), // Fast 4G (~4 Mbps)
    uploadThroughput: Math.floor((1.5 * 1024 * 1024) / 8),
    latency: 80,
  },
  "slow-4g": {
    offline: false,
    downloadThroughput: Math.floor((1.6 * 1024 * 1024) / 8), // Slow 4G (~1.6 Mbps)
    uploadThroughput: Math.floor((750 * 1024) / 8),
    latency: 150,
  },
};

const DEVICE_PRESETS: Record<
  DeviceProfile,
  { viewport: { width: number; height: number }; isMobile: boolean; hasTouch: boolean }
> = {
  desktop: {
    viewport: { width: 1366, height: 860 },
    isMobile: false,
    hasTouch: false,
  },
  mobile: {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  },
};

// Standards-aligned CWV observer injected before document scripts:
// - CLS uses W3C/Google session windows (max 1s gap, max 5s duration)
// - INP groups by interactionId and computes p98 (exact web-vitals heuristic)
// - TTFB uses nav.responseStart - nav.startTime (W3C Navigation Timing)
const CWV_INIT_SCRIPT = `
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

interface StepTracker {
  transferBytes: number;
  requestCount: number;
  consoleErrors: string[];
  pageErrors: string[];
  httpErrors: number;
  pendingReads: Promise<void>[];
}

function createEmptyTracker(): StepTracker {
  return {
    transferBytes: 0,
    requestCount: 0,
    consoleErrors: [],
    pageErrors: [],
    httpErrors: 0,
    pendingReads: [],
  };
}

async function readPageVitals(
  page: Page,
  isDocumentNavigation: boolean
): Promise<{
  ttfb: number | null;
  lcp: number | null;
  cls: number;
  inp: number | null;
}> {
  return page.evaluate((includeDocVitals) => {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    const ttfb =
      includeDocVitals && nav ? Math.max(0, nav.responseStart - nav.startTime) : null;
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
        // W3C / web-vitals INP p98 heuristic: drop 1 outlier per 50 interactions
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

async function resetInPageMetrics(page: Page): Promise<void> {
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

async function runSingleIteration(
  browser: Browser,
  cfg: SimulatorConfig,
  iteration: number,
  storefrontUrl: string,
  networkProfile: NetworkProfile,
  cpuSlowdownRate: number,
  device: DeviceProfile,
  scenario: BrowserScenario,
  completeCheckout: boolean,
  signal?: AbortSignal
): Promise<BrowserIterationResult> {
  const iterStart = performance.now();
  const steps: BrowserStepSample[] = [];
  let context: BrowserContext | null = null;
  let orderNumber: string | undefined;

  const onAbort = () => {
    if (context) {
      context.close().catch(() => {});
    }
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    if (signal?.aborted) {
      throw new Error("Run cancelled before iteration started");
    }

    const preset = DEVICE_PRESETS[device];
    context = await browser.newContext({
      viewport: preset.viewport,
      isMobile: preset.isMobile,
      hasTouch: preset.hasTouch,
    });

    // Security: attach x-synthetic-traffic-key ONLY to our configured trusted origins
    // (never to arbitrary user-supplied hosts or third-party domains like Google Fonts)
    const trustedOrigins = new Set<string>();
    try {
      trustedOrigins.add(new URL(cfg.storefrontUrl).origin);
    } catch {}
    try {
      trustedOrigins.add(new URL(cfg.apiUrl).origin);
    } catch {}

    await context.route("**/*", async (route) => {
      const req = route.request();
      try {
        const origin = new URL(req.url()).origin;
        if (trustedOrigins.has(origin)) {
          await route.continue({
            headers: {
              ...req.headers(),
              "x-synthetic-traffic-key": cfg.syntheticTrafficKey,
            },
          });
          return;
        }
      } catch {}
      await route.continue();
    });

    await context.addInitScript(CWV_INIT_SCRIPT);

    const page = await context.newPage();
    page.setDefaultTimeout(35000);

    // Apply CDP throttling (network + CPU) for realistic CWV measurements
    const cdp = await context.newCDPSession(page);
    if (networkProfile !== "none") {
      await cdp.send("Network.enable");
      await cdp.send("Network.emulateNetworkConditions", NETWORK_PRESETS[networkProfile]);
    }
    if (cpuSlowdownRate > 1) {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpuSlowdownRate });
    }

    let tracker = createEmptyTracker();
    page.on("response", (res) => {
      // Exclude first-party RUM beacons so v0 baseline request/byte counts stay comparable
      try {
        if (new URL(res.url()).pathname === "/api/rum") {
          return;
        }
      } catch {}

      const currentTracker = tracker;
      currentTracker.requestCount++;
      if (res.status() >= 400) {
        currentTracker.httpErrors++;
      }

      const lenHeader = res.headers()["content-length"];
      if (lenHeader) {
        const parsed = Number.parseInt(lenHeader, 10);
        if (Number.isFinite(parsed) && parsed > 0) {
          currentTracker.transferBytes += parsed;
          return;
        }
      }

      const readPromise = res
        .body()
        .then((body) => {
          currentTracker.transferBytes += body.byteLength;
        })
        .catch(() => {
          // Ignore streaming/aborted responses
        });
      currentTracker.pendingReads.push(readPromise);
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        tracker.consoleErrors.push(msg.text());
      }
    });
    page.on("pageerror", (err) => {
      tracker.pageErrors.push(err.message);
    });

    async function captureStep(
      stepName: BrowserStepSample["step"],
      isDocumentNavigation: boolean,
      fn: () => Promise<void>
    ): Promise<void> {
      if (signal?.aborted) {
        throw new Error("Run cancelled");
      }
      tracker = createEmptyTracker();
      const t0 = performance.now();
      await fn();
      // Give PerformanceObserver a brief tick to flush paint/event entries
      await page.waitForTimeout(200);
      // Wait for all async response.body() byte reads before snapshotting metrics
      if (tracker.pendingReads.length > 0) {
        await Promise.allSettled(tracker.pendingReads);
      }
      const vitals = await readPageVitals(page, isDocumentNavigation);
      steps.push({
        step: stepName,
        url: page.url(),
        duration_ms: Math.round(performance.now() - t0),
        ttfb_ms: vitals.ttfb,
        lcp_ms: vitals.lcp,
        cls: vitals.cls,
        inp_ms: vitals.inp,
        transfer_bytes: tracker.transferBytes,
        request_count: tracker.requestCount,
        console_errors: [...tracker.consoleErrors],
        page_errors: [...tracker.pageErrors],
        http_errors: tracker.httpErrors,
      });
    }

    if (scenario === "edge-cases") {
      // Edge-cases scenario: client-side Link nav (PLP -> PDP), invalid promo (4xx),
      // cart item removal, zero-results search, and empty checkout.
      await captureStep("home", true, async () => {
        await page.goto(storefrontUrl + "/", { waitUntil: "load" });
        await page.locator(".promo-top-bar").waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
      });

      await captureStep("plp", true, async () => {
        await page.goto(storefrontUrl + "/shop", { waitUntil: "load" });
        await page.locator(".filter-chip", { hasText: "Light Roast" }).click();
        await page.locator(".product-card").first().waitFor({ state: "visible", timeout: 10000 });
      });

      // Navigate PLP -> PDP via real client-side click (SPA transition)
      // On narrow mobile viewports v0's sticky header/sidebar can overlap cards after scroll, so center & force-click.
      await captureStep("pdp", false, async () => {
        await resetInPageMetrics(page);
        const firstCard = page.locator(".product-card .product-card-name").first();
        await firstCard.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await firstCard.click({ force: true });
        await page.waitForURL("**/products/**", { timeout: 12000 });
        await page.locator(".inventory-strip").waitFor({ state: "visible", timeout: 15000 }).catch(() => {});
        const addBtn = page.locator(".btn-primary", { hasText: "Add to Bag" });
        await addBtn.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await addBtn.click({ force: true });
        await page.locator(".sidecart-drawer").waitFor({ state: "visible", timeout: 12000 });
      });

      // Sidecart: test invalid promo code (expected 4xx) + remove item
      await captureStep("sidecart", false, async () => {
        await resetInPageMetrics(page);
        const promoInput = page.locator(".sidecart-foot input");
        await promoInput.fill("INVALID99", { force: true });
        await page.locator(".sidecart-foot button", { hasText: "Apply" }).click({ force: true });
        await page.waitForTimeout(400);
        const removeControl = page.locator(".sidecart-item", { hasText: "×" }).locator("text=×").first();
        if (await removeControl.isVisible().catch(() => false)) {
          await removeControl.click({ force: true });
          await page.waitForTimeout(400);
        }
      });

      // Search with zero results (rapid typing -> overlapping requests + empty state)
      await captureStep("search", true, async () => {
        await page.goto(storefrontUrl + "/search", { waitUntil: "load" });
        const input = page.locator(".search-page-input");
        await input.click();
        await input.pressSequentially("zzzznotacoffee", { delay: 30 });
        await page.waitForTimeout(500);
      });

      // Checkout with empty bag (full document navigation)
      await captureStep("checkout", true, async () => {
        await page.goto(storefrontUrl + "/checkout", { waitUntil: "load" });
        await page.locator("text=Your bag is currently empty").waitFor({ state: "visible", timeout: 8000 }).catch(() => {});
      });
    } else {
      // Default happy-path scenario:
      // 1. HOME (LCP + late PromoBanner CLS + DynamicHomeSections CLS)
      await captureStep("home", true, async () => {
        await page.goto(storefrontUrl + "/", { waitUntil: "load" });
        await page.locator(".promo-top-bar").waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
        await page.locator(".dynamic-roast-banner").waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
      });

      // 2. PLP (Filters & Sort heavy synchronous INP)
      await captureStep("plp", true, async () => {
        await page.goto(storefrontUrl + "/shop", { waitUntil: "load" });
        await page.locator(".promo-top-bar").waitFor({ state: "visible", timeout: 8000 }).catch(() => {});
        await page.locator(".filter-chip", { hasText: "Light Roast" }).click();
        await page.locator(".plp-toolbar select").selectOption("price_asc");
      });

      // 3. SEARCH (Rapid typing -> overlapping un-aborted requests + INP)
      await captureStep("search", true, async () => {
        await page.goto(storefrontUrl + "/search", { waitUntil: "load" });
        const input = page.locator(".search-page-input");
        await input.click();
        await input.pressSequentially("ethiopia", { delay: 30 });
        await page.locator(".product-card").first().waitFor({ state: "visible", timeout: 12000 }).catch(() => {});
        await page.waitForTimeout(450);
      });

      // 4. PDP (5-step client waterfall + variant INP + subscription selection + add to bag)
      await captureStep("pdp", true, async () => {
        await page.goto(storefrontUrl + "/products/ethiopia-yirgacheffe-kochere", { waitUntil: "load" });
        await page.locator(".inventory-strip").waitFor({ state: "visible", timeout: 15000 });
        await page.locator(".review-card").first().waitFor({ state: "visible", timeout: 15000 });
        await page.locator("text=Pair With These Roasts").waitFor({ state: "visible", timeout: 15000 });
        await page.locator(".variant-pill", { hasText: "500g" }).click();
        await page.locator(".variant-pill", { hasText: "Pour-Over (V60)" }).click();
        await page.locator(".purchase-option", { hasText: "Subscribe" }).click();
        await page.locator(".variant-pill", { hasText: "Every 4 weeks" }).click();
        await page.locator(".btn-primary", { hasText: "Add to Bag" }).click();
        await page.locator(".sidecart-drawer").waitFor({ state: "visible", timeout: 12000 });
      });

      // 5. SIDECART (In-page drawer + SPA navigation to checkout; no document LCP/TTFB)
      await captureStep("sidecart", false, async () => {
        await resetInPageMetrics(page);
        const mobileForce = device === "mobile" ? { force: true } : undefined;
        const promoInput = page.locator(".sidecart-foot input");
        await promoInput.fill("FIRST10", mobileForce);
        await page.locator(".sidecart-foot button", { hasText: "Apply" }).click(mobileForce);
        await page.waitForTimeout(400);
        await page.locator(".sidecart-foot .btn-primary", { hasText: "Proceed to Checkout" }).click(mobileForce);
        await page.waitForURL("**/checkout", { timeout: 12000 });
      });

      // 6. CHECKOUT (Arrived via SPA transition; measure interaction/CLS/submit cleanly)
      await captureStep("checkout", false, async () => {
        await resetInPageMetrics(page);
        await page.locator('input[placeholder="Email address *"]').fill(`synthetic-${iteration}@example.com`);
        await page.locator('input[placeholder="Full name *"]').fill(`Synthetic Runner ${iteration}`);
        await page.locator('input[placeholder="Street address *"]').fill("742 Specialty Roastery Way");
        await page.locator('input[placeholder="City *"]').fill("Portland");
        await page.locator('input[placeholder="State / Region"]').fill("OR");
        await page.locator('input[placeholder="Postal code"]').fill("97205");

        if (completeCheckout) {
          await page.locator('button[type="submit"]', { hasText: "Place Order" }).click();
          await page.locator("text=ORDER CONFIRMED").waitFor({ state: "visible", timeout: 15000 });
          const bodyText = await page.locator(".checkout-card").innerText();
          const match = bodyText.match(/RC-\d{8}-\d{4}/);
          if (match) {
            orderNumber = match[0];
          }
        }
      });
    }

    return {
      iteration,
      ok: true,
      order_number: orderNumber,
      total_duration_ms: Math.round(performance.now() - iterStart),
      steps,
    };
  } catch (err) {
    return {
      iteration,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      order_number: orderNumber,
      total_duration_ms: Math.round(performance.now() - iterStart),
      steps,
    };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (context) {
      await context.close().catch(() => {});
    }
  }
}

export async function runBrowserSimulation(
  cfg: SimulatorConfig,
  opts: BrowserRunOptions = {},
  signal?: AbortSignal
): Promise<BrowserRunSummary> {
  const iterations = Math.min(Math.max(1, opts.iterations ?? 2), 20);
  const concurrency = Math.min(
    Math.max(1, opts.concurrency ?? 1),
    Math.max(1, cfg.maxBrowserConcurrency)
  );
  const networkProfile: NetworkProfile = opts.networkProfile ?? "4g";
  const cpuSlowdownRate = Math.min(Math.max(1, opts.cpuSlowdownRate ?? 4), 6);
  const device: DeviceProfile = opts.device ?? "desktop";
  const scenario: BrowserScenario = opts.scenario ?? "happy-path";
  const storefrontUrl = (opts.storefrontUrl || cfg.storefrontUrl).replace(/\/$/, "");
  const completeCheckout = opts.completeCheckout ?? true;

  let browser: Browser | null = null;
  const results: BrowserIterationResult[] = [];
  let nextIter = 1;

  try {
    browser = await chromium.launch({
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--disable-background-networking",
        "--disable-extensions",
      ],
    });

    const activeBrowser = browser;
    async function worker() {
      while (true) {
        if (signal?.aborted) break;
        const iterNum = nextIter++;
        if (iterNum > iterations) break;

        const res = await runSingleIteration(
          activeBrowser,
          cfg,
          iterNum,
          storefrontUrl,
          networkProfile,
          cpuSlowdownRate,
          device,
          scenario,
          completeCheckout,
          signal
        );
        results.push(res);
      }
    }

    const workerCount = Math.min(concurrency, iterations);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
  }

  results.sort((a, b) => a.iteration - b.iteration);

  const allSteps = results.flatMap((r) => r.steps);
  const stepNames = [...new Set(allSteps.map((s) => s.step))];
  const byStep: Record<string, BrowserStepAggregate> = {};

  for (const name of stepNames) {
    const group = allSteps.filter((s) => s.step === name);
    byStep[name] = {
      duration_ms: summarizeNumbers(group.map((s) => s.duration_ms), 1),
      ttfb_ms: summarizeNumbers(group.map((s) => s.ttfb_ms), 1),
      lcp_ms: summarizeNumbers(group.map((s) => s.lcp_ms), 1),
      cls: summarizeNumbers(group.map((s) => s.cls), 4),
      inp_ms: summarizeNumbers(group.map((s) => s.inp_ms), 1),
      transfer_bytes: summarizeNumbers(group.map((s) => s.transfer_bytes), 0),
      request_count: summarizeNumbers(group.map((s) => s.request_count), 1),
      console_errors_total: group.reduce((acc, s) => acc + s.console_errors.length, 0),
      page_errors_total: group.reduce((acc, s) => acc + s.page_errors.length, 0),
      http_errors_total: group.reduce((acc, s) => acc + s.http_errors, 0),
    };
  }

  const ordersCreated = results
    .map((r) => r.order_number)
    .filter((v): v is string => Boolean(v));

  return {
    iterations_requested: iterations,
    iterations_succeeded: results.filter((r) => r.ok).length,
    iterations_failed: results.filter((r) => !r.ok).length,
    concurrency,
    network_profile: networkProfile,
    cpu_slowdown_rate: cpuSlowdownRate,
    device,
    scenario,
    orders_created: ordersCreated,
    overall: {
      journey_duration_ms: summarizeNumbers(results.map((r) => r.total_duration_ms), 1),
      ttfb_ms: summarizeNumbers(allSteps.map((s) => s.ttfb_ms), 1),
      lcp_ms: summarizeNumbers(allSteps.map((s) => s.lcp_ms), 1),
      cls: summarizeNumbers(allSteps.map((s) => s.cls), 4),
      inp_ms: summarizeNumbers(allSteps.map((s) => s.inp_ms), 1),
      transfer_bytes_per_journey: summarizeNumbers(
        results.map((r) => r.steps.reduce((acc, s) => acc + s.transfer_bytes, 0)),
        0
      ),
      requests_per_journey: summarizeNumbers(
        results.map((r) => r.steps.reduce((acc, s) => acc + s.request_count, 0)),
        1
      ),
      console_errors_total: allSteps.reduce((acc, s) => acc + s.console_errors.length, 0),
      page_errors_total: allSteps.reduce((acc, s) => acc + s.page_errors.length, 0),
      http_errors_total: allSteps.reduce((acc, s) => acc + s.http_errors, 0),
    },
    by_step: byStep,
    iterations: results,
  };
}
