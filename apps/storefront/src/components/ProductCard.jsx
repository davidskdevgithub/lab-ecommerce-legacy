"use client";

import { useRouter } from "next/navigation";
import { useCart } from "../context/CartContext";
import { formatMoney } from "../lib/api";

export default function ProductCard({ product }) {
  const router = useRouter();
  const { addItem } = useCart();

  const defaultVariant =
    product.default_variant ||
    (product.variants || []).find((v) => v.is_default) ||
    (product.variants || [])[0];
  const notes = Array.isArray(product.flavor_notes) ? product.flavor_notes : [];

  function handleQuickAdd(e) {
    e.stopPropagation();
    if (!defaultVariant) {
      router.push("/products/" + product.slug);
      return;
    }
    addItem({
      product_id: product.id,
      variant_id: defaultVariant.id,
      quantity: 1,
      purchase_type: "one_time",
    }).catch(() => {});
  }

  return (
    /* Deliberate WCAG violation: clickable div without role/tabIndex/keyboard support */
    <div
      className="product-card"
      data-testid="product-card"
      data-product-slug={product.slug}
      onClick={() => router.push("/products/" + product.slug)}
    >
      <div className="product-card-img-wrap">
        {/* Deliberate WCAG & CLS violation: raw img missing alt, width, height */}
        <img src={product.image_url} />
      </div>
      <div className="product-card-body">
        <div className="product-meta-muted">
          {product.origin || product.category_name}
          {product.roast_level && product.roast_level !== "none"
            ? " · " + product.roast_level + " roast"
            : ""}
        </div>
        <div className="product-card-name" data-testid="product-card-name">{product.name}</div>
        {notes.length > 0 ? (
          <div className="product-notes-line">{notes.join(" / ")}</div>
        ) : (
          <div className="product-notes-line">{product.short_description}</div>
        )}
        <div className="product-card-footer">
          <div>
            <div className="product-price">{formatMoney(product.base_price_cents)}</div>
            {product.is_subscribable ? (
              <div className="product-sub-hint">
                Subscribe {formatMoney(Math.round(product.base_price_cents * 0.85))}
              </div>
            ) : null}
          </div>
          {/* Deliberate WCAG violation: clickable div acting as button */}
          <div className="quick-add-div" data-testid="product-card-quick-add" onClick={handleQuickAdd}>
            + Add
          </div>
        </div>
      </div>
    </div>
  );
}
