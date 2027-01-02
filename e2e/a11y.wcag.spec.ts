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

test.describe("WCAG 2.2 AA Verification — Desktop 1366x860 (axe-core + Keyboard & ARIA)", () => {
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

    // Always fail on unexpected 5xx errors even in baseline-aware mode
    expect(http5xx, `Unexpected HTTP 5xx responses: ${JSON.stringify(http5xx)}`).toEqual([]);

    if (ENFORCE_A11Y_GATE) {
      expect(
        totalViolations,
        `WCAG 2.2 AA violations found: ${JSON.stringify(results, null, 2)}`
      ).toBe(0);
    }
  });

  test("verifies keyboard navigation, focus trap, focus restoration, ARIA roles, and form labels", async ({
    context,
    page,
  }) => {
    // Control arm still mounts PdpLegacyClient.jsx without PillRadioGroup; enforce under ENFORCE_A11Y_GATE=1
    test.skip(
      !ENFORCE_A11Y_GATE,
      "Layer 3 keyboard & ARIA gate runs when ENFORCE_A11Y_GATE=1 (cwv_v1 treatment / FE-08)"
    );

    await attachSyntheticRouting(context);
    const http5xx = trackUnexpectedHttp5xx(page);

    const isFocusInsideDialog = async (): Promise<boolean> =>
      page.evaluate(() => {
        const active = document.activeElement;
        const dialogEl = document.querySelector('[role="dialog"]');
        return Boolean(active && dialogEl && dialogEl.contains(active));
      });

    // 1. Skip-to-main link on Home
    const homeRes = await page.goto("/", { waitUntil: "load" });
    expect(homeRes?.status()).toBeLessThan(500);
    await expect(page.getByTestId("header-brand")).toBeVisible();

    await page.keyboard.press("Tab");
    const skipLink = page.getByTestId("skip-to-main");
    await expect(skipLink).toBeFocused();
    await expect(skipLink).toBeVisible();

    await page.keyboard.press("Enter");
    await expect(page.locator("#main-content")).toBeFocused();

    // 2. Sidecart DialogDrawer opened from Header via keyboard (focus trap + Escape & Close focus restoration)
    const cartButton = page.getByTestId("header-cart-button");
    await cartButton.focus();
    await expect(cartButton).toBeFocused();
    await page.keyboard.press("Enter");

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("aria-modal", "true");
    await expect(dialog).toHaveAccessibleName(/Your Bag/i);

    await expect.poll(isFocusInsideDialog).toBe(true);
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press("Tab");
      expect(
        await isFocusInsideDialog(),
        `Focus escaped [role="dialog"] after Tab #${i + 1}`
      ).toBe(true);
    }

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(cartButton).toBeFocused();

    // Re-open via Header cart button and close via explicit close button
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await page.getByTestId("sidecart-close").click();
    await expect(dialog).toBeHidden();
    await expect(cartButton).toBeFocused();

    // 3. PDP native PillRadioGroup keyboard arrows + Sidecart focus return to Add to Bag
    const pdpRes = await page.goto("/products/ethiopia-yirgacheffe-kochere", {
      waitUntil: "load",
    });
    expect(pdpRes?.status()).toBeLessThan(500);
    await expect(page.getByTestId("pdp-inventory-strip")).toBeVisible();
    const addToCartBtn = page.getByTestId("pdp-add-to-cart");
    await expect(addToCartBtn).toBeVisible();

    const weightGroup = page.getByRole("group", { name: "Bag Weight" });
    const weightRadios = weightGroup.getByRole("radio");
    expect(await weightRadios.count()).toBeGreaterThanOrEqual(2);

    const checkedWeightRadio = weightGroup.getByRole("radio", { checked: true });
    await expect(checkedWeightRadio).toHaveCount(1);
    const initialWeightValue = await checkedWeightRadio.getAttribute("value");
    expect(initialWeightValue).toBeTruthy();

    await checkedWeightRadio.focus();
    await expect(checkedWeightRadio).toBeFocused();
    await page.keyboard.press("ArrowRight");

    await expect(
      weightGroup.locator(`input[type="radio"][value="${initialWeightValue}"]`)
    ).not.toBeChecked();
    const nextCheckedWeightRadio = weightGroup.getByRole("radio", { checked: true });
    await expect(nextCheckedWeightRadio).toHaveCount(1);
    await expect(nextCheckedWeightRadio).toBeChecked();
    expect(await nextCheckedWeightRadio.getAttribute("value")).not.toBe(initialWeightValue);

    await addToCartBtn.focus();
    await expect(addToCartBtn).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("aria-modal", "true");

    const sidecartPromoInput = dialog.getByLabel(/Promo code/i);
    await expect(sidecartPromoInput).toBeVisible();
    await sidecartPromoInput.fill("FIRST10");
    await expect(sidecartPromoInput).toHaveValue("FIRST10");

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(addToCartBtn).toBeFocused();

    // 4. Checkout link, all 9 labeled controls, shipping PillRadioGroup, and Footer semantic links/newsletter
    const pdpCartButton = page.getByTestId("header-cart-button");
    await pdpCartButton.focus();
    await expect(pdpCartButton).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();

    const checkoutLink = dialog.getByRole("link", { name: /Proceed to Checkout/i });
    await expect(checkoutLink).toBeVisible();
    await checkoutLink.click();
    await page.waitForURL("**/checkout");
    await expect(page.getByTestId("checkout-submit")).toBeVisible();

    const main = page.locator("main");
    const checkoutLabels: RegExp[] = [
      /Email address/i,
      /Full name/i,
      /Street address/i,
      /Apartment/i,
      /City/i,
      /State/i,
      /Postal code/i,
      /Promo code/i,
      /Card number/i,
    ];
    for (const labelPattern of checkoutLabels) {
      await expect(
        main.getByLabel(labelPattern),
        `Expected checkout control labeled ${labelPattern} to be visible`
      ).toBeVisible();
    }

    const shippingGroup = main.getByRole("group", { name: "Shipping Method" });
    const standardRadio = shippingGroup.getByRole("radio", { name: /Standard/i });
    const expressRadio = shippingGroup.getByRole("radio", { name: /Express/i });
    await expect(standardRadio).toBeChecked();
    await expect(expressRadio).not.toBeChecked();

    await standardRadio.focus();
    await expect(standardRadio).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(expressRadio).toBeChecked();
    await expect(standardRadio).not.toBeChecked();

    const footer = page.locator("footer");
    const footerCatalogNav = footer.getByRole("navigation", { name: "Footer catalog" });
    await expect(footerCatalogNav).toBeVisible();
    const singleOriginLink = footerCatalogNav.getByRole("link", { name: "Single Origin" });
    await expect(singleOriginLink).toBeVisible();
    await expect(singleOriginLink).toHaveAttribute("href", "/shop/single-origin");
    await expect(footer.getByLabel(/Email address/i)).toBeVisible();

    expect(http5xx, `Unexpected HTTP 5xx responses: ${JSON.stringify(http5xx)}`).toEqual([]);
  });
});

test.describe("WCAG 2.2 AA Verification — Mobile 390x844 Navigation Drawer", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("verifies mobile nav drawer ARIA dialog, axe-core scan, and Escape focus restoration", async ({
    context,
    page,
  }) => {
    await attachSyntheticRouting(context);
    const http5xx = trackUnexpectedHttp5xx(page);

    const homeRes = await page.goto("/", { waitUntil: "load" });
    expect(homeRes?.status()).toBeLessThan(500);

    const mobileMenuTrigger = page.getByTestId("mobile-menu-trigger");
    await expect(mobileMenuTrigger).toBeVisible();
    await mobileMenuTrigger.focus();
    await expect(mobileMenuTrigger).toBeFocused();
    await page.keyboard.press("Enter");

    const navDialog = page.getByRole("dialog");
    await expect(navDialog).toBeVisible();
    await expect(navDialog).toHaveAttribute("aria-modal", "true");

    const scan = await new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS).analyze();
    if (ENFORCE_A11Y_GATE) {
      expect(
        scan.violations,
        `Mobile nav drawer WCAG 2.2 AA violations: ${JSON.stringify(scan.violations, null, 2)}`
      ).toEqual([]);
    }

    await page.keyboard.press("Escape");
    await expect(navDialog).toBeHidden();
    await expect(mobileMenuTrigger).toBeFocused();

    expect(http5xx, `Unexpected HTTP 5xx responses: ${JSON.stringify(http5xx)}`).toEqual([]);
  });
});
