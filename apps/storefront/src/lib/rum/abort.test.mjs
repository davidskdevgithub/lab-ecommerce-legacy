import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  beginClientFetchSpan,
  cancelClientFetchSpan,
  endClientFetchSpan,
} from "./client.ts";

describe("RUM client fetch abort safety", () => {
  it("releases inflight slot synchronously on cancel and prevents double-decrement or fetch errors", () => {
    const prevWindow = globalThis.window;
    const prevFetch = globalThis.fetch;
    const postedBatches = [];

    globalThis.window = {
      innerWidth: 1366,
      location: { pathname: "/search" },
    };
    globalThis.fetch = async (_url, init) => {
      postedBatches.push(JSON.parse(init.body));
      return { ok: true };
    };

    try {
      const controller = new AbortController();
      const span1 = beginClientFetchSpan("/api/search?q=eth", "GET");
      assert.equal(span1.overlapping, false);
      assert.equal(span1.finished, false);

      controller.signal.addEventListener(
        "abort",
        () => cancelClientFetchSpan(span1),
        { once: true }
      );

      // Aborting releases inflight synchronously before next request begins
      controller.abort();
      assert.equal(span1.finished, true);

      const span2 = beginClientFetchSpan("/api/search?q=ethiopia", "GET");
      assert.equal(
        span2.overlapping,
        false,
        "replacement request after synchronous abort must not be marked overlapping"
      );

      // Late endClientFetchSpan on already-cancelled span1 must be a no-op:
      // must NOT emit fetch error and must NOT decrement span2's inflight slot
      endClientFetchSpan(span1, 0, 0, "AbortError");
      assert.equal(postedBatches.length, 0, "aborted request must not trigger RUM fetch error flush");

      // Starting a concurrent span3 while span2 is active confirms span2's slot was NOT double-decremented
      const span3 = beginClientFetchSpan("/api/search?q=kenya", "GET");
      assert.equal(span3.overlapping, true);

      endClientFetchSpan(span2, 200, 128, "");
      endClientFetchSpan(span3, 200, 128, "");
    } finally {
      globalThis.window = prevWindow;
      globalThis.fetch = prevFetch;
    }
  });
});
