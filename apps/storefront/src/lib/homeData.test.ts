import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Banner, Category } from "../types/api.ts";
import {
  DEFAULT_HERO_BANNER,
  calculateSubscribePriceCents,
  computeTotalCatalog,
  resolveCardDefaultVariantId,
  selectHeroBanner,
  selectInlineBanner,
  selectTopBarBanner,
} from "./homeData.ts";

const SAMPLE_BANNERS: Banner[] = [
  {
    id: 1,
    slug: "hero-fall",
    placement: "hero",
    title: "Autumn Micro-Lots",
    subtitle: "Freshly landed from Yirgacheffe.",
    cta_text: "Shop Micro-Lots",
    cta_href: "/shop/single-origin",
  },
  {
    id: 2,
    slug: "top-promo",
    placement: "top_bar",
    title: "10% off your first order",
    cta_text: "Shop now",
    cta_href: "/shop",
    promo_code: "FIRST10",
  },
  {
    id: 3,
    slug: "inline-sub",
    placement: "inline",
    title: "Never run out of beans",
    subtitle: "Save 15% on recurring deliveries.",
    cta_text: "Start a Subscription",
    cta_href: "/shop/single-origin",
  },
];

describe("homeData — catalog totals, banner selection, and card variant resolution", () => {
  it("computes total catalog count from category product_count values", () => {
    const categories: Category[] = [
      { id: 1, slug: "single-origin", name: "Single Origin", hero_image: "/images/a.jpg", product_count: 8 },
      { id: 2, slug: "blends", name: "Blends", hero_image: "/images/b.jpg", product_count: 6 },
      { id: 3, slug: "equipment", name: "Equipment", hero_image: "/images/c.jpg", product_count: 10 },
      { id: 4, slug: "empty", name: "Empty", hero_image: "/images/d.jpg" },
      { id: 5, slug: "invalid", name: "Invalid", hero_image: "/images/e.jpg", product_count: -3 },
    ];
    assert.equal(computeTotalCatalog(categories), 24);
    assert.equal(computeTotalCatalog([]), 0);
    assert.equal(computeTotalCatalog(null), 0);
    assert.equal(computeTotalCatalog(undefined), 0);
  });

  it("selects top_bar banner with first-banner fallback and handles empty lists", () => {
    assert.equal(selectTopBarBanner(SAMPLE_BANNERS)?.id, 2);
    assert.equal(selectTopBarBanner([SAMPLE_BANNERS[0]])?.id, 1);
    assert.equal(selectTopBarBanner([]), null);
    assert.equal(selectTopBarBanner(undefined), null);
  });

  it("selects hero banner with defaults for missing banner or empty fields", () => {
    assert.deepEqual(selectHeroBanner(SAMPLE_BANNERS), {
      title: "Autumn Micro-Lots",
      subtitle: "Freshly landed from Yirgacheffe.",
      cta_text: "Shop Micro-Lots",
      cta_href: "/shop/single-origin",
    });
    assert.deepEqual(selectHeroBanner([]), DEFAULT_HERO_BANNER);
    assert.deepEqual(selectHeroBanner(null), DEFAULT_HERO_BANNER);
    assert.deepEqual(
      selectHeroBanner([
        { id: 9, slug: "partial", placement: "hero", title: "Custom Title" },
      ]),
      {
        title: "Custom Title",
        subtitle: DEFAULT_HERO_BANNER.subtitle,
        cta_text: DEFAULT_HERO_BANNER.cta_text,
        cta_href: DEFAULT_HERO_BANNER.cta_href,
      }
    );
  });

  it("selects inline banner only when placement === 'inline'", () => {
    assert.equal(selectInlineBanner(SAMPLE_BANNERS)?.id, 3);
    assert.equal(selectInlineBanner([SAMPLE_BANNERS[0], SAMPLE_BANNERS[1]]), null);
    assert.equal(selectInlineBanner(null), null);
  });

  it("resolves default variant ID from ?view=card default_variant or full variants array", () => {
    assert.equal(
      resolveCardDefaultVariantId({
        default_variant: {
          id: 42,
          product_id: 1,
          sku: "SKU-42",
          label: "340g / Whole Bean",
          weight_grams: 340,
          grind_type: "whole_bean",
          price_cents: 1900,
          compare_at_price_cents: 0,
          stock_quantity: 12,
          is_default: true,
        },
      }),
      42
    );

    assert.equal(
      resolveCardDefaultVariantId({
        variants: [
          {
            id: 10,
            product_id: 1,
            sku: "SKU-10",
            label: "250g",
            weight_grams: 250,
            grind_type: "whole_bean",
            price_cents: 1600,
            compare_at_price_cents: 0,
            stock_quantity: 5,
            is_default: false,
          },
          {
            id: 11,
            product_id: 1,
            sku: "SKU-11",
            label: "500g",
            weight_grams: 500,
            grind_type: "whole_bean",
            price_cents: 2900,
            compare_at_price_cents: 0,
            stock_quantity: 5,
            is_default: true,
          },
        ],
      }),
      11
    );

    assert.equal(
      resolveCardDefaultVariantId({
        variants: [
          {
            id: 21,
            product_id: 2,
            sku: "SKU-21",
            label: "Standard",
            weight_grams: 0,
            grind_type: "none",
            price_cents: 4500,
            compare_at_price_cents: 0,
            stock_quantity: 3,
            is_default: false,
          },
        ],
      }),
      21
    );

    assert.equal(resolveCardDefaultVariantId({ variants: [] }), null);
    assert.equal(resolveCardDefaultVariantId(null), null);
  });

  it("computes subscription preview price with explicit or default 15% discount", () => {
    assert.equal(calculateSubscribePriceCents(2000), 1700);
    assert.equal(calculateSubscribePriceCents(2000, 20), 1600);
    assert.equal(calculateSubscribePriceCents(2000, 0), 1700);
    assert.equal(calculateSubscribePriceCents(2000, 100), 1700);
    assert.equal(calculateSubscribePriceCents(0, 15), 0);
  });
});
