"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useCart } from "../../context/CartContext";
import { clientApiFetch, formatMoney } from "../../lib/api";
import { trackFunnelEvent } from "../../lib/rum/client";

// DUPLICATED BUSINESS LOGIC COPY #3 (Checkout inline calculation)
// Intentionally duplicated with a subtle legacy drift: checks free shipping on
// raw subtotal before promo discount, whereas Go API checks post-discount total.
function computeCheckoutTotals(items, shippingMethod, promoCode) {
  let subtotal = 0;
  let subDiscount = 0;
  let bags = 0;
  let coffeeBase = 0;

  for (const item of items || []) {
    const line = item.unit_price_cents * item.quantity;
    subtotal += line;
    let s = 0;
    if (item.purchase_type === "subscription") {
      s = Math.round(line * ((item.subscription_discount_pct || 15) / 100));
      subDiscount += s;
    }
    if (item.bag_count > 0) {
      bags += item.bag_count * item.quantity;
      coffeeBase += line - s;
    }
  }

  const bundleDiscount = bags >= 3 ? Math.round(coffeeBase * 0.1) : 0;
  const afterCore = Math.max(0, subtotal - subDiscount - bundleDiscount);
  const code = (promoCode || "").trim().toUpperCase();

  let promoDiscount = 0;
  let promoFreeShip = false;
  if (code === "FIRST10") {
    promoDiscount = Math.round(afterCore * 0.1);
  } else if (code === "ROAST15" && subtotal >= 4000) {
    promoDiscount = Math.round(afterCore * 0.15);
  } else if (code === "FREESHIP") {
    promoFreeShip = true;
  }

  // Subtle legacy drift vs backend: checks subtotal >= 5000 before promo discount
  const freeStandard = subtotal >= 5000 || promoFreeShip;
  const shipping =
    subtotal === 0
      ? 0
      : shippingMethod === "express"
      ? 1495
      : freeStandard
      ? 0
      : 695;

  return {
    subtotal,
    subDiscount,
    bundleDiscount,
    promoDiscount,
    shipping,
    total: Math.max(0, afterCore - promoDiscount) + shipping,
    bags,
  };
}

export default function CheckoutPage() {
  const router = useRouter();
  const { cart, refreshCart } = useCart();

  const [customerEmail, setCustomerEmail] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [line1, setLine1] = useState("");
  const [line2, setLine2] = useState("");
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [postalCode, setPostalCode] = useState("");
  const [shippingMethod, setShippingMethod] = useState("standard");
  const [promoCode, setPromoCode] = useState(cart.promo_code || "");
  const [cardNumber, setCardNumber] = useState("4242 4242 4242 4242");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [order, setOrder] = useState(null);

  const items = cart.items || [];
  const activePromo = promoCode || cart.promo_code || "";
  const totals = computeCheckoutTotals(items, shippingMethod, activePromo);

  async function handleCheckout(e) {
    e.preventDefault();
    setErrorMsg("");
    setSubmitting(true);
    trackFunnelEvent("checkout_started");
    try {
      const data = await clientApiFetch("/api/checkout", {
        method: "POST",
        body: JSON.stringify({
          customer_email: customerEmail,
          customer_name: customerName,
          shipping_address: {
            line1,
            line2,
            city,
            state,
            postal_code: postalCode,
            country: "US",
          },
          shipping_method: shippingMethod,
          promo_code: activePromo,
        }),
      });
      setOrder(data.order);
      trackFunnelEvent("checkout_completed");
      await refreshCart();
    } catch (err) {
      trackFunnelEvent("checkout_failed");
      setErrorMsg(err.message || "Checkout failed. Please check your details.");
    } finally {
      setSubmitting(false);
    }
  }

  if (order) {
    return (
      <div className="page-container">
        <div
          className="checkout-card"
          data-testid="checkout-order-confirmation"
          style={{ maxWidth: "680px", margin: "0 auto" }}
        >
          <div className="product-meta-muted">ORDER CONFIRMED</div>
          <h1
            style={{
              fontFamily: "Cormorant Garamond, Georgia, serif",
              fontSize: "40px",
              fontWeight: 500,
              margin: "8px 0 12px",
            }}
          >
            Thank you, {order.customer_name}
          </h1>
          <p style={{ fontSize: "15px", color: "#4a4038", marginBottom: "20px" }}>
            Order <strong data-testid="checkout-order-number">{order.order_number}</strong> has been queued for our next roast batch.
            A receipt was prepared for <strong>{order.customer_email}</strong>.
          </p>

          <div style={{ borderTop: "1px solid #e6dfd6", paddingTop: "16px", marginBottom: "20px" }}>
            <div className="summary-row">
              <span>Subtotal</span>
              <span>{formatMoney(order.pricing.subtotal_cents)}</span>
            </div>
            {order.pricing.subscription_discount_cents > 0 ? (
              <div className="summary-row">
                <span>Subscription Savings</span>
                <span>-{formatMoney(order.pricing.subscription_discount_cents)}</span>
              </div>
            ) : null}
            {order.pricing.bundle_discount_cents > 0 ? (
              <div className="summary-row">
                <span>Bundle Savings</span>
                <span>-{formatMoney(order.pricing.bundle_discount_cents)}</span>
              </div>
            ) : null}
            {order.pricing.promo_discount_cents > 0 ? (
              <div className="summary-row">
                <span>Promo ({order.pricing.applied_promo_code})</span>
                <span>-{formatMoney(order.pricing.promo_discount_cents)}</span>
              </div>
            ) : null}
            <div className="summary-row">
              <span>Shipping ({order.shipping_method})</span>
              <span>
                {order.pricing.shipping_cents === 0
                  ? "Free"
                  : formatMoney(order.pricing.shipping_cents)}
              </span>
            </div>
            <div className="summary-row total">
              <span>Total Charged</span>
              <span>{formatMoney(order.pricing.total_cents)}</span>
            </div>
          </div>

          <div className="btn-primary" onClick={() => router.push("/shop")}>
            Continue Shopping
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="page-container">
      <div className="product-meta-muted">CHECKOUT</div>
      <h1
        style={{
          fontFamily: "Cormorant Garamond, Georgia, serif",
          fontSize: "42px",
          fontWeight: 500,
          margin: "6px 0 28px",
        }}
      >
        Complete Your Order
      </h1>

      {items.length === 0 ? (
        <div
          className="checkout-card"
          data-testid="checkout-empty-state"
          style={{ textAlign: "center", padding: "48px 24px" }}
        >
          <p style={{ marginBottom: "16px", color: "#7a6f67" }}>Your bag is currently empty.</p>
          <div className="btn-primary" onClick={() => router.push("/shop")}>
            Browse Coffees
          </div>
        </div>
      ) : (
        <div className="checkout-grid">
          <form className="checkout-card" onSubmit={handleCheckout}>
            {/* Deliberate WCAG violations: inputs with placeholders only, no <label> or aria-label */}
            <h4 style={{ fontFamily: "Cormorant Garamond, Georgia, serif", fontSize: "24px" }}>
              Contact &amp; Shipping
            </h4>
            <div className="form-grid">
              <input
                type="email"
                className="legacy-input full"
                data-testid="checkout-email"
                placeholder="Email address *"
                value={customerEmail}
                onChange={(e) => setCustomerEmail(e.target.value)}
                required
              />
              <input
                type="text"
                className="legacy-input full"
                data-testid="checkout-name"
                placeholder="Full name *"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                required
              />
              <input
                type="text"
                className="legacy-input full"
                data-testid="checkout-address-line1"
                placeholder="Street address *"
                value={line1}
                onChange={(e) => setLine1(e.target.value)}
                required
              />
              <input
                type="text"
                className="legacy-input full"
                data-testid="checkout-address-line2"
                placeholder="Apartment, suite, etc. (optional)"
                value={line2}
                onChange={(e) => setLine2(e.target.value)}
              />
              <input
                type="text"
                className="legacy-input"
                data-testid="checkout-city"
                placeholder="City *"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                required
              />
              <input
                type="text"
                className="legacy-input"
                data-testid="checkout-state"
                placeholder="State / Region"
                value={state}
                onChange={(e) => setState(e.target.value)}
              />
              <input
                type="text"
                className="legacy-input"
                data-testid="checkout-postal-code"
                placeholder="Postal code"
                value={postalCode}
                onChange={(e) => setPostalCode(e.target.value)}
              />
              <input
                type="text"
                className="legacy-input"
                data-testid="checkout-promo-code"
                placeholder="Promo code (optional)"
                value={promoCode}
                onChange={(e) => setPromoCode(e.target.value)}
              />
            </div>

            <div style={{ marginTop: "24px" }}>
              <div className="variant-label">Shipping Method</div>
              <div className="variant-pills">
                <div
                  className={"variant-pill " + (shippingMethod === "standard" ? "selected" : "")}
                  data-testid="checkout-shipping-standard"
                  onClick={() => setShippingMethod("standard")}
                >
                  Standard (3–5 days) — {totals.subtotal >= 5000 ? "Free" : "$6.95"}
                </div>
                <div
                  className={"variant-pill " + (shippingMethod === "express" ? "selected" : "")}
                  data-testid="checkout-shipping-express"
                  onClick={() => setShippingMethod("express")}
                >
                  Express (1–2 days) — $14.95
                </div>
              </div>
            </div>

            <div style={{ marginTop: "24px" }}>
              <div className="variant-label">Simulated Payment</div>
              <input
                type="text"
                className="legacy-input"
                placeholder="Card number"
                value={cardNumber}
                onChange={(e) => setCardNumber(e.target.value)}
              />
            </div>

            {errorMsg ? (
              <div style={{ color: "#9c2b23", fontSize: "13px", marginTop: "14px" }}>{errorMsg}</div>
            ) : null}

            <button
              type="submit"
              className="btn-primary"
              data-testid="checkout-submit"
              disabled={submitting}
              style={{ width: "100%", marginTop: "22px" }}
            >
              {submitting ? "Placing Order..." : "Place Order — " + formatMoney(totals.total)}
            </button>
          </form>

          <div className="checkout-card">
            <h4
              style={{
                fontFamily: "Cormorant Garamond, Georgia, serif",
                fontSize: "24px",
                marginBottom: "16px",
              }}
            >
              Order Summary ({cart.item_count} items)
            </h4>

            {items.map((item) => (
              <div
                key={item.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: "12px",
                  paddingBottom: "12px",
                  marginBottom: "12px",
                  borderBottom: "1px solid #eee8df",
                  fontSize: "13px",
                }}
              >
                <div>
                  <div style={{ fontWeight: 500 }}>
                    {item.product_name} × {item.quantity}
                  </div>
                  <div style={{ color: "#9c9186" }}>
                    {item.variant_label}
                    {item.purchase_type === "subscription"
                      ? ` · Subscribed (${item.subscription_interval_weeks || 4}w)`
                      : ""}
                  </div>
                </div>
                <div style={{ fontWeight: 500 }}>{formatMoney(item.line_subtotal_cents)}</div>
              </div>
            ))}

            <div className="summary-row">
              <span>Subtotal</span>
              <span>{formatMoney(totals.subtotal)}</span>
            </div>
            {totals.subDiscount > 0 ? (
              <div className="summary-row">
                <span>Subscription Discount (15%)</span>
                <span>-{formatMoney(totals.subDiscount)}</span>
              </div>
            ) : null}
            {totals.bundleDiscount > 0 ? (
              <div className="summary-row">
                <span>3+ Bag Bundle (10%)</span>
                <span>-{formatMoney(totals.bundleDiscount)}</span>
              </div>
            ) : null}
            {totals.promoDiscount > 0 ? (
              <div className="summary-row">
                <span>Promo ({activePromo.toUpperCase()})</span>
                <span>-{formatMoney(totals.promoDiscount)}</span>
              </div>
            ) : null}
            <div className="summary-row">
              <span>Shipping</span>
              <span>{totals.shipping === 0 ? "Free" : formatMoney(totals.shipping)}</span>
            </div>
            <div className="summary-row total">
              <span>Estimated Total</span>
              <span>{formatMoney(totals.total)}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
