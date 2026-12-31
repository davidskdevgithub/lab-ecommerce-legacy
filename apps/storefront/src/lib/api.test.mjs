import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clientApiFetch, serverApiGet } from "./api.js";

describe("api.js — x-exp-variant propagation & zero-preflight guard", () => {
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

  it("forwards normalized x-exp-variant on serverApiGet when present in incomingHeaders", async () => {
    const prevFetch = globalThis.fetch;
    let capturedHeaders = null;

    globalThis.fetch = async (_url, init) => {
      capturedHeaders = init.headers;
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
      });
      await serverApiGet("/api/products", headers);
      assert.equal(capturedHeaders["x-exp-variant"], "treatment");
      assert.equal(capturedHeaders["x-synthetic-traffic-key"], "test-key");

      const spoofed = new Headers({ "x-exp-variant": "evil_value" });
      await serverApiGet("/api/products", spoofed);
      assert.equal(capturedHeaders["x-exp-variant"], "none");
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});
