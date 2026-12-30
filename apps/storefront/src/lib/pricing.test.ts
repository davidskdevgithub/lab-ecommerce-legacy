import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PricingBreakdown, ShippingMethod } from "../types/api.ts";
import {
  calculatePdpOffer,
  calculatePricingBreakdown,
  EXPRESS_SHIPPING_CENTS,
  FREE_SHIPPING_THRESHOLD_CENTS,
  getBagsNeededForBundle,
  normalizePricingBreakdown,
  STANDARD_SHIPPING_CENTS,
  type PricingLineItem,
  type PromoRule,
} from "./pricing.ts";

const FIRST10: PromoRule = {
  code: "FIRST10",
  discount_type: "percent",
  discount_value: 10,
  min_subtotal_cents: 0,
  active: true,
};

const ROAST15: PromoRule = {
  code: "ROAST15",
  discount_type: "percent",
  discount_value: 15,
  min_subtotal_cents: 4000,
  active: true,
};

const FREESHIP: PromoRule = {
  code: "FREESHIP",
  discount_type: "free_shipping",
  discount_value: 0,
  min_subtotal_cents: 0,
  active: true,
};

interface ParityTestCase {
  name: string;
  items: PricingLineItem[] | null;
  shippingMethod: ShippingMethod | "";
  promo: PromoRule | null;
  want: PricingBreakdown;
}

function makeBreakdown(overrides: Partial<PricingBreakdown>): PricingBreakdown {
  return {
    subtotal_cents: 0,
    subscription_discount_cents: 0,
    bundle_discount_cents: 0,
    promo_discount_cents: 0,
    shipping_cents: 0,
    total_cents: 0,
    total_coffee_bags: 0,
    free_shipping_unlocked: false,
    free_shipping_remaining_cents: 0,
    bundle_unlocked: false,
    ...overrides,
  };
}

// 1:1 parity suite mirrored from apps/api/internal/pricing/pricing_test.go (19 cases)
const GO_PARITY_CASES: ParityTestCase[] = [
  {
    name: "empty cart defaults to standard shipping and zero total",
    items: null,
    shippingMethod: "",
    promo: null,
    want: makeBreakdown({
      free_shipping_remaining_cents: FREE_SHIPPING_THRESHOLD_CENTS,
    }),
  },
  {
    name: "one-time single bag under $50 pays standard shipping",
    items: [{ unit_price_cents: 2200, quantity: 1, purchase_type: "one_time", bag_count: 1 }],
    shippingMethod: "standard",
    promo: null,
    want: makeBreakdown({
      subtotal_cents: 2200,
      shipping_cents: STANDARD_SHIPPING_CENTS,
      total_cents: 2895,
      total_coffee_bags: 1,
      free_shipping_remaining_cents: 2800,
    }),
  },
  {
    name: "one-time order at exact $50 threshold unlocks free standard shipping",
    items: [{ unit_price_cents: 2500, quantity: 2, purchase_type: "one_time", bag_count: 1 }],
    shippingMethod: "",
    promo: null,
    want: makeBreakdown({
      subtotal_cents: 5000,
      shipping_cents: 0,
      total_cents: 5000,
      total_coffee_bags: 2,
      free_shipping_unlocked: true,
      free_shipping_remaining_cents: 0,
    }),
  },
  {
    name: "express shipping still charges $14.95 even when free shipping is unlocked",
    items: [{ unit_price_cents: 3000, quantity: 2, purchase_type: "one_time", bag_count: 1 }],
    shippingMethod: "express",
    promo: null,
    want: makeBreakdown({
      subtotal_cents: 6000,
      shipping_cents: EXPRESS_SHIPPING_CENTS,
      total_cents: 7495,
      total_coffee_bags: 2,
      free_shipping_unlocked: true,
      free_shipping_remaining_cents: 0,
    }),
  },
  {
    name: "subscription uses default 15% discount when pct is zero and rounds halves",
    items: [
      {
        unit_price_cents: 1950,
        quantity: 1,
        purchase_type: "subscription",
        subscription_interval_weeks: 4,
        subscription_discount_pct: 0,
        bag_count: 1,
      },
    ],
    shippingMethod: "standard",
    promo: null,
    want: makeBreakdown({
      subtotal_cents: 1950,
      subscription_discount_cents: 293,
      shipping_cents: STANDARD_SHIPPING_CENTS,
      total_cents: 2352,
      total_coffee_bags: 1,
      free_shipping_remaining_cents: 3343,
    }),
  },
  {
    name: "subscription honors explicit custom discount percentage",
    items: [
      {
        unit_price_cents: 2000,
        quantity: 2,
        purchase_type: "subscription",
        subscription_interval_weeks: 2,
        subscription_discount_pct: 20,
        bag_count: 1,
      },
    ],
    shippingMethod: "standard",
    promo: null,
    want: makeBreakdown({
      subtotal_cents: 4000,
      subscription_discount_cents: 800,
      shipping_cents: STANDARD_SHIPPING_CENTS,
      total_cents: 3895,
      total_coffee_bags: 2,
      free_shipping_remaining_cents: 1800,
    }),
  },
  {
    name: "bundle 3+ coffee bags applies 10% to coffee post-subscription only and excludes accessories",
    items: [
      { unit_price_cents: 2000, quantity: 2, purchase_type: "subscription", subscription_discount_pct: 15, bag_count: 1 },
      { unit_price_cents: 2200, quantity: 1, purchase_type: "one_time", bag_count: 1 },
      { unit_price_cents: 4500, quantity: 1, purchase_type: "one_time", bag_count: 0 },
    ],
    shippingMethod: "standard",
    promo: null,
    want: makeBreakdown({
      subtotal_cents: 10700,
      subscription_discount_cents: 600,
      bundle_discount_cents: 560,
      shipping_cents: 0,
      total_cents: 9540,
      total_coffee_bags: 3,
      bundle_unlocked: true,
      free_shipping_unlocked: true,
      free_shipping_remaining_cents: 0,
    }),
  },
  {
    name: "multi-bag bundle SKU (bag_count=3, qty=1) unlocks 3+ bundle discount",
    items: [{ unit_price_cents: 5500, quantity: 1, purchase_type: "one_time", bag_count: 3 }],
    shippingMethod: "standard",
    promo: null,
    want: makeBreakdown({
      subtotal_cents: 5500,
      bundle_discount_cents: 550,
      shipping_cents: STANDARD_SHIPPING_CENTS,
      total_cents: 5645,
      total_coffee_bags: 3,
      bundle_unlocked: true,
      free_shipping_remaining_cents: 50,
    }),
  },
  {
    name: "CRITICAL $50 threshold pre- vs post-promo drift guard (FIRST10 drops $54 subtotal to $48.60 -> charges $6.95)",
    items: [{ unit_price_cents: 2700, quantity: 2, purchase_type: "one_time", bag_count: 1 }],
    shippingMethod: "standard",
    promo: FIRST10,
    want: makeBreakdown({
      subtotal_cents: 5400,
      promo_discount_cents: 540,
      shipping_cents: STANDARD_SHIPPING_CENTS,
      total_cents: 5555,
      total_coffee_bags: 2,
      free_shipping_unlocked: false,
      free_shipping_remaining_cents: 140,
      applied_promo_code: "FIRST10",
    }),
  },
  {
    name: "CRITICAL $50 threshold post-promo unlocks free shipping when merchandise >= $50 ($56 with FIRST10 -> $50.40)",
    items: [{ unit_price_cents: 2800, quantity: 2, purchase_type: "one_time", bag_count: 1 }],
    shippingMethod: "standard",
    promo: FIRST10,
    want: makeBreakdown({
      subtotal_cents: 5600,
      promo_discount_cents: 560,
      shipping_cents: 0,
      total_cents: 5040,
      total_coffee_bags: 2,
      free_shipping_unlocked: true,
      free_shipping_remaining_cents: 0,
      applied_promo_code: "FIRST10",
    }),
  },
  {
    name: "ROAST15 rejected when subtotal is below $40 minimum",
    items: [{ unit_price_cents: 1999, quantity: 2, purchase_type: "one_time", bag_count: 1 }],
    shippingMethod: "standard",
    promo: ROAST15,
    want: makeBreakdown({
      subtotal_cents: 3998,
      shipping_cents: STANDARD_SHIPPING_CENTS,
      total_cents: 4693,
      total_coffee_bags: 2,
      free_shipping_remaining_cents: 1002,
      promo_error: "Order does not meet minimum subtotal for promo code",
    }),
  },
  {
    name: "ROAST15 checks minimum against raw subtotal and applies 15% after subscription and bundle discounts",
    items: [
      { unit_price_cents: 1500, quantity: 3, purchase_type: "subscription", subscription_discount_pct: 15, bag_count: 1 },
    ],
    shippingMethod: "standard",
    promo: ROAST15,
    want: makeBreakdown({
      subtotal_cents: 4500,
      subscription_discount_cents: 675,
      bundle_discount_cents: 383,
      promo_discount_cents: 516,
      shipping_cents: STANDARD_SHIPPING_CENTS,
      total_cents: 3621,
      total_coffee_bags: 3,
      bundle_unlocked: true,
      free_shipping_remaining_cents: 2074,
      applied_promo_code: "ROAST15",
    }),
  },
  {
    name: "FREESHIP unlocks free standard shipping below $50",
    items: [{ unit_price_cents: 1800, quantity: 1, purchase_type: "one_time", bag_count: 1 }],
    shippingMethod: "standard",
    promo: FREESHIP,
    want: makeBreakdown({
      subtotal_cents: 1800,
      shipping_cents: 0,
      total_cents: 1800,
      total_coffee_bags: 1,
      free_shipping_unlocked: true,
      free_shipping_remaining_cents: 0,
      applied_promo_code: "FREESHIP",
    }),
  },
  {
    name: "FREESHIP does not waive express shipping fee",
    items: [{ unit_price_cents: 1800, quantity: 1, purchase_type: "one_time", bag_count: 1 }],
    shippingMethod: "express",
    promo: FREESHIP,
    want: makeBreakdown({
      subtotal_cents: 1800,
      shipping_cents: EXPRESS_SHIPPING_CENTS,
      total_cents: 3295,
      total_coffee_bags: 1,
      free_shipping_unlocked: true,
      free_shipping_remaining_cents: 0,
      applied_promo_code: "FREESHIP",
    }),
  },
  {
    name: "lowercase promo code is normalized to uppercase",
    items: [{ unit_price_cents: 2000, quantity: 1, purchase_type: "one_time", bag_count: 1 }],
    shippingMethod: "standard",
    promo: {
      code: "first10",
      discount_type: "percent",
      discount_value: 10,
      min_subtotal_cents: 0,
      active: true,
    },
    want: makeBreakdown({
      subtotal_cents: 2000,
      promo_discount_cents: 200,
      shipping_cents: STANDARD_SHIPPING_CENTS,
      total_cents: 2495,
      total_coffee_bags: 1,
      free_shipping_remaining_cents: 3200,
      applied_promo_code: "FIRST10",
    }),
  },
  {
    name: "inactive promo sets promo_error and grants no discount",
    items: [{ unit_price_cents: 2500, quantity: 1, purchase_type: "one_time", bag_count: 1 }],
    shippingMethod: "standard",
    promo: {
      code: "EXPIRED20",
      discount_type: "percent",
      discount_value: 20,
      min_subtotal_cents: 0,
      active: false,
    },
    want: makeBreakdown({
      subtotal_cents: 2500,
      shipping_cents: STANDARD_SHIPPING_CENTS,
      total_cents: 3195,
      total_coffee_bags: 1,
      free_shipping_remaining_cents: 2500,
      promo_error: "Promo code is no longer active",
    }),
  },
  {
    name: "full stack: subscription + bundle 3+ + accessory + FIRST10 + express shipping",
    items: [
      { unit_price_cents: 2200, quantity: 2, purchase_type: "subscription", subscription_discount_pct: 15, bag_count: 1 },
      { unit_price_cents: 2400, quantity: 1, purchase_type: "one_time", bag_count: 1 },
      { unit_price_cents: 3000, quantity: 1, purchase_type: "one_time", bag_count: 0 },
    ],
    shippingMethod: "express",
    promo: FIRST10,
    want: makeBreakdown({
      subtotal_cents: 9800,
      subscription_discount_cents: 660,
      bundle_discount_cents: 614,
      promo_discount_cents: 853,
      shipping_cents: EXPRESS_SHIPPING_CENTS,
      total_cents: 9168,
      total_coffee_bags: 3,
      bundle_unlocked: true,
      free_shipping_unlocked: true,
      free_shipping_remaining_cents: 0,
      applied_promo_code: "FIRST10",
    }),
  },
  {
    name: "clamps afterCoreDiscounts to zero when discounts exceed subtotal",
    items: [
      { unit_price_cents: 1000, quantity: 1, purchase_type: "subscription", subscription_discount_pct: 120, bag_count: 1 },
    ],
    shippingMethod: "standard",
    promo: FIRST10,
    want: makeBreakdown({
      subtotal_cents: 1000,
      subscription_discount_cents: 1200,
      promo_discount_cents: 0,
      shipping_cents: STANDARD_SHIPPING_CENTS,
      total_cents: STANDARD_SHIPPING_CENTS,
      total_coffee_bags: 1,
      free_shipping_remaining_cents: FREE_SHIPPING_THRESHOLD_CENTS,
      applied_promo_code: "FIRST10",
    }),
  },
  {
    name: "clamps merchandiseTotal to zero when promo exceeds afterCoreDiscounts",
    items: [{ unit_price_cents: 1000, quantity: 1, purchase_type: "one_time", bag_count: 1 }],
    shippingMethod: "standard",
    promo: {
      code: "OVER100",
      discount_type: "percent",
      discount_value: 150,
      min_subtotal_cents: 0,
      active: true,
    },
    want: makeBreakdown({
      subtotal_cents: 1000,
      promo_discount_cents: 1500,
      shipping_cents: STANDARD_SHIPPING_CENTS,
      total_cents: STANDARD_SHIPPING_CENTS,
      total_coffee_bags: 1,
      free_shipping_remaining_cents: FREE_SHIPPING_THRESHOLD_CENTS,
      applied_promo_code: "OVER100",
    }),
  },
];

describe("pricing — 1:1 parity against apps/api/internal/pricing/pricing.go", () => {
  for (const tc of GO_PARITY_CASES) {
    it(tc.name, () => {
      const got = calculatePricingBreakdown(tc.items, tc.shippingMethod, tc.promo);
      assert.deepEqual(got, tc.want);
    });
  }
});

describe("pricing — calculatePdpOffer & CartResponse helpers", () => {
  it("computes single-bag one-time PDP offer below free shipping threshold", () => {
    const offer = calculatePdpOffer(2200, 1, "one_time", 1, 15);
    assert.deepEqual(offer, {
      rawLine: 2200,
      subscriptionSavings: 0,
      bundleSavings: 0,
      estimatedTotal: 2200,
      freeShipping: false,
      bags: 1,
      unitEffectiveCents: 2200,
    });
  });

  it("computes 3-bag subscription PDP offer with stacked 15% + 10% bundle discount", () => {
    // 3 * 2400 = 7200; sub 15% = 1080 -> 6120; bundle 10% = 612 -> 5508 (>= 5000 free shipping)
    const offer = calculatePdpOffer(2400, 3, "subscription", 1, 15);
    assert.deepEqual(offer, {
      rawLine: 7200,
      subscriptionSavings: 1080,
      bundleSavings: 612,
      estimatedTotal: 5508,
      freeShipping: true,
      bags: 3,
      unitEffectiveCents: 1836,
    });
  });

  it("excludes accessories (bagCount = 0) from 3+ bag bundle discount", () => {
    const offer = calculatePdpOffer(3000, 3, "one_time", 0, 15);
    assert.equal(offer.bundleSavings, 0);
    assert.equal(offer.estimatedTotal, 9000);
    assert.equal(offer.freeShipping, true);
    assert.equal(offer.bags, 0);
  });

  it("normalizes missing pricing and computes bags needed for bundle", () => {
    const empty = normalizePricingBreakdown(undefined);
    assert.equal(empty.total_cents, 0);
    assert.equal(empty.free_shipping_remaining_cents, FREE_SHIPPING_THRESHOLD_CENTS);
    assert.equal(getBagsNeededForBundle(empty), 3);
    assert.equal(getBagsNeededForBundle({ total_coffee_bags: 2 }), 1);
    assert.equal(getBagsNeededForBundle({ total_coffee_bags: 4 }), 0);
  });
});
