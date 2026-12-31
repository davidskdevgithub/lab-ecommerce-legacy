"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { trackFunnelEvent } from "../../lib/rum/client";
import ProductCard from "../../components/ProductCard";
import { runHeavyCatalogTransform } from "../../lib/legacySlowWork";
import {
  DEFAULT_SEARCH_DEBOUNCE_MS,
  useProductSearch,
} from "../../hooks/useProductSearch";
import { countTitleMatches } from "../../lib/searchMatch";
import type { Product } from "../../types/api";
import styles from "./SearchPage.module.css";

function SearchInner() {
  const searchParams = useSearchParams();
  const initialQ = searchParams.get("q") || "";
  const [query, setQuery] = useState(initialQ);

  useEffect(() => {
    setQuery(initialQ);
  }, [initialQ]);

  const transformSearchResults = useCallback((products: Product[]): Product[] => {
    // Keep legacySlowWork intact in M1 (removed in M2 FE-07 under Carril C cwv_v1)
    const transformed = runHeavyCatalogTransform(
      products,
      { category: "all", roast: "all", origin: "all", grind: "all", type: "all" },
      "featured"
    );
    return (transformed.items || []) as Product[];
  }, []);

  const handleSearchPerformed = useCallback(() => {
    trackFunnelEvent("search_performed");
  }, []);

  const handleResultsResolved = useCallback((items: Product[]) => {
    if (items.length === 0) {
      trackFunnelEvent("search_zero_results");
    }
  }, []);

  const { results, lastResolvedQuery, loading, error, requestCount } =
    useProductSearch(query, {
      debounceMs: DEFAULT_SEARCH_DEBOUNCE_MS,
      immediateQuery: initialQ,
      transformProducts: transformSearchResults,
      onSearchPerformed: handleSearchPerformed,
      onResultsResolved: handleResultsResolved,
    });

  const activeQuery = query.trim();
  const matchedTitles = countTitleMatches(results, activeQuery);
  const showEmptyState =
    Boolean(activeQuery) &&
    !loading &&
    !error &&
    lastResolvedQuery === activeQuery &&
    results.length === 0;

  return (
    <div className="page-container">
      <div className="product-meta-muted">SEARCH CATALOG</div>
      <h1 className={styles.heading}>Find Your Next Roast</h1>

      <div className={styles.controls}>
        <label htmlFor="search-catalog-input" className={styles.srOnly}>
          Search coffee catalog
        </label>
        <input
          id="search-catalog-input"
          type="search"
          className={styles.input}
          data-testid="search-input"
          placeholder="Search by coffee name (e.g. Ethiopia, Espresso, Grinder)..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className={styles.meta} aria-live="polite">
          {loading ? "Searching..." : null}
          {!loading && lastResolvedQuery ? (
            <span>
              Showing {results.length} results for &ldquo;{lastResolvedQuery}&rdquo; ({matchedTitles} exact title matches · {requestCount} requests fired)
            </span>
          ) : null}
        </div>
      </div>

      {error ? (
        <div className={styles.errorBanner} role="alert">
          Unable to complete search right now: {error}
        </div>
      ) : null}

      {showEmptyState ? (
        <div className={styles.emptyState} data-testid="search-empty-state">
          <p className={styles.emptyTitle}>
            No exact substring matches found for &ldquo;{query}&rdquo;.
          </p>
          <p className={styles.emptyHint}>
            Try an exact origin or product name such as Ethiopia, Colombia, Guatemala, Espresso, or Grinder.
          </p>
        </div>
      ) : null}

      {results.length > 0 ? (
        <div className="product-grid">
          {results.map((product) => (
            <ProductCard key={product.id} product={product} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export default function SearchPage() {
  return (
    <Suspense fallback={<div className="page-container">Loading search...</div>}>
      <SearchInner />
    </Suspense>
  );
}
