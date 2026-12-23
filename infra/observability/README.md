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
   - **OTLP Endpoint**, e.g. `https://otlp-gateway-prod-us-east-0.grafana.net/otlp`
   - **Basic Auth header value** (Base64 of `<InstanceID>:<APIToken>` — the string *after* `Basic `).
5. In **Coolify → `lab-ecommerce-legacy-v0` → Environment Variables**, add:
   ```env
   APP_VERSION=v0
   DEPLOY_ENV=production
   OTEL_COLLECTOR_CONFIG=/etc/otelcol-contrib/config-cloud.yaml
   GRAFANA_OTLP_ENDPOINT=https://otlp-gateway-prod-us-east-0.grafana.net/otlp
   GRAFANA_OTLP_BASIC_AUTH=<base64(instance_id:api_token)>
   ```
6. Redeploy the Docker Compose stack in Coolify.
7. In Grafana Cloud, go to **Dashboards → New → Import** and upload each JSON file from `infra/observability/dashboards/`. Select your stack's **Prometheus (Mimir)** and **Loki** datasources when prompted.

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
