import type { Banner, Category, Product, ProductCardItem } from "../types/api.ts";

export interface HeroBannerView {
  title: string;
  subtitle: string;
  cta_text: string;
  cta_href: string;
}

export const DEFAULT_HERO_BANNER: HeroBannerView = {
  title: "Small-batch specialty coffee, roasted to order.",
  subtitle:
    "Fresh East African and Latin American micro-lots dispatched within 48 hours of roasting.",
  cta_text: "Explore Single Origins",
  cta_href: "/shop/single-origin",
};

/**
 * Computes total catalog count by summing per-category `product_count` values
 * so Home SSR avoids fetching the full `/api/products` payload just for `.length`.
 */
export function computeTotalCatalog(
  categories: readonly Category[] | null | undefined
): number {
  if (!Array.isArray(categories)) return 0;
  let total = 0;
  for (const cat of categories) {
    const count = Number(cat?.product_count ?? 0);
    if (Number.isFinite(count) && count > 0) {
      total += Math.floor(count);
    }
  }
  return total;
}

/**
 * Selects the `top_bar` promo banner, falling back to the first banner when present.
 */
export function selectTopBarBanner(
  banners: readonly Banner[] | null | undefined
): Banner | null {
  if (!Array.isArray(banners) || banners.length === 0) return null;
  return banners.find((b) => b?.placement === "top_bar") ?? banners[0] ?? null;
}

/**
 * Selects the `hero` banner with safe defaults matching the storefront hero copy.
 */
export function selectHeroBanner(
  banners: readonly Banner[] | null | undefined
): HeroBannerView {
  const match = Array.isArray(banners)
    ? banners.find((b) => b?.placement === "hero")
    : undefined;
  if (!match) return DEFAULT_HERO_BANNER;
  return {
    title: match.title || DEFAULT_HERO_BANNER.title,
    subtitle: match.subtitle || DEFAULT_HERO_BANNER.subtitle,
    cta_text: match.cta_text || DEFAULT_HERO_BANNER.cta_text,
    cta_href: match.cta_href || DEFAULT_HERO_BANNER.cta_href,
  };
}

/**
 * Selects the `inline` editorial promo banner for SSR home sections.
 */
export function selectInlineBanner(
  banners: readonly Banner[] | null | undefined
): Banner | null {
  if (!Array.isArray(banners) || banners.length === 0) return null;
  return banners.find((b) => b?.placement === "inline") ?? null;
}

export type CardProductLike = Pick<ProductCardItem, "default_variant"> &
  Pick<Product, "variants">;

/**
 * Resolves the default variant ID for Quick Add across both `?view=card`
 * (`default_variant`) and full product payloads (`variants[]`).
 */
export function resolveCardDefaultVariantId(
  product: CardProductLike | null | undefined
): number | null {
  if (!product) return null;
  if (
    product.default_variant &&
    typeof product.default_variant.id === "number" &&
    Number.isFinite(product.default_variant.id)
  ) {
    return product.default_variant.id;
  }
  if (Array.isArray(product.variants) && product.variants.length > 0) {
    const defaultMatch = product.variants.find((v) => v?.is_default);
    const chosen = defaultMatch ?? product.variants[0];
    if (chosen && typeof chosen.id === "number" && Number.isFinite(chosen.id)) {
      return chosen.id;
    }
  }
  return null;
}

/**
 * Computes subscription preview price in cents using `subscription_discount_pct`
 * (defaults to 15% when omitted or out of (0, 100)).
 */
export function calculateSubscribePriceCents(
  basePriceCents: number,
  discountPct?: number | null
): number {
  const safeBase = Number.isFinite(basePriceCents) && basePriceCents > 0 ? basePriceCents : 0;
  const pct =
    typeof discountPct === "number" &&
    Number.isFinite(discountPct) &&
    discountPct > 0 &&
    discountPct < 100
      ? discountPct
      : 15;
  return Math.round((safeBase * (100 - pct)) / 100);
}
