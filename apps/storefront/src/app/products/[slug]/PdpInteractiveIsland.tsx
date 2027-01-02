"use client";

import Image from "next/image";
import { useState, type ReactNode } from "react";
import { useCart } from "../../../context/CartContext";
import { PillRadioGroup } from "../../../design-system/PillRadioGroup";
import { formatMoney } from "../../../lib/api";
import { runHeavyVariantRecalculation } from "../../../lib/legacySlowWork";
import { calculatePdpOffer } from "../../../lib/pricing";
import { trackFunnelEvent } from "../../../lib/rum/client";
import type { Product, ProductVariant, PurchaseType } from "../../../types/api";
import { usePdpSelectedVariant } from "./PdpSelectedVariantContext";
import {
  getDefaultVariant,
  getGrindLabel,
  getUniqueGrinds,
  getUniqueWeights,
  resolveVariantForGrind,
  resolveVariantForWeight,
} from "./pdpVariantSelection";
import styles from "./PdpTreatment.module.css";

interface PdpInteractiveIslandProps {
  product: Product;
  variants: ProductVariant[];
  inventorySlot: ReactNode;
  disableLegacySlowWork?: boolean;
  useOptimizedImage?: boolean;
}

export default function PdpInteractiveIsland({
  product,
  variants,
  inventorySlot,
  disableLegacySlowWork = false,
  useOptimizedImage = false,
}: PdpInteractiveIslandProps) {
  const { addItem, loading: cartLoading } = useCart();
  const { selectedVariantId, setSelectedVariantId } = usePdpSelectedVariant();

  const defaultVariant = getDefaultVariant(variants);
  const [selectedWeight, setSelectedWeight] = useState<number | null>(
    defaultVariant ? defaultVariant.weight_grams : null
  );
  const [selectedGrind, setSelectedGrind] = useState<string | null>(
    defaultVariant ? defaultVariant.grind_type : null
  );
  const [purchaseType, setPurchaseType] = useState<PurchaseType>("one_time");
  const [intervalWeeks, setIntervalWeeks] = useState<number>(4);
  const [quantity, setQuantity] = useState<number>(1);
  const [activeImage, setActiveImage] = useState<string>(product.image_url);
  const [statusMessage, setStatusMessage] = useState<string>("");
  const [statusIsError, setStatusIsError] = useState<boolean>(false);

  const uniqueWeights = getUniqueWeights(variants);
  const uniqueGrinds = getUniqueGrinds(variants);

  const selectedVariant =
    variants.find((v) => v.id === selectedVariantId) ?? defaultVariant;

  const baseUnitPriceCents = selectedVariant
    ? selectedVariant.price_cents
    : product.base_price_cents;
  const subscriptionDiscountPct = product.subscription_discount_pct || 15;
  const subscriptionUnitPriceCents = Math.round(
    (baseUnitPriceCents * (100 - subscriptionDiscountPct)) / 100
  );

  // NOTE: Under EXP_ACTIVE=pdp_rsc (disableLegacySlowWork=false), runHeavyVariantRecalculation
  // stays active to isolate Experiment 001 attribution. Under EXP_ACTIVE=cwv_v1 treatment
  // (disableLegacySlowWork=true), synchronous CPU burn is disabled for FE-07 INP.
  function selectWeight(weight: number) {
    const match = resolveVariantForWeight(variants, weight, selectedGrind);
    if (!disableLegacySlowWork) {
      runHeavyVariantRecalculation(variants, match);
    }
    setSelectedWeight(weight);
    if (match) {
      setSelectedVariantId(match.id);
      if (match.grind_type) {
        setSelectedGrind(match.grind_type);
      }
    }
    trackFunnelEvent("variant_selected");
  }

  function selectGrind(grind: string) {
    const match = resolveVariantForGrind(variants, grind, selectedWeight);
    if (!disableLegacySlowWork) {
      runHeavyVariantRecalculation(variants, match);
    }
    setSelectedGrind(grind);
    if (match) {
      setSelectedVariantId(match.id);
      if (match.weight_grams > 0) {
        setSelectedWeight(match.weight_grams);
      }
    }
    trackFunnelEvent("variant_selected");
  }

  function selectDirectVariant(variant: ProductVariant) {
    if (!disableLegacySlowWork) {
      runHeavyVariantRecalculation(variants, variant);
    }
    setSelectedVariantId(variant.id);
    trackFunnelEvent("variant_selected");
  }

  function selectPurchaseType(nextType: PurchaseType) {
    if (!disableLegacySlowWork) {
      runHeavyVariantRecalculation(variants, selectedVariant);
    }
    setPurchaseType(nextType);
  }

  const offer = calculatePdpOffer(
    baseUnitPriceCents,
    quantity,
    purchaseType,
    product.bag_count ?? 0,
    subscriptionDiscountPct
  );

  const gallery =
    Array.isArray(product.gallery_urls) && product.gallery_urls.length > 0
      ? product.gallery_urls
      : [product.image_url];
  const notes = Array.isArray(product.flavor_notes) ? product.flavor_notes : [];
  const methods = Array.isArray(product.brew_methods) ? product.brew_methods : [];

  async function handleAddToCart() {
    if (!selectedVariant) return;
    setStatusMessage("");
    setStatusIsError(false);
    try {
      await addItem({
        product_id: product.id,
        variant_id: selectedVariant.id,
        quantity,
        purchase_type: purchaseType,
        subscription_interval_weeks:
          purchaseType === "subscription" ? intervalWeeks : null,
      });
      setStatusMessage("Added to bag.");
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : "Could not add to bag.";
      setStatusIsError(true);
      setStatusMessage(message);
    }
  }

  return (
    <div className={styles.pdpGrid}>
      <div className={styles.gallery}>
        <div className={styles.heroImageWrap}>
          {useOptimizedImage ? (
            <Image
              src={activeImage || product.image_url}
              alt={product.name}
              fill
              priority
              sizes="(max-width: 767px) 100vw, 52vw"
              className={styles.heroImage}
            />
          ) : (
            <img
              src={activeImage || product.image_url}
              alt={product.name}
              width={600}
              height={600}
              fetchPriority="high"
              decoding="async"
              className={styles.heroImage}
            />
          )}
        </div>
        {gallery.length > 1 ? (
          <div className={styles.thumbs}>
            {gallery.map((url, idx) => {
              const isActive = (activeImage || product.image_url) === url;
              return (
                <button
                  key={`${url}-${idx}`}
                  type="button"
                  aria-label={`View ${product.name} image ${idx + 1}`}
                  aria-pressed={isActive}
                  className={
                    isActive
                      ? `${styles.thumbButton} ${styles.thumbButtonActive}`
                      : styles.thumbButton
                  }
                  onClick={() => setActiveImage(url)}
                >
                  {useOptimizedImage ? (
                    <Image
                      src={url}
                      alt=""
                      fill
                      sizes="96px"
                      className={styles.thumbImage}
                    />
                  ) : (
                    <img
                      src={url}
                      alt=""
                      width={200}
                      height={200}
                      decoding="async"
                      className={styles.thumbImage}
                    />
                  )}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      <div className={styles.info}>
        <div className={styles.metaMuted}>
          {product.category_name || product.product_type}
          {product.origin ? ` · ${product.origin}` : ""}
          {product.roast_level && product.roast_level !== "none"
            ? ` · ${product.roast_level} roast`
            : ""}
        </div>

        <h1 className={styles.title}>{product.name}</h1>

        {notes.length > 0 ? (
          <div className={styles.tastingNotes}>
            Tasting notes: {notes.join(" · ")}
          </div>
        ) : null}

        <div className={styles.priceRow}>
          <div className={styles.priceMain}>
            {formatMoney(offer.unitEffectiveCents)}
          </div>
          {purchaseType === "subscription" ? (
            <div className={styles.priceStrike}>
              {formatMoney(baseUnitPriceCents)}
            </div>
          ) : null}
        </div>

        {product.description ? (
          <p className={styles.description}>{product.description}</p>
        ) : null}

        {product.product_type === "coffee" && uniqueWeights.length > 0 ? (
          <>
            {/* allowReselect preserves M2 pdp_rsc repeat-selection benchmark parity */}
            <div className={styles.variantSection}>
              <PillRadioGroup<string>
                legend="Bag Weight"
                name="pdp-bag-weight"
                allowReselect
                value={selectedWeight !== null ? String(selectedWeight) : null}
                onChange={(val) => selectWeight(Number(val))}
                options={uniqueWeights.map((w) => ({
                  value: String(w),
                  label: w >= 1000 ? "1kg" : `${w}g`,
                  testId: `pdp-weight-option-${w}`,
                }))}
              />
            </div>

            {uniqueGrinds.length > 0 ? (
              <div className={styles.variantSection}>
                <PillRadioGroup<string>
                  legend="Grind Type"
                  name="pdp-grind-type"
                  allowReselect
                  value={selectedGrind}
                  onChange={selectGrind}
                  options={uniqueGrinds.map((g) => ({
                    value: g,
                    label: getGrindLabel(g),
                    testId: `pdp-grind-option-${g}`,
                  }))}
                />
              </div>
            ) : null}
          </>
        ) : variants.length > 0 ? (
          <div className={styles.variantSection}>
            <PillRadioGroup<string>
              legend="Option"
              name="pdp-variant-option"
              allowReselect
              value={selectedVariant ? String(selectedVariant.id) : null}
              onChange={(val) => {
                const match = variants.find((v) => String(v.id) === val);
                if (match) {
                  selectDirectVariant(match);
                }
              }}
              options={variants.map((v) => ({
                value: String(v.id),
                label: v.label,
                testId: `pdp-variant-option-${v.id}`,
              }))}
            />
          </div>
        ) : null}

        {product.is_subscribable ? (
          <div className={styles.purchaseSection}>
            <PillRadioGroup<PurchaseType>
              legend="Purchase Option"
              name="pdp-purchase-option"
              layout="stacked"
              allowReselect
              value={purchaseType}
              onChange={selectPurchaseType}
              options={[
                {
                  value: "one_time",
                  testId: "pdp-purchase-option-one_time",
                  label: (
                    <span className={styles.purchaseOptionRow}>
                      <span>One-time purchase</span>
                      <span>{formatMoney(baseUnitPriceCents)}</span>
                    </span>
                  ),
                },
                {
                  value: "subscription",
                  testId: "pdp-purchase-option-subscription",
                  label: (
                    <span className={styles.purchaseOptionRow}>
                      <span>Subscribe &amp; Save {subscriptionDiscountPct}%</span>
                      <span>{formatMoney(subscriptionUnitPriceCents)}</span>
                    </span>
                  ),
                },
              ]}
            />

            {purchaseType === "subscription" ? (
              <div className={styles.intervalBox}>
                <PillRadioGroup<string>
                  legend="Delivery frequency"
                  name="pdp-delivery-interval"
                  value={String(intervalWeeks)}
                  onChange={(val) => setIntervalWeeks(Number(val))}
                  options={[2, 4, 6].map((wks) => ({
                    value: String(wks),
                    label: `Every ${wks} weeks`,
                    testId: `pdp-interval-option-${wks}`,
                  }))}
                />
              </div>
            ) : null}
          </div>
        ) : null}

        <div className={styles.inventorySlot}>{inventorySlot}</div>

        <div className={styles.actionsRow}>
          <div
            className={styles.qtyControl}
            role="group"
            aria-label="Quantity"
          >
            <button
              type="button"
              aria-label="Decrease quantity"
              className={styles.qtyButton}
              onClick={() => setQuantity((q) => Math.max(1, q - 1))}
            >
              <span aria-hidden="true">−</span>
            </button>
            <span className={styles.qtyVal} aria-live="polite">
              {quantity}
            </span>
            <button
              type="button"
              aria-label="Increase quantity"
              className={styles.qtyButton}
              onClick={() => setQuantity((q) => q + 1)}
            >
              <span aria-hidden="true">+</span>
            </button>
          </div>

          <button
            type="button"
            className={styles.addToCartButton}
            data-testid="pdp-add-to-cart"
            disabled={cartLoading || !selectedVariant}
            onClick={handleAddToCart}
          >
            {!selectedVariant
              ? "Currently Unavailable"
              : cartLoading
                ? "Adding..."
                : `Add to Bag — ${formatMoney(offer.estimatedTotal)}`}
          </button>
        </div>

        {offer.bundleSavings > 0 ? (
          <div className={styles.bundleNotice}>
            Includes 10% 3+ bag bundle savings (-{formatMoney(offer.bundleSavings)}).
          </div>
        ) : null}

        {statusIsError && statusMessage ? (
          <div role="alert" className={styles.statusError}>
            {statusMessage}
          </div>
        ) : null}

        <div role="status" aria-live="polite" className={styles.statusMessage}>
          {!statusIsError && statusMessage ? statusMessage : null}
        </div>

        <div className={styles.specs}>
          {product.region ? (
            <div>
              <div className={styles.metaMuted}>Region</div>
              <div>{product.region}</div>
            </div>
          ) : null}
          {product.farm ? (
            <div>
              <div className={styles.metaMuted}>Producer / Mill</div>
              <div>{product.farm}</div>
            </div>
          ) : null}
          {product.process ? (
            <div>
              <div className={styles.metaMuted}>Process</div>
              <div>{product.process}</div>
            </div>
          ) : null}
          {product.altitude ? (
            <div>
              <div className={styles.metaMuted}>Altitude</div>
              <div>{product.altitude}</div>
            </div>
          ) : null}
          {methods.length > 0 ? (
            <div>
              <div className={styles.metaMuted}>Recommended Brew</div>
              <div>{methods.join(", ")}</div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
