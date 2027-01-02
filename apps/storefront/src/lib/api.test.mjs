import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clientApiFetch, serverApiGet } from "./api.ts";

describe("api.ts — x-exp-variant propagation & zero-preflight guard", () => {
  it("omits x-exp-variant on clientApiFetch when variant is none (no extra CORS preflight)", async () => {
    const prevWindow = globalThis.window;
    const prevFetch = globalThis.fetch;
    let capturedHeaders = null;

    globalThis.window = {
      __STOREFRONT_API_URL__: "http://localhost:8080",
      __STOREFRONT_EXP_VARIANT__: "none",
      innerWidth: 1366,
      location: { pathname: "/shop" },
    };
    globalThis.fetch = async (_url, init) => {
      capturedHeaders = init.headers;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true }),
      };
    };

    try {
      await clientApiFetch("/api/products");
      assert.equal("x-exp-variant" in capturedHeaders, false);
    } finally {
      globalThis.window = prevWindow;
      globalThis.fetch = prevFetch;
    }
  });

  it("attaches x-exp-variant on clientApiFetch when variant is control or treatment", async () => {
    const prevWindow = globalThis.window;
    const prevFetch = globalThis.fetch;
    let capturedHeaders = null;

    globalThis.window = {
      __STOREFRONT_API_URL__: "http://localhost:8080",
      __STOREFRONT_EXP_VARIANT__: "treatment",
      innerWidth: 1366,
      location: { pathname: "/products/test" },
    };
    globalThis.fetch = async (_url, init) => {
      capturedHeaders = init.headers;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true }),
      };
    };

    try {
      await clientApiFetch("/api/products/test");
      assert.equal(capturedHeaders["x-exp-variant"], "treatment");
    } finally {
      globalThis.window = prevWindow;
      globalThis.fetch = prevFetch;
    }
  });

  it("uses cache: no-store by default and forwards traceparent, OTel context, synthetic key, and normalized x-exp-variant", async () => {
    const prevFetch = globalThis.fetch;
    const prevOtel = globalThis.__STOREFRONT_OTEL_API__;
    let capturedInit = null;
    let otelInjectCalled = false;

    globalThis.__STOREFRONT_OTEL_API__ = {
      context: { active: () => ({}) },
      propagation: {
        inject: (_ctx, carrier) => {
          otelInjectCalled = true;
          carrier["x-otel-injected"] = "1";
        },
      },
    };
    globalThis.fetch = async (_url, init) => {
      capturedInit = init;
      return {
        ok: true,
        status: 200,
        json: async () => ({ products: [] }),
      };
    };

    try {
      const headers = new Headers({
        "x-exp-variant": "TREATMENT",
        "x-synthetic-traffic-key": "test-key",
        traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      });
      await serverApiGet("/api/products", headers);
      assert.equal(capturedInit.cache, "no-store");
      assert.equal("next" in capturedInit, false);
      assert.equal(capturedInit.headers["x-exp-variant"], "treatment");
      assert.equal(capturedInit.headers["x-synthetic-traffic-key"], "test-key");
      assert.equal(
        capturedInit.headers["traceparent"],
        "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
      );
      assert.equal(otelInjectCalled, true);
      assert.equal(capturedInit.headers["x-otel-injected"], "1");

      const spoofed = new Headers({ "x-exp-variant": "evil_value" });
      await serverApiGet("/api/products", spoofed);
      assert.equal(capturedInit.headers["x-exp-variant"], "none");
    } finally {
      globalThis.fetch = prevFetch;
      globalThis.__STOREFRONT_OTEL_API__ = prevOtel;
    }
  });

  it("supports next.revalidate > 0 without cache: no-store while still forwarding traceparent/OTel headers (Next.js 15 strips traceparent for cache keys)", async () => {
    const prevFetch = globalThis.fetch;
    const prevOtel = globalThis.__STOREFRONT_OTEL_API__;
    let capturedInit = null;
    let otelInjectCalled = false;

    globalThis.__STOREFRONT_OTEL_API__ = {
      context: { active: () => ({}) },
      propagation: {
        inject: (_ctx, carrier) => {
          otelInjectCalled = true;
          carrier["x-otel-injected"] = "1";
        },
      },
    };
    globalThis.fetch = async (_url, init) => {
      capturedInit = init;
      return {
        ok: true,
        status: 200,
        json: async () => ({ product: { id: 1 } }),
      };
    };

    try {
      const traceparent =
        "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
      const headers = new Headers({
        "x-exp-variant": "TREATMENT",
        "x-synthetic-traffic-key": "test-key",
        traceparent,
      });
      await serverApiGet("/api/products/ethiopia-yirgacheffe?include=variants", headers, {
        next: { revalidate: 60 },
      });

      assert.deepEqual(capturedInit.next, { revalidate: 60 });
      assert.equal("cache" in capturedInit, false);
      assert.equal(capturedInit.headers["traceparent"], traceparent);
      assert.equal(otelInjectCalled, true);
      assert.equal(capturedInit.headers["x-otel-injected"], "1");
      assert.equal(capturedInit.headers["x-synthetic-traffic-key"], "test-key");
      assert.equal(capturedInit.headers["x-exp-variant"], "treatment");
    } finally {
      globalThis.fetch = prevFetch;
      globalThis.__STOREFRONT_OTEL_API__ = prevOtel;
    }
  });

  it("handles revalidate: false (infinite cache) distinctly from revalidate: 0 and fails loud on cache: no-store conflict", async () => {
    const prevFetch = globalThis.fetch;
    let capturedInit = null;

    globalThis.fetch = async (_url, init) => {
      capturedInit = init;
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
      };
    };

    try {
      await serverApiGet("/api/categories", new Headers(), {
        next: { revalidate: false },
      });
      assert.deepEqual(capturedInit.next, { revalidate: false });
      assert.equal("cache" in capturedInit, false);

      await serverApiGet("/api/products/1/inventory", new Headers(), {
        next: { revalidate: 0 },
      });
      assert.deepEqual(capturedInit.next, { revalidate: 0 });
      assert.equal("cache" in capturedInit, false);

      await assert.rejects(
        () =>
          serverApiGet("/api/products/1/inventory", new Headers(), {
            cache: "no-store",
            next: { revalidate: 60 },
          }),
        (err) => {
          assert.ok(err instanceof TypeError);
          assert.match(err.message, /no-store/);
          return true;
        }
      );

      await assert.rejects(
        () =>
          serverApiGet("/api/products/1/inventory", new Headers(), {
            cache: "no-store",
            next: { revalidate: false },
          }),
        (err) => {
          assert.ok(err instanceof TypeError);
          assert.match(err.message, /no-store/);
          return true;
        }
      );
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it("normalizes fetchOptions.headers from Headers instances and tuple arrays", async () => {
    const prevFetch = globalThis.fetch;
    let capturedInit = null;

    globalThis.fetch = async (_url, init) => {
      capturedInit = init;
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
      };
    };

    try {
      const incoming = new Headers({ "x-exp-variant": "control" });

      await serverApiGet("/api/products", incoming, {
        headers: new Headers({ "Accept-Language": "es", "X-Custom": "from-headers" }),
      });
      assert.equal(capturedInit.headers["accept-language"], "es");
      assert.equal(capturedInit.headers["x-custom"], "from-headers");
      assert.equal(capturedInit.headers["x-exp-variant"], "control");

      await serverApiGet("/api/products", incoming, {
        headers: [
          ["accept-language", "es"],
          ["x-tuple", "yes"],
        ],
      });
      assert.equal(capturedInit.headers["accept-language"], "es");
      assert.equal(capturedInit.headers["x-tuple"], "yes");
      assert.equal(capturedInit.headers["x-exp-variant"], "control");
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it("attaches err.status on non-OK serverApiGet responses (e.g. 404)", async () => {
    const prevFetch = globalThis.fetch;

    globalThis.fetch = async () => ({
      ok: false,
      status: 404,
      json: async () => ({ error: "product not found" }),
    });

    try {
      await assert.rejects(
        () => serverApiGet("/api/products/does-not-exist", new Headers()),
        (err) => {
          assert.ok(err instanceof Error);
          assert.equal(err.status, 404);
          assert.match(err.message, /404/);
          return true;
        }
      );
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it("handles Headers instances in clientApiFetch without duplicating Content-Type", async () => {
    const prevWindow = globalThis.window;
    const prevFetch = globalThis.fetch;
    let capturedHeaders = null;

    globalThis.window = {
      __STOREFRONT_API_URL__: "http://localhost:8080",
      __STOREFRONT_EXP_VARIANT__: "none",
      innerWidth: 1366,
      location: { pathname: "/checkout" },
    };
    globalThis.fetch = async (_url, init) => {
      capturedHeaders = init.headers;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true }),
      };
    };

    try {
      await clientApiFetch("/api/cart/promo", {
        method: "POST",
        headers: new Headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({ code: "FIRST10" }),
      });

      const contentTypeKeys = Object.keys(capturedHeaders).filter(
        (key) => key.toLowerCase() === "content-type"
      );
      assert.equal(contentTypeKeys.length, 1);
      assert.equal(capturedHeaders[contentTypeKeys[0]], "application/json");
    } finally {
      globalThis.window = prevWindow;
      globalThis.fetch = prevFetch;
    }
  });
});
