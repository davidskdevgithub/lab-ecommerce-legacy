import { expect, test } from "@playwright/test";
import { attachSyntheticRouting, trackUnexpectedHttp5xx } from "./helpers";

test.describe("Desktop E2E Smoke — happy-path (blocking gate)", () => {
  test.use({ viewport: { width: 1366, height: 860 } });

  test("completes home -> plp -> search -> pdp -> sidecart -> checkout via data-testid contract", async ({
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

    // 6. Checkout submission + order confirmation
    await page.getByTestId("checkout-email").fill("e2e-smoke@example.com");
    await page.getByTestId("checkout-name").fill("E2E Smoke Runner");
    await page.getByTestId("checkout-address-line1").fill("742 Specialty Roastery Way");
    await page.getByTestId("checkout-city").fill("Portland");
    await page.getByTestId("checkout-state").fill("OR");
    await page.getByTestId("checkout-postal-code").fill("97205");
    await page.getByTestId("checkout-submit").click();

    await expect(page.getByTestId("checkout-order-confirmation")).toBeVisible();
    await expect(page.getByTestId("checkout-order-number")).toHaveText(/^RC-\d{8}-\d{4}$/);

    expect(http5xx, `Unexpected HTTP 5xx responses: ${JSON.stringify(http5xx)}`).toEqual([]);
    expect(pageErrors, `Unexpected uncaught JS errors: ${JSON.stringify(pageErrors)}`).toEqual([]);
  });
});
