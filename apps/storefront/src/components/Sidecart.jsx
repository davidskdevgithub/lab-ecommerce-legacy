"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useCart } from "../context/CartContext";
import { formatMoney } from "../lib/api";

// DUPLICATED BUSINESS LOGIC COPY #2 (Sidecart inline calculation)
// Intentionally duplicates discount, bundle, shipping threshold & promo rules in JS.
function computeSidecartSummary(items, promoCode) {
  let subtotal = 0;
  let subDiscount = 0;
  let coffeeBags = 0;
  let coffeePostSub = 0;

  for (let i = 0; i < (items || []).length; i++) {
    const it = items[i];
    const line = it.unit_price_cents * it.quantity;
    subtotal += line;

    let lineSub = 0;
    if (it.purchase_type === "subscription") {
      const pct = it.subscription_discount_pct || 15;
      lineSub = Math.round((line * pct) / 100);
      subDiscount += lineSub;
    }

    if (it.bag_count > 0) {
      coffeeBags += it.bag_count * it.quantity;
      coffeePostSub += line - lineSub;
    }
  }

  let bundleDiscount = 0;
  if (coffeeBags >= 3) {
    bundleDiscount = Math.round(coffeePostSub * 0.1);
  }

  const afterCore = Math.max(0, subtotal - subDiscount - bundleDiscount);
  const code = (promoCode || "").trim().toUpperCase();
  let promoDiscount = 0;
  let freeShipByPromo = false;

  if (code === "FIRST10") {
    promoDiscount = Math.round(afterCore * 0.1);
  } else if (code === "ROAST15" && subtotal >= 4000) {
    promoDiscount = Math.round(afterCore * 0.15);
  } else if (code === "FREESHIP") {
    freeShipByPromo = true;
  }

  const merchandise = Math.max(0, afterCore - promoDiscount);
  const freeShipping = subtotal > 0 && (merchandise >= 5000 || freeShipByPromo);
  const shipping = subtotal === 0 ? 0 : freeShipping ? 0 : 695;
  const remainingForFreeShipping = freeShipping ? 0 : Math.max(0, 5000 - merchandise);
  const bagsNeededForBundle = Math.max(0, 3 - coffeeBags);

  return {
    subtotal,
    subDiscount,
    bundleDiscount,
    promoDiscount,
    shipping,
    total: merchandise + shipping,
    coffeeBags,
    freeShipping,
    remainingForFreeShipping,
    bagsNeededForBundle,
  };
}

// Deliberate WCAG 2.2 AA violations:
// - No role="dialog", no aria-modal="true"
// - No focus trap, no focus return on close
// - No Escape key handler
// - Close/remove/stepper controls without labels or native button semantics
export default function Sidecart() {
  const router = useRouter();
  const { cart, isOpen, closeCart, updateItem, removeItem, applyPromo, loading } = useCart();
  const [promoInput, setPromoInput] = useState("");
  const [promoMsg, setPromoMsg] = useState("");

  if (!isOpen) return null;

  const items = cart.items || [];
  const summary = computeSidecartSummary(items, cart.promo_code);

  async function handleApplyPromo(e) {
    e.preventDefault();
    setPromoMsg("");
    try {
      await applyPromo(promoInput.trim());
      setPromoMsg(promoInput.trim() ? "Code applied." : "Code cleared.");
    } catch (err) {
      setPromoMsg(err.message || "Invalid code");
    }
  }

  return (
    <>
      <div className="sidecart-backdrop" onClick={closeCart} />
      <div className="sidecart-drawer" data-testid="sidecart-drawer">
        <div className="sidecart-head">
          <div style={{ fontFamily: "Cormorant Garamond, Georgia, serif", fontSize: "24px" }}>
            Your Bag ({cart.item_count || 0})
          </div>
          {/* Deliberate WCAG violation: clickable div with symbol only, no aria-label */}
          <div
            data-testid="sidecart-close"
            style={{ fontSize: "22px", cursor: "pointer", padding: "2px 8px" }}
            onClick={closeCart}
          >
            ×
          </div>
        </div>

        <div className="sidecart-progress">
          {summary.freeShipping ? (
            <div>Free standard shipping unlocked.</div>
          ) : (
            <div>
              Add <strong>{formatMoney(summary.remainingForFreeShipping)}</strong> more for free standard shipping ($50 threshold).
            </div>
          )}
          {summary.bagsNeededForBundle > 0 ? (
            <div style={{ marginTop: "4px", color: "#9c9186" }}>
              Add {summary.bagsNeededForBundle} more coffee bag(s) to unlock automatic 10% bundle savings.
            </div>
          ) : (
            <div style={{ marginTop: "4px", color: "#5c4a38" }}>
              3+ bag bundle discount active (10% off coffee bags).
            </div>
          )}
        </div>

        <div className="sidecart-items">
          {items.length === 0 ? (
            <div style={{ padding: "40px 0", textAlign: "center", color: "#8f8479" }}>
              <p style={{ marginBottom: "16px" }}>Your bag is empty.</p>
              <div
                className="btn-primary"
                onClick={() => {
                  closeCart();
                  router.push("/shop");
                }}
              >
                Explore Coffees
              </div>
            </div>
          ) : (
            items.map((item) => (
              <div key={item.id} className="sidecart-item" data-testid="sidecart-item">
                {/* Missing alt attribute */}
                <img src={item.image_url} />
                <div style={{ flex: 1 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "8px" }}>
                    <div style={{ fontWeight: 500, fontSize: "14px" }}>{item.product_name}</div>
                    <div
                      data-testid="sidecart-item-remove"
                      style={{ cursor: "pointer", color: "#a59b90", fontSize: "14px" }}
                      onClick={() => removeItem(item.id).catch(() => {})}
                    >
                      ×
                    </div>
                  </div>
                  <div style={{ fontSize: "12px", color: "#9b9187", marginTop: "2px" }}>
                    {item.variant_label}
                  </div>
                  {item.purchase_type === "subscription" ? (
                    <div style={{ fontSize: "11px", color: "#705d49", marginTop: "4px" }}>
                      Subscription · Every {item.subscription_interval_weeks || 4} weeks (-15%)
                    </div>
                  ) : item.is_subscribable ? (
                    <div
                      style={{
                        fontSize: "11px",
                        color: "#8f8377",
                        textDecoration: "underline",
                        marginTop: "4px",
                        cursor: "pointer",
                      }}
                      onClick={() =>
                        updateItem(item.id, {
                          purchase_type: "subscription",
                          subscription_interval_weeks: 4,
                        }).catch(() => {})
                      }
                    >
                      Switch to 4-week subscription &amp; save 15%
                    </div>
                  ) : null}

                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      marginTop: "10px",
                    }}
                  >
                    <div className="qty-control">
                      <div
                        className="qty-btn"
                        onClick={() =>
                          updateItem(item.id, { quantity: item.quantity - 1 }).catch(() => {})
                        }
                      >
                        -
                      </div>
                      <div className="qty-val">{item.quantity}</div>
                      <div
                        className="qty-btn"
                        onClick={() =>
                          updateItem(item.id, { quantity: item.quantity + 1 }).catch(() => {})
                        }
                      >
                        +
                      </div>
                    </div>
                    <div style={{ fontSize: "14px", fontWeight: 500 }}>
                      {formatMoney(item.line_subtotal_cents)}
                    </div>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        {items.length > 0 ? (
          <div className="sidecart-foot">
            <form onSubmit={handleApplyPromo} style={{ display: "flex", gap: "8px", marginBottom: "12px" }}>
              {/* Deliberate WCAG violation: input without label */}
              <input
                type="text"
                className="legacy-input"
                data-testid="sidecart-promo-input"
                placeholder="Promo code (FIRST10, ROAST15, FREESHIP)"
                value={promoInput}
                onChange={(e) => setPromoInput(e.target.value)}
                style={{ padding: "8px 10px", fontSize: "12px" }}
              />
              <button
                type="submit"
                className="btn-outline"
                data-testid="sidecart-promo-apply"
                disabled={loading}
              >
                Apply
              </button>
            </form>
            {promoMsg ? (
              <div style={{ fontSize: "12px", color: "#7a6f67", marginBottom: "10px" }}>{promoMsg}</div>
            ) : null}

            <div className="summary-row">
              <span>Subtotal</span>
              <span>{formatMoney(summary.subtotal)}</span>
            </div>
            {summary.subDiscount > 0 ? (
              <div className="summary-row" style={{ color: "#5e4a38" }}>
                <span>Subscription Savings (15%)</span>
                <span>-{formatMoney(summary.subDiscount)}</span>
              </div>
            ) : null}
            {summary.bundleDiscount > 0 ? (
              <div className="summary-row" style={{ color: "#5e4a38" }}>
                <span>3+ Bag Bundle (10%)</span>
                <span>-{formatMoney(summary.bundleDiscount)}</span>
              </div>
            ) : null}
            {summary.promoDiscount > 0 ? (
              <div className="summary-row" style={{ color: "#5e4a38" }}>
                <span>Promo ({cart.promo_code})</span>
                <span>-{formatMoney(summary.promoDiscount)}</span>
              </div>
            ) : null}
            <div className="summary-row">
              <span>Estimated Shipping</span>
              <span>{summary.shipping === 0 ? "Free" : formatMoney(summary.shipping)}</span>
            </div>
            <div className="summary-row total">
              <span>Total</span>
              <span>{formatMoney(summary.total)}</span>
            </div>

            <div
              className="btn-primary"
              data-testid="sidecart-checkout-cta"
              style={{ width: "100%", textAlign: "center", marginTop: "14px" }}
              onClick={() => {
                closeCart();
                router.push("/checkout");
              }}
            >
              Proceed to Checkout
            </div>
          </div>
        ) : null}
      </div>
    </>
  );
}
