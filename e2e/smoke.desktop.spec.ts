import { expect, test } from "@playwright/test";
import { attachSyntheticRouting, trackUnexpectedHttp5xx } from "./helpers";

test.describe("Desktop E2E Smoke — happy-path & M1 P0 regressions (blocking gate)", () => {
  test.use({ viewport: { width: 1366, height: 860 } });

  test("completes home -> plp -> search -> pdp -> sidecart -> checkout via data-testid contract with exact pricing parity", async ({
    context,
    page,
  }) => {
    await attachSyntheticRouting(context);
    const http5xx = trackUnexpectedHttp5xx(page);
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    // 1. Home
    const homeRes = await page.goto("/", { waitUntil: "load" });
    expect(homeRes?.status()).toBeLessThan(500);
    await expect(page.getByTestId("header-brand")).toBeVisible();
    await expect(page.getByTestId("promo-top-bar")).toBeVisible();
    await expect(page.getByTestId("dynamic-roast-banner")).toBeVisible();

    // 2. PLP filter + sort
    const plpRes = await page.goto("/shop", { waitUntil: "load" });
    expect(plpRes?.status()).toBeLessThan(500);
    await page.getByTestId("plp-filter-roast-light").click();
    await page.getByTestId("plp-sort-select").selectOption("price_asc");
    await expect(page.getByTestId("product-card").first()).toBeVisible();

    // 3. Search
    const searchRes = await page.goto("/search", { waitUntil: "load" });
    expect(searchRes?.status()).toBeLessThan(500);
    const searchInput = page.getByTestId("search-input");
    await searchInput.click();
    await searchInput.fill("ethiopia");
    await expect(page.getByTestId("product-card").first()).toBeVisible();

    // 4. PDP variant + subscription + add to bag
    const pdpRes = await page.goto("/products/ethiopia-yirgacheffe-kochere", {
      waitUntil: "load",
    });
    expect(pdpRes?.status()).toBeLessThan(500);
    await expect(page.getByTestId("pdp-inventory-strip")).toBeVisible();
    await expect(page.getByTestId("pdp-review-card").first()).toBeVisible();
    await expect(page.getByTestId("pdp-recommendations-section")).toBeVisible();

    await page.getByTestId("pdp-weight-option-500").click();
    await page.getByTestId("pdp-grind-option-pour_over").click();
    await page.getByTestId("pdp-purchase-option-subscription").click();
    await page.getByTestId("pdp-interval-option-4").click();
    await page.getByTestId("pdp-add-to-cart").click();
    await expect(page.getByTestId("sidecart-drawer")).toBeVisible();

    // 5. Sidecart promo + checkout navigation
    await page.getByTestId("sidecart-promo-input").fill("FIRST10");
    await page.getByTestId("sidecart-promo-apply").click();
    await expect(page.getByTestId("sidecart-drawer")).toContainText("FIRST10");
    await page.getByTestId("sidecart-checkout-cta").click();
    await page.waitForURL("**/checkout");

    // Capture authoritative UI estimated total before submission
    const summaryTotalText = await page.getByTestId("checkout-summary-total").innerText();
    const uiTotalMatch = summaryTotalText.match(/\$\d+\.\d{2}/);
    expect(uiTotalMatch, `Could not parse checkout summary total from: ${summaryTotalText}`).toBeTruthy();

    // 6. Checkout submission + order confirmation + parity check
    await page.getByTestId("checkout-email").fill("e2e-smoke@example.com");
    await page.getByTestId("checkout-name").fill("E2E Smoke Runner");
    await page.getByTestId("checkout-address-line1").fill("742 Specialty Roastery Way");
    await page.getByTestId("checkout-city").fill("Portland");
    await page.getByTestId("checkout-state").fill("OR");
    await page.getByTestId("checkout-postal-code").fill("97205");

    const checkoutRespPromise = page.waitForResponse(
      (res) => res.url().includes("/api/checkout") && res.request().method() === "POST"
    );
    await page.getByTestId("checkout-submit").click();
    const checkoutResp = await checkoutRespPromise;
    expect(checkoutResp.status()).toBe(201);
    const checkoutJson = (await checkoutResp.json()) as {
      order: { pricing: { total_cents: number } };
    };
    const expectedTotal = "$" + (checkoutJson.order.pricing.total_cents / 100).toFixed(2);
    expect(uiTotalMatch![0]).toBe(expectedTotal);

    await expect(page.getByTestId("checkout-order-confirmation")).toBeVisible();
    await expect(page.getByTestId("checkout-order-number")).toHaveText(/^RC-\d{8}-\d{4}$/);

    expect(http5xx, `Unexpected HTTP 5xx responses: ${JSON.stringify(http5xx)}`).toEqual([]);
    expect(pageErrors, `Unexpected uncaught JS errors: ${JSON.stringify(pageErrors)}`).toEqual([]);
  });

  test("handles M1 P0 edge cases: VIPLEGACY returns 422 (no 500) and search regex metacharacters do not crash", async ({
    context,
    page,
  }) => {
    await attachSyntheticRouting(context);
    const http5xx = trackUnexpectedHttp5xx(page);
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    // 1. Search with regex metacharacters ("roast [light") must not crash
    const searchRes = await page.goto("/search", { waitUntil: "load" });
    expect(searchRes?.status()).toBeLessThan(500);
    await page.getByTestId("search-input").fill("roast [light");
    await expect(page.getByTestId("search-empty-state")).toBeVisible({ timeout: 8000 });
    expect(pageErrors, `Unexpected JS page errors on search: ${JSON.stringify(pageErrors)}`).toEqual([]);

    // 2. VIPLEGACY promo returns 422 promo_expired (never 500) with clear UI feedback
    await page.goto("/products/ethiopia-yirgacheffe-kochere", { waitUntil: "load" });
    // Wait for PDP waterfall step 2 (variants) before clicking Add to Bag
    await expect(page.getByTestId("pdp-weight-option-500")).toBeVisible();
    await expect(page.getByTestId("pdp-add-to-cart")).toBeVisible();
    await page.getByTestId("pdp-add-to-cart").click();
    await expect(page.getByTestId("sidecart-drawer")).toBeVisible();

    const promoRespPromise = page.waitForResponse(
      (res) => res.url().includes("/api/cart/promo") && res.request().method() === "POST"
    );
    await page.getByTestId("sidecart-promo-input").fill("VIPLEGACY");
    await page.getByTestId("sidecart-promo-apply").click();
    const promoResp = await promoRespPromise;
    expect(promoResp.status()).toBe(422);
    const promoBody = (await promoResp.json()) as { code?: string; error?: string };
    expect(promoBody.code).toBe("promo_expired");
    await expect(page.getByTestId("sidecart-drawer")).toContainText(/expired/i);

    expect(http5xx, `Unexpected HTTP 5xx responses: ${JSON.stringify(http5xx)}`).toEqual([]);
    expect(pageErrors, `Unexpected uncaught JS errors: ${JSON.stringify(pageErrors)}`).toEqual([]);
  });
});
