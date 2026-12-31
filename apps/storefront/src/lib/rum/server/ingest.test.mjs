import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ingestRumBatch } from "./ingest.js";

const DECISION_INSTRUMENTS = new Set([
  "lcpMs",
  "cls",
  "inpMs",
  "ttfbMs",
  "lcpSubpartMs",
  "funnelEventsTotal",
  "errorsTotal",
]);

const NON_DECISION_INSTRUMENTS = new Set([
  "fcpMs",
  "inpSubpartMs",
  "cwvSamplesTotal",
  "hydrationMs",
  "longTasksTotal",
  "blockingTimeMs",
  "clientFetchDurationMs",
  "clientFetchBytes",
  "clientFetchOverlappingTotal",
]);

function createMockTelemetry() {
  const calls = {};
  const allNames = [...DECISION_INSTRUMENTS, ...NON_DECISION_INSTRUMENTS];
  const instruments = {};

  for (const name of allNames) {
    calls[name] = [];
    instruments[name] = {
      record(value, labels) {
        calls[name].push({ op: "record", value, labels });
      },
      add(value, labels) {
        calls[name].push({ op: "add", value, labels });
      },
    };
  }

  const exportedSpans = [];
  const exportedLogs = [];

  return {
    calls,
    exportedSpans,
    exportedLogs,
    deps: {
      instruments,
      exportBrowserSpans: async (spans) => {
        exportedSpans.push(...spans);
      },
      exportBrowserLogs: async (logs) => {
        exportedLogs.push(...logs);
      },
    },
  };
}

function buildFullRumBatch(expVariant) {
  const now = Date.now();
  const traceId = "0123456789abcdef0123456789abcdef";
  const pageSpanId = "0123456789abcdef";
  const fetchSpanId = "fedcba9876543210";

  return [
    {
      type: "cwv",
      metric: "LCP",
      value: 1450,
      rating: "good",
      target: "img.hero",
      subparts: {
        ttfb: 180,
        resource_load_delay: 250,
        resource_load_duration: 600,
        element_render_delay: 420,
      },
      route: "pdp",
      device: "mobile",
      expVariant,
      traceId,
      spanId: pageSpanId,
      ts: now,
    },
    {
      type: "cwv",
      metric: "INP",
      value: 120,
      rating: "good",
      target: "button.add",
      interactionType: "pointer",
      subparts: {
        input_delay: 20,
        processing: 60,
        presentation: 40,
      },
      route: "pdp",
      device: "mobile",
      expVariant,
      traceId,
      spanId: pageSpanId,
      ts: now,
    },
    {
      type: "cwv",
      metric: "CLS",
      value: 0.04,
      rating: "good",
      target: "div.hero",
      route: "pdp",
      device: "mobile",
      expVariant,
      traceId,
      spanId: pageSpanId,
      ts: now,
    },
    {
      type: "cwv",
      metric: "TTFB",
      value: 180,
      rating: "good",
      route: "pdp",
      device: "mobile",
      expVariant,
      traceId,
      spanId: pageSpanId,
      ts: now,
    },
    {
      type: "cwv",
      metric: "FCP",
      value: 920,
      rating: "good",
      route: "pdp",
      device: "mobile",
      expVariant,
      traceId,
      spanId: pageSpanId,
      ts: now,
    },
    {
      type: "hydration",
      durationMs: 310,
      route: "pdp",
      device: "mobile",
      expVariant,
      traceId,
      spanId: pageSpanId,
      ts: now,
    },
    {
      type: "loaf",
      count: 3,
      blockingMs: 145,
      route: "pdp",
      device: "mobile",
      expVariant,
      traceId,
      spanId: pageSpanId,
      ts: now,
    },
    {
      type: "funnel",
      event: "add_to_cart",
      route: "pdp",
      device: "mobile",
      expVariant,
      traceId,
      spanId: pageSpanId,
      ts: now,
    },
    {
      type: "error",
      kind: "fetch",
      message: "GET /api/products/1 failed (500)",
      route: "pdp",
      device: "mobile",
      expVariant,
      traceId,
      spanId: pageSpanId,
      ts: now,
    },
    {
      type: "client_span",
      spanKind: "page_view",
      path: "/products/ethiopia-yirgacheffe",
      startMs: now - 500,
      endMs: now,
      route: "pdp",
      device: "mobile",
      expVariant,
      traceId,
      spanId: pageSpanId,
      ts: now,
    },
    {
      type: "client_span",
      spanKind: "fetch",
      endpoint: "/api/products/{slug}",
      method: "GET",
      startMs: now - 200,
      endMs: now - 50,
      status: 200,
      bytes: 4096,
      overlapping: true,
      parentSpanId: pageSpanId,
      route: "pdp",
      device: "mobile",
      expVariant,
      traceId,
      spanId: fetchSpanId,
      ts: now,
    },
  ];
}

describe("RUM server ingest — strict Mimir cardinality guardrail & server-authoritative exp.variant", () => {
  it("attaches exp.variant ONLY to the 7 key decision metrics, never exp.active on metrics, and both on spans/logs", async () => {
    const mock = createMockTelemetry();
    const batch = buildFullRumBatch("treatment");

    await ingestRumBatch(
      batch,
      "synthetic",
      { expActive: "pdp_rsc", expVariant: "treatment" },
      mock.deps
    );

    for (const name of DECISION_INSTRUMENTS) {
      assert.ok(mock.calls[name].length > 0, `expected calls on decision instrument ${name}`);
      for (const call of mock.calls[name]) {
        assert.equal(
          call.labels["exp.variant"],
          "treatment",
          `expected exp.variant="treatment" on ${name}`
        );
        assert.equal(
          "exp.active" in call.labels,
          false,
          `exp.active must NEVER appear on Mimir instrument ${name}`
        );
      }
    }

    for (const name of NON_DECISION_INSTRUMENTS) {
      assert.ok(mock.calls[name].length > 0, `expected calls on non-decision instrument ${name}`);
      for (const call of mock.calls[name]) {
        assert.equal(
          "exp.variant" in call.labels,
          false,
          `exp.variant must NEVER appear on non-decision Mimir instrument ${name}`
        );
        assert.equal(
          "exp.active" in call.labels,
          false,
          `exp.active must NEVER appear on non-decision Mimir instrument ${name}`
        );
      }
    }

    assert.equal(mock.exportedSpans.length, 2, "expected page_view and fetch browser spans");
    for (const span of mock.exportedSpans) {
      assert.equal(span.attributes["exp.variant"], "treatment");
      assert.equal(span.attributes["exp.active"], "pdp_rsc");
    }

    assert.equal(mock.exportedLogs.length, 4, "expected 3 CWV attribution logs + 1 error log");
    for (const log of mock.exportedLogs) {
      assert.equal(log.attributes["exp.variant"], "treatment");
      assert.equal(log.attributes["exp.active"], "pdp_rsc");
    }
  });

  it("B1: server-resolved x-exp-variant is authoritative; client payload claiming treatment records control", async () => {
    const mock = createMockTelemetry();
    const batch = buildFullRumBatch("treatment");

    await ingestRumBatch(
      batch,
      "real",
      { expActive: "pdp_rsc", expVariant: "control" },
      mock.deps
    );

    for (const name of DECISION_INSTRUMENTS) {
      assert.ok(mock.calls[name].length > 0);
      for (const call of mock.calls[name]) {
        assert.equal(
          call.labels["exp.variant"],
          "control",
          `client payload must NOT override server-resolved control on ${name}`
        );
      }
    }
    for (const span of mock.exportedSpans) {
      assert.equal(span.attributes["exp.variant"], "control");
      assert.equal(span.attributes["exp.active"], "pdp_rsc");
    }
    for (const log of mock.exportedLogs) {
      assert.equal(log.attributes["exp.variant"], "control");
      assert.equal(log.attributes["exp.active"], "pdp_rsc");
    }
  });

  it("forces exp.variant to none when EXP_ACTIVE=none even if client payload or header spoofs treatment", async () => {
    const mock = createMockTelemetry();
    const batch = buildFullRumBatch("treatment");

    await ingestRumBatch(batch, "real", { expActive: "none", expVariant: "treatment" }, mock.deps);

    for (const name of DECISION_INSTRUMENTS) {
      for (const call of mock.calls[name]) {
        assert.equal(call.labels["exp.variant"], "none");
      }
    }
    for (const span of mock.exportedSpans) {
      assert.equal(span.attributes["exp.variant"], "none");
      assert.equal(span.attributes["exp.active"], "none");
    }
    for (const log of mock.exportedLogs) {
      assert.equal(log.attributes["exp.variant"], "none");
      assert.equal(log.attributes["exp.active"], "none");
    }
  });

  it("sanitizes invalid high-cardinality expVariant values to none", async () => {
    const mockInvalidServer = createMockTelemetry();
    await ingestRumBatch(
      buildFullRumBatch("treatment"),
      "real",
      { expActive: "cwv_v1", expVariant: "evil_high_card_user_12345" },
      mockInvalidServer.deps
    );
    for (const name of DECISION_INSTRUMENTS) {
      for (const call of mockInvalidServer.calls[name]) {
        assert.equal(call.labels["exp.variant"], "none");
      }
    }
  });
});
