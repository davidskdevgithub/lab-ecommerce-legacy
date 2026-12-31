import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ALLOWED_EXP_ACTIVES,
  ALLOWED_EXP_VARIANTS,
} from "../../../lib/experiments.ts";
import { shouldRenderPdpRscTreatment } from "./pdpExperiment.ts";

describe("pdpExperiment — shouldRenderPdpRscTreatment", () => {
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
});
