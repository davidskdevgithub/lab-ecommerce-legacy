import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Product, ProductCardItem } from "../types/api.ts";
import {
  DEFAULT_CATALOG_FILTERS,
  filterAndSortCatalog,
  type CatalogItem,
} from "./catalogFilter.ts";

const CARD_ETHIOPIA: ProductCardItem = {
  id: 1,
  slug: "ethiopia-yirgacheffe",
  name: "Ethiopia Yirgacheffe",
  category_id: 1,
  category_slug: "single-origin",
  category_name: "Single Origin",
  product_type: "coffee",
  origin: "Ethiopia",
  roast_level: "light",
  image_url: "/images/coffee-single-origin.jpg",
  base_price_cents: 2100,
  rating_avg: 4.9,
  review_count: 14,
  variant_count: 3,
  min_price_cents: 2100,
  available_grinds: ["whole_bean", "pour_over"],
};

const FULL_COLOMBIA: Product = {
  id: 2,
  slug: "colombia-huila",
  name: "Colombia Huila",
  category_id: 1,
  category_slug: "single-origin",
  category_name: "Single Origin",
  product_type: "coffee",
  origin: "Colombia",
  roast_level: "medium",
  image_url: "/images/coffee-blend.jpg",
  base_price_cents: 1850,
  rating_avg: 4.6,
  review_count: 8,
  variants: [
    {
      id: 201,
      product_id: 2,
      sku: "COL-ESP",
      label: "340g / Espresso",
      weight_grams: 340,
      grind_type: "espresso",
      price_cents: 1850,
      compare_at_price_cents: 0,
      stock_quantity: 10,
      is_default: true,
    },
  ],
};

const CARD_GRINDER: ProductCardItem = {
  id: 3,
  slug: "burr-grinder",
  name: "Conical Burr Grinder",
  category_id: 2,
  category_slug: "equipment",
  category_name: "Equipment",
  product_type: "equipment",
  origin: "",
  roast_level: "none",
  image_url: "/images/accessory-grinder.jpg",
  base_price_cents: 12900,
  rating_avg: 4.8,
  review_count: 20,
  variant_count: 1,
  min_price_cents: 12900,
  available_grinds: [],
};

const SAMPLE_CATALOG: CatalogItem[] = [
  CARD_ETHIOPIA,
  FULL_COLOMBIA,
  CARD_GRINDER,
];

describe("catalogFilter — filterAndSortCatalog", () => {
  it("filters by category, roast, origin, grind (available_grinds & variants), and type", () => {
    assert.deepEqual(
      filterAndSortCatalog(SAMPLE_CATALOG, {
        ...DEFAULT_CATALOG_FILTERS,
        category: "equipment",
      }).map((p) => p.id),
      [3]
    );

    assert.deepEqual(
      filterAndSortCatalog(SAMPLE_CATALOG, {
        ...DEFAULT_CATALOG_FILTERS,
        roast: "light",
      }).map((p) => p.id),
      [1]
    );

    assert.deepEqual(
      filterAndSortCatalog(SAMPLE_CATALOG, {
        ...DEFAULT_CATALOG_FILTERS,
        origin: "colombia",
      }).map((p) => p.id),
      [2]
    );

    // Grind via ?view=card available_grinds
    assert.deepEqual(
      filterAndSortCatalog(SAMPLE_CATALOG, {
        ...DEFAULT_CATALOG_FILTERS,
        grind: "pour_over",
      }).map((p) => p.id),
      [1]
    );

    // Grind via full Product variants fallback
    assert.deepEqual(
      filterAndSortCatalog(SAMPLE_CATALOG, {
        ...DEFAULT_CATALOG_FILTERS,
        grind: "espresso",
      }).map((p) => p.id),
      [2]
    );

    assert.deepEqual(
      filterAndSortCatalog(SAMPLE_CATALOG, {
        ...DEFAULT_CATALOG_FILTERS,
        type: "coffee",
      }).map((p) => p.id),
      [1, 2]
    );
  });

  it("supports all sort orders without mutating the input array", () => {
    const frozenInput = Object.freeze([...SAMPLE_CATALOG]);

    assert.deepEqual(
      filterAndSortCatalog(frozenInput, DEFAULT_CATALOG_FILTERS, "featured").map(
        (p) => p.id
      ),
      [1, 2, 3]
    );
    assert.deepEqual(
      filterAndSortCatalog(frozenInput, DEFAULT_CATALOG_FILTERS, "price_asc").map(
        (p) => p.id
      ),
      [2, 1, 3]
    );
    assert.deepEqual(
      filterAndSortCatalog(frozenInput, DEFAULT_CATALOG_FILTERS, "price_desc").map(
        (p) => p.id
      ),
      [3, 1, 2]
    );
    assert.deepEqual(
      filterAndSortCatalog(frozenInput, DEFAULT_CATALOG_FILTERS, "rating").map(
        (p) => p.id
      ),
      [1, 3, 2]
    );
    assert.deepEqual(
      filterAndSortCatalog(frozenInput, DEFAULT_CATALOG_FILTERS, "name").map(
        (p) => p.id
      ),
      [2, 3, 1]
    );
    assert.deepEqual(
      frozenInput.map((p) => p.id),
      [1, 2, 3]
    );
  });

  it("handles empty, null, or undefined catalog inputs safely", () => {
    assert.deepEqual(filterAndSortCatalog([], DEFAULT_CATALOG_FILTERS, "price_asc"), []);
    assert.deepEqual(filterAndSortCatalog(null, DEFAULT_CATALOG_FILTERS, "featured"), []);
    assert.deepEqual(filterAndSortCatalog(undefined, DEFAULT_CATALOG_FILTERS, "name"), []);
  });
});
