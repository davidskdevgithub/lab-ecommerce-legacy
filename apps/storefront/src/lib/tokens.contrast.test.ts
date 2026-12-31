import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const TOKENS_CSS_URL = new URL("../styles/tokens.css", import.meta.url);

function parseCssCustomProperties(css: string): Map<string, string> {
  const map = new Map<string, string>();
  const propRe = /(--[a-zA-Z0-9-]+)\s*:\s*([^;]+);/g;
  let match: RegExpExecArray | null;
  while ((match = propRe.exec(css)) !== null) {
    map.set(match[1].trim(), match[2].trim());
  }
  return map;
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

interface ContrastPair {
  fg: string;
  bg: string;
  minRatio: number;
}

const NORMAL_TEXT_PAIRS: ContrastPair[] = [
  { fg: "--color-text-primary", bg: "--color-bg", minRatio: 4.5 },
  { fg: "--color-text-primary", bg: "--color-surface", minRatio: 4.5 },
  { fg: "--color-text-primary", bg: "--color-surface-subtle", minRatio: 4.5 },
  { fg: "--color-text-secondary", bg: "--color-bg", minRatio: 4.5 },
  { fg: "--color-text-secondary", bg: "--color-surface", minRatio: 4.5 },
  { fg: "--color-text-secondary", bg: "--color-surface-subtle", minRatio: 4.5 },
  { fg: "--color-text-muted", bg: "--color-bg", minRatio: 4.5 },
  { fg: "--color-text-muted", bg: "--color-surface", minRatio: 4.5 },
  { fg: "--color-text-muted", bg: "--color-surface-subtle", minRatio: 4.5 },
  { fg: "--color-text-on-dark", bg: "--color-surface-dark", minRatio: 4.5 },
  { fg: "--color-text-on-dark", bg: "--color-accent", minRatio: 4.5 },
  { fg: "--color-text-on-dark", bg: "--color-text-primary", minRatio: 4.5 },
  { fg: "--color-accent", bg: "--color-bg", minRatio: 4.5 },
  { fg: "--color-accent", bg: "--color-surface", minRatio: 4.5 },
  { fg: "--color-danger", bg: "--color-bg", minRatio: 4.5 },
  { fg: "--color-danger", bg: "--color-surface", minRatio: 4.5 },
];

const UI_AND_FOCUS_PAIRS: ContrastPair[] = [
  { fg: "--color-focus-ring", bg: "--color-bg", minRatio: 3.0 },
  { fg: "--color-focus-ring", bg: "--color-surface", minRatio: 3.0 },
  { fg: "--color-focus-ring", bg: "--color-surface-subtle", minRatio: 3.0 },
  { fg: "--color-border-strong", bg: "--color-bg", minRatio: 3.0 },
  { fg: "--color-border-strong", bg: "--color-surface", minRatio: 3.0 },
];

describe("tokens.css — WCAG 2.2 AA mathematical contrast verification", () => {
  const css = readFileSync(TOKENS_CSS_URL, "utf8");
  const props = parseCssCustomProperties(css);

  it("verifies all semantic normal-text pairs meet WCAG 2.2 AA (>= 4.5:1)", () => {
    for (const pair of NORMAL_TEXT_PAIRS) {
      const fgHex = resolveTokenHex(pair.fg, props);
      const bgHex = resolveTokenHex(pair.bg, props);
      const ratio = contrastRatio(fgHex, bgHex);
      assert.ok(
        ratio >= pair.minRatio,
        `Expected ${pair.fg} (${fgHex}) on ${pair.bg} (${bgHex}) to be >= ${pair.minRatio}:1, got ${ratio.toFixed(2)}:1`
      );
    }
  });

  it("verifies all UI control and focus-ring pairs meet WCAG 2.2 AA non-text contrast (>= 3.0:1)", () => {
    for (const pair of UI_AND_FOCUS_PAIRS) {
      const fgHex = resolveTokenHex(pair.fg, props);
      const bgHex = resolveTokenHex(pair.bg, props);
      const ratio = contrastRatio(fgHex, bgHex);
      assert.ok(
        ratio >= pair.minRatio,
        `Expected ${pair.fg} (${fgHex}) on ${pair.bg} (${bgHex}) to be >= ${pair.minRatio}:1, got ${ratio.toFixed(2)}:1`
      );
    }
  });
});
