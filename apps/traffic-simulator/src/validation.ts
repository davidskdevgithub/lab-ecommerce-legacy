import { VALID_EXP_VARIANT_MODES } from "./experiments.ts";
import type { CreateRunRequest, SimulatorConfig } from "./types.ts";

const VALID_NETWORK_PROFILES = new Set(["4g", "slow-4g", "none"]);
const VALID_DEVICES = new Set(["desktop", "mobile"]);
const VALID_SCENARIOS = new Set(["happy-path", "edge-cases"]);
const VALID_API_PROFILES = new Set(["mixed", "catalog", "pdp-waterfall", "search"]);

export function isSameOrigin(candidate: string, allowed: string): boolean {
  try {
    return new URL(candidate).origin === new URL(allowed).origin;
  } catch {
    return false;
  }
}

function isIntInRange(val: unknown, min: number, max: number): boolean {
  return typeof val === "number" && Number.isInteger(val) && val >= min && val <= max;
}

function isNumberInRange(val: unknown, min: number, max: number): boolean {
  return typeof val === "number" && Number.isFinite(val) && val >= min && val <= max;
}

export function validateRunRequest(body: CreateRunRequest, cfg: SimulatorConfig): string | null {
  if (!body || (body.mode !== "browser" && body.mode !== "api")) {
    return "mode must be 'browser' or 'api'";
  }

  if (body.mode === "browser" && body.browser) {
    const b = body.browser;
    if (b.iterations !== undefined && !isIntInRange(b.iterations, 1, 20)) {
      return "browser.iterations must be an integer between 1 and 20";
    }
    if (b.concurrency !== undefined && !isIntInRange(b.concurrency, 1, 10)) {
      return "browser.concurrency must be an integer between 1 and 10";
    }
    if (b.cpuSlowdownRate !== undefined && !isNumberInRange(b.cpuSlowdownRate, 1, 6)) {
      return "browser.cpuSlowdownRate must be a number between 1 and 6";
    }
    if (b.networkProfile !== undefined && !VALID_NETWORK_PROFILES.has(b.networkProfile)) {
      return "browser.networkProfile must be '4g', 'slow-4g', or 'none'";
    }
    if (b.device !== undefined && !VALID_DEVICES.has(b.device)) {
      return "browser.device must be 'desktop' or 'mobile'";
    }
    if (b.scenario !== undefined && !VALID_SCENARIOS.has(b.scenario)) {
      return "browser.scenario must be 'happy-path' or 'edge-cases'";
    }
    if (b.expVariant !== undefined && !VALID_EXP_VARIANT_MODES.has(b.expVariant)) {
      return "browser.expVariant must be 'none', 'ab', 'control', or 'treatment'";
    }
    if (b.storefrontUrl !== undefined && !isSameOrigin(b.storefrontUrl, cfg.storefrontUrl)) {
      return "browser.storefrontUrl must match configured storefront origin";
    }
  }

  if (body.mode === "api" && body.api) {
    const a = body.api;
    if (a.requests !== undefined && !isIntInRange(a.requests, 1, 2000)) {
      return "api.requests must be an integer between 1 and 2000";
    }
    if (a.concurrency !== undefined && !isIntInRange(a.concurrency, 1, 50)) {
      return "api.concurrency must be an integer between 1 and 50";
    }
    if (a.profile !== undefined && !VALID_API_PROFILES.has(a.profile)) {
      return "api.profile must be 'mixed', 'catalog', 'pdp-waterfall', or 'search'";
    }
    if (a.anonymous !== undefined && typeof a.anonymous !== "boolean") {
      return "api.anonymous must be a boolean";
    }
    if (a.expVariant !== undefined && !VALID_EXP_VARIANT_MODES.has(a.expVariant)) {
      return "api.expVariant must be 'none', 'ab', 'control', or 'treatment'";
    }
    if (a.apiUrl !== undefined && !isSameOrigin(a.apiUrl, cfg.apiUrl)) {
      return "api.apiUrl must match configured API origin";
    }
  }

  return null;
}
