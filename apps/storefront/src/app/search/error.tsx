"use client";

import { useEffect } from "react";
import Link from "next/link";
import { trackFrontendError } from "../../lib/rum/client";
import styles from "./SearchError.module.css";

interface SearchErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function SearchError({ error, reset }: SearchErrorProps) {
  useEffect(() => {
    trackFrontendError("js", error?.message || "search_route_error");
  }, [error]);

  return (
    <div className="page-container">
      <div className={styles.card} role="alert" data-testid="search-error-boundary">
        <h1 className={styles.title}>Search encountered an error</h1>
        <p className={styles.message}>
          We could not render your search results right now. Please try again or browse the full catalog.
        </p>
        <div className={styles.actions}>
          <button
            type="button"
            className={`btn-primary ${styles.actionBtn}`}
            onClick={() => reset()}
          >
            Try Again
          </button>
          <Link href="/shop" className={`btn-outline ${styles.actionBtn}`}>
            Browse Catalog
          </Link>
        </div>
      </div>
    </div>
  );
}
