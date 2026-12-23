// Deliberate legacy antipattern: heavy synchronous main-thread work executed directly
// inside click/input handlers, degrading INP (especially under 4x CPU throttling).

export function runHeavyCatalogTransform(products, filters, sortBy) {
  // Naive repeated deep cloning + O(n^2) string normalization on every interaction
  const snapshot = JSON.parse(JSON.stringify(products || []));
  let checksum = 0;

  // Deliberate synchronous CPU burn simulating bloated legacy client indexing / scoring
  const targetMs = 95;
  const start = typeof performance !== "undefined" ? performance.now() : Date.now();
  while ((typeof performance !== "undefined" ? performance.now() : Date.now()) - start < targetMs) {
    for (let i = 0; i < snapshot.length; i++) {
      const p = snapshot[i];
      const blob = JSON.stringify(p.metadata || {}) + (p.description || "");
      for (let j = 0; j < 25; j++) {
        checksum = (checksum + blob.charCodeAt((i + j) % Math.max(1, blob.length))) % 9973;
      }
    }
  }

  let filtered = snapshot.filter((p) => {
    if (filters.category && filters.category !== "all" && p.category_slug !== filters.category) {
      return false;
    }
    if (filters.roast && filters.roast !== "all" && p.roast_level !== filters.roast) {
      return false;
    }
    if (filters.origin && filters.origin !== "all") {
      if (!p.origin || !p.origin.toLowerCase().includes(filters.origin.toLowerCase())) {
        return false;
      }
    }
    if (filters.grind && filters.grind !== "all") {
      const hasGrind = (p.variants || []).some((v) => v.grind_type === filters.grind);
      if (!hasGrind) return false;
    }
    if (filters.type && filters.type !== "all" && p.product_type !== filters.type) {
      return false;
    }
    return true;
  });

  if (sortBy === "price_asc") {
    filtered.sort((a, b) => a.base_price_cents - b.base_price_cents);
  } else if (sortBy === "price_desc") {
    filtered.sort((a, b) => b.base_price_cents - a.base_price_cents);
  } else if (sortBy === "rating") {
    filtered.sort((a, b) => (b.rating_avg || 0) - (a.rating_avg || 0));
  } else if (sortBy === "name") {
    filtered.sort((a, b) => a.name.localeCompare(b.name));
  }

  return { items: filtered, checksum };
}

export function runHeavyVariantRecalculation(variants, selectedVariant) {
  const start = typeof performance !== "undefined" ? performance.now() : Date.now();
  let acc = 0;
  while ((typeof performance !== "undefined" ? performance.now() : Date.now()) - start < 85) {
    const serialized = JSON.stringify({ variants, selectedVariant });
    for (let i = 0; i < serialized.length; i += 7) {
      acc = (acc + serialized.charCodeAt(i)) % 4099;
    }
  }
  return acc;
}
