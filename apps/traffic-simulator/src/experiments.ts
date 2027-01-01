import { summarizeNumbers } from "./stats.ts";
import type {
  BrowserIterationResult,
  BrowserStepAggregate,
  BrowserVariantSummary,
  ExpVariantMode,
  ResolvedExpVariant,
} from "./types.ts";

export const VALID_EXP_VARIANT_MODES = new Set<ExpVariantMode>([
  "none",
  "ab",
  "control",
  "treatment",
]);

export function normalizeExpVariantMode(raw: unknown): ExpVariantMode {
  if (typeof raw !== "string") return "none";
  const normalized = raw.trim().toLowerCase();
  return VALID_EXP_VARIANT_MODES.has(normalized as ExpVariantMode)
    ? (normalized as ExpVariantMode)
    : "none";
}

/**
 * Resolves the effective iteration count for a browser simulation run.
 * In paired A/B mode ("ab"), the minimum unit is one control+treatment pair,
 * so odd counts (such as Coolify's 1-iteration recurring cron triggers) are
 * rounded up to the next even number within [1, maxIterations] to guarantee
 * a true temporally-paired 50/50 split inside every run.
 */
export function resolveEffectiveBrowserIterations(
  requested: number | undefined,
  mode: ExpVariantMode,
  defaultIterations = 2,
  maxIterations = 20
): number {
  const clampedMax = Math.max(2, Math.floor(maxIterations));
  const raw =
    typeof requested === "number" && Number.isFinite(requested)
      ? Math.floor(requested)
      : defaultIterations;
  const clamped = Math.min(Math.max(1, raw), clampedMax);
  if (mode !== "ab") {
    return clamped;
  }
  if (clamped % 2 === 1) {
    return clamped + 1 <= clampedMax ? clamped + 1 : Math.max(2, clamped - 1);
  }
  return clamped;
}

/**
 * Resolves the concrete experiment variant for a 1-indexed iteration/request:
 * - "none" -> "none"
 * - "control" | "treatment" -> forced arm
 * - "ab" -> odd iterations = "control", even iterations = "treatment" (paired A/B split)
 */
export function resolveIterationExpVariant(
  mode: ExpVariantMode,
  iteration: number
): ResolvedExpVariant {
  if (mode === "control" || mode === "treatment") {
    return mode;
  }
  if (mode === "ab") {
    return iteration % 2 === 1 ? "control" : "treatment";
  }
  return "none";
}

export function summarizeBrowserIterations(
  results: BrowserIterationResult[],
  requestedCount?: number
): BrowserVariantSummary {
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
    iterations_requested: requestedCount ?? results.length,
    iterations_succeeded: results.filter((r) => r.ok).length,
    iterations_failed: results.filter((r) => !r.ok).length,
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
  };
}

export function buildByVariantSummary(
  results: BrowserIterationResult[]
): Record<string, BrowserVariantSummary> {
  const grouped = new Map<ResolvedExpVariant, BrowserIterationResult[]>();
  for (const r of results) {
    const variant: ResolvedExpVariant =
      r.exp_variant === "control" || r.exp_variant === "treatment" ? r.exp_variant : "none";
    const list = grouped.get(variant) ?? [];
    list.push(r);
    grouped.set(variant, list);
  }

  const out: Record<string, BrowserVariantSummary> = {};
  const orderedVariants: ResolvedExpVariant[] = ["control", "treatment", "none"];
  for (const variant of orderedVariants) {
    const list = grouped.get(variant);
    if (list && list.length > 0) {
      out[variant] = summarizeBrowserIterations(list, list.length);
    }
  }
  return out;
}

export function isRumUrl(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).pathname.replace(/\/+$/, "") === "/api/rum";
  } catch {
    return false;
  }
}

/**
 * Tracks network transfer bytes per browser step, preferring real CDP wire bytes
 * (`Network.loadingFinished.encodedDataLength`, including 0-byte browser cache hits)
 * over response fallback bytes (`content-length` / decompressed `res.body().byteLength`).
 */
export class StepTransferTracker {
  cdpWireBytes = 0;
  cdpFinishedCount = 0;
  fallbackBytes = 0;
  requestCount = 0;
  httpErrors = 0;
  consoleErrors: string[] = [];
  pageErrors: string[] = [];
  pendingReads: Promise<void>[] = [];

  recordCdpWireBytes(encodedDataLength: number): void {
    this.cdpFinishedCount += 1;
    if (Number.isFinite(encodedDataLength) && encodedDataLength > 0) {
      this.cdpWireBytes += encodedDataLength;
    }
  }

  recordFallbackBytes(bytes: number): void {
    if (Number.isFinite(bytes) && bytes > 0) {
      this.fallbackBytes += bytes;
    }
  }

  getTransferBytes(): number {
    return Math.round(this.cdpFinishedCount > 0 ? this.cdpWireBytes : this.fallbackBytes);
  }
}

/**
 * Maps CDP `requestId`s to their owning step tracker while excluding `/api/rum`
 * (including redirect chains) and cleaning up completed/failed entries to prevent Map leaks.
 */
export class CdpTransferCoordinator {
  private readonly inflight = new Map<
    string,
    { isRum: boolean; tracker: StepTransferTracker }
  >();

  onRequestWillBeSent(
    requestId: string,
    url: string,
    currentTracker: StepTransferTracker
  ): void {
    if (!requestId) return;
    const prev = this.inflight.get(requestId);
    this.inflight.set(requestId, {
      isRum: (prev?.isRum ?? false) || isRumUrl(url),
      tracker: prev?.tracker ?? currentTracker,
    });
  }

  onLoadingFinished(requestId: string, encodedDataLength: number): void {
    const entry = this.inflight.get(requestId);
    if (!entry) return;
    this.inflight.delete(requestId);
    if (!entry.isRum) {
      entry.tracker.recordCdpWireBytes(encodedDataLength);
    }
  }

  onLoadingFailed(requestId: string): void {
    this.inflight.delete(requestId);
  }

  get inflightSize(): number {
    return this.inflight.size;
  }

  clear(): void {
    this.inflight.clear();
  }
}
