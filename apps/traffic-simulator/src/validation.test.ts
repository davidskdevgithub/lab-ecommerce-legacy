import { describe, expect, it } from "bun:test";
import { isSameOrigin, validateRunRequest } from "./validation.ts";
import type { CreateRunRequest, SimulatorConfig } from "./types.ts";

const CFG: SimulatorConfig = {
  port: 3001,
  storefrontUrl: "http://storefront:3000",
  apiUrl: "http://api:8080",
  syntheticTrafficKey: "test-key",
  maxBrowserConcurrency: 1,
};

describe("validateRunRequest — input bounds & SSRF guard", () => {
  it("accepts valid browser and api requests including new options", () => {
    expect(
      validateRunRequest(
        {
          mode: "browser",
          browser: {
            iterations: 2,
            concurrency: 1,
            networkProfile: "4g",
            cpuSlowdownRate: 4,
            device: "mobile",
            scenario: "edge-cases",
            expVariant: "ab",
            storefrontUrl: "http://storefront:3000",
          },
        },
        CFG
      )
    ).toBeNull();

    expect(
      validateRunRequest(
        {
          mode: "api",
          api: {
            requests: 50,
            concurrency: 10,
            profile: "catalog",
            anonymous: true,
            expVariant: "treatment",
            apiUrl: "http://api:8080",
          },
        },
        CFG
      )
    ).toBeNull();
  });

  it("rejects invalid mode, non-integer counts, and out-of-range parameters", () => {
    expect(validateRunRequest({ mode: "invalid" } as unknown as CreateRunRequest, CFG)).not.toBeNull();
    expect(
      validateRunRequest({ mode: "browser", browser: { iterations: "abc" as unknown as number } }, CFG)
    ).not.toBeNull();
    expect(
      validateRunRequest({ mode: "browser", browser: { iterations: 25 } }, CFG)
    ).not.toBeNull();
    expect(
      validateRunRequest({ mode: "browser", browser: { device: "tablet" as never } }, CFG)
    ).not.toBeNull();
    expect(
      validateRunRequest({ mode: "api", api: { requests: 0 } }, CFG)
    ).not.toBeNull();
    expect(
      validateRunRequest({ mode: "api", api: { anonymous: "yes" as unknown as boolean } }, CFG)
    ).not.toBeNull();
    expect(
      validateRunRequest({ mode: "browser", browser: { expVariant: "canary" as never } }, CFG)
    ).toContain("browser.expVariant");
    expect(
      validateRunRequest({ mode: "api", api: { expVariant: "50_50" as never } }, CFG)
    ).toContain("api.expVariant");
  });

  it("blocks SSRF / synthetic key exfiltration to external origins", () => {
    expect(isSameOrigin("http://storefront:3000/shop", CFG.storefrontUrl)).toBe(true);
    expect(isSameOrigin("https://evil.example.com", CFG.storefrontUrl)).toBe(false);

    expect(
      validateRunRequest(
        { mode: "browser", browser: { storefrontUrl: "https://evil.example.com" } },
        CFG
      )
    ).toContain("storefront origin");

    expect(
      validateRunRequest(
        { mode: "api", api: { apiUrl: "https://evil.example.com" } },
        CFG
      )
    ).toContain("API origin");
  });
});
