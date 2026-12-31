import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  attachSyntheticRouting,
  ENFORCE_MOBILE_SMOKE,
  trackUnexpectedHttp5xx,
} from "./helpers";

const rawArm = (process.env.SMOKE_ARM || "").trim();
const ARM = rawArm
  ? rawArm.replace(/[^a-zA-Z0-9_-]/g, "-")
  : process.env.EXP_ACTIVE && process.env.EXP_ACTIVE !== "none"
    ? `treatment-${process.env.EXP_ACTIVE.replace(/[^a-zA-Z0-9_-]/g, "-")}`
    : "control";

interface ViewportMetrics {
  targetWidth: number;
  innerWidth: number;
  visualViewportWidth: number;
  scrollWidth: number;
  overflowPx: number;
}

async function measureOverflow(page: Page): Promise<ViewportMetrics> {
  return page.evaluate(() => {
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
}

test.describe("Mobile 390px Smoke (blocking gate via ENFORCE_MOBILE_SMOKE=1)", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test("checks 390px reflow overflow across all routes, mobile nav drawer, and PDP variant interactivity without force-click", async ({
    context,
    page,
  }) => {
    await attachSyntheticRouting(context);
    const http5xx = trackUnexpectedHttp5xx(page);

    // 1. Home + Mobile Nav Drawer (Radix Dialog)
    const homeRes = await page.goto("/", { waitUntil: "load" });
    expect(homeRes?.status()).toBeLessThan(500);
    await expect(page.getByTestId("header-brand")).toBeVisible();
    await expect(page.getByTestId("mobile-menu-trigger")).toBeVisible();
    const homeMetrics = await measureOverflow(page);

    await page.getByTestId("mobile-menu-trigger").click();
    const navDrawer = page.getByTestId("mobile-nav-drawer");
    await expect(navDrawer).toBeVisible();
    await expect(navDrawer).toHaveAttribute("role", "dialog");
    await page.keyboard.press("Escape");
    await expect(navDrawer).not.toBeVisible();

    // 2. PLP (/shop)
    const shopRes = await page.goto("/shop", { waitUntil: "load" });
    expect(shopRes?.status()).toBeLessThan(500);
    await expect(page.getByTestId("product-card").first()).toBeVisible();
    const shopMetrics = await measureOverflow(page);

    // 3. Search (/search)
    const searchRes = await page.goto("/search?q=ethiopia", { waitUntil: "load" });
    expect(searchRes?.status()).toBeLessThan(500);
    await expect(page.getByTestId("search-input")).toBeVisible();
    const searchMetrics = await measureOverflow(page);

    // 4. PDP (/products/ethiopia-yirgacheffe-kochere)
    const pdpRes = await page.goto("/products/ethiopia-yirgacheffe-kochere", {
      waitUntil: "load",
    });
    expect(pdpRes?.status()).toBeLessThan(500);
    await expect(page.getByTestId("pdp-inventory-strip")).toBeAttached();
    await expect(page.getByTestId("pdp-weight-option-500")).toBeAttached();
    await expect(page.getByTestId("pdp-add-to-cart")).toBeAttached();
    const pdpMetrics = await measureOverflow(page);

    // Click 500g variant pill WITHOUT force:true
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

    // 5. Checkout (/checkout)
    const checkoutRes = await page.goto("/checkout", { waitUntil: "load" });
    expect(checkoutRes?.status()).toBeLessThan(500);
    const checkoutMetrics = await measureOverflow(page);

    // Always fail on unexpected 5xx errors even in baseline-aware mode
    expect(http5xx, `Unexpected HTTP 5xx responses: ${JSON.stringify(http5xx)}`).toEqual([]);

    const routes = {
      home: homeMetrics,
      shop: shopMetrics,
      search: searchMetrics,
      pdp: pdpMetrics,
      checkout: checkoutMetrics,
    };

    const summary = {
      arm: ARM,
      mode: ENFORCE_MOBILE_SMOKE ? "enforced" : "baseline-aware",
      viewport: "390x844",
      home: homeMetrics,
      pdp: pdpMetrics,
      routes,
      variantClickOk,
      variantClickError,
      addToCartOpenedDrawer,
    };

    mkdirSync("test-results", { recursive: true });
    writeFileSync(
      join("test-results", `mobile-smoke-summary-${ARM}.json`),
      JSON.stringify(summary, null, 2)
    );
    console.log(`[mobile-390px-smoke:${ARM}] ${JSON.stringify(summary)}`);

    if (ENFORCE_MOBILE_SMOKE) {
      for (const [routeName, metrics] of Object.entries(routes)) {
        expect(metrics.overflowPx, `${routeName} horizontal overflow at 390px`).toBe(0);
      }
      expect(variantClickOk, `PDP 500g click failed without force: ${variantClickError}`).toBe(true);
      expect(addToCartOpenedDrawer, "Sidecart drawer did not open after Add to Bag on mobile").toBe(
        true
      );
    }
  });
});
