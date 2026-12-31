"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { clientApiFetch } from "../../lib/api";
import { trackFunnelEvent } from "../../lib/rum/client";
import ProductCard from "../../components/ProductCard";
import { runHeavyCatalogTransform } from "../../lib/legacySlowWork";

function SearchInner() {
  const searchParams = useSearchParams();
  const initialQ = searchParams.get("q") || "";

  const [query, setQuery] = useState(initialQ);
  const [results, setResults] = useState([]);
  const [lastResolvedQuery, setLastResolvedQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [requestCount, setRequestCount] = useState(0);

  // Deliberate bug: NO debounce and NO AbortController -> real race condition.
  // Shorter queries take longer on apps/api, so typing "ethiopia" quickly causes
  // the slower "eth" response to arrive later and overwrite "ethiopia" results.
  function runSearch(term) {
    const trimmed = term.trim();
    if (!trimmed) {
      setResults([]);
      setLastResolvedQuery("");
      return;
    }

    setLoading(true);
    setRequestCount((c) => c + 1);
    trackFunnelEvent("search_performed");

    clientApiFetch("/api/search?q=" + encodeURIComponent(trimmed))
      .then((data) => {
        // Deliberate INP degradation: heavy sync transform on search arrival
        const transformed = runHeavyCatalogTransform(
          data.products || [],
          { category: "all", roast: "all", origin: "all", grind: "all", type: "all" },
          "featured"
        );
        setResults(transformed.items);
        setLastResolvedQuery(data.query || trimmed);
        if (transformed.items.length === 0) {
          trackFunnelEvent("search_zero_results");
        }
      })
      .catch(() => {})
      .finally(() => {
        setLoading(false);
      });
  }

  useEffect(() => {
    if (initialQ) {
      setQuery(initialQ);
      runSearch(initialQ);
    }
  }, [initialQ]);

  function handleChange(e) {
    const next = e.target.value;
    setQuery(next);
    runSearch(next);
  }

  // Deliberate legacy bug: unescaped RegExp construction in render without an ErrorBoundary.
  // Normal searches work fine, while regex metacharacters like "roast [light" crash the page.
  const activeQuery = query.trim();
  const matchPreviewPattern = activeQuery ? new RegExp(activeQuery, "gi") : null;
  const matchedTitles =
    matchPreviewPattern && results.length > 0
      ? results.filter((p) => matchPreviewPattern.test(p.name || "")).length
      : 0;

  return (
    <div className="page-container">
      <div className="product-meta-muted">SEARCH CATALOG</div>
      <h1
        style={{
          fontFamily: "Cormorant Garamond, Georgia, serif",
          fontSize: "42px",
          fontWeight: 500,
          margin: "6px 0 20px",
        }}
      >
        Find Your Next Roast
      </h1>

      <div style={{ marginBottom: "28px" }}>
        {/* Deliberate WCAG violation: input with placeholder only, no <label> */}
        <input
          type="text"
          className="search-page-input"
          data-testid="search-input"
          placeholder="Search by coffee name (e.g. Ethiopia, Espresso, Grinder)..."
          value={query}
          onChange={handleChange}
        />
        <div style={{ fontSize: "12px", color: "#a59b90", marginTop: "8px" }}>
          {loading ? "Searching..." : null}
          {!loading && lastResolvedQuery ? (
            <span>
              Showing {results.length} results for &ldquo;{lastResolvedQuery}&rdquo; ({matchedTitles} exact title matches · {requestCount} requests fired)
            </span>
          ) : null}
        </div>
      </div>

      {query.trim() && !loading && results.length === 0 ? (
        <div
          data-testid="search-empty-state"
          style={{
            background: "#fdfcfa",
            border: "1px solid #e6dfd6",
            padding: "40px 24px",
            textAlign: "center",
          }}
        >
          <p style={{ fontSize: "16px", marginBottom: "8px" }}>
            No exact substring matches found for &ldquo;{query}&rdquo;.
          </p>
          <p style={{ fontSize: "13px", color: "#9c9186" }}>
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
