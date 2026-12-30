"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useCart } from "../context/CartContext";
import { clientApiFetch, formatMoney } from "../lib/api";

export default function Header() {
  const router = useRouter();
  const { cart, openCart } = useCart();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [showDropdown, setShowDropdown] = useState(false);

  // Deliberate bug: NO debounce and NO AbortController -> real race condition
  function handleSearchChange(e) {
    const next = e.target.value;
    setQuery(next);
    if (!next.trim()) {
      setResults([]);
      setShowDropdown(false);
      return;
    }
    setShowDropdown(true);
    clientApiFetch("/api/search?q=" + encodeURIComponent(next.trim()))
      .then((data) => {
        // Unconditionally overwrites state even if a newer request already resolved
        setResults(data.products || []);
      })
      .catch(() => {});
  }

  function handleSubmit(e) {
    e.preventDefault();
    setShowDropdown(false);
    router.push("/search?q=" + encodeURIComponent(query.trim()));
  }

  return (
    <header className="site-header">
      <div className="header-inner">
        {/* Deliberate WCAG violation: clickable div instead of anchor */}
        <div className="brand-wordmark" data-testid="header-brand" onClick={() => router.push("/")}>
          ROASTERY
          <span className="brand-sub">SPECIALTY COFFEE</span>
        </div>

        <nav className="main-nav">
          <span className="nav-item" onClick={() => router.push("/shop")}>
            Shop All
          </span>
          <span className="nav-item" onClick={() => router.push("/shop/single-origin")}>
            Single Origin
          </span>
          <span className="nav-item" onClick={() => router.push("/shop/blends")}>
            Blends
          </span>
          <span className="nav-item" onClick={() => router.push("/shop/espresso")}>
            Espresso
          </span>
          <span className="nav-item" onClick={() => router.push("/shop/accessories")}>
            Brew Gear
          </span>
          <span className="nav-item" onClick={() => router.push("/shop/bundles")}>
            Bundles
          </span>
        </nav>

        <div className="header-actions">
          <div className="header-search-wrap">
            <form onSubmit={handleSubmit}>
              {/* Deliberate WCAG violation: input with placeholder only, no label or aria-label */}
              <input
                type="text"
                className="header-search-input"
                data-testid="header-search-input"
                placeholder="Search coffee..."
                value={query}
                onChange={handleSearchChange}
              />
            </form>
            {showDropdown && query.trim() ? (
              <div className="header-search-dropdown">
                {results.length === 0 ? (
                  <div style={{ padding: "12px", fontSize: "13px", color: "#9c9186" }}>
                    No matches for &ldquo;{query}&rdquo;
                  </div>
                ) : (
                  results.slice(0, 6).map((p) => (
                    <div
                      key={p.id}
                      className="search-drop-row"
                      onClick={() => {
                        setShowDropdown(false);
                        router.push("/products/" + p.slug);
                      }}
                    >
                      {/* Deliberate WCAG violation: missing alt attribute */}
                      <img src={p.image_url} />
                      <div>
                        <div style={{ fontSize: "14px", fontWeight: 500 }}>{p.name}</div>
                        <div style={{ fontSize: "12px", color: "#a59b90" }}>
                          {formatMoney(p.base_price_cents)}
                        </div>
                      </div>
                    </div>
                  ))
                )}
                <div
                  style={{
                    padding: "10px 12px",
                    fontSize: "12px",
                    textAlign: "center",
                    background: "#f8f6f2",
                    cursor: "pointer",
                  }}
                  onClick={() => {
                    setShowDropdown(false);
                    router.push("/search?q=" + encodeURIComponent(query.trim()));
                  }}
                >
                  View all results →
                </div>
              </div>
            ) : null}
          </div>

          {/* Deliberate WCAG violation: icon-only button without aria-label */}
          <button type="button" className="icon-btn" data-testid="header-cart-button" onClick={openCart}>
            <span>🛒</span>
            <span className="cart-badge" data-testid="header-cart-badge">{cart.item_count || 0}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
