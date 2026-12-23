import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRumTransport } from "./transport.js";

describe("createRumTransport — non-reentrant flush safety", () => {
  it("does not recurse when onBeforeFlush enqueues items at MAX_QUEUE_SIZE", () => {
    const sent = [];
    const origWindow = globalThis.window;
    const origFetch = globalThis.fetch;

    globalThis.window = {};
    globalThis.fetch = async (_url, opts) => {
      sent.push(JSON.parse(opts.body));
      return { ok: true };
    };

    try {
      const transport = createRumTransport({
        onBeforeFlush() {
          // Enqueue inside pre-flush hook (mirrors longFrames.drain / root span emit)
          transport.enqueue({ type: "loaf", count: 1, blockingMs: 60 });
        },
      });

      for (let i = 0; i < 25; i++) {
        transport.enqueue({ type: "funnel", event: "page_view", seq: i });
      }

      assert.equal(sent.length, 1);
      assert.equal(sent[0].items.length, 26);
    } finally {
      globalThis.window = origWindow;
      globalThis.fetch = origFetch;
    }
  });
});
