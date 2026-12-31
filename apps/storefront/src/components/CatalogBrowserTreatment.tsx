"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import {
  DEFAULT_CATALOG_FILTERS,
  filterAndSortCatalog,
  type CatalogFilters,
  type CatalogItem,
  type CatalogSortBy,
} from "../lib/catalogFilter";
import type { Category } from "../types/api";
import styles from "./CatalogBrowserTreatment.module.css";
import ProductCardV1 from "./ProductCardV1";

const ROAST_OPTIONS = [
  { value: "all", label: "All Roasts" },
  { value: "light", label: "Light Roast" },
  { value: "medium", label: "Medium Roast" },
  { value: "dark", label: "Dark Roast" },
] as const;

const ORIGIN_OPTIONS = [
  "all",
  "Ethiopia",
  "Colombia",
  "Guatemala",
  "Kenya",
  "Costa Rica",
  "Brazil",
  "Rwanda",
  "Peru",
  "Panama",
] as const;

const GRIND_OPTIONS = [
  { value: "all", label: "Any Grind" },
  { value: "whole_bean", label: "Whole Bean" },
  { value: "espresso", label: "Espresso" },
  { value: "pour_over", label: "Pour-Over" },
  { value: "french_press", label: "French Press" },
  { value: "aeropress", label: "AeroPress" },
] as const;

interface CatalogBrowserTreatmentProps {
  initialProducts: CatalogItem[];
  categories: Category[];
  initialCategory?: string;
  heading?: string;
}

export default function CatalogBrowserTreatment({
  initialProducts,
  categories,
  initialCategory = "all",
  heading = "All Coffee & Gear",
}: CatalogBrowserTreatmentProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const initialFilters: CatalogFilters = {
    ...DEFAULT_CATALOG_FILTERS,
    category: initialCategory,
  };

  const [filters, setFilters] = useState<CatalogFilters>(initialFilters);
  const [sortBy, setSortBy] = useState<CatalogSortBy>("featured");
  const [appliedFilters, setAppliedFilters] =
    useState<CatalogFilters>(initialFilters);
  const [appliedSortBy, setAppliedSortBy] =
    useState<CatalogSortBy>("featured");

  function applyChange(nextFilters: CatalogFilters, nextSort: CatalogSortBy) {
    setFilters(nextFilters);
    setSortBy(nextSort);
    startTransition(() => {
      setAppliedFilters(nextFilters);
      setAppliedSortBy(nextSort);
    });
  }

  const displayed = useMemo(
    () => filterAndSortCatalog(initialProducts, appliedFilters, appliedSortBy),
    [initialProducts, appliedFilters, appliedSortBy]
  );

  return (
    <div className={styles.pageContainer}>
      <div className={styles.headerBlock}>
        <div className={styles.kicker}>CATALOG</div>
        <h1 className={styles.heading}>{heading}</h1>
      </div>

      <div className={styles.layout}>
        <aside className={styles.sidebar} aria-label="Catalog filters">
          <div className={styles.filterGroup}>
            <h2 className={styles.filterGroupTitle}>Category</h2>
            <div className={styles.chipList}>
              <button
                type="button"
                aria-pressed={filters.category === "all"}
                className={
                  filters.category === "all"
                    ? `${styles.filterChip} ${styles.filterChipActive}`
                    : styles.filterChip
                }
                data-testid="plp-filter-category-all"
                onClick={() => {
                  if (initialCategory !== "all") {
                    router.push("/shop");
                  } else {
                    applyChange({ ...filters, category: "all" }, sortBy);
                  }
                }}
              >
                All Categories
              </button>
              {categories.map((cat) => {
                const isActive = filters.category === cat.slug;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    aria-pressed={isActive}
                    className={
                      isActive
                        ? `${styles.filterChip} ${styles.filterChipActive}`
                        : styles.filterChip
                    }
                    data-testid={`plp-filter-category-${cat.slug}`}
                    onClick={() =>
                      applyChange({ ...filters, category: cat.slug }, sortBy)
                    }
                  >
                    {cat.name} ({cat.product_count ?? 0})
                  </button>
                );
              })}
            </div>
          </div>

          <div className={styles.filterGroup}>
            <h2 className={styles.filterGroupTitle}>Roast Level</h2>
            <div className={styles.chipList}>
              {ROAST_OPTIONS.map((opt) => {
                const isActive = filters.roast === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={isActive}
                    className={
                      isActive
                        ? `${styles.filterChip} ${styles.filterChipActive}`
                        : styles.filterChip
                    }
                    data-testid={`plp-filter-roast-${opt.value}`}
                    onClick={() =>
                      applyChange({ ...filters, roast: opt.value }, sortBy)
                    }
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className={styles.filterGroup}>
            <h2 className={styles.filterGroupTitle}>Origin</h2>
            <div className={styles.chipList}>
              {ORIGIN_OPTIONS.map((orig) => {
                const isActive = filters.origin === orig;
                return (
                  <button
                    key={orig}
                    type="button"
                    aria-pressed={isActive}
                    className={
                      isActive
                        ? `${styles.filterChip} ${styles.filterChipActive}`
                        : styles.filterChip
                    }
                    data-testid={`plp-filter-origin-${orig.toLowerCase().replace(/\s+/g, "-")}`}
                    onClick={() =>
                      applyChange({ ...filters, origin: orig }, sortBy)
                    }
                  >
                    {orig === "all" ? "All Origins" : orig}
                  </button>
                );
              })}
            </div>
          </div>

          <div className={styles.filterGroup}>
            <h2 className={styles.filterGroupTitle}>Grind</h2>
            <div className={styles.chipList}>
              {GRIND_OPTIONS.map((g) => {
                const isActive = filters.grind === g.value;
                return (
                  <button
                    key={g.value}
                    type="button"
                    aria-pressed={isActive}
                    className={
                      isActive
                        ? `${styles.filterChip} ${styles.filterChipActive}`
                        : styles.filterChip
                    }
                    data-testid={`plp-filter-grind-${g.value}`}
                    onClick={() =>
                      applyChange({ ...filters, grind: g.value }, sortBy)
                    }
                  >
                    {g.label}
                  </button>
                );
              })}
            </div>
          </div>
        </aside>

        <div className={styles.mainColumn}>
          <div className={styles.toolbar}>
            <div className={styles.countText} aria-live="polite">
              Showing {displayed.length} products
            </div>
            <div className={styles.sortControl}>
              <label htmlFor="plp-sort-select" className={styles.sortLabel}>
                Sort
              </label>
              <select
                id="plp-sort-select"
                data-testid="plp-sort-select"
                value={sortBy}
                onChange={(e) =>
                  applyChange(filters, e.target.value as CatalogSortBy)
                }
                className={styles.sortSelect}
              >
                <option value="featured">Sort: Featured</option>
                <option value="price_asc">Price: Low to High</option>
                <option value="price_desc">Price: High to Low</option>
                <option value="rating">Customer Rating</option>
                <option value="name">Alphabetical</option>
              </select>
            </div>
          </div>

          {displayed.length === 0 ? (
            <div className={styles.emptyState}>
              <p className={styles.emptyCopy}>
                No coffees match those exact filters.
              </p>
              <button
                type="button"
                className={styles.resetButton}
                onClick={() =>
                  applyChange({ ...DEFAULT_CATALOG_FILTERS }, "featured")
                }
              >
                Reset Filters
              </button>
            </div>
          ) : (
            <div
              className={
                isPending ? `${styles.grid} ${styles.gridPending}` : styles.grid
              }
            >
              {displayed.map((product, index) => (
                <ProductCardV1
                  key={product.id}
                  product={product}
                  priority={index < 3}
                  imageSizes="(max-width: 767px) 100vw, (max-width: 1024px) 50vw, 33vw"
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
