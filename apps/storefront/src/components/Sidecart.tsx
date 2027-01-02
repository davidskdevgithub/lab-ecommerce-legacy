"use client";

import { useState, type FormEvent } from "react";
import { useCart } from "../context/CartContext";
import {
  Button,
  ButtonLink,
  DialogDrawer,
  FormField,
  TextInput,
} from "../design-system";
import { formatMoney } from "../lib/api";
import {
  getBagsNeededForBundle,
  normalizePricingBreakdown,
} from "../lib/pricing";
import styles from "./Sidecart.module.css";

function getErrorMessage(err: unknown): string {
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
  return "Invalid code";
}

export default function Sidecart() {
  const {
    cart,
    isOpen,
    openCart,
    closeCart,
    consumeReturnFocusElement,
    updateItem,
    removeItem,
    applyPromo,
    loading,
  } = useCart();
  const [promoInput, setPromoInput] = useState("");
  const [promoMsg, setPromoMsg] = useState("");
  const [promoIsError, setPromoIsError] = useState(false);

  const items = cart.items || [];
  const pricing = normalizePricingBreakdown(cart.pricing);
  const bagsNeededForBundle = getBagsNeededForBundle(pricing);
  const appliedPromoCode = pricing.applied_promo_code || cart.promo_code || "";

  const displayedPromoMessage = promoMsg || pricing.promo_error || "";
  const hasPromoError = promoMsg ? promoIsError : Boolean(pricing.promo_error);

  function clearPromoFeedback() {
    setPromoMsg("");
    setPromoIsError(false);
  }

  function handleNavigateClose() {
    closeCart({ restoreFocus: false });
  }

  async function handleApplyPromo(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    clearPromoFeedback();
    const trimmed = promoInput.trim();
    try {
      const updated = await applyPromo(trimmed);
      if (updated?.pricing?.promo_error) {
        setPromoMsg(updated.pricing.promo_error);
        setPromoIsError(true);
      } else {
        setPromoMsg(trimmed ? "Code applied." : "Code cleared.");
        setPromoIsError(false);
      }
    } catch (err: unknown) {
      setPromoMsg(getErrorMessage(err));
      setPromoIsError(true);
    }
  }

  const footer =
    items.length > 0 ? (
      <div>
        <form onSubmit={handleApplyPromo} className={styles.promoForm}>
          <FormField
            label="Promo code"
            labelHidden
            className={styles.promoField}
          >
            {({ className: _controlClassName, ...inputProps }) => (
              <TextInput
                {...inputProps}
                type="text"
                data-testid="sidecart-promo-input"
                placeholder="Promo code (FIRST10, ROAST15, FREESHIP)"
                value={promoInput}
                onChange={(e) => setPromoInput(e.target.value)}
              />
            )}
          </FormField>

          <Button
            type="submit"
            variant="outline"
            size="sm"
            data-testid="sidecart-promo-apply"
            disabled={loading}
            className={styles.promoApplyBtn}
          >
            Apply
          </Button>
        </form>

        {hasPromoError && displayedPromoMessage ? (
          <div role="alert" className={styles.promoError}>
            {displayedPromoMessage}
          </div>
        ) : null}

        <div role="status" aria-live="polite" className={styles.promoStatus}>
          {!hasPromoError && displayedPromoMessage
            ? displayedPromoMessage
            : null}
        </div>

        <div className={styles.summaryList}>
          <div className={styles.summaryRow}>
            <span>Subtotal</span>
            <span>{formatMoney(pricing.subtotal_cents)}</span>
          </div>

          {pricing.subscription_discount_cents > 0 ? (
            <div className={`${styles.summaryRow} ${styles.summaryDiscount}`}>
              <span>Subscription Savings (15%)</span>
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
            <span>Estimated Shipping</span>
            <span>
              {pricing.shipping_cents === 0
                ? "Free"
                : formatMoney(pricing.shipping_cents)}
            </span>
          </div>

          <div className={`${styles.summaryRow} ${styles.summaryTotal}`}>
            <span>Total</span>
            <span>{formatMoney(pricing.total_cents)}</span>
          </div>
        </div>

        <ButtonLink
          href="/checkout"
          onClick={handleNavigateClose}
          fullWidth
          data-testid="sidecart-checkout-cta"
          className={styles.checkoutCta}
        >
          Proceed to Checkout
        </ButtonLink>
      </div>
    ) : undefined;

  return (
    <DialogDrawer
      open={isOpen}
      onOpenChange={(open) => (open ? openCart() : closeCart())}
      side="right"
      title={`Your Bag (${cart.item_count || 0})`}
      description="Review items in your shopping bag, apply promo codes, and proceed to checkout."
      closeLabel="Close shopping bag"
      closeTestId="sidecart-close"
      contentTestId="sidecart-drawer"
      returnFocusTo={consumeReturnFocusElement}
      footer={footer}
    >
      <div className={styles.progress} aria-live="polite">
        {pricing.free_shipping_unlocked ? (
          <p className={styles.progressShipping}>
            Free standard shipping unlocked.
          </p>
        ) : (
          <p className={styles.progressShipping}>
            Add{" "}
            <strong>{formatMoney(pricing.free_shipping_remaining_cents)}</strong>{" "}
            more for free standard shipping ($50 threshold).
          </p>
        )}

        {bagsNeededForBundle > 0 ? (
          <p className={styles.progressBundlePending}>
            Add {bagsNeededForBundle} more coffee bag(s) to unlock automatic 10%
            bundle savings.
          </p>
        ) : (
          <p className={styles.progressBundleActive}>
            3+ bag bundle discount active (10% off coffee bags).
          </p>
        )}
      </div>

      {items.length === 0 ? (
        <div className={styles.emptyState}>
          <p className={styles.emptyMessage}>Your bag is empty.</p>
          <ButtonLink href="/shop" onClick={handleNavigateClose} fullWidth>
            Explore Coffees
          </ButtonLink>
        </div>
      ) : (
        <ul className={styles.itemList}>
          {items.map((item) => (
            <li
              key={item.id}
              className={styles.item}
              data-testid="sidecart-item"
            >
              <img
                src={item.image_url}
                alt=""
                width={68}
                height={68}
                className={styles.itemImage}
              />
              <div className={styles.itemContent}>
                <div className={styles.itemHeader}>
                  <p className={styles.itemName}>{item.product_name}</p>
                  <button
                    type="button"
                    className={styles.removeBtn}
                    data-testid="sidecart-item-remove"
                    aria-label={`Remove ${item.product_name} (${item.variant_label}) from bag`}
                    disabled={loading}
                    onClick={() => {
                      clearPromoFeedback();
                      void removeItem(item.id).catch(() => {});
                    }}
                  >
                    <span aria-hidden="true">×</span>
                  </button>
                </div>

                <p className={styles.itemVariant}>{item.variant_label}</p>

                {item.purchase_type === "subscription" ? (
                  <p className={styles.subBadge}>
                    Subscription · Every {item.subscription_interval_weeks || 4}{" "}
                    weeks (-15%)
                  </p>
                ) : item.is_subscribable ? (
                  <button
                    type="button"
                    className={styles.subSwitchBtn}
                    disabled={loading}
                    onClick={() => {
                      clearPromoFeedback();
                      void updateItem(item.id, {
                        purchase_type: "subscription",
                        subscription_interval_weeks: 4,
                      }).catch(() => {});
                    }}
                  >
                    Switch to 4-week subscription &amp; save 15%
                  </button>
                ) : null}

                <div className={styles.itemControls}>
                  <div className={styles.qtyControl}>
                    <button
                      type="button"
                      className={styles.qtyBtn}
                      aria-label={`Decrease quantity of ${item.product_name}`}
                      disabled={loading}
                      onClick={() => {
                        clearPromoFeedback();
                        void updateItem(item.id, {
                          quantity: item.quantity - 1,
                        }).catch(() => {});
                      }}
                    >
                      <span aria-hidden="true">−</span>
                    </button>
                    <span className={styles.qtyVal} aria-live="polite">
                      {item.quantity}
                    </span>
                    <button
                      type="button"
                      className={styles.qtyBtn}
                      aria-label={`Increase quantity of ${item.product_name}`}
                      disabled={loading}
                      onClick={() => {
                        clearPromoFeedback();
                        void updateItem(item.id, {
                          quantity: item.quantity + 1,
                        }).catch(() => {});
                      }}
                    >
                      <span aria-hidden="true">+</span>
                    </button>
                  </div>

                  <div className={styles.itemPrice}>
                    {formatMoney(item.line_subtotal_cents)}
                  </div>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </DialogDrawer>
  );
}
