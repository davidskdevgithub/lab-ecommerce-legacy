import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ALLOWED_EXP_ACTIVES,
  ALLOWED_EXP_MODES,
  ALLOWED_EXP_VARIANTS,
  EXP_COOKIE_MAX_AGE_SECONDS,
  constantTimeEqual,
  fnv1a32,
  formatScopedExpCookie,
  normalizeExpActive,
  normalizeExpMode,
  normalizeExpVariant,
  parseScopedExpCookie,
  readClientExpVariant,
  resolveExperimentVariant,
} from "./experiments.ts";

describe("experiments — closed allowlist normalizers & scoped cookies", () => {
  it("normalizes EXP_ACTIVE to closed allowlist or none", () => {
    assert.deepEqual([...ALLOWED_EXP_ACTIVES], ["none", "pdp_rsc", "cwv_v1", "search_v1"]);
    assert.equal(normalizeExpActive("pdp_rsc"), "pdp_rsc");
    assert.equal(normalizeExpActive("  CWV_V1 "), "cwv_v1");
    assert.equal(normalizeExpActive("search_v1"), "search_v1");
    assert.equal(normalizeExpActive("evil_experiment"), "none");
    assert.equal(normalizeExpActive(undefined), "none");
  });

  it("normalizes EXP_MODE to closed allowlist or control", () => {
    assert.deepEqual([...ALLOWED_EXP_MODES], ["control", "ab", "treatment"]);
    assert.equal(normalizeExpMode("ab"), "ab");
    assert.equal(normalizeExpMode(" TREATMENT "), "treatment");
    assert.equal(normalizeExpMode("invalid"), "control");
    assert.equal(normalizeExpMode(null), "control");
  });

  it("normalizes exp_variant to closed allowlist or none", () => {
    assert.deepEqual([...ALLOWED_EXP_VARIANTS], ["none", "control", "treatment"]);
    assert.equal(normalizeExpVariant("control"), "control");
    assert.equal(normalizeExpVariant("Treatment"), "treatment");
    assert.equal(normalizeExpVariant("none"), "none");
    assert.equal(normalizeExpVariant("evil_high_card"), "none");
    assert.equal(normalizeExpVariant(123), "none");
  });

  it("formats and parses scoped <expActive>:<variant> and legacy <variant> cookies", () => {
    assert.equal(formatScopedExpCookie("pdp_rsc", "treatment"), "pdp_rsc:treatment");
    assert.deepEqual(parseScopedExpCookie("pdp_rsc:treatment"), {
      expActive: "pdp_rsc",
      variant: "treatment",
    });
    assert.deepEqual(parseScopedExpCookie("control"), {
      expActive: null,
      variant: "control",
    });
    assert.deepEqual(parseScopedExpCookie("unknown_exp:treatment"), {
      expActive: null,
      variant: "none",
    });
    assert.deepEqual(parseScopedExpCookie("pdp_rsc:evil"), {
      expActive: null,
      variant: "none",
    });
  });
});

describe("experiments — fnv1a32 determinism and 50/50 split sanity", () => {
  it("matches standard 32-bit FNV-1a vectors and is deterministic", () => {
    assert.equal(fnv1a32(""), 0x811c9dc5);
    assert.equal(fnv1a32("a"), 0xe40c292c);
    assert.equal(fnv1a32("foobar"), 0xbf9cf968);
    assert.equal(fnv1a32("sid-123:pdp_rsc"), fnv1a32("sid-123:pdp_rsc"));
  });

  it("splits 1,000 synthetic session IDs within ~45%-55% treatment", () => {
    let treatmentCount = 0;
    const total = 1000;
    for (let i = 0; i < total; i += 1) {
      const sid = `synth-session-${i.toString(16).padStart(4, "0")}`;
      if (fnv1a32(`${sid}:pdp_rsc`) % 100 < 50) {
        treatmentCount += 1;
      }
    }
    assert.ok(
      treatmentCount >= 450 && treatmentCount <= 550,
      `expected 450..550 treatment assignments, got ${treatmentCount}`
    );
  });
});

describe("experiments — constantTimeEqual edge cases", () => {
  it("handles exact matches, mismatches, empty strings, and UTF-8 bytes", () => {
    assert.equal(constantTimeEqual("secret-key-123", "secret-key-123"), true);
    assert.equal(constantTimeEqual("secret-key-123", "secret-key-124"), false);
    assert.equal(constantTimeEqual("short", "longer-string"), false);
    assert.equal(constantTimeEqual("", ""), false);
    assert.equal(constantTimeEqual("key", ""), false);
    assert.equal(constantTimeEqual("", "key"), false);
    assert.equal(constantTimeEqual("café-🔑", "café-🔑"), true);
    assert.equal(constantTimeEqual("café-🔑", "cafe-🔑"), false);
  });
});

describe("experiments — resolveExperimentVariant precedence (ADR 0002 §2)", () => {
  it("returns none and clears stale cookie when EXP_ACTIVE=none", () => {
    const withStaleCookie = resolveExperimentVariant({
      expActive: "none",
      expMode: "treatment",
      headerVariant: "treatment",
      cookieVariant: "pdp_rsc:control",
      syntheticKeyHeader: "k",
      expectedSyntheticKey: "k",
      deployEnv: "production",
      nodeEnv: "production",
    });
    assert.equal(withStaleCookie.variant, "none");
    assert.equal(withStaleCookie.shouldClearVariantCookie, true);
    assert.equal(withStaleCookie.shouldSetVariantCookie, false);
    assert.equal(withStaleCookie.cookieValueToSet, null);
    assert.equal(withStaleCookie.sidToSet, null);
    assert.equal(withStaleCookie.source, "inactive");

    const withoutCookie = resolveExperimentVariant({
      expActive: "none",
      expMode: "ab",
      cookieVariant: "",
    });
    assert.equal(withoutCookie.variant, "none");
    assert.equal(withoutCookie.shouldClearVariantCookie, false);
  });

  it("B2(a): dark launch (EXP_MODE=control) does NOT write cookie so opening EXP_MODE=ab buckets via hash_bucket", () => {
    const darkLaunch = resolveExperimentVariant({
      expActive: "pdp_rsc",
      expMode: "control",
      headerVariant: "treatment",
      cookieVariant: "",
      syntheticKeyHeader: "secret",
      expectedSyntheticKey: "secret",
      deployEnv: "production",
      nodeEnv: "production",
    });
    assert.equal(darkLaunch.variant, "control");
    assert.equal(darkLaunch.shouldSetVariantCookie, false);
    assert.equal(darkLaunch.shouldClearVariantCookie, false);
    assert.equal(darkLaunch.cookieValueToSet, null);
    assert.equal(darkLaunch.sidToSet, null);
    assert.equal(darkLaunch.source, "forced_mode");

    // When EXP_MODE=ab opens, returning visitor has no pinned cookie and gets hash-bucketed
    const abOpen = resolveExperimentVariant({
      expActive: "pdp_rsc",
      expMode: "ab",
      cookieVariant: "",
      deployEnv: "production",
      nodeEnv: "production",
      generateSid: () => "visitor-dark-launch-01",
    });
    const expected = fnv1a32("visitor-dark-launch-01:pdp_rsc") % 100 < 50 ? "treatment" : "control";
    assert.equal(abOpen.source, "hash_bucket");
    assert.equal(abOpen.variant, expected);
    assert.equal(abOpen.cookieValueToSet, `pdp_rsc:${expected}`);
    assert.equal(abOpen.shouldSetVariantCookie, true);
    assert.equal(abOpen.sidToSet, "visitor-dark-launch-01");
  });

  it("B2(a): kill-switch (ab -> control -> ab) preserves original visitor cookie and arm", () => {
    const duringKillSwitch = resolveExperimentVariant({
      expActive: "pdp_rsc",
      expMode: "control",
      cookieVariant: "pdp_rsc:treatment",
      cookieSid: "sid-abc",
      deployEnv: "production",
      nodeEnv: "production",
    });
    assert.equal(duringKillSwitch.variant, "control");
    assert.equal(duringKillSwitch.shouldSetVariantCookie, false);
    assert.equal(duringKillSwitch.shouldClearVariantCookie, false);
    assert.equal(duringKillSwitch.cookieValueToSet, null);
    assert.equal(duringKillSwitch.source, "forced_mode");

    // Resuming ab sees the untouched pdp_rsc:treatment cookie
    const resumedAb = resolveExperimentVariant({
      expActive: "pdp_rsc",
      expMode: "ab",
      cookieVariant: "pdp_rsc:treatment",
      cookieSid: "sid-abc",
      deployEnv: "production",
      nodeEnv: "production",
    });
    assert.equal(resumedAb.variant, "treatment");
    assert.equal(resumedAb.source, "sticky_cookie");
    assert.equal(resumedAb.shouldSetVariantCookie, false);
  });

  it("B2(b): switching EXP_ACTIVE (pdp_rsc -> cwv_v1) ignores stale pdp_rsc cookie and re-hashes with cwv_v1", () => {
    const nextExperiment = resolveExperimentVariant({
      expActive: "cwv_v1",
      expMode: "ab",
      cookieVariant: "pdp_rsc:treatment",
      cookieSid: "sid-transition-99",
      deployEnv: "production",
      nodeEnv: "production",
    });
    const expected = fnv1a32("sid-transition-99:cwv_v1") % 100 < 50 ? "treatment" : "control";
    assert.equal(nextExperiment.source, "hash_bucket");
    assert.equal(nextExperiment.variant, expected);
    assert.equal(nextExperiment.cookieValueToSet, `cwv_v1:${expected}`);
    assert.equal(nextExperiment.shouldSetVariantCookie, true);
    assert.equal(nextExperiment.sidToSet, "sid-transition-99");
  });

  it("honors x-exp-variant override in ab mode when synthetic key is valid or non-prod local/ci", () => {
    const syntheticOverride = resolveExperimentVariant({
      expActive: "pdp_rsc",
      expMode: "ab",
      headerVariant: "treatment",
      cookieVariant: "pdp_rsc:control",
      syntheticKeyHeader: "top-secret-key",
      expectedSyntheticKey: "top-secret-key",
      deployEnv: "production",
      nodeEnv: "production",
    });
    assert.equal(syntheticOverride.variant, "treatment");
    assert.equal(syntheticOverride.shouldSetVariantCookie, true);
    assert.equal(syntheticOverride.cookieValueToSet, "pdp_rsc:treatment");
    assert.equal(syntheticOverride.sidToSet, null);
    assert.equal(syntheticOverride.source, "override_header");

    const localDevOverride = resolveExperimentVariant({
      expActive: "cwv_v1",
      expMode: "ab",
      headerVariant: "control",
      deployEnv: "local",
      nodeEnv: "development",
    });
    assert.equal(localDevOverride.variant, "control");
    assert.equal(localDevOverride.cookieValueToSet, "cwv_v1:control");
    assert.equal(localDevOverride.shouldSetVariantCookie, true);
    assert.equal(localDevOverride.source, "override_header");

    const ciTestOverride = resolveExperimentVariant({
      expActive: "cwv_v1",
      expMode: "ab",
      headerVariant: "treatment",
      deployEnv: "ci",
      nodeEnv: "test",
    });
    assert.equal(ciTestOverride.variant, "treatment");
    assert.equal(ciTestOverride.cookieValueToSet, "cwv_v1:treatment");
    assert.equal(ciTestOverride.source, "override_header");
  });

  it("B3: does NOT honor override header when NODE_ENV=production & DEPLOY_ENV=local without valid synthetic key", () => {
    const blockedProdLocal = resolveExperimentVariant({
      expActive: "pdp_rsc",
      expMode: "ab",
      headerVariant: "treatment",
      cookieVariant: "pdp_rsc:control",
      syntheticKeyHeader: "",
      expectedSyntheticKey: "real-prod-key",
      deployEnv: "local",
      nodeEnv: "production",
    });
    assert.equal(blockedProdLocal.variant, "control");
    assert.equal(blockedProdLocal.source, "sticky_cookie");
    assert.equal(blockedProdLocal.shouldSetVariantCookie, false);

    // Without cookie, still falls through to hash_bucket rather than trusting header
    const blockedProdLocalHash = resolveExperimentVariant({
      expActive: "pdp_rsc",
      expMode: "ab",
      headerVariant: "treatment",
      deployEnv: "local",
      nodeEnv: "production",
      generateSid: () => "sid-b3-guard",
    });
    const expected = fnv1a32("sid-b3-guard:pdp_rsc") % 100 < 50 ? "treatment" : "control";
    assert.equal(blockedProdLocalHash.source, "hash_bucket");
    assert.equal(blockedProdLocalHash.variant, expected);
  });

  it("ignores untrusted x-exp-variant header in production and falls back to sticky cookie or hash", () => {
    const sticky = resolveExperimentVariant({
      expActive: "pdp_rsc",
      expMode: "ab",
      headerVariant: "treatment",
      cookieVariant: "pdp_rsc:control",
      syntheticKeyHeader: "wrong-key",
      expectedSyntheticKey: "real-key",
      deployEnv: "production",
      nodeEnv: "production",
    });
    assert.equal(sticky.variant, "control");
    assert.equal(sticky.shouldSetVariantCookie, false);
    assert.equal(sticky.sidToSet, null);
    assert.equal(sticky.source, "sticky_cookie");

    const hashed = resolveExperimentVariant({
      expActive: "pdp_rsc",
      expMode: "ab",
      headerVariant: "treatment",
      syntheticKeyHeader: "",
      expectedSyntheticKey: "real-key",
      deployEnv: "production",
      nodeEnv: "production",
      generateSid: () => "fixed-sid-001",
    });
    const expected = fnv1a32("fixed-sid-001:pdp_rsc") % 100 < 50 ? "treatment" : "control";
    assert.equal(hashed.variant, expected);
    assert.equal(hashed.cookieValueToSet, `pdp_rsc:${expected}`);
    assert.equal(hashed.shouldSetVariantCookie, true);
    assert.equal(hashed.sidToSet, "fixed-sid-001");
    assert.equal(hashed.source, "hash_bucket");
    assert.equal(EXP_COOKIE_MAX_AGE_SECONDS, 604800);
  });
});

describe("experiments — readClientExpVariant", () => {
  it("prioritizes window.__STOREFRONT_EXP_VARIANT__ over document.cookie", () => {
    assert.equal(
      readClientExpVariant(
        { __STOREFRONT_EXP_VARIANT__: "treatment" },
        { cookie: "foo=1; exp_variant=pdp_rsc:control; bar=2" }
      ),
      "treatment"
    );
    assert.equal(
      readClientExpVariant(
        { __STOREFRONT_EXP_VARIANT__: "none" },
        { cookie: "exp_variant=pdp_rsc:treatment" }
      ),
      "none"
    );
  });

  it("parses both scoped <expActive>:<variant> and legacy <variant> cookies when window global is missing", () => {
    assert.equal(
      readClientExpVariant({}, { cookie: "a=1; exp_variant=pdp_rsc:treatment; b=2" }),
      "treatment"
    );
    assert.equal(
      readClientExpVariant({}, { cookie: "a=1; exp_variant=pdp_rsc%3Atreatment; b=2" }),
      "treatment"
    );
    assert.equal(
      readClientExpVariant({}, { cookie: "a=1; exp_variant=control; b=2" }),
      "control"
    );
    assert.equal(
      readClientExpVariant(
        { __STOREFRONT_EXP_VARIANT__: "evil_value" },
        { cookie: "exp_variant=cwv_v1:treatment" }
      ),
      "treatment"
    );
  });

  it("returns none when values are missing, invalid, or in SSR", () => {
    assert.equal(readClientExpVariant(undefined, undefined), "none");
    assert.equal(readClientExpVariant({}, { cookie: "exp_variant=invalid" }), "none");
    assert.equal(readClientExpVariant({}, { cookie: "exp_variant=unknown_exp:treatment" }), "none");
    assert.equal(readClientExpVariant({}, { cookie: "other=control" }), "none");
  });
});
