/**
 * Typed Design System Token Registry (ADR 0003).
 *
 * Single source of truth mirroring `apps/storefront/src/styles/tokens.css`.
 * Bidirectional 1:1 parity and WCAG 2.2 AA contrast ratios are enforced
 * mathematically in `src/lib/tokens.contrast.test.ts`.
 */

export type HexColor = `#${string}`;
export type RgbaColor = `rgba(${string})`;

export const PRIMITIVE_COLORS = {
  "--palette-cream-50": "#fdfcfa",
  "--palette-cream-100": "#f8f6f2",
  "--palette-cream-200": "#f3eee7",
  "--palette-cream-300": "#e6dfd6",
  "--palette-taupe-300": "#c4b8ac",
  "--palette-taupe-500": "#8c7f72",
  "--palette-taupe-700": "#665c53",
  "--palette-espresso-700": "#4a4038",
  "--palette-espresso-800": "#2c241f",
  "--palette-espresso-900": "#1f1916",
  "--palette-amber-300": "#d9a46c",
  "--palette-roast-600": "#7c4a21",
  "--palette-roast-700": "#5c4128",
  "--palette-crimson-50": "#fdf2f1",
  "--palette-crimson-700": "#9c2b23",
} as const satisfies Record<`--palette-${string}`, HexColor>;

export type PrimitiveColorTokenName = keyof typeof PRIMITIVE_COLORS;

export const SEMANTIC_COLORS = {
  "--color-bg": "--palette-cream-100",
  "--color-surface": "--palette-cream-50",
  "--color-surface-subtle": "--palette-cream-200",
  "--color-border": "--palette-cream-300",
  "--color-border-strong": "--palette-taupe-500",
  "--color-text-primary": "--palette-espresso-900",
  "--color-text-secondary": "--palette-espresso-700",
  "--color-text-muted": "--palette-taupe-700",
  "--color-text-on-dark": "--palette-cream-100",
  "--color-text-muted-on-dark": "--palette-taupe-300",
  "--color-surface-dark": "--palette-espresso-900",
  "--color-surface-dark-elevated": "--palette-espresso-800",
  "--color-border-dark": "--palette-espresso-700",
  "--color-border-on-dark": "--palette-taupe-500",
  "--color-accent": "--palette-roast-700",
  "--color-danger": "--palette-crimson-700",
  "--color-danger-bg": "--palette-crimson-50",
  "--color-focus-ring": "--palette-roast-600",
  "--color-focus-ring-on-dark": "--palette-amber-300",
} as const satisfies Record<`--color-${string}`, PrimitiveColorTokenName>;

export type SemanticColorTokenName = keyof typeof SEMANTIC_COLORS;

export const TRANSLUCENT_COLORS = {
  "--color-overlay": "rgba(20, 15, 12, 0.48)",
  "--color-hero-scrim": "rgba(31, 25, 22, 0.56)",
} as const satisfies Record<`--color-${string}`, RgbaColor>;

export type TranslucentColorTokenName = keyof typeof TRANSLUCENT_COLORS;
export type ColorTokenName = SemanticColorTokenName | TranslucentColorTokenName;

export const COLOR_VARS = {
  bg: "var(--color-bg)",
  surface: "var(--color-surface)",
  surfaceSubtle: "var(--color-surface-subtle)",
  border: "var(--color-border)",
  borderStrong: "var(--color-border-strong)",
  textPrimary: "var(--color-text-primary)",
  textSecondary: "var(--color-text-secondary)",
  textMuted: "var(--color-text-muted)",
  textOnDark: "var(--color-text-on-dark)",
  textMutedOnDark: "var(--color-text-muted-on-dark)",
  surfaceDark: "var(--color-surface-dark)",
  surfaceDarkElevated: "var(--color-surface-dark-elevated)",
  borderDark: "var(--color-border-dark)",
  borderOnDark: "var(--color-border-on-dark)",
  accent: "var(--color-accent)",
  danger: "var(--color-danger)",
  dangerBg: "var(--color-danger-bg)",
  focusRing: "var(--color-focus-ring)",
  focusRingOnDark: "var(--color-focus-ring-on-dark)",
  overlay: "var(--color-overlay)",
  heroScrim: "var(--color-hero-scrim)",
} as const satisfies Record<string, `var(${ColorTokenName})`>;

export const FONT_VARS = {
  serif: "var(--font-serif)",
  sans: "var(--font-sans)",
} as const;

export interface ContrastPair {
  readonly fg: SemanticColorTokenName;
  readonly bg: SemanticColorTokenName;
  readonly minRatio: number;
}

/**
 * Authorized normal-text (foreground, background) pairs.
 * WCAG 2.2 AA SC 1.4.3 requires >= 4.5:1.
 */
export const NORMAL_TEXT_CONTRAST_PAIRS: readonly ContrastPair[] = [
  // Light surfaces
  { fg: "--color-text-primary", bg: "--color-bg", minRatio: 4.5 },
  { fg: "--color-text-primary", bg: "--color-surface", minRatio: 4.5 },
  { fg: "--color-text-primary", bg: "--color-surface-subtle", minRatio: 4.5 },
  { fg: "--color-text-primary", bg: "--color-danger-bg", minRatio: 4.5 },
  { fg: "--color-text-secondary", bg: "--color-bg", minRatio: 4.5 },
  { fg: "--color-text-secondary", bg: "--color-surface", minRatio: 4.5 },
  { fg: "--color-text-secondary", bg: "--color-surface-subtle", minRatio: 4.5 },
  { fg: "--color-text-muted", bg: "--color-bg", minRatio: 4.5 },
  { fg: "--color-text-muted", bg: "--color-surface", minRatio: 4.5 },
  { fg: "--color-text-muted", bg: "--color-surface-subtle", minRatio: 4.5 },
  { fg: "--color-accent", bg: "--color-bg", minRatio: 4.5 },
  { fg: "--color-accent", bg: "--color-surface", minRatio: 4.5 },
  { fg: "--color-accent", bg: "--color-surface-subtle", minRatio: 4.5 },
  { fg: "--color-danger", bg: "--color-bg", minRatio: 4.5 },
  { fg: "--color-danger", bg: "--color-surface", minRatio: 4.5 },
  { fg: "--color-danger", bg: "--color-surface-subtle", minRatio: 4.5 },
  { fg: "--color-danger", bg: "--color-danger-bg", minRatio: 4.5 },

  // Dark surfaces & dark fills
  { fg: "--color-text-on-dark", bg: "--color-surface-dark", minRatio: 4.5 },
  { fg: "--color-text-on-dark", bg: "--color-surface-dark-elevated", minRatio: 4.5 },
  { fg: "--color-text-on-dark", bg: "--color-accent", minRatio: 4.5 },
  { fg: "--color-text-on-dark", bg: "--color-text-primary", minRatio: 4.5 },
  { fg: "--color-text-muted-on-dark", bg: "--color-surface-dark", minRatio: 4.5 },
  { fg: "--color-text-muted-on-dark", bg: "--color-surface-dark-elevated", minRatio: 4.5 },
  { fg: "--color-text-muted-on-dark", bg: "--color-text-primary", minRatio: 4.5 },
] as const;

/**
 * Authorized UI control border & focus-ring (foreground, background) pairs.
 * WCAG 2.2 AA SC 1.4.11 requires >= 3.0:1.
 */
export const UI_AND_FOCUS_CONTRAST_PAIRS: readonly ContrastPair[] = [
  // Light surfaces
  { fg: "--color-focus-ring", bg: "--color-bg", minRatio: 3.0 },
  { fg: "--color-focus-ring", bg: "--color-surface", minRatio: 3.0 },
  { fg: "--color-focus-ring", bg: "--color-surface-subtle", minRatio: 3.0 },
  { fg: "--color-focus-ring", bg: "--color-danger-bg", minRatio: 3.0 },
  { fg: "--color-border-strong", bg: "--color-bg", minRatio: 3.0 },
  { fg: "--color-border-strong", bg: "--color-surface", minRatio: 3.0 },
  { fg: "--color-border-strong", bg: "--color-surface-subtle", minRatio: 3.0 },
  { fg: "--color-border-strong", bg: "--color-danger-bg", minRatio: 3.0 },
  { fg: "--color-danger", bg: "--color-surface", minRatio: 3.0 },
  { fg: "--color-danger", bg: "--color-danger-bg", minRatio: 3.0 },

  // Dark surfaces
  { fg: "--color-focus-ring-on-dark", bg: "--color-surface-dark", minRatio: 3.0 },
  { fg: "--color-focus-ring-on-dark", bg: "--color-surface-dark-elevated", minRatio: 3.0 },
  { fg: "--color-focus-ring-on-dark", bg: "--color-accent", minRatio: 3.0 },
  { fg: "--color-border-on-dark", bg: "--color-surface-dark", minRatio: 3.0 },
  { fg: "--color-border-on-dark", bg: "--color-surface-dark-elevated", minRatio: 3.0 },
] as const;

export function resolveSemanticHex(token: SemanticColorTokenName): HexColor {
  const primitiveToken = SEMANTIC_COLORS[token];
  return PRIMITIVE_COLORS[primitiveToken];
}
