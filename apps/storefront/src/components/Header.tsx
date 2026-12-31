"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as Dialog from "@radix-ui/react-dialog";
import { useCart } from "../context/CartContext";
import { clientApiFetch, formatMoney } from "../lib/api";
import styles from "./Header.module.css";

interface HeaderSearchProduct {
  id: number;
  slug: string;
  name: string;
  image_url: string;
  base_price_cents: number;
}

const NAV_LINKS = [
  { href: "/shop", label: "Shop All" },
  { href: "/shop/single-origin", label: "Single Origin" },
  { href: "/shop/blends", label: "Blends" },
  { href: "/shop/espresso", label: "Espresso" },
  { href: "/shop/accessories", label: "Brew Gear" },
  { href: "/shop/bundles", label: "Bundles" },
] as const;

export default function Header() {
  const router = useRouter();
  const { cart, openCart } = useCart();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<HeaderSearchProduct[]>([]);
  const [loading, setLoading] = useState(false);
  const [showDropdown, setShowDropdown] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [mobileQuery, setMobileQuery] = useState("");

  // Preserves v0 header search fetch until FE-02 introduces useProductSearch (debounce + AbortController).
  function handleSearchChange(next: string) {
    setQuery(next);
    const trimmed = next.trim();
    if (!trimmed) {
      setResults([]);
      setLoading(false);
      setShowDropdown(false);
      return;
    }
    setShowDropdown(true);
    setLoading(true);
    clientApiFetch("/api/search?q=" + encodeURIComponent(trimmed))
      .then((data: { products?: HeaderSearchProduct[] }) => {
        setResults(data?.products || []);
      })
      .catch(() => {})
      .finally(() => {
        setLoading(false);
      });
  }

  function handleDesktopSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setShowDropdown(false);
    router.push("/search?q=" + encodeURIComponent(query.trim()));
  }

  function handleMobileSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMobileNavOpen(false);
    router.push("/search?q=" + encodeURIComponent(mobileQuery.trim()));
  }

  const itemCount = cart?.item_count || 0;

  return (
    <header className={styles.header}>
      <div className={styles.inner}>
        <div className={styles.leftGroup}>
          <Dialog.Root open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
            <Dialog.Trigger asChild>
              <button
                type="button"
                className={styles.mobileMenuBtn}
                data-testid="mobile-menu-trigger"
                aria-label="Open navigation menu"
              >
                <span aria-hidden="true">☰</span>
              </button>
            </Dialog.Trigger>

            <Dialog.Portal>
              <Dialog.Overlay className={styles.drawerOverlay} />
              <Dialog.Content
                className={styles.drawerContent}
                data-testid="mobile-nav-drawer"
                aria-describedby={undefined}
              >
                <div className={styles.drawerHeader}>
                  <Dialog.Title className={styles.drawerTitle}>
                    Roastery
                  </Dialog.Title>
                  <Dialog.Close asChild>
                    <button
                      type="button"
                      className={styles.drawerCloseBtn}
                      aria-label="Close navigation menu"
                    >
                      <span aria-hidden="true">×</span>
                    </button>
                  </Dialog.Close>
                </div>

                <form
                  onSubmit={handleMobileSubmit}
                  className={styles.drawerSearchForm}
                >
                  <label htmlFor="mobile-drawer-search" className={styles.srOnly}>
                    Search coffee catalog
                  </label>
                  <input
                    id="mobile-drawer-search"
                    type="search"
                    className={styles.drawerSearchInput}
                    data-testid="mobile-search-input"
                    placeholder="Search coffee..."
                    value={mobileQuery}
                    onChange={(e) => setMobileQuery(e.target.value)}
                  />
                  <button type="submit" className={styles.drawerSearchSubmit}>
                    Go
                  </button>
                </form>

                <nav className={styles.drawerNav} aria-label="Mobile navigation">
                  {NAV_LINKS.map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      className={styles.drawerNavLink}
                      onClick={() => setMobileNavOpen(false)}
                    >
                      {item.label}
                    </Link>
                  ))}
                </nav>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>

          <Link href="/" className={styles.brand} data-testid="header-brand">
            ROASTERY
            <span className={styles.brandSub}>SPECIALTY COFFEE</span>
          </Link>
        </div>

        <nav className={styles.desktopNav} aria-label="Main navigation">
          {NAV_LINKS.map((item) => (
            <Link key={item.href} href={item.href} className={styles.navLink}>
              {item.label}
            </Link>
          ))}
        </nav>

        <div className={styles.actions}>
          <div className={styles.searchWrap}>
            <form onSubmit={handleDesktopSubmit}>
              <label htmlFor="header-search-input" className={styles.srOnly}>
                Search coffee catalog
              </label>
              <input
                id="header-search-input"
                type="search"
                className={styles.searchInput}
                data-testid="header-search-input"
                placeholder="Search coffee..."
                value={query}
                onChange={(e) => handleSearchChange(e.target.value)}
              />
            </form>
            {showDropdown && query.trim() ? (
              <div className={styles.searchDropdown}>
                {loading ? (
                  <div className={styles.searchStatus}>Searching...</div>
                ) : results.length === 0 ? (
                  <div className={styles.searchStatus}>
                    No matches for &ldquo;{query}&rdquo;
                  </div>
                ) : (
                  results.slice(0, 6).map((p) => (
                    <Link
                      key={p.id}
                      href={"/products/" + p.slug}
                      className={styles.searchRow}
                      onClick={() => setShowDropdown(false)}
                    >
                      <img
                        src={p.image_url}
                        alt={p.name}
                        className={styles.searchThumb}
                      />
                      <div>
                        <div className={styles.searchRowTitle}>{p.name}</div>
                        <div className={styles.searchRowPrice}>
                          {formatMoney(p.base_price_cents)}
                        </div>
                      </div>
                    </Link>
                  ))
                )}
                <Link
                  href={"/search?q=" + encodeURIComponent(query.trim())}
                  className={styles.searchViewAll}
                  onClick={() => setShowDropdown(false)}
                >
                  View all results →
                </Link>
              </div>
            ) : null}
          </div>

          <Link
            href="/search"
            className={`${styles.iconBtn} ${styles.mobileSearchLink}`}
            aria-label="Search catalog"
          >
            <span aria-hidden="true">⌕</span>
          </Link>

          <button
            type="button"
            className={styles.iconBtn}
            data-testid="header-cart-button"
            onClick={openCart}
          >
            <span className={styles.srOnly}>Open shopping bag, </span>
            <span aria-hidden="true">🛒</span>
            <span className={styles.cartBadge} data-testid="header-cart-badge">
              {itemCount}
            </span>
            <span className={styles.srOnly}> items</span>
          </button>
        </div>
      </div>
    </header>
  );
}
