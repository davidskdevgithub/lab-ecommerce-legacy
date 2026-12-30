import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import {
  attachSyntheticRouting,
  ENFORCE_A11Y_GATE,
  trackUnexpectedHttp5xx,
} from "./helpers";

const WCAG_22_AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

interface RouteAuditResult {
  surface: string;
  url: string;
  totalViolations: number;
  byImpact: Record<string, number>;
  ruleIds: string[];
}

test.describe("WCAG 2.2 AA axe-core Scan (baseline-aware in M0, blocking in FE-08)", () => {
  test.use({ viewport: { width: 1366, height: 860 } });

  test("audits core storefront surfaces with axe-core WCAG 2.2 AA ruleset", async ({
    context,
    page,
  }) => {
    await attachSyntheticRouting(context);
    const http5xx = trackUnexpectedHttp5xx(page);
    const results: RouteAuditResult[] = [];

    async function scanSurface(surface: string): Promise<void> {
      const scan = await new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS).analyze();
      const byImpact: Record<string, number> = {
        critical: 0,
        serious: 0,
        moderate: 0,
        minor: 0,
      };
      for (const v of scan.violations) {
        const key = v.impact || "minor";
        byImpact[key] = (byImpact[key] || 0) + 1;
      }
      results.push({
        surface,
        url: page.url(),
        totalViolations: scan.violations.length,
        byImpact,
        ruleIds: scan.violations.map((v) => v.id),
      });
    }

    // 1. Home
    const homeRes = await page.goto("/", { waitUntil: "load" });
    expect(homeRes?.status()).toBeLessThan(500);
    await expect(page.getByTestId("header-brand")).toBeVisible();
    await expect(page.getByTestId("promo-top-bar")).toBeVisible();
    await scanSurface("home");

    // 2. PLP
    const plpRes = await page.goto("/shop", { waitUntil: "load" });
    expect(plpRes?.status()).toBeLessThan(500);
    await expect(page.getByTestId("plp-sort-select")).toBeVisible();
    await expect(page.getByTestId("product-card").first()).toBeVisible();
    await scanSurface("plp");

    // 3. Search
    const searchRes = await page.goto("/search?q=ethiopia", { waitUntil: "load" });
    expect(searchRes?.status()).toBeLessThan(500);
    await expect(page.getByTestId("search-input")).toBeVisible();
    await expect(page.getByTestId("product-card").first()).toBeVisible();
    await scanSurface("search");

    // 4. PDP
    const pdpRes = await page.goto("/products/ethiopia-yirgacheffe-kochere", {
      waitUntil: "load",
    });
    expect(pdpRes?.status()).toBeLessThan(500);
    await expect(page.getByTestId("pdp-inventory-strip")).toBeVisible();
    await expect(page.getByTestId("pdp-add-to-cart")).toBeVisible();
    await scanSurface("pdp");

    // 5. Sidecart (open state)
    await page.getByTestId("pdp-add-to-cart").click();
    await expect(page.getByTestId("sidecart-drawer")).toBeVisible();
    await scanSurface("sidecart");

    // 6. Checkout (populated bag)
    await page.getByTestId("sidecart-checkout-cta").click();
    await page.waitForURL("**/checkout");
    await expect(page.getByTestId("checkout-submit")).toBeVisible();
    await scanSurface("checkout");

    // Always fail on unexpected 5xx errors even in baseline-aware mode
    expect(http5xx, `Unexpected HTTP 5xx responses: ${JSON.stringify(http5xx)}`).toEqual([]);

    const totalViolations = results.reduce((sum, r) => sum + r.totalViolations, 0);
    const summary = {
      mode: ENFORCE_A11Y_GATE ? "enforced" : "baseline-aware",
      tags: WCAG_22_AA_TAGS,
      totalViolations,
      surfaces: results,
    };

    mkdirSync("test-results", { recursive: true });
    writeFileSync(join("test-results", "a11y-summary.json"), JSON.stringify(summary, null, 2));
    console.log(`[axe-wcag22aa-summary] ${JSON.stringify(summary)}`);

    if (ENFORCE_A11Y_GATE) {
      expect(
        totalViolations,
        `WCAG 2.2 AA violations found: ${JSON.stringify(results, null, 2)}`
      ).toBe(0);
    }
  });
});
