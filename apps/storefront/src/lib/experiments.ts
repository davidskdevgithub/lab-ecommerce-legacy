// Edge-safe feature flag & Carril C A/B 50/50 experiment core (ADR 0002 §2).
// Pure Web APIs only (TextEncoder, crypto.randomUUID) — zero Node-only imports.

export const ALLOWED_EXP_ACTIVES = ["none", "pdp_rsc", "cwv_v1", "search_v1"] as const;
export type ExpActive = (typeof ALLOWED_EXP_ACTIVES)[number];

export const ALLOWED_EXP_MODES = ["control", "ab", "treatment"] as const;
export type ExpMode = (typeof ALLOWED_EXP_MODES)[number];

export const ALLOWED_EXP_VARIANTS = ["none", "control", "treatment"] as const;
export type ExpVariant = (typeof ALLOWED_EXP_VARIANTS)[number];

export const EXP_VARIANT_HEADER = "x-exp-variant";
export const EXP_ACTIVE_HEADER = "x-exp-active";
export const EXP_VARIANT_COOKIE = "exp_variant";
export const EXP_SID_COOKIE = "exp_sid";
export const EXP_COOKIE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

const EXP_ACTIVE_SET = new Set<string>(ALLOWED_EXP_ACTIVES);
const EXP_MODE_SET = new Set<string>(ALLOWED_EXP_MODES);
const EXP_VARIANT_SET = new Set<string>(ALLOWED_EXP_VARIANTS);

const textEncoder = new TextEncoder();

export function normalizeExpActive(raw: unknown): ExpActive {
  if (typeof raw !== "string") return "none";
  const normalized = raw.trim().toLowerCase();
  return EXP_ACTIVE_SET.has(normalized) ? (normalized as ExpActive) : "none";
}

export function normalizeExpMode(raw: unknown): ExpMode {
  if (typeof raw !== "string") return "control";
  const normalized = raw.trim().toLowerCase();
  return EXP_MODE_SET.has(normalized) ? (normalized as ExpMode) : "control";
}

export function normalizeExpVariant(raw: unknown): ExpVariant {
  if (typeof raw !== "string") return "none";
  const normalized = raw.trim().toLowerCase();
  return EXP_VARIANT_SET.has(normalized) ? (normalized as ExpVariant) : "none";
}

/**
 * Formats the experiment-scoped cookie value (`<expActive>:<variant>`), e.g. `pdp_rsc:treatment`.
 */
export function formatScopedExpCookie(expActive: ExpActive, variant: ExpVariant): string {
  return `${expActive}:${variant}`;
}

export interface ParsedScopedExpCookie {
  expActive: ExpActive | null;
  variant: ExpVariant;
}

/**
 * Parses an `exp_variant` cookie supporting both scoped `<expActive>:<variant>`
 * and legacy unscoped `<variant>` formats.
 */
export function parseScopedExpCookie(raw: unknown): ParsedScopedExpCookie {
  if (typeof raw !== "string") {
    return { expActive: null, variant: "none" };
  }
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) {
    return { expActive: null, variant: "none" };
  }
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx !== -1) {
    const parsedActive = normalizeExpActive(trimmed.slice(0, colonIdx));
    const parsedVariant = normalizeExpVariant(trimmed.slice(colonIdx + 1));
    if (parsedActive === "none" || parsedVariant === "none") {
      return { expActive: null, variant: "none" };
    }
    return { expActive: parsedActive, variant: parsedVariant };
  }
  return { expActive: null, variant: normalizeExpVariant(trimmed) };
}

/**
 * Standard unsigned 32-bit FNV-1a hash over UTF-8 bytes (matches Go hash/fnv.New32a).
 */
export function fnv1a32(input: string): number {
  const bytes = textEncoder.encode(input);
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Edge-safe constant-time comparison over UTF-8 bytes.
 * Returns false if either input is empty or byte lengths differ.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bytesA = textEncoder.encode(a);
  const bytesB = textEncoder.encode(b);
  if (bytesA.length !== bytesB.length) return false;
  let diff = 0;
  for (let i = 0; i < bytesA.length; i += 1) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

export interface ResolveExperimentParams {
  expActive?: string | null;
  expMode?: string | null;
  headerVariant?: string | null;
  cookieVariant?: string | null;
  cookieSid?: string | null;
  syntheticKeyHeader?: string | null;
  expectedSyntheticKey?: string | null;
  deployEnv?: string | null;
  nodeEnv?: string | null;
  generateSid?: () => string;
}

export type ExperimentResolutionSource =
  | "inactive"
  | "forced_mode"
  | "override_header"
  | "sticky_cookie"
  | "hash_bucket";

export interface ResolvedExperiment {
  expActive: ExpActive;
  expMode: ExpMode;
  variant: ExpVariant;
  cookieValueToSet: string | null;
  shouldSetVariantCookie: boolean;
  shouldClearVariantCookie: boolean;
  sidToSet: string | null;
  source: ExperimentResolutionSource;
}

/**
 * Deterministic A/B variant precedence (ADR 0002 §2):
 * 1. EXP_ACTIVE === "none" -> "none" (clear stale exp_variant cookie if present).
 * 2. EXP_MODE === "control" | "treatment" -> global override per request WITHOUT writing/clearing cookies
 *    (preserves clean dark-launch and avoids erasing ab assignments during kill-switch rollback).
 * 3. EXP_MODE === "ab":
 *    a. Trusted override (valid x-synthetic-traffic-key OR (NODE_ENV !== "production" && DEPLOY_ENV in {local, ci}))
 *       with x-exp-variant in {control, treatment} -> honor header + persist scoped `<expActive>:<variant>` cookie.
 *    b. Existing scoped cookie `<expActive>:<variant>` matching current EXP_ACTIVE -> keep sticky.
 *    c. Deterministic FNV-1a 50/50 split on `${expSid}:${expActive}` -> persist exp_sid & scoped exp_variant.
 */
export function resolveExperimentVariant(
  params: ResolveExperimentParams
): ResolvedExperiment {
  const expActive = normalizeExpActive(params.expActive);
  const expMode = normalizeExpMode(params.expMode);
  const rawCookieVariant =
    typeof params.cookieVariant === "string" ? params.cookieVariant : "";
  const parsedCookie = parseScopedExpCookie(rawCookieVariant);
  const headerVariant = normalizeExpVariant(params.headerVariant);
  const existingSid =
    typeof params.cookieSid === "string" ? params.cookieSid.trim() : "";
  const deployEnv =
    typeof params.deployEnv === "string"
      ? params.deployEnv.trim().toLowerCase()
      : "";
  const nodeEnv =
    typeof params.nodeEnv === "string"
      ? params.nodeEnv.trim().toLowerCase()
      : "";

  if (expActive === "none") {
    return {
      expActive,
      expMode,
      variant: "none",
      cookieValueToSet: null,
      shouldSetVariantCookie: false,
      shouldClearVariantCookie: rawCookieVariant.length > 0,
      sidToSet: null,
      source: "inactive",
    };
  }

  if (expMode === "control" || expMode === "treatment") {
    return {
      expActive,
      expMode,
      variant: expMode,
      cookieValueToSet: null,
      shouldSetVariantCookie: false,
      shouldClearVariantCookie: false,
      sidToSet: null,
      source: "forced_mode",
    };
  }

  const hasValidSyntheticKey = constantTimeEqual(
    typeof params.expectedSyntheticKey === "string"
      ? params.expectedSyntheticKey
      : "",
    typeof params.syntheticKeyHeader === "string"
      ? params.syntheticKeyHeader
      : ""
  );
  const isNonProdOverrideEnv =
    nodeEnv !== "production" && (deployEnv === "local" || deployEnv === "ci");
  const trustedOverride = hasValidSyntheticKey || isNonProdOverrideEnv;

  if (
    trustedOverride &&
    (headerVariant === "control" || headerVariant === "treatment")
  ) {
    const scopedCookie = formatScopedExpCookie(expActive, headerVariant);
    const needsCookieUpdate = rawCookieVariant !== scopedCookie;
    return {
      expActive,
      expMode,
      variant: headerVariant,
      cookieValueToSet: needsCookieUpdate ? scopedCookie : null,
      shouldSetVariantCookie: needsCookieUpdate,
      shouldClearVariantCookie: false,
      sidToSet: null,
      source: "override_header",
    };
  }

  if (
    parsedCookie.expActive === expActive &&
    (parsedCookie.variant === "control" || parsedCookie.variant === "treatment")
  ) {
    const scopedCookie = formatScopedExpCookie(expActive, parsedCookie.variant);
    const needsCookieUpdate = rawCookieVariant !== scopedCookie;
    return {
      expActive,
      expMode,
      variant: parsedCookie.variant,
      cookieValueToSet: needsCookieUpdate ? scopedCookie : null,
      shouldSetVariantCookie: needsCookieUpdate,
      shouldClearVariantCookie: false,
      sidToSet: null,
      source: "sticky_cookie",
    };
  }

  const sid =
    existingSid ||
    (params.generateSid ? params.generateSid() : crypto.randomUUID());
  const bucket = fnv1a32(`${sid}:${expActive}`) % 100;
  const variant: ExpVariant = bucket < 50 ? "treatment" : "control";
  const scopedCookie = formatScopedExpCookie(expActive, variant);

  return {
    expActive,
    expMode,
    variant,
    cookieValueToSet: scopedCookie,
    shouldSetVariantCookie: true,
    shouldClearVariantCookie: false,
    sidToSet: sid,
    source: "hash_bucket",
  };
}

export function readCookieValue(cookieHeader: string, name: string): string {
  if (!cookieHeader) return "";
  const prefix = `${name}=`;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      const raw = trimmed.slice(prefix.length).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return "";
}

export interface ClientExpWindow {
  __STOREFRONT_EXP_VARIANT__?: unknown;
}

export interface ClientExpDocument {
  cookie?: string;
}

/**
 * Reads the active experiment variant in browser code.
 * Precedence: window.__STOREFRONT_EXP_VARIANT__ (injected by RootLayout)
 * -> exp_variant cookie (supports `<expActive>:<variant>` and legacy `<variant>`) -> "none".
 */
export function readClientExpVariant(
  win: ClientExpWindow | undefined = typeof window !== "undefined"
    ? (window as unknown as ClientExpWindow)
    : undefined,
  doc: ClientExpDocument | undefined = typeof document !== "undefined"
    ? document
    : undefined
): ExpVariant {
  if (win && typeof win.__STOREFRONT_EXP_VARIANT__ === "string") {
    const trimmed = win.__STOREFRONT_EXP_VARIANT__.trim().toLowerCase();
    if (EXP_VARIANT_SET.has(trimmed)) {
      return trimmed as ExpVariant;
    }
  }
  if (doc && typeof doc.cookie === "string") {
    const rawCookie = readCookieValue(doc.cookie, EXP_VARIANT_COOKIE);
    return parseScopedExpCookie(rawCookie).variant;
  }
  return "none";
}
