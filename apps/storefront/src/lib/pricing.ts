import type {
  PricingBreakdown,
  PromoDiscountType,
  PurchaseType,
  ShippingMethod,
} from "../types/api.ts";

export const STANDARD_SHIPPING_CENTS = 695;
export const EXPRESS_SHIPPING_CENTS = 1495;
export const FREE_SHIPPING_THRESHOLD_CENTS = 5000; // $50.00
export const BUNDLE_BAG_THRESHOLD = 3;
export const BUNDLE_DISCOUNT_PCT = 10;
export const DEFAULT_SUBSCRIPTION_PCT = 15;

export interface PricingLineItem {
  unit_price_cents: number;
  quantity: number;
  purchase_type: PurchaseType;
  subscription_interval_weeks?: number | null;
  subscription_discount_pct?: number;
  bag_count?: number;
}

export interface PromoRule {
  code: string;
  discount_type: PromoDiscountType;
  discount_value: number;
  min_subtotal_cents: number;
  active: boolean;
}

export interface PdpOfferPreview {
  rawLine: number;
  subscriptionSavings: number;
  bundleSavings: number;
  estimatedTotal: number;
  freeShipping: boolean;
  bags: number;
  unitEffectiveCents: number;
}

export const EMPTY_PRICING_BREAKDOWN: PricingBreakdown = {
  subtotal_cents: 0,
  subscription_discount_cents: 0,
  bundle_discount_cents: 0,
  promo_discount_cents: 0,
  shipping_cents: 0,
  total_cents: 0,
  total_coffee_bags: 0,
  free_shipping_unlocked: false,
  free_shipping_remaining_cents: FREE_SHIPPING_THRESHOLD_CENTS,
  bundle_unlocked: false,
};

/**
 * 1:1 mirror of apps/api/internal/pricing/pricing.go#Calculate.
 * Sidecart and Checkout MUST consume server-authoritative CartResponse.pricing;
 * this module is used for instant PDP previews and CI parity verification.
 */
export function calculatePricingBreakdown(
  items: readonly PricingLineItem[] | null | undefined,
  shippingMethod: ShippingMethod | "" = "standard",
  promo: PromoRule | null = null
): PricingBreakdown {
  const breakdown: PricingBreakdown = {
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
  };

  const resolvedShipping: ShippingMethod =
    shippingMethod === "express" ? "express" : "standard";

  let coffeePostSubCents = 0;

  for (const item of items ?? []) {
    const lineSub = item.unit_price_cents * item.quantity;
    breakdown.subtotal_cents += lineSub;

    let lineSubDiscount = 0;
    if (item.purchase_type === "subscription") {
      const pct =
        item.subscription_discount_pct && item.subscription_discount_pct > 0
          ? item.subscription_discount_pct
          : DEFAULT_SUBSCRIPTION_PCT;
      lineSubDiscount = Math.round((lineSub * pct) / 100);
      breakdown.subscription_discount_cents += lineSubDiscount;
    }

    const bagCount = item.bag_count ?? 0;
    if (bagCount > 0) {
      breakdown.total_coffee_bags += bagCount * item.quantity;
      coffeePostSubCents += lineSub - lineSubDiscount;
    }
  }

  if (breakdown.total_coffee_bags >= BUNDLE_BAG_THRESHOLD) {
    breakdown.bundle_unlocked = true;
    breakdown.bundle_discount_cents = Math.round(
      (coffeePostSubCents * BUNDLE_DISCOUNT_PCT) / 100
    );
  }

  let afterCoreDiscounts =
    breakdown.subtotal_cents -
    breakdown.subscription_discount_cents -
    breakdown.bundle_discount_cents;
  if (afterCoreDiscounts < 0) {
    afterCoreDiscounts = 0;
  }

  let freeShipFromPromo = false;
  if (promo && promo.code !== "") {
    if (!promo.active) {
      breakdown.promo_error = "Promo code is no longer active";
    } else if (breakdown.subtotal_cents < promo.min_subtotal_cents) {
      breakdown.promo_error = "Order does not meet minimum subtotal for promo code";
    } else {
      breakdown.applied_promo_code = promo.code.toUpperCase();
      if (promo.discount_type === "percent") {
        breakdown.promo_discount_cents = Math.round(
          (afterCoreDiscounts * promo.discount_value) / 100
        );
      } else if (promo.discount_type === "free_shipping") {
        freeShipFromPromo = true;
      }
    }
  }

  let merchandiseTotal = afterCoreDiscounts - breakdown.promo_discount_cents;
  if (merchandiseTotal < 0) {
    merchandiseTotal = 0;
  }

  if (breakdown.subtotal_cents === 0) {
    breakdown.shipping_cents = 0;
    breakdown.free_shipping_remaining_cents = FREE_SHIPPING_THRESHOLD_CENTS;
    breakdown.total_cents = 0;
    return breakdown;
  }

  if (merchandiseTotal >= FREE_SHIPPING_THRESHOLD_CENTS || freeShipFromPromo) {
    breakdown.free_shipping_unlocked = true;
    breakdown.free_shipping_remaining_cents = 0;
  } else {
    breakdown.free_shipping_remaining_cents =
      FREE_SHIPPING_THRESHOLD_CENTS - merchandiseTotal;
  }

  if (resolvedShipping === "express") {
    breakdown.shipping_cents = EXPRESS_SHIPPING_CENTS;
  } else {
    breakdown.shipping_cents = breakdown.free_shipping_unlocked
      ? 0
      : STANDARD_SHIPPING_CENTS;
  }

  breakdown.total_cents = merchandiseTotal + breakdown.shipping_cents;
  return breakdown;
}

/**
 * Instant single-item preview for PDP before adding to the server cart.
 * Delegates all discount and threshold rules to calculatePricingBreakdown.
 */
export function calculatePdpOffer(
  unitPriceCents: number,
  quantity: number,
  purchaseType: PurchaseType,
  bagCount = 0,
  subscriptionPct = DEFAULT_SUBSCRIPTION_PCT
): PdpOfferPreview {
  const qty = Math.max(1, Number(quantity || 1));
  const breakdown = calculatePricingBreakdown(
    [
      {
        unit_price_cents: Number(unitPriceCents || 0),
        quantity: qty,
        purchase_type: purchaseType,
        bag_count: Number(bagCount || 0),
        subscription_discount_pct: Number(subscriptionPct || 0),
      },
    ],
    "standard",
    null
  );

  const estimatedTotal = Math.max(
    0,
    breakdown.subtotal_cents -
      breakdown.subscription_discount_cents -
      breakdown.bundle_discount_cents
  );

  return {
    rawLine: breakdown.subtotal_cents,
    subscriptionSavings: breakdown.subscription_discount_cents,
    bundleSavings: breakdown.bundle_discount_cents,
    estimatedTotal,
    freeShipping: breakdown.free_shipping_unlocked,
    bags: breakdown.total_coffee_bags,
    unitEffectiveCents: Math.round(estimatedTotal / qty),
  };
}

export function normalizePricingBreakdown(
  pricing?: Partial<PricingBreakdown> | null
): PricingBreakdown {
  if (!pricing) {
    return { ...EMPTY_PRICING_BREAKDOWN };
  }
  return {
    ...EMPTY_PRICING_BREAKDOWN,
    ...pricing,
  };
}

export function getBagsNeededForBundle(
  pricing?: Partial<PricingBreakdown> | null
): number {
  const currentBags = pricing?.total_coffee_bags ?? 0;
  return Math.max(0, BUNDLE_BAG_THRESHOLD - currentBags);
}
