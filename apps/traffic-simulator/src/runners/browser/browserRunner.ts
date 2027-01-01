import { chromium, type Browser, type BrowserContext } from "playwright";
import type {
  BrowserIterationResult,
  BrowserRunOptions,
  BrowserRunSummary,
  BrowserScenario,
  BrowserStepSample,
  DeviceProfile,
  ExpVariantMode,
  NetworkProfile,
  SimulatorConfig,
} from "../../types.ts";
import {
  CdpTransferCoordinator,
  StepTransferTracker,
  buildByVariantSummary,
  isRumUrl,
  normalizeExpVariantMode,
  resolveEffectiveBrowserIterations,
  resolveIterationExpVariant,
  summarizeBrowserIterations,
} from "../../experiments.ts";
import { CWV_INIT_SCRIPT, readPageVitals } from "./cwvObserver.ts";
import { DEVICE_PRESETS, NETWORK_PRESETS } from "./presets.ts";
import { SCENARIO_RUNNERS } from "./scenarios.ts";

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
  expVariantMode: ExpVariantMode,
  storefrontUrl: string,
  networkProfile: NetworkProfile,
  cpuSlowdownRate: number,
  device: DeviceProfile,
  scenario: BrowserScenario,
  completeCheckout: boolean,
  signal?: AbortSignal
): Promise<BrowserIterationResult> {
  const iterStart = performance.now();
  const expVariant = resolveIterationExpVariant(expVariantMode, iteration);
  const steps: BrowserStepSample[] = [];
  const cdpTransfers = new CdpTransferCoordinator();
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
          const headers: Record<string, string> = {
            ...req.headers(),
            "x-synthetic-traffic-key": cfg.syntheticTrafficKey,
          };
          if (expVariant === "control" || expVariant === "treatment") {
            headers["x-exp-variant"] = expVariant;
          }
          await route.continue({ headers });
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

    let tracker = new StepTransferTracker();

    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    cdp.on("Network.requestWillBeSent", (evt) => {
      cdpTransfers.onRequestWillBeSent(evt.requestId, evt.request?.url || "", tracker);
    });
    cdp.on("Network.loadingFinished", (evt) => {
      cdpTransfers.onLoadingFinished(evt.requestId, evt.encodedDataLength);
    });
    cdp.on("Network.loadingFailed", (evt) => {
      cdpTransfers.onLoadingFailed(evt.requestId);
    });

    if (networkProfile !== "none") {
      await cdp.send("Network.emulateNetworkConditions", NETWORK_PRESETS[networkProfile]);
    }
    if (cpuSlowdownRate > 1) {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpuSlowdownRate });
    }

    page.on("response", (res) => {
      if (isRumUrl(res.url())) return;

      const current = tracker;
      current.requestCount++;
      if (res.status() >= 400) current.httpErrors++;

      const lenHeader = res.headers()["content-length"];
      if (lenHeader) {
        const parsed = Number.parseInt(lenHeader, 10);
        if (Number.isFinite(parsed) && parsed > 0) {
          current.recordFallbackBytes(parsed);
          return;
        }
      }
      current.pendingReads.push(
        res
          .body()
          .then((body) => {
            current.recordFallbackBytes(body.byteLength);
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
      tracker = new StepTransferTracker();
      const t0 = performance.now();
      await fn();
      await page.waitForTimeout(200);
      if (tracker.pendingReads.length > 0) {
        await Promise.allSettled(tracker.pendingReads);
      }
      const drainDeadline = performance.now() + 1000;
      while (cdpTransfers.inflightSize > 0 && !signal?.aborted && performance.now() < drainDeadline) {
        await page.waitForTimeout(25);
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
        transfer_bytes: tracker.getTransferBytes(),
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
      exp_variant: expVariant,
      ok: true,
      order_number: orderNumber,
      total_duration_ms: Math.round(performance.now() - iterStart),
      steps,
    };
  } catch (err) {
    return {
      iteration,
      exp_variant: expVariant,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      order_number: orderNumber,
      total_duration_ms: Math.round(performance.now() - iterStart),
      steps,
    };
  } finally {
    cdpTransfers.clear();
    signal?.removeEventListener("abort", onAbort);
    await context?.close().catch(() => {});
  }
}

export async function runBrowserSimulation(
  cfg: SimulatorConfig,
  opts: BrowserRunOptions = {},
  signal?: AbortSignal
): Promise<BrowserRunSummary> {
  const expVariantMode = normalizeExpVariantMode(opts.expVariant ?? cfg.defaultExpVariant);
  const iterations = resolveEffectiveBrowserIterations(opts.iterations, expVariantMode);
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
            expVariantMode,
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
  const aggregated = summarizeBrowserIterations(results, iterations);

  return {
    iterations_requested: aggregated.iterations_requested,
    iterations_succeeded: aggregated.iterations_succeeded,
    iterations_failed: aggregated.iterations_failed,
    concurrency,
    network_profile: networkProfile,
    cpu_slowdown_rate: cpuSlowdownRate,
    device,
    scenario,
    exp_variant_mode: expVariantMode,
    orders_created: results.map((r) => r.order_number).filter((v): v is string => Boolean(v)),
    overall: aggregated.overall,
    by_step: aggregated.by_step,
    by_variant: buildByVariantSummary(results),
    iterations: results,
  };
}
