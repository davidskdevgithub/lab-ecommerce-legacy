"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useCart } from "../../context/CartContext";
import { Button, ButtonLink } from "../../design-system/Button";
import { FormField, TextInput } from "../../design-system/FormField";
import { PillRadioGroup } from "../../design-system/PillRadioGroup";
import { clientApiFetch, formatMoney } from "../../lib/api";
import {
  EXPRESS_SHIPPING_CENTS,
  normalizePricingBreakdown,
  STANDARD_SHIPPING_CENTS,
} from "../../lib/pricing";
import { trackFunnelEvent } from "../../lib/rum/client";
import type {
  CheckoutOrder,
  CheckoutResponse,
  ShippingMethod,
} from "../../types/api";
import styles from "./CheckoutPage.module.css";

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  if (
    err !== null &&
    typeof err === "object" &&
    "message" in err &&
    typeof (err as { message?: unknown }).message === "string" &&
    (err as { message: string }).message
  ) {
    return (err as { message: string }).message;
  }
  return fallback;
}

export default function CheckoutPage() {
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
  const [shippingMethod, setShippingMethod] =
    useState<ShippingMethod>("standard");
  const [promoCode, setPromoCode] = useState(cart.promo_code || "");
  const [promoTouched, setPromoTouched] = useState(false);
  const [promoFeedback, setPromoFeedback] = useState("");
  const [promoIsError, setPromoIsError] = useState(false);
  const [cardNumber, setCardNumber] = useState("4242 4242 4242 4242");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [order, setOrder] = useState<CheckoutOrder | null>(null);
  const promoSyncInFlightRef = useRef(false);

  // Sync server-authoritative pricing only when shippingMethod differs from the
  // last synced cart shipping method (avoids redundant overlapping mount fetch)
  useEffect(() => {
    if (shippingMethod === cartShippingMethod) return;
    void refreshCart(shippingMethod);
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
  const displayedPromoFeedback = promoFeedback || pricing.promo_error || "";
  const hasPromoError = promoFeedback
    ? promoIsError
    : Boolean(pricing.promo_error);

  async function syncPromoWithServer(rawCode: string): Promise<boolean> {
    if (promoSyncInFlightRef.current) return false;
    const normalized = (rawCode || "").trim().toUpperCase();
    const serverPromo = (cart.promo_code || "").trim().toUpperCase();
    if (normalized === serverPromo) {
      setPromoTouched(false);
      setPromoFeedback("");
      setPromoIsError(false);
      return true;
    }
    promoSyncInFlightRef.current = true;
    setPromoFeedback("");
    setPromoIsError(false);
    try {
      const updated = await applyPromo(normalized, shippingMethod);
      setPromoTouched(false);
      setPromoCode(updated?.promo_code || "");
      if (updated?.pricing?.promo_error) {
        setPromoFeedback(updated.pricing.promo_error);
        setPromoIsError(true);
      } else {
        setPromoFeedback(
          normalized ? "Promo code applied." : "Promo code cleared."
        );
        setPromoIsError(false);
      }
      return true;
    } catch (err: unknown) {
      // Revert input to server's valid promo so an invalid attempt never blocks submit
      setPromoTouched(false);
      setPromoCode(cart.promo_code || "");
      setPromoFeedback(getErrorMessage(err, "Invalid promo code."));
      setPromoIsError(true);
      return false;
    } finally {
      promoSyncInFlightRef.current = false;
    }
  }

  async function handleCheckout(e: FormEvent<HTMLFormElement>) {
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
      const data = await clientApiFetch<CheckoutResponse>("/api/checkout", {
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
    } catch (err: unknown) {
      trackFunnelEvent("checkout_failed");
      setErrorMsg(
        getErrorMessage(err, "Checkout failed. Please check your details.")
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (order) {
    return (
      <div className={styles.pageContainer}>
        <section
          className={`${styles.card} ${styles.confirmCard}`}
          data-testid="checkout-order-confirmation"
        >
          <div className={styles.kicker}>ORDER CONFIRMED</div>
          <h1 className={styles.confirmTitle}>
            Thank you, {order.customer_name}
          </h1>
          <p className={styles.confirmCopy}>
            Order{" "}
            <strong data-testid="checkout-order-number">
              {order.order_number}
            </strong>{" "}
            has been queued for our next roast batch. A receipt was prepared for{" "}
            <strong>{order.customer_email}</strong>.
          </p>

          <div className={styles.confirmSummary}>
            <div className={styles.summaryRow}>
              <span>Subtotal</span>
              <span>{formatMoney(order.pricing.subtotal_cents)}</span>
            </div>
            {order.pricing.subscription_discount_cents > 0 ? (
              <div className={`${styles.summaryRow} ${styles.summaryDiscount}`}>
                <span>Subscription Savings</span>
                <span>
                  -{formatMoney(order.pricing.subscription_discount_cents)}
                </span>
              </div>
            ) : null}
            {order.pricing.bundle_discount_cents > 0 ? (
              <div className={`${styles.summaryRow} ${styles.summaryDiscount}`}>
                <span>Bundle Savings</span>
                <span>-{formatMoney(order.pricing.bundle_discount_cents)}</span>
              </div>
            ) : null}
            {order.pricing.promo_discount_cents > 0 ? (
              <div className={`${styles.summaryRow} ${styles.summaryDiscount}`}>
                <span>Promo ({order.pricing.applied_promo_code})</span>
                <span>-{formatMoney(order.pricing.promo_discount_cents)}</span>
              </div>
            ) : null}
            <div className={styles.summaryRow}>
              <span>Shipping ({order.shipping_method})</span>
              <span>
                {order.pricing.shipping_cents === 0
                  ? "Free"
                  : formatMoney(order.pricing.shipping_cents)}
              </span>
            </div>
            <div className={`${styles.summaryRow} ${styles.summaryTotal}`}>
              <span>Total Charged</span>
              <span>{formatMoney(order.pricing.total_cents)}</span>
            </div>
          </div>

          <ButtonLink href="/shop">Continue Shopping</ButtonLink>
        </section>
      </div>
    );
  }

  return (
    <div className={styles.pageContainer}>
      <div className={styles.kicker}>CHECKOUT</div>
      <h1 className={styles.title}>Complete Your Order</h1>

      {items.length === 0 ? (
        <section
          className={`${styles.card} ${styles.emptyCard}`}
          data-testid="checkout-empty-state"
        >
          <p className={styles.emptyCopy}>Your bag is currently empty.</p>
          <ButtonLink href="/shop">Browse Coffees</ButtonLink>
        </section>
      ) : (
        <div className={styles.grid}>
          <form className={styles.card} onSubmit={handleCheckout}>
            <h2 className={styles.sectionHeading}>Contact &amp; Shipping</h2>

            <div className={styles.formGrid}>
              <FormField
                label="Email address"
                required
                className={styles.fullWidth}
              >
                {({ className: _controlClassName, ...inputProps }) => (
                  <TextInput
                    {...inputProps}
                    type="email"
                    data-testid="checkout-email"
                    autoComplete="email"
                    placeholder="you@example.com"
                    value={customerEmail}
                    onChange={(e) => setCustomerEmail(e.target.value)}
                  />
                )}
              </FormField>

              <FormField
                label="Full name"
                required
                className={styles.fullWidth}
              >
                {({ className: _controlClassName, ...inputProps }) => (
                  <TextInput
                    {...inputProps}
                    type="text"
                    data-testid="checkout-name"
                    autoComplete="name"
                    placeholder="Full name"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                  />
                )}
              </FormField>

              <FormField
                label="Street address"
                required
                className={styles.fullWidth}
              >
                {({ className: _controlClassName, ...inputProps }) => (
                  <TextInput
                    {...inputProps}
                    type="text"
                    data-testid="checkout-address-line1"
                    autoComplete="street-address"
                    placeholder="Street address"
                    value={line1}
                    onChange={(e) => setLine1(e.target.value)}
                  />
                )}
              </FormField>

              <FormField
                label="Apartment, suite, etc. (optional)"
                className={styles.fullWidth}
              >
                {({ className: _controlClassName, ...inputProps }) => (
                  <TextInput
                    {...inputProps}
                    type="text"
                    data-testid="checkout-address-line2"
                    autoComplete="address-line2"
                    placeholder="Apartment, suite, etc."
                    value={line2}
                    onChange={(e) => setLine2(e.target.value)}
                  />
                )}
              </FormField>

              <FormField label="City" required>
                {({ className: _controlClassName, ...inputProps }) => (
                  <TextInput
                    {...inputProps}
                    type="text"
                    data-testid="checkout-city"
                    autoComplete="address-level2"
                    placeholder="City"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                  />
                )}
              </FormField>

              <FormField label="State / Region">
                {({ className: _controlClassName, ...inputProps }) => (
                  <TextInput
                    {...inputProps}
                    type="text"
                    data-testid="checkout-state"
                    autoComplete="address-level1"
                    placeholder="State / Region"
                    value={state}
                    onChange={(e) => setState(e.target.value)}
                  />
                )}
              </FormField>

              <FormField label="Postal code">
                {({ className: _controlClassName, ...inputProps }) => (
                  <TextInput
                    {...inputProps}
                    type="text"
                    data-testid="checkout-postal-code"
                    autoComplete="postal-code"
                    placeholder="Postal code"
                    value={postalCode}
                    onChange={(e) => setPostalCode(e.target.value)}
                  />
                )}
              </FormField>

              <FormField label="Promo code (optional)">
                {({ className: _controlClassName, ...inputProps }) => (
                  <div className={styles.promoRow}>
                    <TextInput
                      {...inputProps}
                      type="text"
                      data-testid="checkout-promo-code"
                      placeholder="Promo code"
                      className={styles.promoInput}
                      value={promoCode}
                      onChange={(e) => {
                        setPromoTouched(true);
                        setPromoCode(e.target.value);
                      }}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid="checkout-promo-apply"
                      disabled={cartLoading}
                      className={styles.promoApplyBtn}
                      onClick={() => {
                        void syncPromoWithServer(promoCode);
                      }}
                    >
                      Apply
                    </Button>
                  </div>
                )}
              </FormField>
            </div>

            {hasPromoError && displayedPromoFeedback ? (
              <div role="alert" className={styles.promoError}>
                {displayedPromoFeedback}
              </div>
            ) : null}

            <div role="status" aria-live="polite" className={styles.promoStatus}>
              {!hasPromoError && displayedPromoFeedback
                ? displayedPromoFeedback
                : null}
            </div>

            <div className={styles.sectionBlock}>
              <PillRadioGroup<ShippingMethod>
                legend="Shipping Method"
                name="checkout-shipping-method"
                value={shippingMethod}
                onChange={setShippingMethod}
                options={[
                  {
                    value: "standard",
                    testId: "checkout-shipping-standard",
                    label: `Standard (3–5 days) — ${
                      pricing.free_shipping_unlocked
                        ? "Free"
                        : formatMoney(STANDARD_SHIPPING_CENTS)
                    }`,
                  },
                  {
                    value: "express",
                    testId: "checkout-shipping-express",
                    label: `Express (1–2 days) — ${formatMoney(EXPRESS_SHIPPING_CENTS)}`,
                  },
                ]}
              />
            </div>

            <div className={styles.sectionBlock}>
              <FormField
                label="Card number"
                hint="Simulated payment — no real card is charged."
              >
                {({ className: _controlClassName, ...inputProps }) => (
                  <TextInput
                    {...inputProps}
                    type="text"
                    autoComplete="cc-number"
                    placeholder="Card number"
                    value={cardNumber}
                    onChange={(e) => setCardNumber(e.target.value)}
                  />
                )}
              </FormField>
            </div>

            {errorMsg ? (
              <div role="alert" className={styles.errorAlert}>
                {errorMsg}
              </div>
            ) : null}

            <Button
              type="submit"
              variant="primary"
              fullWidth
              data-testid="checkout-submit"
              disabled={submitting}
              className={styles.submitBtn}
            >
              {submitting
                ? "Placing Order..."
                : `Place Order — ${formatMoney(pricing.total_cents)}`}
            </Button>
          </form>

          <section
            className={styles.card}
            aria-labelledby="checkout-summary-heading"
          >
            <h2 id="checkout-summary-heading" className={styles.sectionHeading}>
              Order Summary ({cart.item_count} items)
            </h2>

            <ul className={styles.summaryItems}>
              {items.map((item) => (
                <li key={item.id} className={styles.summaryItem}>
                  <div className={styles.summaryItemInfo}>
                    <div className={styles.summaryItemName}>
                      {item.product_name} × {item.quantity}
                    </div>
                    <div className={styles.summaryItemMeta}>
                      {item.variant_label}
                      {item.purchase_type === "subscription"
                        ? ` · Subscribed (${item.subscription_interval_weeks || 4}w)`
                        : ""}
                    </div>
                  </div>
                  <div className={styles.summaryItemPrice}>
                    {formatMoney(item.line_subtotal_cents)}
                  </div>
                </li>
              ))}
            </ul>

            <div className={styles.summaryRow}>
              <span>Subtotal</span>
              <span>{formatMoney(pricing.subtotal_cents)}</span>
            </div>
            {pricing.subscription_discount_cents > 0 ? (
              <div className={`${styles.summaryRow} ${styles.summaryDiscount}`}>
                <span>Subscription Discount (15%)</span>
                <span>-{formatMoney(pricing.subscription_discount_cents)}</span>
              </div>
            ) : null}
            {pricing.bundle_discount_cents > 0 ? (
              <div className={`${styles.summaryRow} ${styles.summaryDiscount}`}>
                <span>3+ Bag Bundle (10%)</span>
                <span>-{formatMoney(pricing.bundle_discount_cents)}</span>
              </div>
            ) : null}
            {pricing.promo_discount_cents > 0 ? (
              <div className={`${styles.summaryRow} ${styles.summaryDiscount}`}>
                <span>Promo ({appliedPromoCode})</span>
                <span>-{formatMoney(pricing.promo_discount_cents)}</span>
              </div>
            ) : null}
            <div className={styles.summaryRow}>
              <span>Shipping</span>
              <span>
                {pricing.shipping_cents === 0
                  ? "Free"
                  : formatMoney(pricing.shipping_cents)}
              </span>
            </div>
            <div
              className={`${styles.summaryRow} ${styles.summaryTotal}`}
              data-testid="checkout-summary-total"
            >
              <span>Estimated Total</span>
              <span>{formatMoney(pricing.total_cents)}</span>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
