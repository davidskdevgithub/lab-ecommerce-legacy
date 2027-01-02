"use client";

import { useEffect, useRef, useState } from "react";
import { clientApiFetch } from "../lib/api";
import type { Product, SearchResponse } from "../types/api";

export const DEFAULT_SEARCH_DEBOUNCE_MS = 250;

export interface UseProductSearchOptions {
  debounceMs?: number;
  enabled?: boolean;
  immediateQuery?: string;
  transformProducts?: (products: Product[]) => Product[];
  onSearchPerformed?: (query: string) => void;
  onResultsResolved?: (products: Product[], resolvedQuery: string) => void;
}

export interface UseProductSearchResult {
  results: Product[];
  lastResolvedQuery: string;
  loading: boolean;
  error: string | null;
  requestCount: number;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

export function useProductSearch(
  query: string,
  options: UseProductSearchOptions = {}
): UseProductSearchResult {
  const {
    debounceMs = DEFAULT_SEARCH_DEBOUNCE_MS,
    enabled = true,
    immediateQuery = "",
    transformProducts,
    onSearchPerformed,
    onResultsResolved,
  } = options;

  const [results, setResults] = useState<Product[]>([]);
  const [lastResolvedQuery, setLastResolvedQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [requestCount, setRequestCount] = useState(0);

  const abortControllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const handledImmediateRef = useRef<string>("");

  const transformRef = useRef(transformProducts);
  const onPerformedRef = useRef(onSearchPerformed);
  const onResolvedRef = useRef(onResultsResolved);
  transformRef.current = transformProducts;
  onPerformedRef.current = onSearchPerformed;
  onResolvedRef.current = onResultsResolved;

  useEffect(() => {
    const trimmed = query.trim();

    // Cancel any in-flight request immediately whenever the query changes
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }

    if (!enabled || !trimmed) {
      requestSeqRef.current += 1;
      setResults([]);
      setLastResolvedQuery("");
      setLoading(false);
      setError(null);
      return;
    }

    const normalizedImmediate = immediateQuery.trim();
    const shouldRunImmediately =
      normalizedImmediate !== "" &&
      trimmed === normalizedImmediate &&
      handledImmediateRef.current !== normalizedImmediate;

    const delay = shouldRunImmediately ? 0 : Math.max(0, debounceMs);
    if (shouldRunImmediately) {
      handledImmediateRef.current = normalizedImmediate;
    }

    setLoading(true);
    setError(null);

    const timerId = window.setTimeout(() => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const seq = requestSeqRef.current + 1;
      requestSeqRef.current = seq;

      setRequestCount((count) => count + 1);
      onPerformedRef.current?.(trimmed);

      clientApiFetch<SearchResponse>(
        "/api/search?q=" + encodeURIComponent(trimmed),
        {
          signal: controller.signal,
        }
      )
        .then((data) => {
          if (controller.signal.aborted || seq !== requestSeqRef.current) {
            return;
          }
          const rawProducts = Array.isArray(data.products) ? data.products : [];
          const nextProducts = transformRef.current
            ? transformRef.current(rawProducts)
            : rawProducts;
          const resolvedQuery = data.query || trimmed;

          setResults(nextProducts);
          setLastResolvedQuery(resolvedQuery);
          setLoading(false);
          setError(null);
          onResolvedRef.current?.(nextProducts, resolvedQuery);
        })
        .catch((err: unknown) => {
          if (
            isAbortError(err) ||
            controller.signal.aborted ||
            seq !== requestSeqRef.current
          ) {
            return;
          }
          const message =
            err instanceof Error ? err.message : "Search request failed";
          setError(message);
          setLoading(false);
        });
    }, delay);

    return () => {
      window.clearTimeout(timerId);
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    };
  }, [query, debounceMs, enabled, immediateQuery]);

  return {
    results,
    lastResolvedQuery,
    loading,
    error,
    requestCount,
  };
}
