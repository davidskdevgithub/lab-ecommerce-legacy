# Observability Setup & Grafana Cloud Connection Guide

This directory contains the OpenTelemetry Collector configurations and Grafana Dashboards as Code for `lab-ecommerce-legacy`.

## Contents

- [`Dockerfile`](./Dockerfile) — Pinned `otel/opentelemetry-collector-contrib` image bundling cloud & local configs.
- [`otel-collector-config.yaml`](./otel-collector-config.yaml) — Production pipeline shipping OTLP metrics, traces, logs, plus `hostmetrics`, `docker_stats`, and `postgresql` metrics to Grafana Cloud.
- [`otel-collector-local.yaml`](./otel-collector-local.yaml) — Local development pipeline using the `debug` exporter (loaded automatically by `docker-compose.override.yml`; no cloud credentials needed).
- [`dashboards/`](./dashboards/) — Three versioned Grafana dashboards ready to import:
  1. `01-storefront-experience-cwv.json` — **80% Frontend Centerpiece:** Good CWV SLI %, p75 LCP/INP/CLS/TTFB (RUM vs. Synthetic), LCP 4 sub-parts breakdown, CLS/INP DOM target attribution logs, hydration & Long Tasks, e-commerce funnel, and frontend errors.
  2. `02-e2e-waterfall-api-db.json` — **20% Backend & E2E Traces:** Go API RED metrics, response payload bytes (`/api/products` ~124 KB), SQL N+1 trace exploration, Postgres pool/cache metrics, rate limits (`429`), and synthetic vs. real traffic split.
  3. `03-vps-infra-synthetic-health.json` — **VPS 4 GB & Scheduled Jobs:** Container RAM/CPU against Compose limits, host memory/load, Postgres connections, and synthetic run outcomes.

---

## Connecting Grafana Cloud Free Tier (5 minutes)

1. Create a free account at [grafana.com](https://grafana.com/) (no credit card required).
2. In your Grafana Cloud Portal, open **Connections → Add new connection → OpenTelemetry (OTLP)** (or **OpenTelemetry** under **Details** in the Stack Portal).
3. Generate an API Token with `metrics:write`, `logs:write`, and `traces:write`.
4. Copy the two values Grafana provides:
   - **OTLP Endpoint**, e.g. `https://otlp-gateway-prod-us-east-0.grafana.net/otlp` — the region in the hostname is your stack's own (e.g. `prod-sa-east-1`). Copy the base value only, **do not** append `/v1/traces` (the `otlphttp` exporter adds the signal paths itself).
   - **Basic Auth header value** (Base64 of `<InstanceID>:<APIToken>` — the string *after* `Basic `).

   > **Base64 gotchas.** The config already sends `Authorization: "Basic ${env:GRAFANA_OTLP_BASIC_AUTH}"`, so paste only the Base64 payload — never the `Basic ` prefix. Generate it without line wrapping, otherwise auth fails with a bare `401` and nothing but a `warn`-level collector log:
   > ```bash
   > printf '%s' '<InstanceID>:<APIToken>' | base64      # macOS
   > printf '%s' '<InstanceID>:<APIToken>' | base64 -w0   # Linux
   > ```
5. In **Coolify → `lab-ecommerce-legacy-v0` → Environment Variables**, add:
   ```env
   APP_VERSION=v0
   DEPLOY_ENV=production
   OTEL_COLLECTOR_CONFIG=/etc/otelcol-contrib/config-cloud.yaml
   GRAFANA_OTLP_ENDPOINT=https://otlp-gateway-prod-us-east-0.grafana.net/otlp
   GRAFANA_OTLP_BASIC_AUTH=<base64(instance_id:api_token)>
   ```
6. Redeploy the Docker Compose stack in Coolify.

   Verify from the VPS: `docker compose logs otel-collector`. The collector runs at `level: warn`, so **silence means success**; `401` / `unauthorized` points at a bad token or a duplicated `Basic ` prefix. Then check **Drilldown → Metrics** for `rum.cwv.lcp_ms` and **Traces** for `storefront-ssr`.

   > Note: `docker-compose.override.yml` forces `config-local.yaml` and never contacts Grafana Cloud, so this validation only works on the deployed stack.
7. In Grafana Cloud, go to **Dashboards → New → Import** and upload each JSON file from `infra/observability/dashboards/`. Select your stack's **Prometheus (Mimir)** and **Loki** datasources when prompted (the dashboards declare them as `${DS_PROMETHEUS}` / `${DS_LOKI}` inputs).

   > **Expected empty panels.** `p75 INP` and `p75 CLS` stay empty on synthetic-only traffic: INP needs a real user interaction and CLS a real layout shift, and neither is produced by the Playwright runner (which closes the browser context without running the page's unload sequence, so the final RUM beacon never ships). They fill in as soon as real users browse the storefront. The synthetic side of those panels comes from `synthetic_browser_step_inp_ms` instead.

### If you go through the in-app "OpenTelemetry setup" wizard

The portal wizard has four steps and exists to *generate* a collector config for you. This repo already ships one, so you only harvest two values from it. What each step actually asks:

1. **Choose your infrastructure** → **Linux**. The `otel-collector` runs as a container on the 4 GB VPS via Docker Compose/Coolify. Not Kubernetes; *Serverless / Other* targets Lambda, Cloud Run, etc.
2. **Choose your method** → **Minimal setup** ("Connect your existing telemetry to Grafana Cloud endpoints"). The other two options are wrong here: *Auto discover and instrument* installs Grafana Alloy, a second agent competing with the `otel-collector` that is capped at `mem_limit: 192m`, and *Manual collector setup* generates a config without this repo's `hostmetrics`, `docker_stats`, `postgresql` and `resource/defaults` blocks.
3. **Token** → the wizard asks for a name and creates an access policy `stack-<id>-otel` with `stacks:read` + `set:alloy-data-write`. The token string is displayed **once** — copy it before leaving the page. If you create the token by hand instead, use `metrics:write`, `logs:write`, `traces:write`.
4. **Instrumentation** → it forces a **Service name** before letting you continue, then shows SDK env vars. Both are irrelevant to this repo: every app sets its own `service.name` (`storefront-web`, `storefront-ssr`, `ecommerce-api`, `traffic-simulator`), and the Python/Java/Go snippets do not apply because the apps already emit OTLP. Only the endpoint and auth matter:
   ```bash
   OTEL_EXPORTER_OTLP_ENDPOINT="https://otlp-gateway-prod-<region>-0.grafana.net/otlp"
   OTEL_EXPORTER_OTLP_HEADERS="Authorization=Basic%20<base64>"
   ```
   The `%20` is a URL-encoded space, so the value for `GRAFANA_OTLP_BASIC_AUTH` is everything after `Basic%20`, decoded. `http/protobuf` matches the `otlphttp/grafana_cloud` exporter.
5. **Finish setup** → *Test connection* polls for data for up to a minute and reports nothing found, because no service is sending under that wizard service name yet. There is no button to complete: go **Back**.

If you already have the endpoint and a token, skip the wizard entirely — those two values are the whole contract with this repo.

> **Deploying before setting Grafana Cloud secrets?** Set `OTEL_COLLECTOR_CONFIG=/etc/otelcol-contrib/config-local.yaml` in Coolify until you are ready to connect Grafana Cloud.

---

## Exporting Long-Term `v0` Baselines

Grafana Cloud Free Tier retains raw telemetry for 14 days. For long-term before/after comparisons, `traffic-simulator` persists up to 2,000 runs in SQLite (`/data/simulator.db`) and exposes an export endpoint:

```bash
# Export browser baselines
curl -s "http://sim.2.31.228.185.sslip.io/api/runs/export?mode=browser&limit=100" > baseline-v0-browser.json

# Export API burst baselines
curl -s "http://sim.2.31.228.185.sslip.io/api/runs/export?mode=api&limit=100" > baseline-v0-api.json
```
