import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  attachSyntheticRouting,
  ENFORCE_MOBILE_SMOKE,
  trackUnexpectedHttp5xx,
} from "./helpers";

test.describe("Mobile 390px Smoke (baseline-aware in M0, blocking in FE-01)", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test("checks 390px reflow overflow and PDP variant interactivity without force-click", async ({
    context,
    page,
  }) => {
    await attachSyntheticRouting(context);
    const http5xx = trackUnexpectedHttp5xx(page);

    // 1. Home must load cleanly without 5xx and expose core data-testid
    const homeRes = await page.goto("/", { waitUntil: "load" });
    expect(homeRes?.status()).toBeLessThan(500);
    await expect(page.getByTestId("header-brand")).toBeVisible();

    const homeMetrics = await page.evaluate(() => {
      const targetWidth = 390;
      const scrollWidth = document.documentElement.scrollWidth;
      const innerWidth = window.innerWidth;
      const visualViewportWidth = Math.round(window.visualViewport?.width ?? innerWidth);
      return {
        targetWidth,
        innerWidth,
        visualViewportWidth,
        scrollWidth,
        overflowPx: Math.max(0, Math.max(scrollWidth, innerWidth) - targetWidth),
      };
    });

    // 2. PDP must load cleanly without 5xx and expose required data-testid controls
    const pdpRes = await page.goto("/products/ethiopia-yirgacheffe-kochere", {
      waitUntil: "load",
    });
    expect(pdpRes?.status()).toBeLessThan(500);
    await expect(page.getByTestId("pdp-inventory-strip")).toBeAttached();
    await expect(page.getByTestId("pdp-weight-option-500")).toBeAttached();
    await expect(page.getByTestId("pdp-add-to-cart")).toBeAttached();

    const pdpMetrics = await page.evaluate(() => {
      const targetWidth = 390;
      const scrollWidth = document.documentElement.scrollWidth;
      const innerWidth = window.innerWidth;
      const visualViewportWidth = Math.round(window.visualViewport?.width ?? innerWidth);
      return {
        targetWidth,
        innerWidth,
        visualViewportWidth,
        scrollWidth,
        overflowPx: Math.max(0, Math.max(scrollWidth, innerWidth) - targetWidth),
      };
    });

    // Known v0 defect probe: click 500g variant pill WITHOUT force:true
    let variantClickOk = false;
    let variantClickError: string | null = null;
    try {
      await page.getByTestId("pdp-weight-option-500").click({ timeout: 4000 });
      variantClickOk = true;
    } catch (err) {
      variantClickError = err instanceof Error ? err.message.split("\n")[0] : String(err);
    }

    let addToCartOpenedDrawer = false;
    if (variantClickOk) {
      try {
        await page.getByTestId("pdp-add-to-cart").click({ timeout: 4000 });
        await page.getByTestId("sidecart-drawer").waitFor({ state: "visible", timeout: 5000 });
        addToCartOpenedDrawer = true;
      } catch {
        addToCartOpenedDrawer = false;
      }
    }

    // Always fail on unexpected 5xx errors even in baseline-aware mode
    expect(http5xx, `Unexpected HTTP 5xx responses: ${JSON.stringify(http5xx)}`).toEqual([]);

    const summary = {
      mode: ENFORCE_MOBILE_SMOKE ? "enforced" : "baseline-aware",
      viewport: "390x844",
      home: homeMetrics,
      pdp: pdpMetrics,
      variantClickOk,
      variantClickError,
      addToCartOpenedDrawer,
    };

    mkdirSync("test-results", { recursive: true });
    writeFileSync(join("test-results", "mobile-smoke-summary.json"), JSON.stringify(summary, null, 2));
    console.log(`[mobile-390px-smoke] ${JSON.stringify(summary)}`);

    if (ENFORCE_MOBILE_SMOKE) {
      expect(homeMetrics.overflowPx, "Home horizontal overflow at 390px").toBe(0);
      expect(pdpMetrics.overflowPx, "PDP horizontal overflow at 390px").toBe(0);
      expect(variantClickOk, `PDP 500g click failed without force: ${variantClickError}`).toBe(true);
      expect(addToCartOpenedDrawer, "Sidecart drawer did not open after Add to Bag on mobile").toBe(
        true
      );
    }
  });
});
