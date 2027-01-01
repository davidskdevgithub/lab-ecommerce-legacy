import { describe, expect, it } from "bun:test";
import {
  CdpTransferCoordinator,
  StepTransferTracker,
  buildByVariantSummary,
  isRumUrl,
  normalizeExpVariantMode,
  resolveEffectiveBrowserIterations,
  resolveIterationExpVariant,
  summarizeBrowserIterations,
} from "./experiments.ts";
import type { BrowserIterationResult } from "./types.ts";

function makeIteration(
  iteration: number,
  exp_variant: "none" | "control" | "treatment",
  overrides: Partial<BrowserIterationResult> = {}
): BrowserIterationResult {
  return {
    iteration,
    exp_variant,
    ok: true,
    total_duration_ms: exp_variant === "treatment" ? 1800 : 3200,
    steps: [
      {
        step: "pdp",
        url: "http://storefront:3000/products/ethiopia-yirgacheffe-kochere",
        duration_ms: exp_variant === "treatment" ? 900 : 2100,
        ttfb_ms: exp_variant === "treatment" ? 120 : 240,
        lcp_ms: exp_variant === "treatment" ? 1100 : 2600,
        cls: exp_variant === "treatment" ? 0.01 : 0.14,
        inp_ms: exp_variant === "treatment" ? 80 : 220,
        transfer_bytes: exp_variant === "treatment" ? 45000 : 120000,
        request_count: exp_variant === "treatment" ? 6 : 12,
        console_errors: [],
        page_errors: [],
        http_errors: 0,
      },
    ],
    ...overrides,
  };
}

describe("traffic-simulator experiments — mode normalization & A/B alternation", () => {
  it("normalizes DEFAULT_EXP_VARIANT / expVariant modes with safe fallback to none", () => {
    expect(normalizeExpVariantMode(undefined)).toBe("none");
    expect(normalizeExpVariantMode("")).toBe("none");
    expect(normalizeExpVariantMode("none")).toBe("none");
    expect(normalizeExpVariantMode("ab")).toBe("ab");
    expect(normalizeExpVariantMode("  CONTROL ")).toBe("control");
    expect(normalizeExpVariantMode("Treatment")).toBe("treatment");
    expect(normalizeExpVariantMode("canary_50")).toBe("none");
    expect(normalizeExpVariantMode(123)).toBe("none");
  });

  it("alternates odd iterations as control and even iterations as treatment in ab mode", () => {
    expect(resolveIterationExpVariant("ab", 1)).toBe("control");
    expect(resolveIterationExpVariant("ab", 2)).toBe("treatment");
    expect(resolveIterationExpVariant("ab", 3)).toBe("control");
    expect(resolveIterationExpVariant("ab", 4)).toBe("treatment");
    expect(resolveIterationExpVariant("ab", 5)).toBe("control");
    expect(resolveIterationExpVariant("ab", 6)).toBe("treatment");

    expect(resolveIterationExpVariant("none", 1)).toBe("none");
    expect(resolveIterationExpVariant("none", 2)).toBe("none");
    expect(resolveIterationExpVariant("control", 2)).toBe("control");
    expect(resolveIterationExpVariant("treatment", 1)).toBe("treatment");
  });

  it("rounds odd browser iterations up to a complete control+treatment pair in ab mode only", () => {
    // Paired A/B mode: odd counts expand to complete pairs (1->2, 3->4, 19->20), capped at 20
    expect(resolveEffectiveBrowserIterations(1, "ab")).toBe(2);
    expect(resolveEffectiveBrowserIterations(2, "ab")).toBe(2);
    expect(resolveEffectiveBrowserIterations(3, "ab")).toBe(4);
    expect(resolveEffectiveBrowserIterations(4, "ab")).toBe(4);
    expect(resolveEffectiveBrowserIterations(19, "ab")).toBe(20);
    expect(resolveEffectiveBrowserIterations(20, "ab")).toBe(20);
    expect(resolveEffectiveBrowserIterations(25, "ab")).toBe(20);
    expect(resolveEffectiveBrowserIterations(undefined, "ab")).toBe(2);
    expect(resolveEffectiveBrowserIterations(0, "ab")).toBe(2);
    // Odd maxIterations fallback still guarantees an even pair <= max
    expect(resolveEffectiveBrowserIterations(5, "ab", 2, 5)).toBe(4);

    // Non-A/B modes preserve requested counts untouched (within [1, 20])
    for (const mode of ["none", "control", "treatment"] as const) {
      expect(resolveEffectiveBrowserIterations(1, mode)).toBe(1);
      expect(resolveEffectiveBrowserIterations(3, mode)).toBe(3);
      expect(resolveEffectiveBrowserIterations(undefined, mode)).toBe(2);
      expect(resolveEffectiveBrowserIterations(25, mode)).toBe(20);
    }
  });
});

describe("traffic-simulator experiments — per-variant summary aggregation", () => {
  it("aggregates overall and by_variant summaries with identical percentile math", () => {
    const results: BrowserIterationResult[] = [
      makeIteration(1, "control", { total_duration_ms: 3000 }),
      makeIteration(2, "treatment", { total_duration_ms: 1500 }),
      makeIteration(3, "control", { ok: false, error: "timeout", total_duration_ms: 3400 }),
      makeIteration(4, "treatment", { total_duration_ms: 1900 }),
    ];

    const overall = summarizeBrowserIterations(results, 4);
    expect(overall.iterations_requested).toBe(4);
    expect(overall.iterations_succeeded).toBe(3);
    expect(overall.iterations_failed).toBe(1);
    expect(overall.by_step.pdp.lcp_ms.count).toBe(4);

    const byVariant = buildByVariantSummary(results);
    expect(Object.keys(byVariant)).toEqual(["control", "treatment"]);

    expect(byVariant.control.iterations_requested).toBe(2);
    expect(byVariant.control.iterations_succeeded).toBe(1);
    expect(byVariant.control.iterations_failed).toBe(1);
    expect(byVariant.control.overall.lcp_ms.p50).toBe(2600);
    expect(byVariant.control.by_step.pdp.transfer_bytes.p50).toBe(120000);

    expect(byVariant.treatment.iterations_requested).toBe(2);
    expect(byVariant.treatment.iterations_succeeded).toBe(2);
    expect(byVariant.treatment.iterations_failed).toBe(0);
    expect(byVariant.treatment.overall.lcp_ms.p50).toBe(1100);
    expect(byVariant.treatment.by_step.pdp.transfer_bytes.p50).toBe(45000);
  });

  it("returns empty object for empty iteration results", () => {
    expect(buildByVariantSummary([])).toEqual({});
  });
});

describe("traffic-simulator experiments — CDP wire-bytes StepTransferTracker", () => {
  it("prefers CDP encodedDataLength wire bytes over decompressed fallback bytes and skips /api/rum (including trailing slashes & redirects)", () => {
    expect(isRumUrl("http://storefront:3000/api/rum")).toBe(true);
    expect(isRumUrl("http://storefront:3000/api/rum/")).toBe(true);
    expect(isRumUrl("http://api:8080/api/products")).toBe(false);
    expect(isRumUrl("not-a-url")).toBe(false);

    const coordinator = new CdpTransferCoordinator();
    const step1 = new StepTransferTracker();
    const step2 = new StepTransferTracker();

    // Mixed step: one 0-byte browser cache hit + one 18 KB compressed API payload vs 195 KB decompressed fallback
    coordinator.onRequestWillBeSent("req-cache", "http://storefront:3000/_next/static/app.js", step1);
    coordinator.onRequestWillBeSent("req-1", "http://api:8080/api/products", step1);
    step1.recordFallbackBytes(195_000);
    // RUM beacon (and redirect hop from /api/rum) must be ignored
    coordinator.onRequestWillBeSent("req-rum", "http://storefront:3000/api/rum/", step1);
    coordinator.onRequestWillBeSent("req-rum", "http://storefront:3000/other-redirect-target", step1);
    // Failed request must be cleaned up without leaking
    coordinator.onRequestWillBeSent("req-fail", "http://api:8080/api/missing", step1);

    expect(coordinator.inflightSize).toBe(4);

    // Finish requests (even after step2 becomes current, req-1 still credits step1!)
    coordinator.onRequestWillBeSent("req-2", "http://api:8080/api/categories", step2);
    coordinator.onLoadingFinished("req-cache", 0);
    coordinator.onLoadingFinished("req-1", 18_432);
    coordinator.onLoadingFinished("req-rum", 2_048);
    coordinator.onLoadingFailed("req-fail");
    coordinator.onLoadingFinished("req-2", 4_096);

    expect(coordinator.inflightSize).toBe(0);
    expect(step1.cdpFinishedCount).toBe(2);
    expect(step1.getTransferBytes()).toBe(18_432);
    expect(step2.getTransferBytes()).toBe(4_096);
  });

  it("B1: reports 0 wire bytes on a fully-cached warm step instead of falling back to decompressed fallbackBytes", () => {
    const coordinator = new CdpTransferCoordinator();
    const cachedStep = new StepTransferTracker();

    coordinator.onRequestWillBeSent("c1", "http://storefront:3000/_next/static/a.js", cachedStep);
    coordinator.onRequestWillBeSent("c2", "http://storefront:3000/_next/static/b.css", cachedStep);
    coordinator.onRequestWillBeSent("c3", "http://storefront:3000/images/hero.png", cachedStep);
    cachedStep.recordFallbackBytes(319_500);

    coordinator.onLoadingFinished("c1", 0);
    coordinator.onLoadingFinished("c2", 0);
    coordinator.onLoadingFinished("c3", 0);

    expect(coordinator.inflightSize).toBe(0);
    expect(cachedStep.cdpFinishedCount).toBe(3);
    expect(cachedStep.getTransferBytes()).toBe(0);
  });

  it("falls back to response fallbackBytes when CDP never fired loadingFinished", () => {
    const step = new StepTransferTracker();
    step.recordFallbackBytes(24_500);
    expect(step.cdpFinishedCount).toBe(0);
    expect(step.getTransferBytes()).toBe(24_500);
  });
});
