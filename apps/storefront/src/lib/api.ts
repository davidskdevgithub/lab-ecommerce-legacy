// Client/server API helper with RUM trace propagation and abort-safe cancellation
import {
  beginClientFetchSpan,
  cancelClientFetchSpan,
  endClientFetchSpan,
} from "./rum/client.ts";
import {
  EXP_VARIANT_HEADER,
  normalizeExpVariant,
  readClientExpVariant,
} from "./experiments.ts";
import type { ApiFetchError } from "../types/api.ts";

export interface IncomingHeadersLike {
  get(name: string): string | null;
}

export interface NextFetchRequestConfig {
  revalidate?: number | false;
  tags?: string[];
}

export interface ServerApiGetOptions extends RequestInit {
  next?: NextFetchRequestConfig;
}

function getErrorName(err: unknown): string | undefined {
  if (
    err &&
    typeof err === "object" &&
    "name" in err &&
    typeof err.name === "string"
  ) {
    return err.name;
  }
  return undefined;
}

function getErrorMessage(err: unknown): string | undefined {
  if (
    err &&
    typeof err === "object" &&
    "message" in err &&
    typeof err.message === "string"
  ) {
    return err.message;
  }
  return undefined;
}

function extractPayloadErrorMessage(data: unknown): string | undefined {
  if (
    data &&
    typeof data === "object" &&
    "error" in data &&
    typeof (data as { error?: unknown }).error === "string" &&
    (data as { error: string }).error.length > 0
  ) {
    return (data as { error: string }).error;
  }
  return undefined;
}

function normalizeClientHeaders(headers?: HeadersInit): Record<string, string> {
  if (!headers) {
    return {};
  }
  if (headers instanceof Headers || Array.isArray(headers)) {
    return Object.fromEntries(new Headers(headers));
  }
  return { ...headers };
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  const target = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === target);
}

function createApiFetchError(
  message: string,
  status: number,
  data?: unknown
): ApiFetchError {
  const err: ApiFetchError = Object.assign(new Error(message), { status });
  if (data !== undefined) {
    err.data = data;
  }
  return err;
}

export function getServerApiBase(): string {
  return (
    process.env.INTERNAL_API_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    "http://127.0.0.1:8080"
  );
}

export function getClientApiBase(): string {
  if (typeof window !== "undefined" && window.__STOREFRONT_API_URL__) {
    return window.__STOREFRONT_API_URL__;
  }
  return process.env.NEXT_PUBLIC_API_URL || "http://localhost:8080";
}

export function getOrCreateCartSession(): string {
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
 */
export async function serverApiGet<T = unknown>(
  path: string,
  incomingHeaders?: IncomingHeadersLike | null,
  fetchOptions: ServerApiGetOptions = {}
): Promise<T> {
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
    typeof revalidate === "number" &&
    Number.isFinite(revalidate) &&
    revalidate > 0;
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

  const reqHeaders: Record<string, string> =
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

  const init: ServerApiGetOptions = {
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
    throw createApiFetchError("API error " + res.status + " on " + path, res.status);
  }
  return (await res.json()) as T;
}

export async function clientApiFetch<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const base = getClientApiBase();
  const headers = normalizeClientHeaders(options.headers);
  if (options.body && !hasHeader(headers, "content-type")) {
    headers["Content-Type"] = "application/json";
  }
  const sessionId = getOrCreateCartSession();
  if (sessionId && !hasHeader(headers, "x-cart-session")) {
    headers["x-cart-session"] = sessionId;
  }
  if (!hasHeader(headers, EXP_VARIANT_HEADER) && typeof window !== "undefined") {
    const expVariant = readClientExpVariant();
    if (expVariant === "control" || expVariant === "treatment") {
      headers[EXP_VARIANT_HEADER] = expVariant;
    }
  }

  const signal = options.signal;
  const spanCtx =
    typeof window !== "undefined"
      ? beginClientFetchSpan(path, options.method || "GET")
      : null;
  if (spanCtx && !hasHeader(headers, "traceparent")) {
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

  let res: Response;
  try {
    res = await fetch(base + path, {
      ...options,
      headers,
    });
  } catch (networkErr: unknown) {
    if (signal) {
      signal.removeEventListener("abort", onAbort);
    }
    const isAbort =
      getErrorName(networkErr) === "AbortError" || Boolean(signal?.aborted);
    if (spanCtx) {
      if (isAbort) {
        cancelClientFetchSpan(spanCtx);
      } else {
        endClientFetchSpan(
          spanCtx,
          0,
          0,
          getErrorMessage(networkErr) || "network_error"
        );
      }
    }
    throw networkErr;
  }

  let text: string;
  try {
    text = await res.text();
  } catch (readErr: unknown) {
    if (signal) {
      signal.removeEventListener("abort", onAbort);
    }
    const isAbort =
      getErrorName(readErr) === "AbortError" || Boolean(signal?.aborted);
    if (spanCtx) {
      if (isAbort) {
        cancelClientFetchSpan(spanCtx);
      } else {
        endClientFetchSpan(
          spanCtx,
          0,
          0,
          getErrorMessage(readErr) || "body_read_error"
        );
      }
    }
    throw readErr;
  }

  if (signal) {
    signal.removeEventListener("abort", onAbort);
  }
  if (spanCtx) {
    endClientFetchSpan(
      spanCtx,
      res.status,
      text.length,
      res.ok ? "" : `status_${res.status}`
    );
  }

  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    throw createApiFetchError(
      extractPayloadErrorMessage(data) || "Request failed (" + res.status + ")",
      res.status,
      data
    );
  }
  return data as T;
}

export function formatMoney(cents: number | null | undefined): string {
  const value = Number(cents || 0) / 100;
  return "$" + value.toFixed(2);
}
