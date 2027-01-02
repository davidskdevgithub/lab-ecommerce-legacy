import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  COLOR_VARS,
  NORMAL_TEXT_CONTRAST_PAIRS,
  PRIMITIVE_COLORS,
  SEMANTIC_COLORS,
  TRANSLUCENT_COLORS,
  UI_AND_FOCUS_CONTRAST_PAIRS,
  resolveSemanticHex,
} from "../design-system/tokens.ts";

const TOKENS_CSS_URL = new URL("../styles/tokens.css", import.meta.url);
const GLOBALS_CSS_URL = new URL("../app/globals.css", import.meta.url);

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function parseCssCustomProperties(css: string): {
  props: Map<string, string>;
  duplicates: string[];
} {
  const cleaned = stripCssComments(css);
  const props = new Map<string, string>();
  const duplicates: string[] = [];
  const propRe = /(--[a-zA-Z0-9-]+)\s*:\s*([^;]+);/g;
  let match: RegExpExecArray | null;
  while ((match = propRe.exec(cleaned)) !== null) {
    const name = match[1].trim();
    const value = match[2].trim();
    if (
      props.has(name) &&
      (name.startsWith("--palette-") || name.startsWith("--color-"))
    ) {
      duplicates.push(name);
    }
    props.set(name, value);
  }
  return { props, duplicates };
}

function resolveTokenHex(
  tokenName: string,
  props: Map<string, string>,
  seen: Set<string> = new Set()
): string {
  if (seen.has(tokenName)) {
    throw new Error(`Circular CSS custom property reference detected: ${tokenName}`);
  }
  const raw = props.get(tokenName);
  if (!raw) {
    throw new Error(`Missing CSS custom property in tokens.css: ${tokenName}`);
  }
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) {
    return raw.toLowerCase();
  }
  const varMatch = /^var\(\s*(--[a-zA-Z0-9-]+)\s*(?:,\s*([^)]+))?\)$/.exec(raw);
  if (varMatch) {
    const nextSeen = new Set(seen);
    nextSeen.add(tokenName);
    return resolveTokenHex(varMatch[1], props, nextSeen);
  }
  throw new Error(
    `Token ${tokenName} resolved to non-hex value "${raw}" (expected #rrggbb or var(--...))`
  );
}

function hexToLinearChannel(channelByte: number): number {
  const srgb = channelByte / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace(/^#/, "");
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return (
    0.2126 * hexToLinearChannel(r) +
    0.7152 * hexToLinearChannel(g) +
    0.0722 * hexToLinearChannel(b)
  );
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("tokens.css <-> design-system/tokens.ts — 1:1 sync & WCAG 2.2 AA contrast", () => {
  const css = readFileSync(TOKENS_CSS_URL, "utf8");
  const globalsCss = readFileSync(GLOBALS_CSS_URL, "utf8");
  const { props, duplicates } = parseCssCustomProperties(css);

  it("maintains strict bidirectional 1:1 parity for all --palette-* primitives", () => {
    assert.deepEqual(
      duplicates,
      [],
      `Duplicate color custom properties found in tokens.css: ${duplicates.join(", ")}`
    );

    const cssPaletteKeys = [...props.keys()]
      .filter((k) => k.startsWith("--palette-"))
      .sort();
    const tsPaletteKeys = Object.keys(PRIMITIVE_COLORS).sort();

    assert.deepEqual(
      cssPaletteKeys,
      tsPaletteKeys,
      "tokens.css and PRIMITIVE_COLORS in tokens.ts have drifted --palette-* keys"
    );

    for (const [token, expectedHex] of Object.entries(PRIMITIVE_COLORS)) {
      const actual = props.get(token)?.toLowerCase();
      assert.equal(
        actual,
        expectedHex.toLowerCase(),
        `Primitive mismatch for ${token}: tokens.css has "${actual}", tokens.ts has "${expectedHex}"`
      );
    }
  });

  it("maintains strict bidirectional 1:1 parity for all --color-* semantic and translucent tokens", () => {
    const cssColorKeys = [...props.keys()]
      .filter((k) => k.startsWith("--color-"))
      .sort();
    const tsColorKeys = [
      ...Object.keys(SEMANTIC_COLORS),
      ...Object.keys(TRANSLUCENT_COLORS),
    ].sort();

    assert.deepEqual(
      cssColorKeys,
      tsColorKeys,
      "tokens.css and SEMANTIC_COLORS/TRANSLUCENT_COLORS in tokens.ts have drifted --color-* keys"
    );

    for (const [token, expectedPrimitive] of Object.entries(SEMANTIC_COLORS)) {
      const actual = props.get(token);
      const expectedVar = `var(${expectedPrimitive})`;
      assert.equal(
        actual,
        expectedVar,
        `Semantic token mismatch for ${token}: tokens.css has "${actual}", expected "${expectedVar}"`
      );
    }

    for (const [token, expectedRgba] of Object.entries(TRANSLUCENT_COLORS)) {
      const actual = props.get(token);
      assert.equal(
        actual,
        expectedRgba,
        `Translucent token mismatch for ${token}: tokens.css has "${actual}", expected "${expectedRgba}"`
      );
    }

    const colorVarTokens = Object.values(COLOR_VARS)
      .map((expr) => /^var\((--color-[a-z0-9-]+)\)$/.exec(expr)?.[1])
      .filter((t): t is string => Boolean(t))
      .sort();
    assert.deepEqual(
      colorVarTokens,
      tsColorKeys,
      "COLOR_VARS must expose every semantic and translucent --color-* token"
    );
  });

  it("verifies all semantic normal-text pairs (light, dark, danger-bg) meet WCAG 2.2 AA (>= 4.5:1)", () => {
    for (const pair of NORMAL_TEXT_CONTRAST_PAIRS) {
      assert.ok(
        pair.minRatio >= 4.5,
        `Normal text pair ${pair.fg} on ${pair.bg} must require >= 4.5:1`
      );
      const fgHex = resolveTokenHex(pair.fg, props);
      const bgHex = resolveTokenHex(pair.bg, props);
      assert.equal(fgHex, resolveSemanticHex(pair.fg).toLowerCase());
      assert.equal(bgHex, resolveSemanticHex(pair.bg).toLowerCase());

      const ratio = contrastRatio(fgHex, bgHex);
      assert.ok(
        ratio >= pair.minRatio,
        `Expected ${pair.fg} (${fgHex}) on ${pair.bg} (${bgHex}) to be >= ${pair.minRatio}:1, got ${ratio.toFixed(2)}:1`
      );
    }
  });

  it("verifies all UI control and focus-ring pairs (light & dark surfaces) meet WCAG 2.2 AA (>= 3.0:1)", () => {
    for (const pair of UI_AND_FOCUS_CONTRAST_PAIRS) {
      assert.ok(
        pair.minRatio >= 3.0,
        `UI/focus pair ${pair.fg} on ${pair.bg} must require >= 3.0:1`
      );
      const fgHex = resolveTokenHex(pair.fg, props);
      const bgHex = resolveTokenHex(pair.bg, props);
      assert.equal(fgHex, resolveSemanticHex(pair.fg).toLowerCase());
      assert.equal(bgHex, resolveSemanticHex(pair.bg).toLowerCase());

      const ratio = contrastRatio(fgHex, bgHex);
      assert.ok(
        ratio >= pair.minRatio,
        `Expected ${pair.fg} (${fgHex}) on ${pair.bg} (${bgHex}) to be >= ${pair.minRatio}:1, got ${ratio.toFixed(2)}:1`
      );
    }
  });

  it("enables light & dark keyboard :focus-visible outlines and removes legacy :focus suppression", () => {
    const cleanedTokensCss = stripCssComments(css);
    const cleanedGlobalsCss = stripCssComments(globalsCss);

    const baseLayerMatch = /@layer\s+base\s*\{([\s\S]*)\}\s*$/.exec(cleanedTokensCss);
    assert.ok(baseLayerMatch, "tokens.css must declare an @layer base block");
    const baseLayerCss = baseLayerMatch[1];

    assert.match(
      baseLayerCss,
      /:where\([\s\S]*?\[tabindex\]:not\(\[tabindex="-1"\]\)[\s\S]*?\):focus-visible\s*\{[^}]*outline\s*:\s*2px\s+solid\s+var\(--color-focus-ring\)/,
      "tokens.css @layer base must define a global :focus-visible outline using --color-focus-ring"
    );
    assert.match(
      baseLayerCss,
      /:where\([^)]*\[data-surface="dark"\][^)]*\)\s+:where\([\s\S]*?\):focus-visible\s*\{[^}]*outline-color\s*:\s*var\(--color-focus-ring-on-dark\)/,
      "tokens.css @layer base must wire --color-focus-ring-on-dark for [data-surface=\"dark\"] focus-visible targets"
    );
    assert.doesNotMatch(
      cleanedGlobalsCss,
      /:focus\b[^{}]*\{[^{}]*outline\s*:\s*(?:none|0\b)/i,
      "globals.css must not suppress :focus outlines (outline: none / 0)"
    );
    assert.doesNotMatch(
      cleanedGlobalsCss,
      /:focus\b[^{}]*\{[^{}]*box-shadow\s*:\s*none/i,
      "globals.css must not suppress :focus box-shadow (box-shadow: none)"
    );
  });
});
