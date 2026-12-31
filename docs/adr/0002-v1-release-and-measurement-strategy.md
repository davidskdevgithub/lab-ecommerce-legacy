# ADR 0002: `v1` Release, Experimentation & Measurement Strategy

- **Status:** Accepted *(base operativa aprobada para ejecutar la modernización `v0 → v1`)*
- **Date:** 2026-12-30
- **Scope:** Estrategia de despliegue, experimentación controlada, control de riesgo y validación de mejoras para `lab-ecommerce-legacy` (`v0 → v1`) sobre VPS Hetzner 4 GB vía Coolify.
- **Related:**
  - [ADR 0001: End-to-End Observability Architecture](./0001-observability-architecture.md)
  - [ADR 0003: Frontend Architecture & Design System](./0003-frontend-architecture-and-design-system.md)
  - [ADR 0004: FE ↔ BE Data Architecture & API Evolution](./0004-data-architecture-and-api-evolution.md)
  - [Runbook: A/B Testing & Release Playbook](../runbooks/ab-testing-and-release-playbook.md)
  - [Plantilla de Experimentos](../experiments/TEMPLATE.md)
  - [Baseline `v0` Snapshot](../baseline/v0/snapshot.json)
  - [Auditoría Técnica `v0`](../baseline/v0/audit-report.md)
  - [Roadmap Priorizado `v1`](../baseline/v0/v1-roadmap.md)

---

## Context

El baseline congelado de producción (`v0`, `2026-12-23` → `2026-12-28`, `608` browser runs / `648` iteraciones + `553` API runs + telemetría 7d en Grafana Cloud) confirma **13 de 16 SLOs en fallo**, con cuatro restricciones operativas que condicionan *cómo* debemos ejecutar `v1`:

1. **Entorno único de 4 GB RAM con auto-deploy en `main`:** `.github/workflows/deploy.yml` dispara el deploy en Coolify en cada push a `main`. El VPS no soporta dos stacks completos (`v0` y `v1`) corriendo simultáneamente con Chromium.
2. **Riesgos heterogéneos:** los cambios de `v1` mezclan bugs rotos en producción (`0%` éxito mobile en `390px`, crash JS en Search, HTTP `500` en `VIPLEGACY`, drift de `$6.95` en Checkout) con refactors delicados de base de datos/contratos (N+1 de `80` queries SQL, endpoint compuesto de PDP, paginación de `/api/products`) y cambios de arquitectura UX/Performance (RSC + Streaming, búsqueda híbrida).
3. **Presupuesto estricto de cardinalidad y retención:** Grafana Cloud Free limita las series activas a `10,000` (hoy ~`1,000–1,600`) y la retención a `14` días.
4. **Confounders ya identificados en `v0`:** el sesgo de clasificación `device_class="mobile"` en RUM (`0` series en `v0`), la presencia de `SIMULATED_LATENCY_MS` (`80 ms`) + jitter inverso en `/api/search`, y los picos programados (`morning-rush` / `afternoon-rush`).

Necesitamos una estrategia que permita **entregar `v1` de forma incremental, segura y científicamente comparable**, evitando tanto el riesgo de un *Big Bang rewrite* como el desperdicio de hacer A/B testing sobre defectos obvios.

---

## Decisions

### 1. Clasificación de Releases en 3 Carriles según Riesgo

Cada cambio de `v1` se asigna explícitamente a uno de tres carriles antes de escribir código:

```mermaid
flowchart TD
    Change["Cambio planificado para v1"] --> Q1{"¿Es un bug bloqueante,\ncrash 5xx o error monetario?"}
    Q1 -->|Sí| TrackA["Carril A: Direct Fix\n(CI Gate + Smoke Post-Deploy + Revert)"]
    Q1 -->|No| Q2{"¿Riesgo principal es paridad\nde datos / contrato SQL?"}
    Q2 -->|Sí| TrackB["Carril B: Expand & Contract\n(Parity Test + Kill-Switch Flag)"]
    Q2 -->|No| TrackC["Carril C: A/B Controlado (50/50)\n(Control vs Treatment en misma ventana)"]
```

- **Carril A — Direct Fix (Defect Remediation):**
  - *Alcance:* bugs bloqueantes, crashes o inconsistencias monetarias (`FE-01` mobile `390px` + fix `device_class` RUM, `FE-02` Search crash `RegExp` + debounce/`AbortController`, `BE-01` `VIPLEGACY` `500 → 400/422`, `FE-03` drift `$6.95` en Checkout).
  - *Justificación:* no corresponde hacer A/B testing manteniendo al 50% de los usuarios en `0%` conversión mobile o cobrándoles un envío erróneo.
  - *Control:* tests automatizados en CI + verificación smoke inmediata post-deploy + rollback estándar por revert/redeploy.

- **Carril B — Expand & Contract + Paridad + Kill-Switch (Backend & Data Refactors):**
  - *Alcance:* eliminación de N+1 SQL en `ListProducts`, `ListCategories`, `GetProductInventory` y `GetProductRecommendations` (`BE-02`), proyección/paginación en `/api/products`, endpoint compuesto de PDP, compresión HTTP y `Cache-Control`.
  - *Protocolo obligatorio en 3 pasos:*
    1. **Expand (retrocompatible):** agregar el nuevo path/query optimizado o parámetro opt-in sin romper el contrato `v0`, protegido por un feature flag declarativo con **kill-switch vía variable de entorno en Coolify + restart rápido (~15–20s, sin rebuild Docker)**.
    2. **Parity Verification:** suite automatizada en Go que compara la salida del query legacy contra la salida del query optimizado (mismos ítems, orden, precios, conteos de variantes y ratings) y verifica en trazas `otelsql` la caída de spans SQL (`80 → ≤ 3`).
    3. **Migrate & Contract:** migrar consumidores de `storefront` al nuevo contrato y, una vez validado estable en producción, eliminar el path legacy y el flag.
  - *Regla de orden:* en todo cambio con contrato compartido FE ↔ BE, **Backend (retrocompatible) siempre despliega primero**; Frontend migra después.

- **Carril C — A/B Testing Controlado 50/50 (Deployment ≠ Release):**
  - *Alcance:* cambios de arquitectura UX, Web Performance o Search donde queremos **probar causalidad eliminando ruido temporal**: PDP RSC + Streaming (`FE-04`), bundle de optimizaciones Home/CWV (`FE-05..07`), y (diferido a M4) motor de búsqueda híbrido (`BE-03`).
  - *Justificación:* correr `control` y `treatment` simultáneamente sobre el mismo VPS, el mismo contenedor y las mismas franjas horarias elimina sesgos por picos de carga (`morning-rush`) sin requerir infraestructura adicional.
  - *Regla de no-superposición:* **como máximo un (1) experimento de Carril C activo simultáneamente** (`EXP_ACTIVE`) para evitar interacciones `2×2` y acotar la cardinalidad en Mimir.

---

### 2. Feature Flags, Kill-Switch y Asignación A/B Liviana (Zero SaaS Overhead)

- **Choice:** Implementar un módulo liviano propio (compartido en contrato entre `storefront`, `api` y `traffic-simulator`) controlado declarativamente por variables de entorno en Coolify (stateless, auditable, sin estado mutable oculto en memoria):
  - **Variables de control:**
    - Carril B (`api`): `FF_SQL_BATCH=true|false`
    - Carril C (`storefront` + `api`): `EXP_ACTIVE=none|pdp_rsc|cwv_v1|search_v1` y `EXP_MODE=control|ab|treatment` (permite *dark launch* en `control`, ventana `ab` 50/50, rollback instantáneo a `control` y graduación a `treatment` sin rebuild Docker).
    - Simulador (`traffic-simulator`): `DEFAULT_EXP_VARIANT=none|ab|control|treatment` (evita editar las 5 Scheduled Tasks de Coolify al abrir o cerrar una ventana A/B).
  - **Precedencia determinista en `apps/storefront/src/middleware.ts`:**
    1. Si `EXP_ACTIVE === "none"` → `"none"`.
    2. Si `EXP_MODE === "control"` o `"treatment"` → fuerza ese valor globalmente.
    3. Si `EXP_MODE === "ab"`:
       - Respeta header `x-exp-variant` (`control|treatment`) cuando la solicitud está autenticada con `x-synthetic-traffic-key` (o en entornos locales/CI).
       - Si existe cookie `exp_variant` (`SameSite=Lax`, `Max-Age=7d`, `HttpOnly=false` para lectura en RUM client), la mantiene (sticky session).
       - Si no, genera `exp_sid` y calcula `fnv1a32(exp_sid + ":" + EXP_ACTIVE) % 100 < 50 ? "treatment" : "control"`.
  - **Propagación:** `middleware.ts` inyecta `x-exp-variant` hacia RSC; `serverApiGet` y `clientApiFetch` lo reenvían al Go API (permitido en `Access-Control-Allow-Headers` y añadido a `Vary` en respuestas cacheables).
  - **Integración con `traffic-simulator`:** en modo `ab`, las corridas 24/7 alternan iteraciones impares (`control`) y pares (`treatment`) dentro del mismo run y persisten `exp_variant` en SQLite, acumulando muestras pareadas reproducibles en **24–48 horas** sin costo extra de RAM.
- **Sunset Policy (Higiene de Flags):** todo feature flag nace con un criterio explícito de graduación y condición de retiro. Una vez graduado al `100%` y verificado estable, se abre un PR de limpieza (*Contract*) que elimina el flag y el código `control` para no generar nueva deuda legacy.
- **Repositorio único y trazabilidad de entregas:** toda la modernización `v0 → v1` vive en este mismo repositorio con Release inmutable `v0` (`74de317`), PRs incrementales por hito hacia `main` y Release `v1` al cierre (ver [Runbook A/B y Releases](../runbooks/ab-testing-and-release-playbook.md)).

---

### 3. Arquitectura de Medición y Presupuesto de Cardinalidad

Respetando la disciplina de [ADR 0001](./0001-observability-architecture.md) (mantener el stack muy por debajo de `10,000` series activas en Grafana Cloud Free):

- **Etiqueta cerrada única para experimentos en Mimir:** introducir únicamente `exp_variant` ∈ `{"none", "control", "treatment"}` en las **métricas clave de decisión** (CWV principales `lcp_ms`, `cls`, `inp_ms`, `ttfb_ms`, `lcp_subpart_ms`, main-thread `long_tasks_total` / `blocking_time_ms` para `FE-07`, `rum.funnel.events_total`, `rum.errors_total`, gauges `synthetic_browser_{step,journey}_*` durante `exp_variant_mode="ab"`, y métricas HTTP de `ecommerce-api`).
  - *Impacto real en cardinalidad:* hoy `v0` consume `~1,000–1,600` series porque `device_class="mobile"` tiene `0` series. Al corregir `FE-01`, la aparición de `mobile` duplicará el bloque RUM; sumando `exp_variant` (`control` + `treatment`) durante una ventana A/B activa (1 solo experimento a la vez), el total proyectado queda en **`~4,000–5,500` series activas** (< 60% del techo de `10,000`).
  - *Check pre-experimento obligatorio:* antes de encender `EXP_MODE=ab`, verificar en Grafana Cloud que las series activas sean `< 6,000`.
- **Contexto granular solo en Traces y Logs:** la lista completa de flags activos (`flags.sql_batch=true`, `exp.active=pdp_rsc`) se adjunta exclusivamente como atributos de span en **Tempo** y structured metadata en **Loki**, nunca como labels de métricas en Mimir.
- **Política sobria de `APP_VERSION` (`docker-compose.yml`):**
  - El tag Git `v0` y [`docs/baseline/v0/snapshot.json`](../baseline/v0/snapshot.json) permanecen inmutables.
  - Para evitar multiplicar series activas por versión dentro de la ventana de Mimir, **no se crean etiquetas intermedias por PR** (`v1-p0`, `v1-p1`, `v1-exp`). Se utilizan únicamente tres valores a lo largo del ciclo de vida: `v0` (congelado) → `v1-rc` (durante milestones M1–M3 y ventanas A/B, apoyándose en `exp_variant` y anotaciones) → `v1` (al completar graduación y limpieza de flags para el snapshot final `docs/baseline/v1/snapshot.json`).
- **Tres capas de verificación complementarias:**
  1. **Pre-deploy (CI):** tests unitarios (pricing Go + FE, paridad SQL), build Docker/Next.js, smoke mobile `390px` y escaneo `axe-core` WCAG 2.2 AA.
  2. **In-flight Guardrails (Grafana Live):** Mimir (errores 5xx/JS, latencia p95, RAM VPS) + Tempo (conteo de spans SQL y waterfall).
  3. **Evaluación formal (Simulator SQLite + `capture-baseline.mjs`):** agregación de percentiles `p50 / p75 / p95` sobre iteraciones crudas con retención durable más allá de los 14 días de Grafana Cloud Free.

---

### 4. Rigor Comparativo: Hipótesis Pre-registradas, Guardrails y Control de Confounders

#### 4.1 Ficha obligatoria antes de cada release (Track B / C)
Ningún cambio de Carril B o C se sube sin declarar previamente:
1. **Hipótesis cuantitativa** (*ej.: PDP `resource_load_delay` p75 baja de `2,249 ms` a `≤ 400 ms`*).
2. **Métrica primaria** que determina éxito.
3. **Ventana y tamaño mínimo de muestra:** `n ≥ 100` iteraciones browser por variante (o `≥ 24h` continuas cubriendo al menos un ciclo `morning-rush` y `afternoon-rush`).
4. **Criterio de graduación (`100%`) y criterio de rollback (kill-switch).**

#### 4.2 Guardrail Metrics (invariantes de seguridad)
Cualquier violación sostenida durante un rollout activa el kill-switch o revert inmediato:

| Guardrail Metric | Fuente | Umbral de aborto / rollback |
| --- | --- | --- |
| API HTTP `5xx` | Mimir (`http_server_requests_total`) | `> 0` errores no esperados |
| Errores JS / Fetch en RUM | Mimir (`rum_errors_total`) | `> 0` en escenarios nominales (`happy-path`) |
| Conversión E2E Desktop / Mobile | Simulator SQLite + Loki | `< 99%` en desktop o (post-`FE-01`) `< 99%` en mobile |
| Paridad monetaria Checkout | CI + verificación E2E | Cualquier discrepancia `UI total != order.pricing.total_cents` |
| Estabilidad visual (CLS) | Simulator SQLite | Regresión `> +0.02` respecto a `control` o `> 0.10` |
| Uso de RAM en VPS (4 GB) | Mimir (`lab-ecom-03-vps-health`) | Contenedor `> 75%` de su límite Compose o evento OOM |
| Series activas en Grafana Cloud | Mimir (`grafanacloud_instance_active_series`) | `≥ 6,000` antes de abrir Carril C o `≥ 8,500` durante ventana A/B |
| Contrato de selectores `traffic-simulator` | CI + `scenarios.ts` (`data-testid`) | Cualquier fallo por selector roto entre `control` y `treatment` |

#### 4.3 Control explícito de Confounders conocidos en `v0`
1. **Reclasificación de `device_class="mobile"` en RUM:** en `v0`, el overflow de `.header-inner` clasificaba todo mobile como `desktop` en Mimir (`0` series mobile). Al desplegar `FE-01` (reflow responsive + detección robusta `Math.min(innerWidth, visualViewport.width) < 768`), el p75 agregado de `desktop` en RUM puede desplazarse por cambio de composición de muestra. *Regla:* comparar siempre desagregado por `device_class` y tomar SQLite del simulator como referencia histórica autoritativa para mobile `v0 vs. v1`.
2. **Ruido previo de funnel en `CartContext.jsx`:** en `v0`, `CartContext.jsx` dispara `trackFunnelEvent("promo_applied")` en cada `refreshCart`, `updateItem` y `removeItem`. Se corrige en M1 (Carril A) antes de abrir ventanas A/B en M2 para no contaminar las tasas de conversión del embudo.
3. **`SIMULATED_LATENCY_MS` (`80 ms`) y jitter inverso en `/api/search`:** para evitar inflar artificialmente los resultados, **no se desactiva `SIMULATED_LATENCY_MS`** durante la evaluación de N+1, payloads o RSC; se mantiene constante entre `control` y `treatment` para aislar la ganancia real de ingeniería. El *jitter inverso* específico de `/api/search` (`handlers.go:473-490`) se mantiene activo durante `FE-02` (M1) —porque justamente valida el debounce y `AbortController`— y su retiro se mide por separado en `BE-03` (M4).
4. **Estacionalidad intradía:** se neutraliza mediante asignación 50/50 simultánea en Carril C y ventanas mínimas de 24h.

---

### 5. Safety Net en CI antes de Refactorizar (Fase 0)

Antes de ejecutar refactors en Carril B/C, se incorporan quality gates bloqueantes en `.github/workflows/deploy.yml` (ejecutados en PRs a `main` antes del webhook de Coolify):
- `go test -race ./...` incluyendo tests de paridad de pricing y base para tests de paridad SQL (con servicio `postgres:16-alpine` en CI).
- Unit tests en `apps/storefront` (`rum/contract.test.mjs`, `rum/transport.test.mjs`, futura paridad de pricing y contraste matemático AA) + `tsc --noEmit` (`tsconfig.json` incremental `allowJs: true`).
- `bun test` en `apps/traffic-simulator` (`validation.test.ts` y `sqliteRunStore.test.ts`).
- Contrato de `data-testid` en `storefront` y `apps/traffic-simulator/src/runners/browser/scenarios.ts` para desacoplar styling (CSS Modules) de las pruebas sintéticas y E2E.
- Smoke E2E Playwright en CI (desktop bloqueante desde M0; checks `390px` y `axe-core` WCAG 2.2 AA presentes desde M0 en modo baseline-aware y promovidos a bloqueantes en los PRs de `FE-01` y `FE-08`).

---

## Matriz Operativa: Mapeo de Iniciativas `v1` a Carriles

| Fase | Iniciativas ([`v1-roadmap.md`](../baseline/v0/v1-roadmap.md)) | Carril | Flag / Mecanismo | Métrica Primaria (`v0 → objetivo`) | Guardrails clave |
| --- | --- | :---: | --- | --- | --- |
| **M0** | CI Safety Net (`go test`, `bun test`, `tsc`, `data-testid`, Playwright smoke + `axe-core`) | Pre-req | PR checks en GitHub Actions | 100% gates verdes en PR | Build Compose < 5 min |
| **M1** | `FE-01` Mobile `390px` + RUM `device_class` + fix `CartContext` | **A** | Direct Fix | Mobile éxito `0% → ≥ 99%`; series mobile `> 0` en Mimir | Desktop `100%`, CLS `≤ 0.10` |
| **M1** | `FE-02` Search debounce/`AbortController`/RegExp (con jitter activo) | **A** | Direct Fix | Overlap `4,405 → 0`; JS crashes `94 → 0` | Latencia percibida Search |
| **M1** | `BE-01` Promo `VIPLEGACY` `500 → 400/422` | **A** | Direct Fix | HTTP `500` `94 → 0`; RUM fetch errors `94 → 0` | Promos válidos (`FIRST10`/`ROAST15`/`FREESHIP`) OK |
| **M1** | `FE-03` Pricing fuente única (fix drift `$6.95`) | **A** | Direct Fix | Discrepancias UI vs. orden `→ 0` | 100% unit tests de combinaciones |
| **M2** | `BE-02` N+1 SQL + Paginación/Proyección + Gzip/Cache | **B** | `FF_SQL_BATCH` + Expand & Contract | SQL `/shop` `80 → ≤ 3`; `/api/products` `115 KB → ≤ 20 KB` | Paridad JSON `100%`, `5xx == 0`, pool waits `→ ~0` |
| **M2** | `FE-04` PDP RSC + Streaming + `?include=variants` | **C** | `EXP_ACTIVE=pdp_rsc` (A/B 50/50) | PDP `resource_load_delay` `2,249 ms → ≤ 400 ms`; LCP `≤ 1.8 s` | PDP CLS `≤ 0.05`, `add_to_cart` estable |
| **M2** | `FE-05..07` Home LCP, `next/image`, CLS, INP | **C** | `EXP_ACTIVE=cwv_v1` (A/B 50/50) | Home LCP `5.58 s → ≤ 1.8 s`; CLS `≤ 0.05`; INP `≤ 100 ms`; transfer `≤ 1.5 MB` | `0` JS errors, RAM `storefront` `< 75%` |
| **M3** | `FE-08..09` WCAG 2.2 AA + TypeScript + Design System | **A / B** | Incremental por componente + CI `axe-core` + contrast test | Violaciones AA `→ 0`; contrastes `12/12 PASS` | Sin regresiones de LCP/CLS/INP |
| **M4** *(Diferido)* | `BE-03` Search `tsvector`/`pg_trgm` (+ retiro separado del jitter inverso) | **C** | `EXP_ACTIVE=search_v1` (A/B 50/50) | `search_zero_results` `-70%`; p95 Search `470 ms → ≤ 150 ms` | Relevancia en queries exactas (`Ethiopia`, `Espresso`) |

---

## Alternatives Considered & Rejected

1. **A/B testing universal para todos los cambios (incluidos bugs P0):** descartado porque retener al 50% del tráfico en `0%` conversión mobile o con drift de `$6.95` no aporta señal causal útil y empeora la experiencia sin justificación.
2. **Big Bang rewrite en una sola rama desplegada al final:** descartado porque imposibilita atribuir qué cambio produjo cada ganancia o regresión, concentra blast radius en un solo deploy y no refleja cómo se moderniza un e-commerce en producción.
3. **SaaS externo de Feature Flags / Experimentación (LaunchDarkly, Statsig, GrowthBook):** descartado por complejidad operativa, costo de bundle en frontend y porque una asignación determinista por `session_id` + header de override cubre el 100% de las necesidades del laboratorio manteniendo la independencia vendor-neutral de [ADR 0001](./0001-observability-architecture.md).

---

## Consequences

- **Positive:**
  - Cada iniciativa entra por el carril proporcional a su riesgo (velocidad en bugs críticos, seguridad de paridad en DB, rigor causal en UX/Performance/Search).
  - La observabilidad existente en Grafana Cloud + SQLite soporta comparaciones `control vs. treatment` y `v0 vs. v1` sin superar los límites del Free Tier ni del VPS de 4 GB.
  - Los 3 confounders detectados en `v0` quedan neutralizados explícitamente, garantizando que las métricas finales del portfolio sean defendibles bajo escrutinio técnico.
- **Trade-offs:**
  - Mantener temporalmente dos code paths en Carril B/C exige disciplina estricta de limpieza (*Sunset Policy*) tras graduar cada experimento.
  - Requiere un pequeño trabajo previo en `apps/traffic-simulator` y `apps/storefront/src/lib/rum/contract.js` para propagar `exp_variant` en las ventanas de Carril C.
