"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import ProductCard from "./ProductCard";
import { runHeavyCatalogTransform } from "../lib/legacySlowWork";

const ROAST_OPTIONS = [
  { value: "all", label: "All Roasts" },
  { value: "light", label: "Light Roast" },
  { value: "medium", label: "Medium Roast" },
  { value: "dark", label: "Dark Roast" },
];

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
];

const GRIND_OPTIONS = [
  { value: "all", label: "Any Grind" },
  { value: "whole_bean", label: "Whole Bean" },
  { value: "espresso", label: "Espresso" },
  { value: "pour_over", label: "Pour-Over" },
  { value: "french_press", label: "French Press" },
  { value: "aeropress", label: "AeroPress" },
];

export default function CatalogBrowser({
  initialProducts,
  categories,
  initialCategory = "all",
  heading = "All Coffee & Gear",
}) {
  const router = useRouter();
  const [filters, setFilters] = useState({
    category: initialCategory,
    roast: "all",
    origin: "all",
    grind: "all",
    type: "all",
  });
  const [sortBy, setSortBy] = useState("featured");
  const [displayed, setDisplayed] = useState(initialProducts || []);
  const [lastChecksum, setLastChecksum] = useState(0);

  // Deliberate INP bottleneck: runs synchronous heavy work on every filter/sort change
  function applyChange(nextFilters, nextSort) {
    const result = runHeavyCatalogTransform(initialProducts || [], nextFilters, nextSort);
    setFilters(nextFilters);
    setSortBy(nextSort);
    setDisplayed(result.items);
    setLastChecksum(result.checksum);
  }

  return (
    <div className="page-container">
      <div style={{ marginBottom: "28px" }}>
        <div className="product-meta-muted">CATALOG</div>
        <h1
          style={{
            fontFamily: "Cormorant Garamond, Georgia, serif",
            fontSize: "42px",
            fontWeight: 500,
            marginTop: "4px",
          }}
        >
          {heading}
        </h1>
      </div>

      <div className="plp-layout">
        <aside className="plp-sidebar">
          <div className="filter-group">
            <div className="filter-group-title">Category</div>
            <div
              className={"filter-chip " + (filters.category === "all" ? "active" : "")}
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
            </div>
            {(categories || []).map((cat) => (
              <div
                key={cat.id}
                className={"filter-chip " + (filters.category === cat.slug ? "active" : "")}
                data-testid={"plp-filter-category-" + cat.slug}
                onClick={() => applyChange({ ...filters, category: cat.slug }, sortBy)}
              >
                {cat.name} ({cat.product_count})
              </div>
            ))}
          </div>

          <div className="filter-group">
            <div className="filter-group-title">Roast Level</div>
            {ROAST_OPTIONS.map((opt) => (
              <div
                key={opt.value}
                className={"filter-chip " + (filters.roast === opt.value ? "active" : "")}
                data-testid={"plp-filter-roast-" + opt.value}
                onClick={() => applyChange({ ...filters, roast: opt.value }, sortBy)}
              >
                {opt.label}
              </div>
            ))}
          </div>

          <div className="filter-group">
            <div className="filter-group-title">Origin</div>
            {ORIGIN_OPTIONS.map((orig) => (
              <div
                key={orig}
                className={"filter-chip " + (filters.origin === orig ? "active" : "")}
                data-testid={"plp-filter-origin-" + orig.toLowerCase().replace(/\s+/g, "-")}
                onClick={() => applyChange({ ...filters, origin: orig }, sortBy)}
              >
                {orig === "all" ? "All Origins" : orig}
              </div>
            ))}
          </div>

          <div className="filter-group">
            <div className="filter-group-title">Grind</div>
            {GRIND_OPTIONS.map((g) => (
              <div
                key={g.value}
                className={"filter-chip " + (filters.grind === g.value ? "active" : "")}
                data-testid={"plp-filter-grind-" + g.value}
                onClick={() => applyChange({ ...filters, grind: g.value }, sortBy)}
              >
                {g.label}
              </div>
            ))}
          </div>
        </aside>

        <div>
          <div className="plp-toolbar">
            <div style={{ fontSize: "13px", color: "#8c8278" }}>
              Showing {displayed.length} products
              <span style={{ display: "none" }}>{lastChecksum}</span>
            </div>
            <div>
              {/* Deliberate WCAG violation: select without label */}
              <select
                data-testid="plp-sort-select"
                value={sortBy}
                onChange={(e) => applyChange(filters, e.target.value)}
                style={{
                  padding: "8px 12px",
                  border: "1px solid #d5ccc0",
                  background: "#fdfcfa",
                  fontSize: "13px",
                }}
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
            <div style={{ padding: "48px 24px", textAlign: "center", background: "#fdfcfa", border: "1px solid #e6dfd6" }}>
              <p style={{ marginBottom: "14px", color: "#7a6f67" }}>
                No coffees match those exact filters.
              </p>
              <div
                className="btn-outline"
                onClick={() =>
                  applyChange(
                    { category: "all", roast: "all", origin: "all", grind: "all", type: "all" },
                    "featured"
                  )
                }
              >
                Reset Filters
              </div>
            </div>
          ) : (
            <div className="plp-grid">
              {displayed.map((product) => (
                <ProductCard key={product.id} product={product} />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
