// DUPLICATED BUSINESS LOGIC COPY #1 (PDP view)
// Intentionally duplicated across PDP, Sidecart, and Checkout in plain JS without tests.

export function calculatePdpOffer(unitPriceCents, quantity, purchaseType, bagCount, subscriptionPct) {
  const qty = Math.max(1, Number(quantity || 1));
  const rawLine = unitPriceCents * qty;
  const subPct = subscriptionPct || 15;

  let subscriptionSavings = 0;
  if (purchaseType === "subscription") {
    subscriptionSavings = Math.round((rawLine * subPct) / 100);
  }

  const afterSub = rawLine - subscriptionSavings;
  const bags = (bagCount || 0) * qty;
  let bundleSavings = 0;
  if (bags >= 3) {
    bundleSavings = Math.round(afterSub * 0.1);
  }

  const estimatedTotal = afterSub - bundleSavings;
  const freeShipping = estimatedTotal >= 5000;

  return {
    rawLine,
    subscriptionSavings,
    bundleSavings,
    estimatedTotal,
    freeShipping,
    bags,
    unitEffectiveCents: Math.round(estimatedTotal / qty),
  };
}
