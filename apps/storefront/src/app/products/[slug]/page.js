"use client";

import { use, useEffect, useState } from "react";
import { clientApiFetch, formatMoney } from "../../../lib/api";
import { trackFunnelEvent } from "../../../lib/rum/client";
import { useCart } from "../../../context/CartContext";
import { calculatePdpOffer } from "../../../lib/pdpPricing";
import { runHeavyVariantRecalculation } from "../../../lib/legacySlowWork";
import ProductCard from "../../../components/ProductCard";

const GRIND_LABELS = {
  whole_bean: "Whole Bean",
  espresso: "Espresso",
  pour_over: "Pour-Over (V60)",
  french_press: "French Press",
  aeropress: "AeroPress",
  none: "Standard",
};

// Deliberate legacy antipatterns on PDP:
// - Entire page is 'use client' with 5 sequential chained useEffect fetches (waterfall):
//   1. product -> 2. variants -> 3. inventory -> 4. reviews -> 5. recommendations
// - Dynamic sections render null while loading (CLS)
// - Variant & subscription selectors built with plain clickable <div>s (no ARIA/keyboard)
// - Heavy synchronous work on variant click (bad INP)
export default function ProductDetailPage({ params }) {
  const { slug } = use(params);
  const { addItem, loading: cartLoading } = useCart();

  const [product, setProduct] = useState(null);
  const [variants, setVariants] = useState([]);
  const [inventoryMap, setInventoryMap] = useState(null);
  const [reviewsData, setReviewsData] = useState(null);
  const [recommendations, setRecommendations] = useState([]);
  const [notFound, setNotFound] = useState(false);

  const [selectedWeight, setSelectedWeight] = useState(null);
  const [selectedGrind, setSelectedGrind] = useState(null);
  const [selectedVariantId, setSelectedVariantId] = useState(null);
  const [purchaseType, setPurchaseType] = useState("one_time");
  const [intervalWeeks, setIntervalWeeks] = useState(4);
  const [quantity, setQuantity] = useState(1);
  const [activeImage, setActiveImage] = useState("");
  const [statusMessage, setStatusMessage] = useState("");

  // Waterfall Step 1: Fetch base product
  useEffect(() => {
    setProduct(null);
    setVariants([]);
    setInventoryMap(null);
    setReviewsData(null);
    setRecommendations([]);
    setNotFound(false);

    clientApiFetch("/api/products/" + encodeURIComponent(slug))
      .then((data) => {
        setProduct(data.product);
        setActiveImage(data.product.image_url);
      })
      .catch(() => {
        setNotFound(true);
      });
  }, [slug]);

  // Waterfall Step 2: Fetch variants AFTER product arrives
  useEffect(() => {
    if (!product || !product.id) return;
    clientApiFetch("/api/products/" + product.id + "/variants")
      .then((data) => {
        const list = data.variants || [];
        setVariants(list);
        const def = list.find((v) => v.is_default) || list[0];
        if (def) {
          setSelectedVariantId(def.id);
          setSelectedWeight(def.weight_grams);
          setSelectedGrind(def.grind_type);
        }
      })
      .catch(() => {});
  }, [product]);

  // Waterfall Step 3: Fetch live inventory AFTER variants arrive
  useEffect(() => {
    if (!product || !product.id || variants.length === 0) return;
    clientApiFetch("/api/products/" + product.id + "/inventory")
      .then((data) => {
        const map = {};
        for (const row of data.inventory || []) {
          map[row.variant_id] = row;
        }
        setInventoryMap(map);
      })
      .catch(() => {});
  }, [product, variants]);

  // Waterfall Step 4: Fetch reviews AFTER inventory arrives
  useEffect(() => {
    if (!product || !product.id || !inventoryMap) return;
    clientApiFetch("/api/products/" + product.id + "/reviews")
      .then((data) => {
        setReviewsData(data);
      })
      .catch(() => {});
  }, [product, inventoryMap]);

  // Waterfall Step 5: Fetch recommendations AFTER reviews arrive
  useEffect(() => {
    if (!product || !product.id || !reviewsData) return;
    clientApiFetch("/api/products/" + product.id + "/recommendations")
      .then((data) => {
        setRecommendations(data.recommendations || []);
      })
      .catch(() => {});
  }, [product, reviewsData]);

  if (notFound) {
    return (
      <div className="page-container">
        <h1>Product Not Found</h1>
        <p style={{ marginTop: "12px", color: "#7a6f67" }}>
          We could not find a coffee or item matching &ldquo;{slug}&rdquo;.
        </p>
      </div>
    );
  }

  if (!product) {
    return <div className="page-container">Loading coffee details...</div>;
  }

  const uniqueWeights = [...new Set(variants.map((v) => v.weight_grams).filter((w) => w > 0))];
  const uniqueGrinds = [...new Set(variants.map((v) => v.grind_type).filter((g) => g && g !== "none"))];

  const selectedVariant =
    variants.find((v) => v.id === selectedVariantId) ||
    variants.find((v) => v.is_default) ||
    variants[0];

  function selectWeight(w) {
    const match =
      variants.find((v) => v.weight_grams === w && v.grind_type === selectedGrind) ||
      variants.find((v) => v.weight_grams === w);
    runHeavyVariantRecalculation(variants, match);
    setSelectedWeight(w);
    if (match) setSelectedVariantId(match.id);
    trackFunnelEvent("variant_selected");
  }

  function selectGrind(g) {
    const match =
      variants.find((v) => v.grind_type === g && v.weight_grams === selectedWeight) ||
      variants.find((v) => v.grind_type === g);
    runHeavyVariantRecalculation(variants, match);
    setSelectedGrind(g);
    if (match) setSelectedVariantId(match.id);
    trackFunnelEvent("variant_selected");
  }

  function selectDirectVariant(v) {
    runHeavyVariantRecalculation(variants, v);
    setSelectedVariantId(v.id);
    trackFunnelEvent("variant_selected");
  }

  function selectPurchaseType(nextType) {
    runHeavyVariantRecalculation(variants, selectedVariant);
    setPurchaseType(nextType);
  }

  const offer = calculatePdpOffer(
    selectedVariant ? selectedVariant.price_cents : product.base_price_cents,
    quantity,
    purchaseType,
    product.bag_count,
    product.subscription_discount_pct
  );

  const liveStock =
    selectedVariant && inventoryMap ? inventoryMap[selectedVariant.id] : null;
  const gallery = Array.isArray(product.gallery_urls) ? product.gallery_urls : [product.image_url];
  const notes = Array.isArray(product.flavor_notes) ? product.flavor_notes : [];
  const methods = Array.isArray(product.brew_methods) ? product.brew_methods : [];

  async function handleAddToCart() {
    if (!selectedVariant) return;
    setStatusMessage("");
    try {
      await addItem({
        product_id: product.id,
        variant_id: selectedVariant.id,
        quantity,
        purchase_type: purchaseType,
        subscription_interval_weeks: purchaseType === "subscription" ? intervalWeeks : null,
      });
      setStatusMessage("Added to bag.");
    } catch (err) {
      setStatusMessage(err.message || "Could not add to bag.");
    }
  }

  return (
    <div className="page-container">
      <div className="pdp-grid">
        <div className="pdp-gallery">
          {/* Missing alt, width, height */}
          <img src={activeImage || product.image_url} />
          <div className="pdp-thumbs">
            {gallery.map((url, idx) => (
              <div
                key={idx}
                style={{
                  cursor: "pointer",
                  border: activeImage === url ? "1px solid #1f1916" : "1px solid #e6dfd6",
                }}
                onClick={() => setActiveImage(url)}
              >
                <img src={url} />
              </div>
            ))}
          </div>
        </div>

        <div className="pdp-info">
          <div className="product-meta-muted">
            {product.category_name || product.product_type}
            {product.origin ? " · " + product.origin : ""}
            {product.roast_level && product.roast_level !== "none"
              ? " · " + product.roast_level + " roast"
              : ""}
          </div>
          <h1>{product.name}</h1>
          {notes.length > 0 ? (
            <div style={{ fontSize: "14px", color: "#8c8176" }}>
              Tasting notes: {notes.join(" · ")}
            </div>
          ) : null}

          <div className="pdp-price-row">
            <div className="pdp-price-main">{formatMoney(offer.unitEffectiveCents)}</div>
            {purchaseType === "subscription" ? (
              <div className="pdp-price-strike">
                {formatMoney(selectedVariant ? selectedVariant.price_cents : product.base_price_cents)}
              </div>
            ) : null}
            {reviewsData ? (
              <div style={{ fontSize: "13px", color: "#9c9186", marginLeft: "auto" }}>
                ★ {reviewsData.rating_avg} ({reviewsData.review_count} reviews)
              </div>
            ) : null}
          </div>

          <p style={{ fontSize: "15px", color: "#4a4038", marginBottom: "22px" }}>
            {product.description}
          </p>

          {/* Weight & Grind Selectors (Coffee) */}
          {product.product_type === "coffee" && uniqueWeights.length > 0 ? (
            <>
              <div className="variant-section">
                <div className="variant-label">Bag Weight</div>
                <div className="variant-pills">
                  {uniqueWeights.map((w) => (
                    <div
                      key={w}
                      className={"variant-pill " + (selectedWeight === w ? "selected" : "")}
                      data-testid={"pdp-weight-option-" + w}
                      onClick={() => selectWeight(w)}
                    >
                      {w >= 1000 ? "1kg" : w + "g"}
                    </div>
                  ))}
                </div>
              </div>

              <div className="variant-section">
                <div className="variant-label">Grind Type</div>
                <div className="variant-pills">
                  {uniqueGrinds.map((g) => (
                    <div
                      key={g}
                      className={"variant-pill " + (selectedGrind === g ? "selected" : "")}
                      data-testid={"pdp-grind-option-" + g}
                      onClick={() => selectGrind(g)}
                    >
                      {GRIND_LABELS[g] || g}
                    </div>
                  ))}
                </div>
              </div>
            </>
          ) : variants.length > 0 ? (
            <div className="variant-section">
              <div className="variant-label">Option</div>
              <div className="variant-pills">
                {variants.map((v) => (
                  <div
                    key={v.id}
                    className={"variant-pill " + (selectedVariant && selectedVariant.id === v.id ? "selected" : "")}
                    data-testid={"pdp-variant-option-" + v.id}
                    onClick={() => selectDirectVariant(v)}
                  >
                    {v.label}
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {/* Subscription vs One-Time Purchase Selector (deliberately non-semantic divs) */}
          {product.is_subscribable ? (
            <div className="purchase-box">
              <div
                className={"purchase-option " + (purchaseType === "one_time" ? "active" : "")}
                data-testid="pdp-purchase-option-one_time"
                onClick={() => selectPurchaseType("one_time")}
              >
                <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 500 }}>
                  <span>One-time purchase</span>
                  <span>
                    {formatMoney(selectedVariant ? selectedVariant.price_cents : product.base_price_cents)}
                  </span>
                </div>
              </div>

              <div
                className={"purchase-option " + (purchaseType === "subscription" ? "active" : "")}
                data-testid="pdp-purchase-option-subscription"
                onClick={() => selectPurchaseType("subscription")}
              >
                <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 500 }}>
                  <span>Subscribe &amp; Save {product.subscription_discount_pct || 15}%</span>
                  <span>
                    {formatMoney(
                      Math.round(
                        (selectedVariant ? selectedVariant.price_cents : product.base_price_cents) * 0.85
                      )
                    )}
                  </span>
                </div>
                {purchaseType === "subscription" ? (
                  <div style={{ marginTop: "10px" }}>
                    <div style={{ fontSize: "12px", color: "#8c8176", marginBottom: "6px" }}>
                      Delivery frequency:
                    </div>
                    <div className="variant-pills">
                      {[2, 4, 6].map((wks) => (
                        <div
                          key={wks}
                          className={"variant-pill " + (intervalWeeks === wks ? "selected" : "")}
                          data-testid={"pdp-interval-option-" + wks}
                          onClick={(e) => {
                            e.stopPropagation();
                            setIntervalWeeks(wks);
                          }}
                        >
                          Every {wks} weeks
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* Dynamic inventory strip (pops in late after step 3 -> CLS) */}
          {liveStock ? (
            <div className="inventory-strip" data-testid="pdp-inventory-strip">
              Warehouse status: <strong>{liveStock.status.replace("_", " ")}</strong> ({liveStock.stock_quantity} units available · SKU {liveStock.sku})
            </div>
          ) : null}

          {/* Quantity + Add to Bag */}
          <div style={{ display: "flex", gap: "12px", alignItems: "center", marginTop: "18px" }}>
            <div className="qty-control" style={{ padding: "6px 4px" }}>
              <div className="qty-btn" onClick={() => setQuantity((q) => Math.max(1, q - 1))}>
                -
              </div>
              <div className="qty-val">{quantity}</div>
              <div className="qty-btn" onClick={() => setQuantity((q) => q + 1)}>
                +
              </div>
            </div>

            <div
              className="btn-primary"
              data-testid="pdp-add-to-cart"
              style={{ flex: 1, textAlign: "center" }}
              onClick={handleAddToCart}
            >
              {cartLoading
                ? "Adding..."
                : "Add to Bag — " + formatMoney(offer.estimatedTotal)}
            </div>
          </div>

          {offer.bundleSavings > 0 ? (
            <div style={{ fontSize: "12px", color: "#5e4a38", marginTop: "10px" }}>
              Includes 10% 3+ bag bundle savings (-{formatMoney(offer.bundleSavings)}).
            </div>
          ) : null}
          {statusMessage ? (
            <div style={{ fontSize: "13px", color: "#5e4a38", marginTop: "8px" }}>{statusMessage}</div>
          ) : null}

          <div className="pdp-specs">
            {product.region ? (
              <div>
                <div className="product-meta-muted">Region</div>
                <div>{product.region}</div>
              </div>
            ) : null}
            {product.farm ? (
              <div>
                <div className="product-meta-muted">Producer / Mill</div>
                <div>{product.farm}</div>
              </div>
            ) : null}
            {product.process ? (
              <div>
                <div className="product-meta-muted">Process</div>
                <div>{product.process}</div>
              </div>
            ) : null}
            {product.altitude ? (
              <div>
                <div className="product-meta-muted">Altitude</div>
                <div>{product.altitude}</div>
              </div>
            ) : null}
            {methods.length > 0 ? (
              <div>
                <div className="product-meta-muted">Recommended Brew</div>
                <div>{methods.join(", ")}</div>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* Reviews section (Waterfall Step 4, no reserved height -> CLS) */}
      {reviewsData && (reviewsData.reviews || []).length > 0 ? (
        <section className="section-block" data-testid="pdp-reviews-section">
          <div className="section-heading-row">
            <h4 className="section-title-fake">
              Customer Reviews ({reviewsData.review_count})
            </h4>
            <div style={{ fontSize: "14px", color: "#8c8176" }}>
              Average rating: ★ {reviewsData.rating_avg} / 5
            </div>
          </div>
          <div className="reviews-list">
            {reviewsData.reviews.map((rev) => (
              <div key={rev.id} className="review-card" data-testid="pdp-review-card">
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "6px" }}>
                  <strong>{rev.title}</strong>
                  <span>{"★".repeat(rev.rating)}</span>
                </div>
                <p style={{ fontSize: "14px", color: "#4a4038", marginBottom: "10px" }}>{rev.body}</p>
                <div className="product-meta-muted">
                  {rev.author_name} · {rev.author_city} · Brewed with {rev.brew_method_used}
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* Recommendations section (Waterfall Step 5, no reserved height -> CLS) */}
      {recommendations.length > 0 ? (
        <section className="section-block" data-testid="pdp-recommendations-section">
          <div className="section-heading-row">
            <div className="section-title-fake">Pair With These Roasts</div>
          </div>
          <div className="product-grid">
            {recommendations.map((rec) => (
              <ProductCard key={rec.id} product={rec} />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
