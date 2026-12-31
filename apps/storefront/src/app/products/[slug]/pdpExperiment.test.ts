import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ALLOWED_EXP_ACTIVES,
  ALLOWED_EXP_VARIANTS,
} from "../../../lib/experiments.ts";
import {
  resolvePdpMode,
  shouldRenderPdpRscTreatment,
} from "./pdpExperiment.ts";

describe("pdpExperiment — shouldRenderPdpRscTreatment & resolvePdpMode", () => {
  it("returns true only for EXP_ACTIVE=pdp_rsc and expVariant=treatment across the full allowlist matrix", () => {
    for (const expActive of ALLOWED_EXP_ACTIVES) {
      for (const expVariant of ALLOWED_EXP_VARIANTS) {
        const expected = expActive === "pdp_rsc" && expVariant === "treatment";
        assert.equal(
          shouldRenderPdpRscTreatment(expActive, expVariant),
          expected,
          `expected (${expActive}, ${expVariant}) -> ${expected}`
        );
      }
    }
  });

  it("normalizes casing and surrounding whitespace", () => {
    assert.equal(shouldRenderPdpRscTreatment("  PDP_RSC ", " TREATMENT "), true);
    assert.equal(shouldRenderPdpRscTreatment("PDP_RSC", "CONTROL"), false);
  });

  it("defaults safely to false for missing, null, or invalid values", () => {
    assert.equal(shouldRenderPdpRscTreatment(undefined, "treatment"), false);
    assert.equal(shouldRenderPdpRscTreatment(null, "treatment"), false);
    assert.equal(shouldRenderPdpRscTreatment("pdp_rsc", undefined), false);
    assert.equal(shouldRenderPdpRscTreatment("pdp_rsc", null), false);
    assert.equal(shouldRenderPdpRscTreatment("pdp_rsc", "evil_variant"), false);
    assert.equal(shouldRenderPdpRscTreatment("unknown_exp", "treatment"), false);
    assert.equal(shouldRenderPdpRscTreatment("", ""), false);
  });

  it("resolves exact PDP mode and isolation flags across the full allowlist matrix", () => {
    for (const expActive of ALLOWED_EXP_ACTIVES) {
      for (const expVariant of ALLOWED_EXP_VARIANTS) {
        const resolved = resolvePdpMode(expActive, expVariant);
        if (expActive === "pdp_rsc" && expVariant === "treatment") {
          assert.deepEqual(resolved, {
            mode: "pdp_rsc",
            disableLegacySlowWork: false,
            useOptimizedImage: false,
          });
        } else if (expActive === "cwv_v1" && expVariant === "treatment") {
          assert.deepEqual(resolved, {
            mode: "cwv_v1",
            disableLegacySlowWork: true,
            useOptimizedImage: true,
          });
        } else {
          assert.deepEqual(resolved, {
            mode: "legacy",
            disableLegacySlowWork: false,
            useOptimizedImage: false,
          });
        }
      }
    }
  });

  it("normalizes whitespace/case and fails closed to legacy for invalid inputs in resolvePdpMode", () => {
    assert.deepEqual(resolvePdpMode(" CWV_V1 ", " TREATMENT "), {
      mode: "cwv_v1",
      disableLegacySlowWork: true,
      useOptimizedImage: true,
    });
    assert.deepEqual(resolvePdpMode(" PDP_RSC ", " treatment "), {
      mode: "pdp_rsc",
      disableLegacySlowWork: false,
      useOptimizedImage: false,
    });
    assert.deepEqual(resolvePdpMode(undefined, "treatment"), {
      mode: "legacy",
      disableLegacySlowWork: false,
      useOptimizedImage: false,
    });
    assert.deepEqual(resolvePdpMode("cwv_v1", null), {
      mode: "legacy",
      disableLegacySlowWork: false,
      useOptimizedImage: false,
    });
  });
});
