import type { Page } from "playwright";
import type { BrowserScenario, BrowserStepSample, DeviceProfile } from "../../types.ts";
import { resetInPageMetrics } from "./cwvObserver.ts";

export interface ScenarioContext {
  page: Page;
  storefrontUrl: string;
  iteration: number;
  device: DeviceProfile;
  completeCheckout: boolean;
  captureStep: (
    stepName: BrowserStepSample["step"],
    isDocumentNavigation: boolean,
    fn: () => Promise<void>
  ) => Promise<void>;
}

async function runHappyPathScenario(ctx: ScenarioContext): Promise<string | undefined> {
  const { page, storefrontUrl, iteration, device, completeCheckout, captureStep } = ctx;
  const mobileForce = device === "mobile" ? { force: true } : undefined;
  let orderNumber: string | undefined;

  await captureStep("home", true, async () => {
    await page.goto(storefrontUrl + "/", { waitUntil: "load" });
    await page.locator(".promo-top-bar").waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
    await page.locator(".dynamic-roast-banner").waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
  });

  await captureStep("plp", true, async () => {
    await page.goto(storefrontUrl + "/shop", { waitUntil: "load" });
    await page.locator(".promo-top-bar").waitFor({ state: "visible", timeout: 8000 }).catch(() => {});
    await page.locator(".filter-chip", { hasText: "Light Roast" }).click();
    await page.locator(".plp-toolbar select").selectOption("price_asc");
  });

  await captureStep("search", true, async () => {
    await page.goto(storefrontUrl + "/search", { waitUntil: "load" });
    const input = page.locator(".search-page-input");
    await input.click();
    await input.pressSequentially("ethiopia", { delay: 30 });
    await page.locator(".product-card").first().waitFor({ state: "visible", timeout: 12000 }).catch(() => {});
    await page.waitForTimeout(450);
  });

  await captureStep("pdp", true, async () => {
    await page.goto(storefrontUrl + "/products/ethiopia-yirgacheffe-kochere", { waitUntil: "load" });
    await page.locator(".inventory-strip").waitFor({ state: "visible", timeout: 15000 });
    await page.locator(".review-card").first().waitFor({ state: "visible", timeout: 15000 });
    await page.locator("text=Pair With These Roasts").waitFor({ state: "visible", timeout: 15000 });
    await page.locator(".variant-pill", { hasText: "500g" }).click();
    await page.locator(".variant-pill", { hasText: "Pour-Over (V60)" }).click();
    await page.locator(".purchase-option", { hasText: "Subscribe" }).click();
    await page.locator(".variant-pill", { hasText: "Every 4 weeks" }).click();
    await page.locator(".btn-primary", { hasText: "Add to Bag" }).click();
    await page.locator(".sidecart-drawer").waitFor({ state: "visible", timeout: 12000 });
  });

  await captureStep("sidecart", false, async () => {
    await resetInPageMetrics(page);
    await page.locator(".sidecart-foot input").fill("FIRST10", mobileForce);
    await page.locator(".sidecart-foot button", { hasText: "Apply" }).click(mobileForce);
    await page.waitForTimeout(400);
    await page.locator(".sidecart-foot .btn-primary", { hasText: "Proceed to Checkout" }).click(mobileForce);
    await page.waitForURL("**/checkout", { timeout: 12000 });
  });

  await captureStep("checkout", false, async () => {
    await resetInPageMetrics(page);
    await page.locator('input[placeholder="Email address *"]').fill(`synthetic-${iteration}@example.com`);
    await page.locator('input[placeholder="Full name *"]').fill(`Synthetic Runner ${iteration}`);
    await page.locator('input[placeholder="Street address *"]').fill("742 Specialty Roastery Way");
    await page.locator('input[placeholder="City *"]').fill("Portland");
    await page.locator('input[placeholder="State / Region"]').fill("OR");
    await page.locator('input[placeholder="Postal code"]').fill("97205");

    if (completeCheckout) {
      await page.locator('button[type="submit"]', { hasText: "Place Order" }).click();
      await page.locator("text=ORDER CONFIRMED").waitFor({ state: "visible", timeout: 15000 });
      const bodyText = await page.locator(".checkout-card").innerText();
      const match = bodyText.match(/RC-\d{8}-\d{4}/);
      if (match) orderNumber = match[0];
    }
  });

  return orderNumber;
}

async function runEdgeCasesScenario(ctx: ScenarioContext): Promise<string | undefined> {
  const { page, storefrontUrl, captureStep } = ctx;

  await captureStep("home", true, async () => {
    await page.goto(storefrontUrl + "/", { waitUntil: "load" });
    await page.locator(".promo-top-bar").waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
  });

  await captureStep("plp", true, async () => {
    await page.goto(storefrontUrl + "/shop", { waitUntil: "load" });
    await page.locator(".filter-chip", { hasText: "Light Roast" }).click();
    await page.locator(".product-card").first().waitFor({ state: "visible", timeout: 10000 });
  });

  // Client-side SPA navigation PLP -> PDP; center + force-click handles v0 mobile sticky overlap
  await captureStep("pdp", false, async () => {
    await resetInPageMetrics(page);
    const firstCard = page.locator(".product-card .product-card-name").first();
    await firstCard.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await firstCard.click({ force: true });
    await page.waitForURL("**/products/**", { timeout: 12000 });
    await page.locator(".inventory-strip").waitFor({ state: "visible", timeout: 15000 }).catch(() => {});
    const addBtn = page.locator(".btn-primary", { hasText: "Add to Bag" });
    await addBtn.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await addBtn.click({ force: true });
    await page.locator(".sidecart-drawer").waitFor({ state: "visible", timeout: 12000 });
  });

  // Invalid promo code (expected 400) + deprecated legacy promo (expected 500 correlated trace) + item removal
  await captureStep("sidecart", false, async () => {
    await resetInPageMetrics(page);
    await page.locator(".sidecart-foot input").fill("INVALID99", { force: true });
    await page.locator(".sidecart-foot button", { hasText: "Apply" }).click({ force: true });
    await page.waitForTimeout(400);

    await page.locator(".sidecart-foot input").fill("VIPLEGACY", { force: true });
    await page.locator(".sidecart-foot button", { hasText: "Apply" }).click({ force: true });
    await page.waitForTimeout(400);

    const removeControl = page.locator(".sidecart-item", { hasText: "×" }).locator("text=×").first();
    if (await removeControl.isVisible().catch(() => false)) {
      await removeControl.click({ force: true });
      await page.waitForTimeout(400);
    }
  });

  // Search: 1) realistic flavor-note query hitting zero results (ILIKE limitation -> search_zero_results)
  //         2) unescaped regex metacharacter query ("roast [light") triggering v0 white-screen JS crash
  await captureStep("search", true, async () => {
    await page.goto(storefrontUrl + "/search", { waitUntil: "load" });
    const input = page.locator(".search-page-input");
    await input.click();
    await input.pressSequentially("fruity", { delay: 30 });
    await page.locator("text=No exact substring matches found").waitFor({ state: "visible", timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(300);

    await input.fill("roast [light");
    // Give RUM client a brief tick to flush the fatal JS error beacon to /api/rum
    await page.waitForTimeout(600);
  });

  // Checkout empty-bag state
  await captureStep("checkout", true, async () => {
    await page.goto(storefrontUrl + "/checkout", { waitUntil: "load" });
    await page.locator("text=Your bag is currently empty").waitFor({ state: "visible", timeout: 8000 }).catch(() => {});
  });

  return undefined;
}

export const SCENARIO_RUNNERS: Record<BrowserScenario, (ctx: ScenarioContext) => Promise<string | undefined>> = {
  "happy-path": runHappyPathScenario,
  "edge-cases": runEdgeCasesScenario,
};
