import { chromium, type Browser, type BrowserContext } from "playwright";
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
} from "../../types.ts";
import { summarizeNumbers } from "../../stats.ts";
import { CWV_INIT_SCRIPT, readPageVitals } from "./cwvObserver.ts";
import { DEVICE_PRESETS, NETWORK_PRESETS } from "./presets.ts";
import { SCENARIO_RUNNERS } from "./scenarios.ts";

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

function collectTrustedOrigins(cfg: SimulatorConfig): Set<string> {
  const origins = new Set<string>();
  for (const raw of [cfg.storefrontUrl, cfg.apiUrl]) {
    try {
      origins.add(new URL(raw).origin);
    } catch {}
  }
  return origins;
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
    context?.close().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    if (signal?.aborted) throw new Error("Run cancelled before iteration started");

    context = await browser.newContext(DEVICE_PRESETS[device]);
    const trustedOrigins = collectTrustedOrigins(cfg);

    await context.route("**/*", async (route) => {
      const req = route.request();
      try {
        if (trustedOrigins.has(new URL(req.url()).origin)) {
          await route.continue({
            headers: { ...req.headers(), "x-synthetic-traffic-key": cfg.syntheticTrafficKey },
          });
          return;
        }
      } catch {}
      await route.continue();
    });

    await context.addInitScript(CWV_INIT_SCRIPT);
    const page = await context.newPage();
    // Use a tighter action timeout on mobile happy-path so v0's real sticky-header
    // interception bug fails fast and cleanly without wasting 35s of Chromium CPU.
    page.setDefaultTimeout(device === "mobile" && scenario === "happy-path" ? 12000 : 35000);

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
      try {
        if (new URL(res.url()).pathname === "/api/rum") return;
      } catch {}

      const current = tracker;
      current.requestCount++;
      if (res.status() >= 400) current.httpErrors++;

      const lenHeader = res.headers()["content-length"];
      if (lenHeader) {
        const parsed = Number.parseInt(lenHeader, 10);
        if (Number.isFinite(parsed) && parsed > 0) {
          current.transferBytes += parsed;
          return;
        }
      }
      current.pendingReads.push(
        res
          .body()
          .then((body) => {
            current.transferBytes += body.byteLength;
          })
          .catch(() => {})
      );
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") tracker.consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      tracker.pageErrors.push(err.message);
    });

    async function captureStep(
      stepName: BrowserStepSample["step"],
      isDocumentNavigation: boolean,
      fn: () => Promise<void>
    ): Promise<void> {
      if (signal?.aborted) throw new Error("Run cancelled");
      tracker = createEmptyTracker();
      const t0 = performance.now();
      await fn();
      await page.waitForTimeout(200);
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

    orderNumber = await SCENARIO_RUNNERS[scenario]({
      page,
      storefrontUrl,
      iteration,
      device,
      completeCheckout,
      captureStep,
    });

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
    await context?.close().catch(() => {});
  }
}

export async function runBrowserSimulation(
  cfg: SimulatorConfig,
  opts: BrowserRunOptions = {},
  signal?: AbortSignal
): Promise<BrowserRunSummary> {
  const iterations = Math.min(Math.max(1, opts.iterations ?? 2), 20);
  const concurrency = Math.min(Math.max(1, opts.concurrency ?? 1), Math.max(1, cfg.maxBrowserConcurrency));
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
    const worker = async () => {
      while (!signal?.aborted) {
        const iterNum = nextIter++;
        if (iterNum > iterations) break;
        results.push(
          await runSingleIteration(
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
          )
        );
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, iterations) }, () => worker()));
  } finally {
    await browser?.close().catch(() => {});
  }

  results.sort((a, b) => a.iteration - b.iteration);
  const allSteps = results.flatMap((r) => r.steps);
  const byStep: Record<string, BrowserStepAggregate> = {};

  for (const name of new Set(allSteps.map((s) => s.step))) {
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

  return {
    iterations_requested: iterations,
    iterations_succeeded: results.filter((r) => r.ok).length,
    iterations_failed: results.filter((r) => !r.ok).length,
    concurrency,
    network_profile: networkProfile,
    cpu_slowdown_rate: cpuSlowdownRate,
    device,
    scenario,
    orders_created: results.map((r) => r.order_number).filter((v): v is string => Boolean(v)),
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
