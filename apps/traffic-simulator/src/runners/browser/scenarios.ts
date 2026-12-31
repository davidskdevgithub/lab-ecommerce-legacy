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
    await page.getByTestId("promo-top-bar").waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
    await page.getByTestId("dynamic-roast-banner").waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
  });

  await captureStep("plp", true, async () => {
    await page.goto(storefrontUrl + "/shop", { waitUntil: "load" });
    await page.getByTestId("promo-top-bar").waitFor({ state: "visible", timeout: 8000 }).catch(() => {});
    await page.getByTestId("plp-filter-roast-light").click();
    await page.getByTestId("plp-sort-select").selectOption("price_asc");
  });

  await captureStep("search", true, async () => {
    await page.goto(storefrontUrl + "/search", { waitUntil: "load" });
    const input = page.getByTestId("search-input");
    await input.click();
    await input.pressSequentially("ethiopia", { delay: 30 });
    await page.getByTestId("product-card").first().waitFor({ state: "visible", timeout: 12000 }).catch(() => {});
    await page.waitForTimeout(450);
  });

  await captureStep("pdp", true, async () => {
    await page.goto(storefrontUrl + "/products/ethiopia-yirgacheffe-kochere", { waitUntil: "load" });
    await page.getByTestId("pdp-inventory-strip").waitFor({ state: "visible", timeout: 15000 });
    await page.getByTestId("pdp-review-card").first().waitFor({ state: "visible", timeout: 15000 });
    await page.getByTestId("pdp-recommendations-section").waitFor({ state: "visible", timeout: 15000 });
    await page.getByTestId("pdp-weight-option-500").click();
    await page.getByTestId("pdp-grind-option-pour_over").click();
    await page.getByTestId("pdp-purchase-option-subscription").click();
    await page.getByTestId("pdp-interval-option-4").click();
    await page.getByTestId("pdp-add-to-cart").click();
    await page.getByTestId("sidecart-drawer").waitFor({ state: "visible", timeout: 12000 });
  });

  await captureStep("sidecart", false, async () => {
    await resetInPageMetrics(page);
    await page.getByTestId("sidecart-promo-input").fill("FIRST10", mobileForce);
    await page.getByTestId("sidecart-promo-apply").click(mobileForce);
    await page.waitForTimeout(400);
    await page.getByTestId("sidecart-checkout-cta").click(mobileForce);
    await page.waitForURL("**/checkout", { timeout: 12000 });
  });

  await captureStep("checkout", false, async () => {
    await resetInPageMetrics(page);
    await page.getByTestId("checkout-email").fill(`synthetic-${iteration}@example.com`);
    await page.getByTestId("checkout-name").fill(`Synthetic Runner ${iteration}`);
    await page.getByTestId("checkout-address-line1").fill("742 Specialty Roastery Way");
    await page.getByTestId("checkout-city").fill("Portland");
    await page.getByTestId("checkout-state").fill("OR");
    await page.getByTestId("checkout-postal-code").fill("97205");

    if (completeCheckout) {
      await page.getByTestId("checkout-submit").click();
      const confirmation = page.getByTestId("checkout-order-confirmation");
      await confirmation.waitFor({ state: "visible", timeout: 15000 });
      const bodyText = await confirmation.innerText();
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
    await page.getByTestId("promo-top-bar").waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
  });

  await captureStep("plp", true, async () => {
    await page.goto(storefrontUrl + "/shop", { waitUntil: "load" });
    await page.getByTestId("plp-filter-roast-light").click();
    await page.getByTestId("product-card").first().waitFor({ state: "visible", timeout: 10000 });
  });

  // Client-side SPA navigation PLP -> PDP; center + force-click handles v0 mobile sticky overlap
  await captureStep("pdp", false, async () => {
    await resetInPageMetrics(page);
    const firstCard = page.getByTestId("product-card").first().getByTestId("product-card-name");
    await firstCard.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await firstCard.click({ force: true });
    await page.waitForURL("**/products/**", { timeout: 12000 });
    await page.getByTestId("pdp-inventory-strip").waitFor({ state: "visible", timeout: 15000 }).catch(() => {});
    const addBtn = page.getByTestId("pdp-add-to-cart");
    await addBtn.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await addBtn.click({ force: true });
    await page.getByTestId("sidecart-drawer").waitFor({ state: "visible", timeout: 12000 });
  });

  // Invalid promo code (400 promo_invalid) + retired legacy promo VIPLEGACY (422 promo_expired in v1 / 500 in v0) + item removal
  await captureStep("sidecart", false, async () => {
    await resetInPageMetrics(page);
    await page.getByTestId("sidecart-promo-input").fill("INVALID99", { force: true });
    await page.getByTestId("sidecart-promo-apply").click({ force: true });
    await page.waitForTimeout(400);

    await page.getByTestId("sidecart-promo-input").fill("VIPLEGACY", { force: true });
    await page.getByTestId("sidecart-promo-apply").click({ force: true });
    await page.waitForTimeout(400);

    const removeControl = page.getByTestId("sidecart-item-remove").first();
    if (await removeControl.isVisible().catch(() => false)) {
      await removeControl.click({ force: true });
      await page.waitForTimeout(400);
    }
  });

  // Search: 1) realistic flavor-note query hitting zero results (ILIKE limitation -> search_zero_results)
  //         2) regex metacharacter query ("roast [light") — handled safely in v1 (white-screen JS crash in v0)
  await captureStep("search", true, async () => {
    await page.goto(storefrontUrl + "/search", { waitUntil: "load" });
    const input = page.getByTestId("search-input");
    await input.click();
    await input.pressSequentially("fruity", { delay: 30 });
    await page.getByTestId("search-empty-state").waitFor({ state: "visible", timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(300);

    await input.fill("roast [light");
    // Give RUM client a brief tick to flush the fatal JS error beacon to /api/rum
    await page.waitForTimeout(600);
  });

  // Checkout empty-bag state
  await captureStep("checkout", true, async () => {
    await page.goto(storefrontUrl + "/checkout", { waitUntil: "load" });
    await page.getByTestId("checkout-empty-state").waitFor({ state: "visible", timeout: 8000 }).catch(() => {});
  });

  return undefined;
}

export const SCENARIO_RUNNERS: Record<BrowserScenario, (ctx: ScenarioContext) => Promise<string | undefined>> = {
  "happy-path": runHappyPathScenario,
  "edge-cases": runEdgeCasesScenario,
};
