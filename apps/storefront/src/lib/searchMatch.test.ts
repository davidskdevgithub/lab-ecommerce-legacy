import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  countTitleMatches,
  escapeRegExp,
  matchesProductTitle,
} from "./searchMatch.ts";

describe("searchMatch — safe matching and regex metacharacter escaping", () => {
  it("handles regex metacharacters like 'roast [light' without throwing", () => {
    const products = [
      { name: "Ethiopia Yirgacheffe Kochere" },
      { name: "House Roast [Light] Lot" },
      { name: "Colombia Huila" },
    ];

    assert.equal(countTitleMatches(products, "roast [light"), 1);
    assert.equal(matchesProductTitle("House Roast [Light] Lot", "roast [light"), true);
    assert.equal(matchesProductTitle("Ethiopia Yirgacheffe", "roast [light"), false);
  });

  it("escapes all regex special characters safely", () => {
    const raw = ".*+?^${}()|[]\\";
    const escaped = escapeRegExp(raw);
    const pattern = new RegExp(escaped, "i");
    assert.equal(pattern.test(`prefix ${raw} suffix`), true);
    assert.equal(pattern.test("unrelated text"), false);
  });

  it("matches case-insensitively and trims whitespace", () => {
    const products = [
      { name: "Ethiopia Yirgacheffe" },
      { name: "Ethiopia Guji Natural" },
      { name: "Kenya Nyeri AA" },
    ];
    assert.equal(countTitleMatches(products, "  ETHIOPIA  "), 2);
    assert.equal(countTitleMatches(products, "   "), 0);
    assert.equal(countTitleMatches([], "ethiopia"), 0);
  });
});
