import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ProductVariant } from "../../../types/api.ts";
import {
  formatInventoryStatus,
  getDefaultVariant,
  getGrindLabel,
  getUniqueGrinds,
  getUniqueWeights,
  resolveVariantForGrind,
  resolveVariantForWeight,
} from "./pdpVariantSelection.ts";

const COFFEE_VARIANTS: ProductVariant[] = [
  {
    id: 101,
    product_id: 1,
    sku: "ETH-250-WB",
    label: "250g · Whole Bean",
    weight_grams: 250,
    grind_type: "whole_bean",
    price_cents: 1900,
    compare_at_price_cents: 0,
    stock_quantity: 25,
    is_default: true,
  },
  {
    id: 102,
    product_id: 1,
    sku: "ETH-250-PO",
    label: "250g · Pour-Over",
    weight_grams: 250,
    grind_type: "pour_over",
    price_cents: 1900,
    compare_at_price_cents: 0,
    stock_quantity: 14,
    is_default: false,
  },
  {
    id: 103,
    product_id: 1,
    sku: "ETH-500-WB",
    label: "500g · Whole Bean",
    weight_grams: 500,
    grind_type: "whole_bean",
    price_cents: 3500,
    compare_at_price_cents: 0,
    stock_quantity: 12,
    is_default: false,
  },
  {
    id: 104,
    product_id: 1,
    sku: "ETH-500-PO",
    label: "500g · Pour-Over",
    weight_grams: 500,
    grind_type: "pour_over",
    price_cents: 3500,
    compare_at_price_cents: 0,
    stock_quantity: 7,
    is_default: false,
  },
  {
    id: 105,
    product_id: 1,
    sku: "ETH-1000-WB",
    label: "1kg · Whole Bean",
    weight_grams: 1000,
    grind_type: "whole_bean",
    price_cents: 6400,
    compare_at_price_cents: 0,
    stock_quantity: 4,
    is_default: false,
  },
];

const EQUIPMENT_VARIANTS: ProductVariant[] = [
  {
    id: 201,
    product_id: 20,
    sku: "V60-02-BLK",
    label: "Matte Black 02",
    weight_grams: 0,
    grind_type: "none",
    price_cents: 3200,
    compare_at_price_cents: 0,
    stock_quantity: 18,
    is_default: false,
  },
  {
    id: 202,
    product_id: 20,
    sku: "V60-02-WHT",
    label: "Ceramic White 02",
    weight_grams: 0,
    grind_type: "none",
    price_cents: 3400,
    compare_at_price_cents: 0,
    stock_quantity: 9,
    is_default: true,
  },
];

describe("pdpVariantSelection — coffee, equipment, empty variants & inventory formatting", () => {
  it("selects default variant or falls back to first variant / null when empty", () => {
    assert.equal(getDefaultVariant(COFFEE_VARIANTS)?.id, 101);
    assert.equal(getDefaultVariant(EQUIPMENT_VARIANTS)?.id, 202);
    assert.equal(
      getDefaultVariant([{ ...EQUIPMENT_VARIANTS[0], is_default: false }])?.id,
      201
    );
    assert.equal(getDefaultVariant([]), null);
    assert.equal(getDefaultVariant(undefined), null);
  });

  it("extracts unique weights and grinds cleanly for coffee vs non-coffee items", () => {
    assert.deepEqual(getUniqueWeights(COFFEE_VARIANTS), [250, 500, 1000]);
    assert.deepEqual(getUniqueGrinds(COFFEE_VARIANTS), ["whole_bean", "pour_over"]);

    assert.deepEqual(getUniqueWeights(EQUIPMENT_VARIANTS), []);
    assert.deepEqual(getUniqueGrinds(EQUIPMENT_VARIANTS), []);
    assert.deepEqual(getUniqueWeights([]), []);
    assert.deepEqual(getUniqueGrinds([]), []);
  });

  it("resolves weight and grind pairs with graceful fallback when exact pair does not exist", () => {
    assert.equal(resolveVariantForWeight(COFFEE_VARIANTS, 500, "pour_over")?.id, 104);
    assert.equal(resolveVariantForWeight(COFFEE_VARIANTS, 1000, "pour_over")?.id, 105);
    assert.equal(resolveVariantForWeight(COFFEE_VARIANTS, 750, "whole_bean"), null);

    assert.equal(resolveVariantForGrind(COFFEE_VARIANTS, "pour_over", 500)?.id, 104);
    assert.equal(resolveVariantForGrind(COFFEE_VARIANTS, "pour_over", 1000)?.id, 102);
    assert.equal(resolveVariantForGrind(COFFEE_VARIANTS, "espresso", 250), null);
    assert.equal(resolveVariantForGrind([], "whole_bean", 250), null);
  });

  it("formats inventory status strings and grind labels", () => {
    assert.equal(formatInventoryStatus("in_stock"), "in stock");
    assert.equal(formatInventoryStatus("low_stock"), "low stock");
    assert.equal(formatInventoryStatus("out_of_stock"), "out of stock");
    assert.equal(formatInventoryStatus(""), "unavailable");
    assert.equal(formatInventoryStatus(null), "unavailable");

    assert.equal(getGrindLabel("pour_over"), "Pour-Over (V60)");
    assert.equal(getGrindLabel("custom_grind"), "custom_grind");
  });
});
