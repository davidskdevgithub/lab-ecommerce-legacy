import Image from "next/image";
import Link from "next/link";
import { formatMoney } from "../lib/api";
import {
  calculateSubscribePriceCents,
  resolveCardDefaultVariantId,
} from "../lib/homeData";
import type { Product, ProductCardItem } from "../types/api";
import styles from "./ProductCardV1.module.css";
import QuickAddButton from "./QuickAddButton";

interface ProductCardV1Props {
  product: ProductCardItem | Product;
  imageSizes?: string;
  priority?: boolean;
  headingLevel?: "h2" | "h3";
}

export default function ProductCardV1({
  product,
  imageSizes = "(max-width: 767px) 100vw, (max-width: 1024px) 50vw, 25vw",
  priority = false,
  headingLevel = "h3",
}: ProductCardV1Props) {
  const HeadingTag = headingLevel;
  const defaultVariantId = resolveCardDefaultVariantId(
    product as ProductCardItem & Product
  );
  const notes = Array.isArray(product.flavor_notes) ? product.flavor_notes : [];
  const subtitle =
    notes.length > 0 ? notes.join(" / ") : product.short_description || "";
  const subscribePriceCents = calculateSubscribePriceCents(
    product.base_price_cents,
    product.subscription_discount_pct
  );

  return (
    <article
      className={styles.card}
      data-testid="product-card"
      data-product-slug={product.slug}
    >
      <Link href={`/products/${product.slug}`} className={styles.cardLink}>
        <div className={styles.imageWrap}>
          <Image
            src={product.image_url}
            alt=""
            fill
            sizes={imageSizes}
            priority={priority}
            className={styles.image}
          />
        </div>
        <div className={styles.content}>
          <div className={styles.meta}>
            {product.origin || product.category_name}
            {product.roast_level && product.roast_level !== "none"
              ? ` · ${product.roast_level} roast`
              : ""}
          </div>
          <HeadingTag className={styles.name} data-testid="product-card-name">
            {product.name}
          </HeadingTag>
          {subtitle ? <p className={styles.notes}>{subtitle}</p> : null}
        </div>
      </Link>

      <div className={styles.footer}>
        <div className={styles.priceGroup}>
          <div className={styles.price}>
            {formatMoney(product.base_price_cents)}
          </div>
          {product.is_subscribable ? (
            <div className={styles.subHint}>
              Subscribe {formatMoney(subscribePriceCents)}
            </div>
          ) : null}
        </div>
        <QuickAddButton
          productId={product.id}
          productSlug={product.slug}
          defaultVariantId={defaultVariantId}
          productName={product.name}
        />
      </div>
    </article>
  );
}
