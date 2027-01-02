# AGENTS.md — `lab-ecommerce-legacy`

Guía operativa y guardrails de ingeniería para agentes de IA y desarrolladores que trabajan en la modernización `v0 → v1` (foco **80% Frontend Architecture, Web Performance & WCAG 2.2 AA / 20% Backend & Platform**).

---

## 1. Mapa del Monorepo

| Ruta | Stack | Límite RAM (VPS 4 GB) | Rol |
| --- | --- | :---: | --- |
| `apps/storefront` | Next.js 15 / React 19 (migración incremental a TS + CSS Modules) | `768m` | Storefront DTC + First-Party RUM (`/api/rum`) |
| `apps/api` | Go 1.26 stdlib (`net/http`) + `pgx/v5` + `otelsql` | `256m` | REST API, pricing autoritativo y PostgreSQL 16 (`512m`) |
| `apps/traffic-simulator` | Bun + Hono + Playwright Chromium + SQLite | `1536m` | Tráfico sintético 24/7 (`4G / 4x CPU`) y persistencia de baselines |
| `infra/observability` | OpenTelemetry Collector Contrib → Grafana Cloud Free | `192m` | Recolección OTLP (Mimir, Tempo, Loki) + dashboards as code |
| `e2e/` | Playwright + `@axe-core/playwright` *(deps en `package.json` raíz)* | — | Smoke E2E multi-servicio y escaneo WCAG 2.2 AA (aislado de la imagen Docker de `storefront`) |
| `docs/` | ADRs, Runbooks, Baseline `v0` congelado y Experiment Briefs | — | Fuente autoritativa de arquitectura y evidencia empírica |

### Comandos de verificación local
- **Go API:** `cd apps/api && go test -race ./...` *(para incluir los tests de paridad SQL contra Postgres, exportar `TEST_DATABASE_URL` y `PARITY_REQUIRED=1`; si corrés `-cover` en macOS con `GOTOOLCHAIN=auto`, anteponer `PATH="$(go env GOROOT)/bin:$PATH"`)*
- **Storefront tests / typecheck / build:**
  - `pnpm --filter storefront test` *(corre `node --test 'src/**/*.test.mjs' 'src/**/*.test.ts'` con type-stripping nativo de Node 22 —incluyendo verificación matemática WCAG 2.2 AA en `src/lib/tokens.contrast.test.ts`—: evitar `enum`/`namespace`/parameter properties y usar extensiones explícitas `.ts`/`.js` en imports relativos cargados por `node --test`)*
  - `pnpm --filter storefront typecheck`
  - `pnpm --filter storefront build`
- **Traffic Simulator:** `cd apps/traffic-simulator && bun test && ./node_modules/.bin/tsc --noEmit` *(si `bun` no está en el PATH local, correr dentro de la imagen Docker del simulador montando `src/` y `tsconfig.json`)*
- **E2E Smoke + WCAG 2.2 AA (stack local):**
  - Validar/buildear para Coolify: `docker compose -f docker-compose.yml config -q && docker compose -f docker-compose.yml build`
  - Levantar con puertos locales (`docker-compose.override.yml`) y correr E2E: `docker compose up -d --no-build postgres api storefront && BASE_URL=http://localhost:3000 API_URL=http://localhost:8080 pnpm test:e2e && docker compose down -v --remove-orphans`
  - *Nota CORS y puertos:* usar `http://localhost:3000` (no `127.0.0.1:3000`) para coincidir con `CORS_ALLOWED_ORIGIN` en `.env.example`. Si el puerto host `5432` está ocupado por otro Postgres local, mapear solo `3000`/`8080`/`3001` (el resto habla con `postgres:5432` por la red interna de Compose).
  - Flags de promoción de gates: `ENFORCE_MOBILE_SMOKE=1` (**activo en CI desde `FE-01` / M1**), `ENFORCE_A11Y_GATE=1` (**activo en CI desde `FE-08` / M3**, corriendo sobre `treatment-cwv_v1` mientras existan los 6 archivos `control` de M2).
- **MCP Observabilidad:** `pnpm mcp:check` (puente hacia Grafana Cloud definido en `.mcp.json`)

---

## 2. Invariantes No Negociables (Guardrails)

Cualquier cambio propuesto o implementado debe respetar estas reglas sin excepciones:

1. **Presupuesto de VPS (4 GB RAM) y Cardinalidad (`< 10,000` series Mimir):**
   - Nunca introducir labels de alta cardinalidad (slugs, URLs completas, mensajes de error, IDs de usuario o listas de flags) en métricas de Mimir; ese contexto va exclusivamente a **Tempo** (spans) y **Loki** (logs).
   - Solo `exp_variant ∈ {"none", "control", "treatment"}` puede sumarse como label de experimento en métricas clave.
   - `APP_VERSION` solo usa `v0`, `v1-rc` o `v1` (nunca tags ad-hoc por PR).
   - Máximo **1 experimento Carril C activo simultáneamente** (`EXP_ACTIVE`).
2. **Integridad de Benchmarks (`v0 vs. v1`):**
   - **Nunca** desactivar ni reducir `SIMULATED_LATENCY_MS` (`80 ms`) para inflar mejoras de latencia.
   - Mantener inmutable `docs/baseline/v0/snapshot.json` y `docs/baseline/v0/audit-report.md`.
   - Mantener el jitter inverso de `/api/search` durante M1 (`FE-02`); su evaluación/retiro corresponde a M4 (`BE-03`).
3. **Contrato de Selectores (`traffic-simulator`) y Aislamiento de E2E:**
   - No eliminar ni renombrar selectores `data-testid` usados por `apps/traffic-simulator/src/runners/browser/scenarios.ts` y `e2e/` sin actualizarlos en lockstep.
   - Mantener `@playwright/test` y `@axe-core/playwright` exclusivamente en `package.json` raíz (nunca en `apps/storefront/package.json`) para que la imagen Docker de `storefront` (`pnpm install --filter storefront...`) no descargue Playwright ni invalide su caché.
4. **Arquitectura Frontend & WCAG 2.2 AA ([ADR 0003](docs/adr/0003-frontend-architecture-and-design-system.md)):**
   - Usar **CSS Modules + Design Tokens CSS nativos (`@layer`)**; **prohibido** agregar colores hexadecimales inline en componentes migrados.
   - Todo par de color de texto normal debe cumplir `≥ 4.5:1` (y controles/focus ring `≥ 3.0:1`), verificado por test unitario en CI.
   - Marcar superficies oscuras con `data-surface="dark"` para activar `--color-focus-ring-on-dark` (`>= 3:1` SC 1.4.11) y preferir imports por submódulo desde `src/design-system/*` (ej. `design-system/Button`, `FormField`, `PillRadioGroup`) en rutas sin dialog para evitar arrastrar `@radix-ui/react-dialog` al bundle.
   - Usar HTML semántico nativo (`<Link>`, `<button>`, `<fieldset>`/`<input type="radio">`, `<label>`) y reservar `@radix-ui/react-dialog` para overlays complejos (`Sidecart` y mobile nav drawer).
   - Minimizar `'use client'`: Server Components por defecto + Client Islands mínimas.
   - Todo código nuevo o reescrito en `apps/storefront` se escribe en **TypeScript estricto** (`.ts`/`.tsx`).
5. **Arquitectura de Datos y Releases ([ADR 0002](docs/adr/0002-v1-release-and-measurement-strategy.md), [ADR 0004](docs/adr/0004-data-architecture-and-api-evolution.md)):**
   - Clasificar todo cambio en **Carril A** (Direct Fix), **Carril B** (*Expand & Contract* + Paridad + Kill-Switch por env var) o **Carril C** (A/B 50/50 con ficha pre-registrada en `docs/experiments/`).
   - **Backend siempre despliega primero** en cambios de contrato compartido FE ↔ BE.
   - Pricing en `Sidecart` y `Checkout` es **server-authoritative** (`CartResponse.pricing` de Go).

---

## 3. Documentación Clave y Skills del Repositorio

Leer antes de diseñar o implementar cambios en su área:
- **ADRs:**
  - [ADR 0001 — Observability Architecture](docs/adr/0001-observability-architecture.md)
  - [ADR 0002 — `v1` Release, Experimentation & Measurement Strategy](docs/adr/0002-v1-release-and-measurement-strategy.md)
  - [ADR 0003 — Frontend Architecture, Styling & Design System](docs/adr/0003-frontend-architecture-and-design-system.md)
  - [ADR 0004 — FE ↔ BE Data Architecture, *Expand & Contract* & Assets](docs/adr/0004-data-architecture-and-api-evolution.md)
- **Operación y Evidencia:**
  - [Runbook: A/B Testing & Release Playbook](docs/runbooks/ab-testing-and-release-playbook.md)
  - [Experiment Brief Template](docs/experiments/TEMPLATE.md)
  - [Baseline `v0` Audit Report](docs/baseline/v0/audit-report.md) y [`v1` Roadmap](docs/baseline/v0/v1-roadmap.md)
- **Skills versionadas (`.agents/skills/`):**
  - `.agents/skills/adr-decision-workflow/SKILL.md` — Flujo de diseño técnico basado en evidencia y redacción de ADRs.
  - `.agents/skills/milestone-delivery-gate/SKILL.md` — Flujo determinista de ejecución, verificación (Safety Net) y cierre de milestones/PRs (`M0 → M3`).
