"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import ProductCard from "../../components/ProductCard";
import ProductCardV1 from "../../components/ProductCardV1";
import {
  DEFAULT_SEARCH_DEBOUNCE_MS,
  useProductSearch,
} from "../../hooks/useProductSearch";
import { runHeavyCatalogTransform } from "../../lib/legacySlowWork";
import { trackFunnelEvent } from "../../lib/rum/client";
import { countTitleMatches } from "../../lib/searchMatch";
import type { Product } from "../../types/api";
import styles from "./SearchPage.module.css";

interface SearchClientProps {
  cwvTreatment: boolean;
}

const SKELETON_SLOTS = [0, 1, 2, 3] as const;

function SearchInner({ cwvTreatment }: SearchClientProps) {
  const searchParams = useSearchParams();
  const initialQ = searchParams.get("q") || "";
  const [query, setQuery] = useState(initialQ);

  useEffect(() => {
    setQuery(initialQ);
  }, [initialQ]);

  const transformSearchResults = useCallback((products: Product[]): Product[] => {
    // Kept in control arm for clean INP attribution under EXP_ACTIVE=cwv_v1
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
      transformProducts: cwvTreatment ? undefined : transformSearchResults,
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
    <div className={cwvTreatment ? styles.pageContainer : "page-container"}>
      <div className={cwvTreatment ? styles.kicker : "product-meta-muted"}>
        SEARCH CATALOG
      </div>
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
              Showing {results.length} results for &ldquo;{lastResolvedQuery}
              &rdquo; ({matchedTitles} exact title matches · {requestCount}{" "}
              requests fired)
            </span>
          ) : null}
        </div>
      </div>

      {error ? (
        <div className={styles.errorBanner} role="alert">
          Unable to complete search right now: {error}
        </div>
      ) : null}

      <div className={cwvTreatment ? styles.resultsRegion : undefined}>
        {cwvTreatment && loading && results.length === 0 ? (
          <div className={styles.resultsGrid} aria-hidden="true">
            {SKELETON_SLOTS.map((slot) => (
              <div key={slot} className={styles.skeletonCard}>
                <div className={styles.skeletonImage} />
                <div className={styles.skeletonBody}>
                  <div className={styles.skeletonLineShort} />
                  <div className={styles.skeletonLineTitle} />
                  <div className={styles.skeletonLineFooter} />
                </div>
              </div>
            ))}
          </div>
        ) : null}

        {showEmptyState ? (
          <div className={styles.emptyState} data-testid="search-empty-state">
            <p className={styles.emptyTitle}>
              No exact substring matches found for &ldquo;{query}&rdquo;.
            </p>
            <p className={styles.emptyHint}>
              Try an exact origin or product name such as Ethiopia, Colombia,
              Guatemala, Espresso, or Grinder.
            </p>
          </div>
        ) : null}

        {results.length > 0 ? (
          cwvTreatment ? (
            <div className={styles.resultsGrid}>
              {results.map((product) => (
                <ProductCardV1
                  key={product.id}
                  product={product}
                  headingLevel="h2"
                />
              ))}
            </div>
          ) : (
            <div className="product-grid">
              {results.map((product) => (
                <ProductCard key={product.id} product={product} />
              ))}
            </div>
          )
        ) : null}
      </div>
    </div>
  );
}

export default function SearchClient({ cwvTreatment }: SearchClientProps) {
  return (
    <Suspense
      fallback={
        <div className={cwvTreatment ? styles.pageContainer : "page-container"}>
          Loading search...
        </div>
      }
    >
      <SearchInner cwvTreatment={cwvTreatment} />
    </Suspense>
  );
}
