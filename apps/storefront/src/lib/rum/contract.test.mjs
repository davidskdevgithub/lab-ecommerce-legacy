import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ALLOWED_ENDPOINT_TEMPLATES,
  ALLOWED_EXP_VARIANTS,
  ALLOWED_FUNNEL_EVENTS,
  finiteNumber,
  normalizeApiEndpoint,
  normalizeExpVariant,
  normalizeRating,
  normalizeRouteTemplate,
  sanitizeMessage,
  sanitizeSelector,
} from "./contract.ts";

describe("RUM contract — route and endpoint cardinality normalization", () => {
  it("normalizes storefront pathnames to closed route templates", () => {
    assert.equal(normalizeRouteTemplate("/"), "home");
    assert.equal(normalizeRouteTemplate(""), "home");
    assert.equal(normalizeRouteTemplate("/shop"), "plp");
    assert.equal(normalizeRouteTemplate("/shop/single-origin"), "plp");
    assert.equal(normalizeRouteTemplate("/search"), "search");
    assert.equal(normalizeRouteTemplate("/products/ethiopia-yirgacheffe-kochere"), "pdp");
    assert.equal(normalizeRouteTemplate("/checkout"), "checkout");
    assert.equal(normalizeRouteTemplate("/unknown/arbitrary/path"), "other");
  });

  it("normalizes exact and dynamic API paths without leaking slugs, IDs, or query params", () => {
    assert.equal(normalizeApiEndpoint("/api/banners"), "/api/banners");
    assert.equal(normalizeApiEndpoint("/api/products?category=espresso"), "/api/products");
    assert.equal(normalizeApiEndpoint("/api/search?q=ethiopia"), "/api/search");
    assert.equal(normalizeApiEndpoint("/api/products/ethiopia-yirgacheffe-kochere"), "/api/products/{slug}");
    assert.equal(normalizeApiEndpoint("/api/products/12/variants"), "/api/products/{id}/variants");
    assert.equal(normalizeApiEndpoint("/api/products/12/inventory"), "/api/products/{id}/inventory");
    assert.equal(normalizeApiEndpoint("/api/products/12/reviews"), "/api/products/{id}/reviews");
    assert.equal(normalizeApiEndpoint("/api/products/12/recommendations"), "/api/products/{id}/recommendations");
    assert.equal(normalizeApiEndpoint("/api/cart/items/42"), "/api/cart/items/{itemId}");
    assert.equal(normalizeApiEndpoint("/api/unknown/123"), "/api/other");
  });

  it("keeps every normalized endpoint inside ALLOWED_ENDPOINT_TEMPLATES", () => {
    const samples = [
      "/api/banners",
      "/api/products/some-slug",
      "/api/products/99/reviews",
      "/api/cart/items/7",
      "/api/nope",
    ];
    for (const s of samples) {
      assert.equal(ALLOWED_ENDPOINT_TEMPLATES.has(normalizeApiEndpoint(s)), true);
    }
    assert.equal(ALLOWED_FUNNEL_EVENTS.has("search_zero_results"), true);
  });
});

describe("RUM contract — zero-PII sanitization and value bounds", () => {
  it("sanitizes DOM selectors and caps length at 80 chars", () => {
    assert.equal(sanitizeSelector("div.promo-top-bar > img#hero[alt='secret']"), "div.promo-top-bar > img#heroaltsecret");
    assert.equal(sanitizeSelector("a".repeat(120)).length, 80);
    assert.equal(sanitizeSelector(null), "");
  });

  it("redacts email addresses from frontend error messages", () => {
    const sanitized = sanitizeMessage("Checkout failed for user jane.doe@example.com on step 2");
    assert.equal(sanitized.includes("jane.doe@example.com"), false);
    assert.equal(sanitized.includes("[redacted-email]"), true);
  });

  it("normalizes web-vitals ratings and rejects out-of-bounds numbers", () => {
    assert.equal(normalizeRating("good"), "good");
    assert.equal(normalizeRating("needs-improvement"), "needs_improvement");
    assert.equal(normalizeRating("poor"), "poor");
    assert.equal(normalizeRating("unexpected"), "poor");

    assert.equal(finiteNumber(250, 0, 1000), 250);
    assert.equal(finiteNumber(-1, 0, 1000), null);
    assert.equal(finiteNumber(Number.NaN, 0, 1000), null);
    assert.equal(finiteNumber(2000, 0, 1000), null);
  });

  it("normalizes exp_variant strictly against closed ALLOWED_EXP_VARIANTS allowlist", () => {
    assert.deepEqual([...ALLOWED_EXP_VARIANTS].sort(), ["control", "none", "treatment"]);
    assert.equal(normalizeExpVariant("none"), "none");
    assert.equal(normalizeExpVariant("control"), "control");
    assert.equal(normalizeExpVariant("TREATMENT"), "treatment");
    assert.equal(normalizeExpVariant("evil_high_card"), "none");
    assert.equal(normalizeExpVariant(""), "none");
    assert.equal(normalizeExpVariant(undefined), "none");
  });
});
