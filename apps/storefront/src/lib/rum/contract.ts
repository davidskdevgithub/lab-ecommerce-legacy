// Shared pure RUM contract (client + server Single Source of Truth).
// Keeps metric labels strictly low-cardinality and sanitizes high-cardinality log fields.
import {
  ALLOWED_EXP_VARIANTS as EXP_VARIANT_VALUES,
  normalizeExpVariant,
} from "../experiments.ts";
import type { ExpVariant } from "../experiments.ts";

export type { ExpVariant };

export const ROUTE_TEMPLATES = [
  "home",
  "plp",
  "search",
  "pdp",
  "checkout",
  "other",
] as const;
export type RouteTemplate = (typeof ROUTE_TEMPLATES)[number];

export const DEVICE_CLASSES = ["mobile", "desktop"] as const;
export type DeviceClass = (typeof DEVICE_CLASSES)[number];

export const CWV_RATINGS = ["good", "needs_improvement", "poor"] as const;
export type CwvRating = (typeof CWV_RATINGS)[number];

export const CWV_METRICS = ["LCP", "INP", "CLS", "TTFB", "FCP"] as const;
export type CwvMetricName = (typeof CWV_METRICS)[number];

export const ERROR_KINDS = ["js", "unhandled_rejection", "fetch"] as const;
export type RumErrorKind = (typeof ERROR_KINDS)[number];

export const HTTP_METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE"] as const;
export type RumHttpMethod = (typeof HTTP_METHODS)[number];

export const TRAFFIC_TYPES = ["real", "synthetic"] as const;
export type TrafficType = (typeof TRAFFIC_TYPES)[number];

export const FUNNEL_EVENTS = [
  "page_view",
  "search_performed",
  "search_zero_results",
  "variant_selected",
  "add_to_cart",
  "sidecart_opened",
  "promo_applied",
  "checkout_started",
  "checkout_completed",
  "checkout_failed",
] as const;
export type FunnelEvent = (typeof FUNNEL_EVENTS)[number];

export const ALLOWED_ROUTES: ReadonlySet<string> = new Set(ROUTE_TEMPLATES);
export const ALLOWED_DEVICES: ReadonlySet<string> = new Set(DEVICE_CLASSES);
export const ALLOWED_RATINGS: ReadonlySet<string> = new Set(CWV_RATINGS);
export const ALLOWED_CWV_METRICS: ReadonlySet<string> = new Set(CWV_METRICS);
export const ALLOWED_ERROR_KINDS: ReadonlySet<string> = new Set(ERROR_KINDS);
export const ALLOWED_HTTP_METHODS: ReadonlySet<string> = new Set(HTTP_METHODS);
export const ALLOWED_EXP_VARIANTS: ReadonlySet<string> = new Set(
  EXP_VARIANT_VALUES
);
export { normalizeExpVariant };

export const ALLOWED_FUNNEL_EVENTS: ReadonlySet<string> = new Set(FUNNEL_EVENTS);

export interface RumEnvelope {
  route?: RouteTemplate;
  device?: DeviceClass;
  traceId?: string;
  spanId?: string;
  ts?: number;
}

export interface RumCwvItem extends RumEnvelope {
  type: "cwv";
  metric: CwvMetricName;
  value: number;
  rating: CwvRating;
  target?: string;
  interactionType?: string;
  subparts?: Partial<Record<string, number>>;
}

export interface RumHydrationItem extends RumEnvelope {
  type: "hydration";
  durationMs: number;
}

export interface RumLoafItem extends RumEnvelope {
  type: "loaf";
  count: number;
  blockingMs: number;
}

export interface RumFunnelItem extends RumEnvelope {
  type: "funnel";
  event: FunnelEvent;
}

export interface RumErrorItem extends RumEnvelope {
  type: "error";
  kind: RumErrorKind;
  message: string;
}

export interface RumPageViewSpanItem extends RumEnvelope {
  type: "client_span";
  spanKind: "page_view";
  path: string;
  startMs: number;
  endMs: number;
}

export interface RumFetchSpanItem extends RumEnvelope {
  type: "client_span";
  spanKind: "fetch";
  parentSpanId: string;
  endpoint: string;
  method: string;
  startMs: number;
  endMs: number;
  status: number;
  bytes: number;
  overlapping: boolean;
}

export type RumClientItem =
  | RumCwvItem
  | RumHydrationItem
  | RumLoafItem
  | RumFunnelItem
  | RumErrorItem
  | RumPageViewSpanItem
  | RumFetchSpanItem;

interface RouteMatcher {
  match: (pathname: string) => boolean;
  template: RouteTemplate;
}

const ROUTE_MATCHERS: readonly RouteMatcher[] = [
  { match: (p) => !p || p === "/", template: "home" },
  { match: (p) => p === "/shop" || p.startsWith("/shop/"), template: "plp" },
  { match: (p) => p === "/search" || p.startsWith("/search/"), template: "search" },
  { match: (p) => p.startsWith("/products/"), template: "pdp" },
  { match: (p) => p === "/checkout" || p.startsWith("/checkout/"), template: "checkout" },
];

const EXACT_API_ENDPOINTS: ReadonlySet<string> = new Set([
  "/api/banners",
  "/api/categories",
  "/api/products",
  "/api/search",
  "/api/cart",
  "/api/cart/items",
  "/api/cart/promo",
  "/api/checkout",
]);

interface DynamicApiEndpoint {
  pattern: RegExp;
  template: string;
}

const DYNAMIC_API_ENDPOINTS: readonly DynamicApiEndpoint[] = [
  { pattern: /^\/api\/cart\/items\/[^/]+$/, template: "/api/cart/items/{itemId}" },
  { pattern: /^\/api\/products\/[^/]+\/variants$/, template: "/api/products/{id}/variants" },
  { pattern: /^\/api\/products\/[^/]+\/inventory$/, template: "/api/products/{id}/inventory" },
  { pattern: /^\/api\/products\/[^/]+\/reviews$/, template: "/api/products/{id}/reviews" },
  { pattern: /^\/api\/products\/[^/]+\/recommendations$/, template: "/api/products/{id}/recommendations" },
  { pattern: /^\/api\/products\/[^/]+$/, template: "/api/products/{slug}" },
];

export const ALLOWED_ENDPOINT_TEMPLATES: ReadonlySet<string> = new Set([
  ...EXACT_API_ENDPOINTS,
  ...DYNAMIC_API_ENDPOINTS.map(({ template }) => template),
  "/api/other",
]);

export const HEX_32 = /^[0-9a-f]{32}$/;
export const HEX_16 = /^[0-9a-f]{16}$/;

export function normalizeRouteTemplate(pathname: unknown): RouteTemplate {
  const path = typeof pathname === "string" ? pathname : "";
  return ROUTE_MATCHERS.find(({ match }) => match(path))?.template ?? "other";
}

export function normalizeApiEndpoint(path: unknown): string {
  const clean = typeof path === "string" ? path.split("?")[0] : "";
  if (EXACT_API_ENDPOINTS.has(clean)) return clean;
  return (
    DYNAMIC_API_ENDPOINTS.find(({ pattern }) => pattern.test(clean))?.template ??
    "/api/other"
  );
}

export function normalizeRating(rating: unknown): CwvRating {
  if (rating === "good") return "good";
  if (rating === "needs-improvement" || rating === "needs_improvement") {
    return "needs_improvement";
  }
  return "poor";
}

export function sanitizeSelector(raw: unknown): string {
  if (typeof raw !== "string" || !raw) return "";
  return raw
    .replace(/[^a-zA-Z0-9_#.\- >:]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

export function sanitizeMessage(raw: unknown): string {
  if (typeof raw !== "string" || !raw) return "";
  return raw
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

export function finiteNumber(
  val: unknown,
  min = 0,
  max = 120000
): number | null {
  const n = Number(val);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}
