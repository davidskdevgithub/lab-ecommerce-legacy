"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useCart } from "../../context/CartContext";
import { clientApiFetch, formatMoney } from "../../lib/api";
import {
  EXPRESS_SHIPPING_CENTS,
  normalizePricingBreakdown,
  STANDARD_SHIPPING_CENTS,
} from "../../lib/pricing";
import { trackFunnelEvent } from "../../lib/rum/client";

export default function CheckoutPage() {
  const router = useRouter();
  const {
    cart,
    cartShippingMethod,
    refreshCart,
    applyPromo,
    loading: cartLoading,
  } = useCart();

  const [customerEmail, setCustomerEmail] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [line1, setLine1] = useState("");
  const [line2, setLine2] = useState("");
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [postalCode, setPostalCode] = useState("");
  const [shippingMethod, setShippingMethod] = useState("standard");
  const [promoCode, setPromoCode] = useState(cart.promo_code || "");
  const [promoTouched, setPromoTouched] = useState(false);
  const [promoFeedback, setPromoFeedback] = useState("");
  const [cardNumber, setCardNumber] = useState("4242 4242 4242 4242");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [order, setOrder] = useState(null);
  const promoSyncInFlightRef = useRef(false);

  // Sync server-authoritative pricing only when shippingMethod differs from the
  // last synced cart shipping method (avoids redundant overlapping mount fetch)
  useEffect(() => {
    if (shippingMethod === cartShippingMethod) return;
    refreshCart(shippingMethod);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shippingMethod, cartShippingMethod]);

  // Hydrate promo input from server cart without overwriting user edits
  useEffect(() => {
    if (!promoTouched) {
      setPromoCode(cart.promo_code || "");
    }
  }, [cart.promo_code, promoTouched]);

  const items = cart.items || [];
  const pricing = normalizePricingBreakdown(cart.pricing);
  const appliedPromoCode = pricing.applied_promo_code || cart.promo_code || "";

  async function syncPromoWithServer(rawCode) {
    if (promoSyncInFlightRef.current) return false;
    const normalized = (rawCode || "").trim().toUpperCase();
    const serverPromo = (cart.promo_code || "").trim().toUpperCase();
    if (normalized === serverPromo) {
      setPromoTouched(false);
      setPromoFeedback("");
      return true;
    }
    promoSyncInFlightRef.current = true;
    setPromoFeedback("");
    try {
      const updated = await applyPromo(normalized, shippingMethod);
      setPromoTouched(false);
      setPromoCode(updated?.promo_code || "");
      if (updated?.pricing?.promo_error) {
        setPromoFeedback(updated.pricing.promo_error);
      } else {
        setPromoFeedback(normalized ? "Promo code applied." : "Promo code cleared.");
      }
      return true;
    } catch (err) {
      // Revert input to server's valid promo so an invalid attempt never blocks submit
      setPromoTouched(false);
      setPromoCode(cart.promo_code || "");
      setPromoFeedback(err.message || "Invalid promo code.");
      return false;
    } finally {
      promoSyncInFlightRef.current = false;
    }
  }

  async function handleCheckout(e) {
    e.preventDefault();
    setErrorMsg("");

    let promoForOrder = cart.promo_code || "";
    if (promoTouched) {
      const synced = await syncPromoWithServer(promoCode);
      if (!synced) {
        return;
      }
      promoForOrder = promoCode.trim().toUpperCase();
    }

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
          promo_code: promoForOrder,
        }),
      });
      setOrder(data.order);
      trackFunnelEvent("checkout_completed");
      await refreshCart("standard");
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
              <div style={{ display: "flex", gap: "8px" }}>
                <input
                  type="text"
                  className="legacy-input"
                  data-testid="checkout-promo-code"
                  placeholder="Promo code (optional)"
                  value={promoCode}
                  onChange={(e) => {
                    setPromoTouched(true);
                    setPromoCode(e.target.value);
                  }}
                />
                <button
                  type="button"
                  className="btn-outline"
                  data-testid="checkout-promo-apply"
                  disabled={cartLoading}
                  onClick={() => syncPromoWithServer(promoCode)}
                >
                  Apply
                </button>
              </div>
            </div>
            {promoFeedback || pricing.promo_error ? (
              <div style={{ color: "var(--color-text-muted)", fontSize: "12px", marginTop: "8px" }}>
                {promoFeedback || pricing.promo_error}
              </div>
            ) : null}

            <div style={{ marginTop: "24px" }}>
              <div className="variant-label">Shipping Method</div>
              <div className="variant-pills">
                <div
                  className={"variant-pill " + (shippingMethod === "standard" ? "selected" : "")}
                  data-testid="checkout-shipping-standard"
                  onClick={() => setShippingMethod("standard")}
                >
                  Standard (3–5 days) —{" "}
                  {pricing.free_shipping_unlocked
                    ? "Free"
                    : formatMoney(STANDARD_SHIPPING_CENTS)}
                </div>
                <div
                  className={"variant-pill " + (shippingMethod === "express" ? "selected" : "")}
                  data-testid="checkout-shipping-express"
                  onClick={() => setShippingMethod("express")}
                >
                  Express (1–2 days) — {formatMoney(EXPRESS_SHIPPING_CENTS)}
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
              {submitting ? "Placing Order..." : "Place Order — " + formatMoney(pricing.total_cents)}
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
              <span>{formatMoney(pricing.subtotal_cents)}</span>
            </div>
            {pricing.subscription_discount_cents > 0 ? (
              <div className="summary-row">
                <span>Subscription Discount (15%)</span>
                <span>-{formatMoney(pricing.subscription_discount_cents)}</span>
              </div>
            ) : null}
            {pricing.bundle_discount_cents > 0 ? (
              <div className="summary-row">
                <span>3+ Bag Bundle (10%)</span>
                <span>-{formatMoney(pricing.bundle_discount_cents)}</span>
              </div>
            ) : null}
            {pricing.promo_discount_cents > 0 ? (
              <div className="summary-row">
                <span>Promo ({appliedPromoCode})</span>
                <span>-{formatMoney(pricing.promo_discount_cents)}</span>
              </div>
            ) : null}
            <div className="summary-row">
              <span>Shipping</span>
              <span>{pricing.shipping_cents === 0 ? "Free" : formatMoney(pricing.shipping_cents)}</span>
            </div>
            <div className="summary-row total" data-testid="checkout-summary-total">
              <span>Estimated Total</span>
              <span>{formatMoney(pricing.total_cents)}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
