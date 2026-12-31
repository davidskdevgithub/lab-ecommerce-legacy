import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ALLOWED_EXP_ACTIVES,
  ALLOWED_EXP_VARIANTS,
} from "./experiments.ts";
import { shouldRenderCwvV1Treatment } from "./cwvExperiment.ts";

describe("cwvExperiment — shouldRenderCwvV1Treatment", () => {
  it("returns true only for EXP_ACTIVE=cwv_v1 and expVariant=treatment across the full allowlist matrix", () => {
    for (const expActive of ALLOWED_EXP_ACTIVES) {
      for (const expVariant of ALLOWED_EXP_VARIANTS) {
        const expected = expActive === "cwv_v1" && expVariant === "treatment";
        assert.equal(
          shouldRenderCwvV1Treatment(expActive, expVariant),
          expected,
          `expected (${expActive}, ${expVariant}) -> ${expected}`
        );
      }
    }
  });

  it("normalizes casing and surrounding whitespace", () => {
    assert.equal(shouldRenderCwvV1Treatment("  CWV_V1 ", " TREATMENT "), true);
    assert.equal(shouldRenderCwvV1Treatment("CWV_V1", "CONTROL"), false);
    assert.equal(shouldRenderCwvV1Treatment("\tcwv_v1\n", "\ttreatment "), true);
    assert.equal(shouldRenderCwvV1Treatment("cwv_v1", "NONE"), false);
  });

  it("fails closed to false for missing, null, empty, or invalid inputs", () => {
    assert.equal(shouldRenderCwvV1Treatment(undefined, "treatment"), false);
    assert.equal(shouldRenderCwvV1Treatment(null, "treatment"), false);
    assert.equal(shouldRenderCwvV1Treatment("cwv_v1", undefined), false);
    assert.equal(shouldRenderCwvV1Treatment("cwv_v1", null), false);
    assert.equal(shouldRenderCwvV1Treatment("cwv_v1", "evil_variant"), false);
    assert.equal(shouldRenderCwvV1Treatment("unknown_exp", "treatment"), false);
    assert.equal(shouldRenderCwvV1Treatment("pdp_rsc", "treatment"), false);
    assert.equal(shouldRenderCwvV1Treatment("", ""), false);
    assert.equal(
      shouldRenderCwvV1Treatment(123 as unknown as string, "treatment"),
      false
    );
    assert.equal(
      shouldRenderCwvV1Treatment("cwv_v1", 123 as unknown as string),
      false
    );
    assert.equal(
      shouldRenderCwvV1Treatment({} as unknown as string, "treatment"),
      false
    );
    assert.equal(
      shouldRenderCwvV1Treatment("cwv_v1", {} as unknown as string),
      false
    );
    assert.equal(
      shouldRenderCwvV1Treatment([] as unknown as string, "treatment"),
      false
    );
    assert.equal(
      shouldRenderCwvV1Treatment("cwv_v1", [] as unknown as string),
      false
    );
  });
});
