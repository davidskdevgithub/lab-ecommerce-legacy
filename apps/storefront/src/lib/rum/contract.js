// Shared pure RUM contract (client + server Single Source of Truth).
// Keeps metric labels strictly low-cardinality and sanitizes high-cardinality log fields.
import {
  ALLOWED_EXP_VARIANTS as EXP_VARIANT_VALUES,
  normalizeExpVariant,
} from "../experiments.ts";

export const ALLOWED_ROUTES = new Set(["home", "plp", "search", "pdp", "checkout", "other"]);
export const ALLOWED_DEVICES = new Set(["mobile", "desktop"]);
export const ALLOWED_RATINGS = new Set(["good", "needs_improvement", "poor"]);
export const ALLOWED_CWV_METRICS = new Set(["LCP", "INP", "CLS", "TTFB", "FCP"]);
export const ALLOWED_ERROR_KINDS = new Set(["js", "unhandled_rejection", "fetch"]);
export const ALLOWED_HTTP_METHODS = new Set(["GET", "POST", "PATCH", "PUT", "DELETE"]);
export const ALLOWED_EXP_VARIANTS = new Set(EXP_VARIANT_VALUES);
export { normalizeExpVariant };

export const ALLOWED_FUNNEL_EVENTS = new Set([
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
]);

const ROUTE_MATCHERS = [
  { match: (p) => !p || p === "/", template: "home" },
  { match: (p) => p === "/shop" || p.startsWith("/shop/"), template: "plp" },
  { match: (p) => p === "/search" || p.startsWith("/search/"), template: "search" },
  { match: (p) => p.startsWith("/products/"), template: "pdp" },
  { match: (p) => p === "/checkout" || p.startsWith("/checkout/"), template: "checkout" },
];

const EXACT_API_ENDPOINTS = new Set([
  "/api/banners",
  "/api/categories",
  "/api/products",
  "/api/search",
  "/api/cart",
  "/api/cart/items",
  "/api/cart/promo",
  "/api/checkout",
]);

const DYNAMIC_API_ENDPOINTS = [
  { pattern: /^\/api\/cart\/items\/[^/]+$/, template: "/api/cart/items/{itemId}" },
  { pattern: /^\/api\/products\/[^/]+\/variants$/, template: "/api/products/{id}/variants" },
  { pattern: /^\/api\/products\/[^/]+\/inventory$/, template: "/api/products/{id}/inventory" },
  { pattern: /^\/api\/products\/[^/]+\/reviews$/, template: "/api/products/{id}/reviews" },
  { pattern: /^\/api\/products\/[^/]+\/recommendations$/, template: "/api/products/{id}/recommendations" },
  { pattern: /^\/api\/products\/[^/]+$/, template: "/api/products/{slug}" },
];

export const ALLOWED_ENDPOINT_TEMPLATES = new Set([
  ...EXACT_API_ENDPOINTS,
  ...DYNAMIC_API_ENDPOINTS.map(({ template }) => template),
  "/api/other",
]);

export const HEX_32 = /^[0-9a-f]{32}$/;
export const HEX_16 = /^[0-9a-f]{16}$/;

export function normalizeRouteTemplate(pathname) {
  const path = typeof pathname === "string" ? pathname : "";
  return ROUTE_MATCHERS.find(({ match }) => match(path))?.template ?? "other";
}

export function normalizeApiEndpoint(path) {
  const clean = typeof path === "string" ? path.split("?")[0] : "";
  if (EXACT_API_ENDPOINTS.has(clean)) return clean;
  return DYNAMIC_API_ENDPOINTS.find(({ pattern }) => pattern.test(clean))?.template ?? "/api/other";
}

export function normalizeRating(rating) {
  if (rating === "good") return "good";
  if (rating === "needs-improvement" || rating === "needs_improvement") {
    return "needs_improvement";
  }
  return "poor";
}

export function sanitizeSelector(raw) {
  if (typeof raw !== "string" || !raw) return "";
  return raw
    .replace(/[^a-zA-Z0-9_#.\- >:]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

export function sanitizeMessage(raw) {
  if (typeof raw !== "string" || !raw) return "";
  return raw
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

export function finiteNumber(val, min = 0, max = 120000) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}
