# ADR 0001: End-to-End Observability Architecture (80% Frontend / 20% Backend)

- **Status:** Accepted
- **Date:** 2026-12-23
- **Scope:** `lab-ecommerce-legacy` (`v0` baseline in production on Hetzner 4 GB VPS via Coolify)

---

## Context

`lab-ecommerce-legacy` (`v0`) runs a realistic specialty-coffee DTC e-commerce stack in production on a single **4 GB RAM Hetzner VPS** managed by Coolify Docker Compose:

- `postgres` (`mem_limit: 512m`)
- `api` — Go 1.25 stdlib (`mem_limit: 256m`)
- `storefront` — Next.js 15 / React 19 (`mem_limit: 768m`)
- `traffic-simulator` — Bun + Hono + Playwright Chromium (`mem_limit: 1536m`, `shm_size: 512m`)

Five Coolify Scheduled Tasks generate 24/7 synthetic traffic (API mixed bursts, full Playwright 4G + CPU 4x journeys, daily morning rush bursts, and synthetic cleanup). While resting memory across the 4 containers is ~180 MiB, Chromium journeys spike RAM significantly, and the OS, Docker daemon, and Coolify/Traefik consume ~400–600 MiB.

We need production-grade observability that:
1. Keeps **Frontend Architecture & Web Performance (80%)** as the centerpiece (Core Web Vitals with attribution, LCP sub-parts, hydration/main-thread blocking, browser-to-backend data-fetching waterfalls, and e-commerce funnel conversion), while **Backend & Infra (20%)** closes the distributed trace through Go HTTP and PostgreSQL N+1 queries.
2. Preserves the **integrity of the `v0` baseline** — zero accidental fixes and zero measurable CWV/payload distortion introduced by instrumentation.
3. Fits safely inside the **4 GB VPS RAM budget** without OOM risk during `morning-rush-browser-bulk`.
4. Provides durable baseline history to compare `v0` against future modernization phases.

---

## Decisions

### 1. OpenTelemetry Collector (`otel-collector-contrib`) on VPS → Grafana Cloud Free Tier
- **Choice:** Run a single `otel-collector-contrib` container (`mem_limit: 192m`, `GOMEMLIMIT=150MiB`, `memory_limiter` at `140 MiB`) on the internal Docker network, receiving OTLP/HTTP (`:4318`) from all services and scraping `hostmetrics`, `docker_stats`, and `postgresql`. Export compressed batches over HTTPS to **Grafana Cloud Free Tier** (Mimir for metrics, Tempo for traces, Loki for logs).
- **Alternatives rejected:**
  - *Self-hosted 3-pillar stack (Prometheus/VictoriaMetrics + Loki + Tempo + Grafana) on the same 4 GB VPS:* consumes ~750 MiB–1.2 GiB at rest/load, competing directly with Chromium bursts and creating high OOM risk while also requiring public dashboard auth and TSDB storage management.
  - *Self-hosted metrics-only (VictoriaMetrics + Grafana):* fits (~300–400 MiB), but loses distributed traces and correlated logs — sacrificing visibility into the PDP 5-step `useEffect` waterfall and Go/Postgres N+1 queries.
- **Why this wins:** Separates the lightweight collection plane (~80–120 MiB) from storage/querying, keeps all application code 100% vendor-neutral (standard OTLP — switching to Datadog, Honeycomb, SigNoz, or a dedicated self-hosted VPS changes only the Collector `exporters:` block), and exposes zero observability ports to the public internet.

### 2. First-Party RUM Gateway (`web-vitals/attribution` → `POST /api/rum` → OTLP)
- **Choice:** Collect browser RUM with Google's `web-vitals/attribution` (~3 KB gzipped), `PerformanceObserver` for Long Animation Frames (`long-animation-frame` with `longtask` fallback), hydration timing, global JS errors, e-commerce funnel events, and W3C `traceparent` injection in `clientApiFetch`. Ship non-blocking batches via `navigator.sendBeacon("/api/rum")` to a first-party Next.js gateway that validates, rate-limits, strips PII, tags `traffic.type=synthetic|real` server-side, and forwards cumulative OTel metrics, browser spans, and attribution logs to `otel-collector`.
- **Alternatives rejected:**
  - *Grafana Faro Web SDK:* rich turnkey UI, but adds ~35–55 KB to the browser bundle (distorting `v0` transfer/CWV baselines), introduces a Grafana-specific ingest protocol, and is more susceptible to ad-blockers.
  - *Exposing `otel-collector:4318` directly to the internet:* unnecessary public attack surface and no centralized cardinality/PII enforcement.
- **Why this wins:** Preserves `v0` baseline fidelity (~3 KB), gives full LCP 4-subpart + CLS/INP DOM target attribution, defeats ad-blockers, enforces zero-PII and strict allowlists at the edge, and renders the PDP 5-step client waterfall + Search overlapping fetches inside Tempo correlated all the way to Go + PostgreSQL.

### 3. Strict Cardinality Discipline (Metrics vs. Traces/Logs)
- **Choice:** Restrict metric labels to closed, low-cardinality enums (`route.template` ∈ `{home, plp, search, pdp, checkout, other}`, `traffic.type` ∈ `{real, synthetic}`, `cwv.rating`, `device.class`, normalized `http.route` via Go `r.Pattern`, `service.version`). Route high-cardinality context (full paths, product slugs, sanitized DOM target selectors, error messages, SQL statements, `run.id`) strictly to **Traces (Tempo)** and **Logs (Loki)**.
- **Result:** Keeps total active series around ~900–1,600 (well within Grafana Cloud's 10,000-series Free Tier limit and healthy for any commercial metrics backend).

### 4. Observer Independence: SQLite (`bun:sqlite`) for `traffic-simulator` Persistence
- **Choice:** Persist synthetic run history in a dedicated Docker volume (`simulator_data:/data/simulator.db`, WAL mode, up to 2,000 runs) behind a runtime-agnostic `RunStore` interface, plus `GET /api/runs/export` for long-term baseline snapshots beyond Grafana Cloud's 14-day retention.
- **Alternative rejected:** Storing runs in the existing e-commerce `postgres` instance (`coffee_legacy`).
- **Why this wins:** The measurement tool must remain independent from the system under test — if PostgreSQL saturates or fails during a burst test, the simulator still records the failed run without sharing `max_connections` or business DB credentials.

---

## Consequences

- **Positive:**
  - Full 3-pillar correlation (`RUM / Synthetic CWV` → `Browser Waterfall` → `Next.js SSR` → `Go API` → `PostgreSQL N+1` → `Structured Logs`) with ~110–160 MiB RAM overhead.
  - Explicit `service.version=v0` tagging and exportable SQLite baselines enable rigorous before/after comparisons when future modernization work begins.
  - Local development works out of the box via `docker-compose.override.yml` (`debug` exporter) with zero cloud credentials required.
- **Trade-offs:**
  - Grafana Cloud Free Tier retains raw metrics/traces/logs for 14 days (mitigated by SQLite persistence and JSON baseline exports).
  - First-party RUM dashboards are maintained as code (`infra/observability/dashboards/`) rather than using a proprietary SaaS RUM UI.
