#!/usr/bin/env node
/**
 * Reproducible baseline snapshot & diff utility for lab-ecommerce-legacy (v0 -> v1).
 *
 * Zero external dependencies (Node.js 20+ ESM).
 *
 * Usage:
 *   node scripts/capture-baseline.mjs capture \
 *     --version v0 \
 *     --sim-url http://sim.2.31.228.185.sslip.io \
 *     --limit 2000 \
 *     --out docs/baseline/v0/snapshot.json
 *
 *   node scripts/capture-baseline.mjs diff \
 *     docs/baseline/v0/snapshot.json \
 *     docs/baseline/v1/snapshot.json
 */

import fs from "node:fs";
import path from "node:path";

const DEFAULT_SIM_URL = process.env.SIMULATOR_URL || "http://sim.2.31.228.185.sslip.io";

const SLO_TARGETS = {
  mobile_happy_path_success_rate_pct: { op: ">=", target: 99, unit: "%" },
  desktop_happy_path_success_rate_pct: { op: ">=", target: 99, unit: "%" },
  home_lcp_p75_ms: { op: "<=", target: 2500, unit: "ms" },
  plp_lcp_p75_ms: { op: "<=", target: 2500, unit: "ms" },
  pdp_lcp_p75_ms: { op: "<=", target: 2500, unit: "ms" },
  search_cls_p75: { op: "<=", target: 0.1, unit: "" },
  pdp_cls_p75: { op: "<=", target: 0.1, unit: "" },
  plp_inp_p75_ms: { op: "<=", target: 200, unit: "ms" },
  pdp_inp_p75_ms: { op: "<=", target: 200, unit: "ms" },
  journey_transfer_bytes_p75: { op: "<=", target: 1500000, unit: "bytes" },
  api_products_avg_bytes: { op: "<=", target: 25000, unit: "bytes" },
  api_products_p95_ms: { op: "<=", target: 100, unit: "ms" },
  api_search_p95_ms: { op: "<=", target: 150, unit: "ms" },
  api_5xx_count: { op: "==", target: 0, unit: "req" },
  rum_js_errors: { op: "==", target: 0, unit: "err" },
  rum_overlapping_search_fetches: { op: "==", target: 0, unit: "req" },
};

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const positional = [];
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = rest[i + 1];
      if (!next || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positional.push(token);
    }
  }
  return { command, positional, flags };
}

function round(value, decimals = 2) {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function summarize(values, decimals = 2) {
  const clean = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  if (clean.length === 0) return null;
  clean.sort((a, b) => a - b);
  const sum = clean.reduce((acc, v) => acc + v, 0);
  return {
    count: clean.length,
    min: round(clean[0], decimals),
    p50: round(percentile(clean, 50), decimals),
    p75: round(percentile(clean, 75), decimals),
    p95: round(percentile(clean, 95), decimals),
    max: round(clean[clean.length - 1], decimals),
    avg: round(sum / clean.length, decimals),
  };
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return res.json();
}

function aggregateBrowserRuns(runs) {
  const groups = new Map();

  const ensureGroup = (key, device, scenario) => {
    if (!groups.has(key)) {
      groups.set(key, {
        device,
        scenario,
        runs: 0,
        iterations_requested: 0,
        iterations_succeeded: 0,
        iterations_failed: 0,
        console_errors_total: 0,
        page_errors_total: 0,
        http_errors_total: 0,
        journey_duration_ms: [],
        transfer_bytes_per_journey: [],
        requests_per_journey: [],
        steps: new Map(),
        failure_reasons: new Map(),
      });
    }
    return groups.get(key);
  };

  const ensureStep = (group, stepName) => {
    if (!group.steps.has(stepName)) {
      group.steps.set(stepName, {
        duration_ms: [],
        ttfb_ms: [],
        lcp_ms: [],
        cls: [],
        inp_ms: [],
        transfer_bytes: [],
        request_count: [],
      });
    }
    return group.steps.get(stepName);
  };

  for (const run of runs) {
    const cfg = run.config || {};
    const s = run.summary || {};
    const device = s.device || cfg.device || "desktop";
    const scenario = s.scenario || cfg.scenario || "happy-path";
    const key = `${device}:${scenario}`;
    const g = ensureGroup(key, device, scenario);

    g.runs += 1;
    g.iterations_requested += s.iterations_requested || 0;
    g.iterations_succeeded += s.iterations_succeeded || 0;
    g.iterations_failed += s.iterations_failed || 0;

    const overall = s.overall || {};
    g.console_errors_total += overall.console_errors_total || 0;
    g.page_errors_total += overall.page_errors_total || 0;
    g.http_errors_total += overall.http_errors_total || 0;

    if (Array.isArray(s.iterations) && s.iterations.length > 0) {
      for (const iter of s.iterations) {
        const dur = typeof iter.total_duration_ms === "number" ? iter.total_duration_ms : iter.duration_ms;
        if (typeof dur === "number") g.journey_duration_ms.push(dur);
        if (iter.error) {
          const normalized = String(iter.error).split("\n")[0].slice(0, 140);
          g.failure_reasons.set(normalized, (g.failure_reasons.get(normalized) || 0) + 1);
        }
        const iterSteps = Array.isArray(iter.steps) ? iter.steps : [];
        let iterBytes = 0;
        let iterReqs = 0;
        for (const st of iterSteps) {
          if (!st || !st.step) continue;
          const bucket = ensureStep(g, st.step);
          if (typeof st.duration_ms === "number" && st.duration_ms > 0) bucket.duration_ms.push(st.duration_ms);
          if (typeof st.ttfb_ms === "number" && st.ttfb_ms > 0) bucket.ttfb_ms.push(st.ttfb_ms);
          if (typeof st.lcp_ms === "number" && st.lcp_ms > 0) bucket.lcp_ms.push(st.lcp_ms);
          if (typeof st.cls === "number" && st.cls >= 0) bucket.cls.push(st.cls);
          if (typeof st.inp_ms === "number" && st.inp_ms > 0) bucket.inp_ms.push(st.inp_ms);
          if (typeof st.transfer_bytes === "number" && st.transfer_bytes > 0) {
            bucket.transfer_bytes.push(st.transfer_bytes);
            iterBytes += st.transfer_bytes;
          }
          if (typeof st.request_count === "number" && st.request_count > 0) {
            bucket.request_count.push(st.request_count);
            iterReqs += st.request_count;
          }
        }
        if (iterBytes > 0) g.transfer_bytes_per_journey.push(iterBytes);
        if (iterReqs > 0) g.requests_per_journey.push(iterReqs);
      }
    } else {
      // Fallback to summary aggregates only where count > 0
      if (overall.journey_duration_ms?.count > 0) g.journey_duration_ms.push(overall.journey_duration_ms.p75);
      if (overall.transfer_bytes_per_journey?.count > 0) {
        g.transfer_bytes_per_journey.push(overall.transfer_bytes_per_journey.p75);
      }
      if (overall.requests_per_journey?.count > 0) g.requests_per_journey.push(overall.requests_per_journey.p75);

      for (const [stepName, st] of Object.entries(s.by_step || {})) {
        const bucket = ensureStep(g, stepName);
        for (const field of ["duration_ms", "ttfb_ms", "lcp_ms", "cls", "inp_ms", "transfer_bytes", "request_count"]) {
          if (st[field]?.count > 0 && typeof st[field].p75 === "number") {
            bucket[field].push(st[field].p75);
          }
        }
      }
    }
  }

  const profiles = {};
  for (const [key, g] of [...groups.entries()].sort()) {
    const totalIters = g.iterations_succeeded + g.iterations_failed;
    const byStep = {};
    for (const [stepName, st] of [...g.steps.entries()].sort()) {
      byStep[stepName] = {
        duration_ms: summarize(st.duration_ms, 1),
        ttfb_ms: summarize(st.ttfb_ms, 1),
        lcp_ms: summarize(st.lcp_ms, 1),
        cls: summarize(st.cls, 4),
        inp_ms: summarize(st.inp_ms, 1),
        transfer_bytes: summarize(st.transfer_bytes, 0),
        request_count: summarize(st.request_count, 1),
      };
    }

    profiles[key] = {
      device: g.device,
      scenario: g.scenario,
      runs: g.runs,
      iterations_requested: g.iterations_requested,
      iterations_succeeded: g.iterations_succeeded,
      iterations_failed: g.iterations_failed,
      success_rate_pct: totalIters > 0 ? round((100 * g.iterations_succeeded) / totalIters, 2) : null,
      errors: {
        console_errors_total: g.console_errors_total,
        page_errors_total: g.page_errors_total,
        http_errors_total: g.http_errors_total,
        top_failure_reasons: [...g.failure_reasons.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([reason, count]) => ({ reason, count })),
      },
      journey: {
        duration_ms: summarize(g.journey_duration_ms, 1),
        transfer_bytes: summarize(g.transfer_bytes_per_journey, 0),
        requests: summarize(g.requests_per_journey, 1),
      },
      by_step: byStep,
    };
  }

  const timestamps = runs.map((r) => r.created_at).filter(Boolean).sort();
  return {
    total_runs: runs.length,
    window_start: timestamps[0] || null,
    window_end: timestamps[timestamps.length - 1] || null,
    profiles,
  };
}

function aggregateApiRuns(runs) {
  const groups = new Map();

  for (const run of runs) {
    const cfg = run.config || {};
    const s = run.summary || {};
    const profile = s.profile || cfg.profile || "unknown";
    const anonymous = Boolean(s.anonymous ?? cfg.anonymous ?? false);
    const key = `${profile}:${anonymous ? "anonymous" : "authenticated"}`;

    if (!groups.has(key)) {
      groups.set(key, {
        profile,
        anonymous,
        runs: 0,
        requests_completed: 0,
        error_count: 0,
        total_bytes: 0,
        status_codes: {},
        p50s: [],
        p75s: [],
        p95s: [],
        throughput_rps: [],
        by_endpoint: new Map(),
      });
    }
    const g = groups.get(key);
    g.runs += 1;
    g.requests_completed += s.requests_completed || 0;
    g.error_count += s.error_count || 0;
    g.total_bytes += s.total_bytes || 0;
    if (typeof s.throughput_rps === "number") g.throughput_rps.push(s.throughput_rps);
    if (typeof s.latency_ms?.p50 === "number") g.p50s.push(s.latency_ms.p50);
    if (typeof s.latency_ms?.p75 === "number") g.p75s.push(s.latency_ms.p75);
    if (typeof s.latency_ms?.p95 === "number") g.p95s.push(s.latency_ms.p95);

    for (const [code, cnt] of Object.entries(s.status_codes || {})) {
      g.status_codes[code] = (g.status_codes[code] || 0) + cnt;
    }

    for (const [ep, epStats] of Object.entries(s.by_endpoint || {})) {
      if (!g.by_endpoint.has(ep)) {
        g.by_endpoint.set(ep, { count: 0, errors: 0, p50s: [], p95s: [] });
      }
      const target = g.by_endpoint.get(ep);
      target.count += epStats.count || 0;
      target.errors += epStats.errors || 0;
      if (typeof epStats.latency_ms?.p50 === "number") target.p50s.push(epStats.latency_ms.p50);
      if (typeof epStats.latency_ms?.p95 === "number") target.p95s.push(epStats.latency_ms.p95);
    }
  }

  const profiles = {};
  for (const [key, g] of [...groups.entries()].sort()) {
    const byEndpoint = {};
    for (const [ep, epData] of [...g.by_endpoint.entries()].sort()) {
      byEndpoint[ep] = {
        requests: epData.count,
        errors: epData.errors,
        run_p50_median_ms: summarize(epData.p50s, 1)?.p50 ?? null,
        run_p95_median_ms: summarize(epData.p95s, 1)?.p50 ?? null,
        run_p95_p95_ms: summarize(epData.p95s, 1)?.p95 ?? null,
      };
    }

    profiles[key] = {
      profile: g.profile,
      anonymous: g.anonymous,
      runs: g.runs,
      requests_completed: g.requests_completed,
      error_count: g.error_count,
      total_bytes: g.total_bytes,
      avg_bytes_per_request: g.requests_completed > 0 ? round(g.total_bytes / g.requests_completed, 1) : null,
      status_codes: g.status_codes,
      throughput_rps: summarize(g.throughput_rps, 2),
      run_latency_p50_ms: summarize(g.p50s, 1),
      run_latency_p75_ms: summarize(g.p75s, 1),
      run_latency_p95_ms: summarize(g.p95s, 1),
      by_endpoint: byEndpoint,
    };
  }

  const timestamps = runs.map((r) => r.created_at).filter(Boolean).sort();
  return {
    total_runs: runs.length,
    window_start: timestamps[0] || null,
    window_end: timestamps[timestamps.length - 1] || null,
    profiles,
  };
}

async function runCapture(flags) {
  const version = flags.version || "v0";
  const simUrl = (flags["sim-url"] || DEFAULT_SIM_URL).replace(/\/+$/, "");
  const limit = Number(flags.limit || 2000);
  const outPath = flags.out || `docs/baseline/${version}/snapshot.json`;

  const [browserExport, apiExport] = await Promise.all([
    fetchJson(`${simUrl}/api/runs/export?mode=browser&limit=${limit}`),
    fetchJson(`${simUrl}/api/runs/export?mode=api&limit=${limit}`),
  ]);

  let existing = {};
  const mergePath = flags.merge || (fs.existsSync(outPath) ? outPath : null);
  if (mergePath && fs.existsSync(mergePath)) {
    existing = JSON.parse(fs.readFileSync(mergePath, "utf8"));
  }

  const snapshot = {
    schema_version: "1.0.0",
    service_version: version,
    captured_at: new Date().toISOString(),
    source_simulator_url: simUrl,
    slo_targets: existing.slo_targets || SLO_TARGETS,
    traffic_simulator: {
      exported_at: browserExport.exported_at || new Date().toISOString(),
      app_version: browserExport.app_version || version,
      browser: aggregateBrowserRuns(browserExport.runs || []),
      api: aggregateApiRuns(apiExport.runs || []),
    },
    ...(existing.grafana_cloud ? { grafana_cloud: existing.grafana_cloud } : {}),
    ...(existing.wcag_audit ? { wcag_audit: existing.wcag_audit } : {}),
    ...(existing.methodology_caveats ? { methodology_caveats: existing.methodology_caveats } : {}),
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(snapshot, null, 2) + "\n", "utf8");
  console.log(`Captured ${version} snapshot -> ${outPath}`);
  console.log(
    `  browser runs: ${snapshot.traffic_simulator.browser.total_runs} (${snapshot.traffic_simulator.browser.window_start} .. ${snapshot.traffic_simulator.browser.window_end})`
  );
  console.log(
    `  api runs:     ${snapshot.traffic_simulator.api.total_runs} (${snapshot.traffic_simulator.api.window_start} .. ${snapshot.traffic_simulator.api.window_end})`
  );
}

function getMetricValue(snap, key) {
  const simB = snap.traffic_simulator?.browser?.profiles || {};
  const graf = snap.grafana_cloud || {};

  const map = {
    mobile_happy_path_success_rate_pct: simB["mobile:happy-path"]?.success_rate_pct,
    desktop_happy_path_success_rate_pct: simB["desktop:happy-path"]?.success_rate_pct,
    home_lcp_p75_ms: simB["desktop:happy-path"]?.by_step?.home?.lcp_ms?.p75,
    plp_lcp_p75_ms: simB["desktop:happy-path"]?.by_step?.plp?.lcp_ms?.p75,
    pdp_lcp_p75_ms: simB["desktop:happy-path"]?.by_step?.pdp?.lcp_ms?.p75,
    search_cls_p75: simB["desktop:happy-path"]?.by_step?.search?.cls?.p75,
    pdp_cls_p75: simB["desktop:happy-path"]?.by_step?.pdp?.cls?.p75,
    plp_inp_p75_ms: simB["desktop:happy-path"]?.by_step?.plp?.inp_ms?.p75,
    pdp_inp_p75_ms: simB["desktop:happy-path"]?.by_step?.pdp?.inp_ms?.p75,
    journey_transfer_bytes_p75: simB["desktop:happy-path"]?.journey?.transfer_bytes?.p75,
    api_products_avg_bytes: graf.api?.response_body_avg_bytes?.["GET /api/products"],
    api_products_p95_ms: graf.api?.latency_p95_ms?.["GET /api/products"],
    api_search_p95_ms: graf.api?.latency_p95_ms?.["GET /api/search"],
    api_5xx_count: graf.api?.status_counts?.["500"],
    rum_js_errors: graf.rum?.errors_7d?.["search:js"],
    rum_overlapping_search_fetches: graf.rum?.overlapping_fetches_7d?.search,
  };
  return map[key] ?? null;
}

function passesSlo(value, slo) {
  if (value === null || value === undefined || !slo) return null;
  if (slo.op === "<=") return value <= slo.target;
  if (slo.op === ">=") return value >= slo.target;
  if (slo.op === "==") return value === slo.target;
  return null;
}

function formatNum(value, unit) {
  if (value === null || value === undefined) return "n/a";
  if (unit === "bytes") return `${(value / 1024).toFixed(1)} KB`;
  if (unit === "ms") return `${Number(value).toLocaleString("en-US", { maximumFractionDigits: 1 })} ms`;
  if (unit === "%") return `${value}%`;
  return String(value);
}

function runDiff(positional) {
  if (positional.length < 2) {
    console.error("Usage: node scripts/capture-baseline.mjs diff <v0/snapshot.json> <v1/snapshot.json>");
    process.exit(1);
  }
  const [pathA, pathB] = positional;
  const a = JSON.parse(fs.readFileSync(pathA, "utf8"));
  const b = JSON.parse(fs.readFileSync(pathB, "utf8"));

  const verA = a.service_version || "baseline-A";
  const verB = b.service_version || "baseline-B";
  const slos = b.slo_targets || a.slo_targets || SLO_TARGETS;

  const lines = [
    `## Baseline Comparison: \`${verA}\` vs \`${verB}\``,
    "",
    `| Metric | ${verA} | ${verB} | Delta | SLO Target | ${verB} Status |`,
    "| --- | ---: | ---: | ---: | ---: | :---: |",
  ];

  for (const [key, slo] of Object.entries(slos)) {
    const valA = getMetricValue(a, key);
    const valB = getMetricValue(b, key);
    let deltaStr = "n/a";
    if (typeof valA === "number" && typeof valB === "number") {
      const diff = valB - valA;
      const pct = valA !== 0 ? ` (${diff >= 0 ? "+" : ""}${((diff / valA) * 100).toFixed(1)}%)` : "";
      const sign = diff > 0 ? "+" : "";
      deltaStr = `${sign}${round(diff, 3)}${pct}`;
    }
    const passB = passesSlo(valB, slo);
    const status = passB === null ? "⚪ N/A" : passB ? "🟢 PASS" : "🔴 FAIL";
    lines.push(
      `| \`${key}\` | ${formatNum(valA, slo.unit)} | ${formatNum(valB, slo.unit)} | ${deltaStr} | ${slo.op} ${formatNum(slo.target, slo.unit)} | ${status} |`
    );
  }

  console.log(lines.join("\n"));
}

async function main() {
  const { command, positional, flags } = parseArgs(process.argv.slice(2));
  if (command === "capture") {
    await runCapture(flags);
    return;
  }
  if (command === "diff") {
    runDiff(positional);
    return;
  }
  console.log(
    [
      "Usage:",
      "  node scripts/capture-baseline.mjs capture [--version v0] [--sim-url URL] [--limit 2000] [--out PATH] [--merge PATH]",
      "  node scripts/capture-baseline.mjs diff <snapshotA.json> <snapshotB.json>",
    ].join("\n")
  );
  process.exit(command ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
