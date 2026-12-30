import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getDeviceClass } from "./client.js";

describe("RUM getDeviceClass — mobile viewport detection", () => {
  it("classifies nominal 390px mobile viewport as mobile", () => {
    assert.equal(getDeviceClass({ innerWidth: 390, visualViewport: { width: 390 } }), "mobile");
  });

  it("classifies as mobile when visualViewport.width < 768 even if layout innerWidth expanded", () => {
    assert.equal(getDeviceClass({ innerWidth: 980, visualViewport: { width: 390 } }), "mobile");
  });

  it("falls back to innerWidth when visualViewport is unavailable", () => {
    assert.equal(getDeviceClass({ innerWidth: 767 }), "mobile");
    assert.equal(getDeviceClass({ innerWidth: 768 }), "desktop");
  });

  it("classifies 768px+ viewports and SSR (undefined window) as desktop", () => {
    assert.equal(getDeviceClass({ innerWidth: 768, visualViewport: { width: 768 } }), "desktop");
    assert.equal(getDeviceClass({ innerWidth: 1366, visualViewport: { width: 1366 } }), "desktop");
    assert.equal(getDeviceClass(undefined), "desktop");
  });
});
