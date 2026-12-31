// Client/server API helper with RUM trace propagation and abort-safe cancellation
import {
  beginClientFetchSpan,
  cancelClientFetchSpan,
  endClientFetchSpan,
} from "./rum/client.js";
import {
  EXP_VARIANT_HEADER,
  normalizeExpVariant,
  readClientExpVariant,
} from "./experiments.ts";

export function getServerApiBase() {
  return (
    process.env.INTERNAL_API_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    "http://127.0.0.1:8080"
  );
}

export function getClientApiBase() {
  if (typeof window !== "undefined" && window.__STOREFRONT_API_URL__) {
    return window.__STOREFRONT_API_URL__;
  }
  return process.env.NEXT_PUBLIC_API_URL || "http://localhost:8080";
}

export function getOrCreateCartSession() {
  if (typeof window === "undefined") return "";
  try {
    let id = window.localStorage.getItem("roastery_cart_session");
    if (!id) {
      id =
        "sess-" +
        Date.now().toString(36) +
        "-" +
        Math.random().toString(36).slice(2, 10);
      window.localStorage.setItem("roastery_cart_session", id);
    }
    return id;
  } catch {
    return "sess-fallback";
  }
}

/**
 * Server-side fetch helper for Next.js RSC / SSR callers.
 *
 * Backward-compatible default (`fetchOptions` omitted): uses `cache: "no-store"`.
 *
 * Cacheable mode (`fetchOptions.next.revalidate > 0` or `fetchOptions.next.revalidate === false`):
 * omits `cache: "no-store"` (Next.js 15 rejects both together) and throws a `TypeError`
 * if a caller passes `cache: "no-store"` alongside a cacheable `next.revalidate`.
 *
 * Trace propagation (`traceparent` + active OTel span context) is applied unconditionally:
 * Next.js 15.5's incremental-cache strips `traceparent`/`tracestate` before computing Data
 * Cache keys, giving both Data Cache hits and linked Tempo spans on cache misses, while
 * forwarding `x-synthetic-traffic-key` and normalized `x-exp-variant` (matching Go API
 * `Vary: Accept-Encoding, x-exp-variant`).
 *
 * @param {string} path
 * @param {{ get(name: string): string | null } | null | undefined} [incomingHeaders]
 * @param {RequestInit & { next?: { revalidate?: number | false; tags?: string[] } }} [fetchOptions]
 * @returns {Promise<any>}
 */
export async function serverApiGet(path, incomingHeaders, fetchOptions = {}) {
  const base = getServerApiBase();
  const {
    headers: extraHeaders,
    cache: explicitCache,
    next: nextOptions,
    ...restOptions
  } = fetchOptions || {};
  const revalidate =
    nextOptions && typeof nextOptions === "object"
      ? nextOptions.revalidate
      : undefined;
  const isTimedCache =
    typeof revalidate === "number" && Number.isFinite(revalidate) && revalidate > 0;
  const isInfiniteCache = revalidate === false;
  const isCacheable = isTimedCache || isInfiniteCache;

  if (explicitCache === "no-store" && isCacheable) {
    throw new TypeError(
      "serverApiGet: conflicting cache: 'no-store' and cacheable next.revalidate (" +
        String(revalidate) +
        ") on " +
        path
    );
  }

  const reqHeaders =
    extraHeaders == null ? {} : Object.fromEntries(new Headers(extraHeaders));
  if (incomingHeaders) {
    const synthKey = incomingHeaders.get("x-synthetic-traffic-key");
    if (synthKey) {
      reqHeaders["x-synthetic-traffic-key"] = synthKey;
    }
    const incomingTraceparent = incomingHeaders.get("traceparent");
    if (incomingTraceparent) {
      reqHeaders["traceparent"] = incomingTraceparent;
    }
    const rawExpVariant = incomingHeaders.get(EXP_VARIANT_HEADER);
    if (rawExpVariant) {
      reqHeaders[EXP_VARIANT_HEADER] = normalizeExpVariant(rawExpVariant);
    }
  }
  // Propagate active OTel SSR span context to Go API when instrumentation is active
  try {
    const otel = globalThis.__STOREFRONT_OTEL_API__;
    if (otel && otel.propagation && otel.context) {
      otel.propagation.inject(otel.context.active(), reqHeaders);
    }
  } catch {}

  const init = {
    ...restOptions,
    headers: reqHeaders,
  };
  if (isCacheable) {
    init.next = nextOptions;
  } else if (revalidate === 0) {
    init.next = nextOptions;
  } else {
    // Default legacy behavior: cache: 'no-store' on SSR fetches without revalidate
    init.cache = explicitCache || "no-store";
    if (nextOptions && typeof nextOptions === "object") {
      init.next = nextOptions;
    }
  }

  const res = await fetch(base + path, init);
  if (!res.ok) {
    const err = new Error("API error " + res.status + " on " + path);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

export async function clientApiFetch(path, options = {}) {
  const base = getClientApiBase();
  const headers = {
    ...(options.headers || {}),
  };
  if (options.body && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  const sessionId = getOrCreateCartSession();
  if (sessionId && !headers["x-cart-session"]) {
    headers["x-cart-session"] = sessionId;
  }
  const hasExpVariantHeader = Object.keys(headers).some(
    (key) => key.toLowerCase() === EXP_VARIANT_HEADER
  );
  if (!hasExpVariantHeader && typeof window !== "undefined") {
    const expVariant = readClientExpVariant();
    if (expVariant === "control" || expVariant === "treatment") {
      headers[EXP_VARIANT_HEADER] = expVariant;
    }
  }

  const signal = options.signal;
  const spanCtx =
    typeof window !== "undefined" ? beginClientFetchSpan(path, options.method || "GET") : null;
  if (spanCtx && !headers["traceparent"]) {
    headers["traceparent"] = spanCtx.traceparent;
  }

  const onAbort = () => {
    if (spanCtx) {
      cancelClientFetchSpan(spanCtx);
    }
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  }

  let res;
  try {
    res = await fetch(base + path, {
      ...options,
      headers,
    });
  } catch (networkErr) {
    if (signal) {
      signal.removeEventListener("abort", onAbort);
    }
    const isAbort = networkErr?.name === "AbortError" || Boolean(signal?.aborted);
    if (spanCtx) {
      if (isAbort) {
        cancelClientFetchSpan(spanCtx);
      } else {
        endClientFetchSpan(spanCtx, 0, 0, networkErr?.message || "network_error");
      }
    }
    throw networkErr;
  }

  let text;
  try {
    text = await res.text();
  } catch (readErr) {
    if (signal) {
      signal.removeEventListener("abort", onAbort);
    }
    const isAbort = readErr?.name === "AbortError" || Boolean(signal?.aborted);
    if (spanCtx) {
      if (isAbort) {
        cancelClientFetchSpan(spanCtx);
      } else {
        endClientFetchSpan(spanCtx, 0, 0, readErr?.message || "body_read_error");
      }
    }
    throw readErr;
  }

  if (signal) {
    signal.removeEventListener("abort", onAbort);
  }
  if (spanCtx) {
    endClientFetchSpan(spanCtx, res.status, text.length, res.ok ? "" : `status_${res.status}`);
  }

  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || "Request failed (" + res.status + ")");
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export function formatMoney(cents) {
  const value = Number(cents || 0) / 100;
  return "$" + value.toFixed(2);
}
