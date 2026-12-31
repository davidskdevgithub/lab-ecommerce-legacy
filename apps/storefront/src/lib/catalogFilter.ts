import type { Product, ProductCardItem } from "../types/api.ts";

export type CatalogItem = ProductCardItem | Product;

export type CatalogSortBy =
  | "featured"
  | "price_asc"
  | "price_desc"
  | "rating"
  | "name";

export interface CatalogFilters {
  category: string;
  roast: string;
  origin: string;
  grind: string;
  type: string;
}

export const DEFAULT_CATALOG_FILTERS: CatalogFilters = {
  category: "all",
  roast: "all",
  origin: "all",
  grind: "all",
  type: "all",
};

function matchesGrindFilter(product: CatalogItem, grind: string): boolean {
  if ("available_grinds" in product && Array.isArray(product.available_grinds)) {
    return product.available_grinds.includes(grind);
  }
  if ("variants" in product && Array.isArray(product.variants)) {
    return product.variants.some((v) => v?.grind_type === grind);
  }
  return false;
}

/**
 * Pure O(N) catalog filter & sort for FE-07 (`EXP_ACTIVE=cwv_v1` treatment).
 * Zero deep cloning, zero synchronous CPU busy-wait, never mutates input array.
 */
export function filterAndSortCatalog<T extends CatalogItem>(
  products: readonly T[] | null | undefined,
  filters: Partial<CatalogFilters>,
  sortBy: CatalogSortBy | string = "featured"
): T[] {
  if (!Array.isArray(products) || products.length === 0) {
    return [];
  }

  const category = filters.category || "all";
  const roast = filters.roast || "all";
  const originLower =
    filters.origin && filters.origin !== "all"
      ? filters.origin.toLowerCase()
      : "";
  const grind = filters.grind || "all";
  const type = filters.type || "all";

  const filtered = products.filter((p) => {
    if (category !== "all" && p.category_slug !== category) {
      return false;
    }
    if (roast !== "all" && p.roast_level !== roast) {
      return false;
    }
    if (originLower) {
      if (!p.origin || !p.origin.toLowerCase().includes(originLower)) {
        return false;
      }
    }
    if (grind !== "all" && !matchesGrindFilter(p, grind)) {
      return false;
    }
    if (type !== "all" && p.product_type !== type) {
      return false;
    }
    return true;
  });

  if (sortBy === "price_asc") {
    return [...filtered].sort((a, b) => a.base_price_cents - b.base_price_cents);
  }
  if (sortBy === "price_desc") {
    return [...filtered].sort((a, b) => b.base_price_cents - a.base_price_cents);
  }
  if (sortBy === "rating") {
    return [...filtered].sort((a, b) => (b.rating_avg || 0) - (a.rating_avg || 0));
  }
  if (sortBy === "name") {
    return [...filtered].sort((a, b) => a.name.localeCompare(b.name));
  }

  return filtered;
}
