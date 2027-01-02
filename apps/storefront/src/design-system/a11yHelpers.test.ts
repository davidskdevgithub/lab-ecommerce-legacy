import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildDescribedBy,
  joinClassNames,
  resolveDialogDescribedBy,
  resolveOptionDomId,
} from "./a11yHelpers.ts";

describe("design-system/a11yHelpers", () => {
  it("buildDescribedBy filters empty values, deduplicates IDs, and returns undefined when empty", () => {
    assert.equal(buildDescribedBy(undefined, null, false, "", "   "), undefined);
    assert.equal(buildDescribedBy("field-error"), "field-error");
    assert.equal(
      buildDescribedBy(" field-error ", null, "field-hint", "field-error", false),
      "field-error field-hint"
    );
  });

  it("resolveDialogDescribedBy returns descriptionId only when description has non-whitespace content", () => {
    assert.equal(resolveDialogDescribedBy(undefined, "dlg-desc"), undefined);
    assert.equal(resolveDialogDescribedBy("", "dlg-desc"), undefined);
    assert.equal(resolveDialogDescribedBy("   ", "dlg-desc"), undefined);
    assert.equal(resolveDialogDescribedBy("Shopping bag summary", "   "), undefined);
    assert.equal(
      resolveDialogDescribedBy("Shopping bag summary", "dlg-desc"),
      "dlg-desc"
    );
  });

  it("resolveOptionDomId builds safe deterministic IDs even for punctuation or duplicate-like values", () => {
    assert.equal(resolveOptionDomId("weight", "500g", 1), "weight-500g-1");
    assert.equal(
      resolveOptionDomId("grind", "Pour-Over / Chemex", 0),
      "grind-pour-over-chemex-0"
    );
    assert.equal(resolveOptionDomId("group", "!!!", 2), "group-opt-2");
    assert.equal(resolveOptionDomId("", "Whole Bean", 0), "group-whole-bean-0");
  });

  it("joinClassNames concatenates non-empty class tokens cleanly", () => {
    assert.equal(joinClassNames(undefined, false, null, "   "), "");
    assert.equal(joinClassNames("btn", false, " btn--primary ", null, "extra"), "btn btn--primary extra");
  });
});
