# ADR 0002: `v1` Release, Experimentation & Measurement Strategy

- **Status:** Proposed *(base operativa para ejecutar la modernización `v0 → v1`)*
- **Date:** 2026-12-30
- **Scope:** Estrategia de despliegue, experimentación controlada, control de riesgo y validación de mejoras para `lab-ecommerce-legacy` (`v0 → v1`) sobre VPS Hetzner 4 GB vía Coolify.
- **Related:**
  - [ADR 0001: End-to-End Observability Architecture](./0001-observability-architecture.md)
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
    1. **Expand (retrocompatible):** agregar el nuevo path/query optimizado o parámetro opt-in sin romper el contrato `v0`, protegido por un feature flag con **kill-switch instantáneo** (env var / runtime toggle sin redeploy).
    2. **Parity Verification:** suite automatizada en Go que compara la salida del query legacy contra la salida del query optimizado (mismos ítems, orden, precios, conteos de variantes y ratings) y verifica en trazas `otelsql` la caída de spans SQL (`80 → ≤ 3`).
    3. **Migrate & Contract:** migrar consumidores de `storefront` al nuevo contrato y, una vez validado estable en producción, eliminar el path legacy y el flag.
  - *Regla de orden:* en todo cambio con contrato compartido FE ↔ BE, **Backend (retrocompatible) siempre despliega primero**; Frontend migra después.

- **Carril C — A/B Testing Controlado 50/50 (o Rollout Progresivo 10 → 50 → 100%):**
  - *Alcance:* cambios de arquitectura UX, Web Performance o Search donde queremos **probar causalidad eliminando ruido temporal**: PDP RSC + payload compuesto vs. PDP waterfall (`FE-04`), bundle de optimizaciones Home/CWV (`FE-05..07`), y motor de búsqueda híbrido (`tsvector` + `pg_trgm` / AI-Native) vs. `ILIKE` (`BE-03`).
  - *Justificación:* correr `control` y `treatment` simultáneamente sobre el mismo VPS y las mismas franjas horarias elimina sesgos por picos de carga (`morning-rush`) o variaciones externas.

---

### 2. Feature Flags y Asignación A/B Liviana (Zero SaaS Overhead)

- **Choice:** Implementar un módulo liviano propio (compartido en contrato entre `storefront`, `api` y `traffic-simulator`) en lugar de integrar un SaaS de feature flags externo:
  - **Asignación determinista:** hash estable de `session_id` (persistido en cookie `exp_variant`) repartiendo `50/50` entre `control` y `treatment` cuando un experimento del Carril C está activo.
  - **Override controlado:** soporte de header `x-exp-variant: control|treatment` (habilitado para tráfico sintético autorizado vía `x-synthetic-traffic-key` y entornos locales) y kill-switches por variable de entorno (`FF_SQL_BATCH`, `FF_PDP_RSC`, `FF_SEARCH_V1`, etc.).
  - **Integración con `traffic-simulator`:** durante ventanas A/B, las corridas 24/7 del simulator alternan `control` y `treatment` en la misma ventana temporal y registran la variante en SQLite, acumulando muestras pareadas reproducibles en **24–48 horas** sin costo extra de RAM.
- **Sunset Policy (Higiene de Flags):** todo feature flag nace con un criterio explícito de graduación y fecha/condición de retiro. Una vez graduado al `100%` y verificado estable, se abre un PR de limpieza (*Contract*) que elimina el flag y el código `control` para no generar nueva deuda legacy.

---

### 3. Arquitectura de Medición y Presupuesto de Cardinalidad

Respetando la disciplina de [ADR 0001](./0001-observability-architecture.md) (mantener el stack muy por debajo de `10,000` series activas en Grafana Cloud Free):

- **Etiqueta cerrada única para experimentos en Mimir:** introducir únicamente `exp_variant` ∈ `{"none", "control", "treatment"}` en las métricas de RUM (`apps/storefront/src/lib/rum/contract.js`), `traffic-simulator` y `ecommerce-api`.
  - *Impacto en cardinalidad:* como máximo `~2×` sobre las series activas actuales (`~1,000–1,600` → `~2,500–3,200` series), manteniendo >65% de margen bajo el techo de `10,000`.
- **Contexto granular solo en Traces y Logs:** la lista completa de flags activos (`flags.sql_batch=true`, `flags.pdp_rsc=true`) se adjunta exclusivamente como atributos de span en **Tempo** y structured metadata en **Loki**, nunca como labels de métricas en Mimir.
- **Política de `APP_VERSION` (`docker-compose.yml`):**
  - El tag Git `v0` y [`docs/baseline/v0/snapshot.json`](../baseline/v0/snapshot.json) permanecen inmutables.
  - Durante los despliegues intermedios (Carril A / Carril B / ventanas A/B) se etiqueta `APP_VERSION` por hito (`v1-p0`, `v1-exp`) o `v1` junto con `exp_variant`, y al completar la graduación y limpieza de flags se fija `APP_VERSION=v1` para el snapshot consolidado `docs/baseline/v1/snapshot.json` y el diff final con `scripts/capture-baseline.mjs diff`.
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

#### 4.3 Control explícito de Confounders conocidos en `v0`
1. **Reclasificación de `device_class="mobile"` en RUM:** en `v0`, el overflow de `.header-inner` clasificaba todo mobile como `desktop` en Mimir (`0` series mobile). Al desplegar `FE-01`, el p75 agregado de `desktop` en RUM puede desplazarse por cambio de composición de muestra. *Regla:* comparar siempre desagregado por `device_class` y tomar SQLite del simulator como referencia histórica autoritativa para mobile `v0 vs. v1`.
2. **`SIMULATED_LATENCY_MS` (`80 ms`) en `ecommerce-api`:** para evitar inflar artificialmente los resultados, **no se desactiva `SIMULATED_LATENCY_MS`** durante la evaluación de N+1, payloads o RSC; se mantiene constante entre `control` y `treatment` para aislar la ganancia real de ingeniería. Cualquier retiro del *jitter inverso* específico de `/api/search` (`handlers.go:473-490`) se documenta y mide en una fase separada.
3. **Estacionalidad intradía:** se neutraliza mediante asignación 50/50 simultánea en Carril C y ventanas mínimas de 24h.

---

### 5. Safety Net en CI antes de Refactorizar (Fase 0)

Antes de ejecutar refactors en Carril B/C, se incorporan quality gates bloqueantes en `.github/workflows/deploy.yml` (ejecutados en PRs a `main` antes del webhook de Coolify):
- `go test ./...` incluyendo tests de paridad de pricing y de refactors SQL.
- Unit tests en `apps/storefront` (`pricing` parity + `rum/contract.test.mjs` + `transport.test.mjs`).
- Smoke E2E local sobre viewport `390px` y verificación `axe-core` WCAG 2.2 AA en las rutas principales una vez habilitadas las fases correspondientes.

---

## Matriz Operativa: Mapeo de Iniciativas `v1` a Carriles

| Fase | Iniciativas ([`v1-roadmap.md`](../baseline/v0/v1-roadmap.md)) | Carril | Flag / Mecanismo | Métrica Primaria (`v0 → objetivo`) | Guardrails clave |
| --- | --- | :---: | --- | --- | --- |
| **M0** | CI Safety Net (pricing tests, mobile smoke, `axe-core`) | Pre-req | PR checks en GitHub Actions | 100% gates verdes en PR | Build Compose < 5 min |
| **M1** | `FE-01` Mobile `390px` + RUM `device_class` | **A** | Direct Fix | Mobile éxito `0% → ≥ 99%`; series mobile `> 0` en Mimir | Desktop `100%`, CLS `≤ 0.10` |
| **M1** | `FE-02` Search debounce/`AbortController`/RegExp | **A** | Direct Fix | Overlap `4,405 → 0`; JS crashes `94 → 0` | Latencia percibida Search |
| **M1** | `BE-01` Promo `VIPLEGACY` `500 → 400/422` | **A** | Direct Fix | HTTP `500` `94 → 0`; RUM fetch errors `94 → 0` | Promos válidos (`FIRST10`/`ROAST15`/`FREESHIP`) OK |
| **M1** | `FE-03` Pricing fuente única (fix drift `$6.95`) | **A** | Direct Fix | Discrepancias UI vs. orden `→ 0` | 100% unit tests de combinaciones |
| **M2** | `BE-02` N+1 SQL + Paginación/Proyección + Gzip/Cache | **B** | `FF_SQL_BATCH` + Expand & Contract | SQL `/shop` `80 → ≤ 3`; `/api/products` `115 KB → ≤ 20 KB` | Paridad JSON `100%`, `5xx == 0`, pool waits `→ ~0` |
| **M2** | `FE-04` PDP RSC + Streaming + endpoint compuesto | **C** | `FF_PDP_RSC` (A/B 50/50) | PDP `resource_load_delay` `2,249 ms → ≤ 400 ms`; LCP `≤ 1.8 s` | PDP CLS `≤ 0.05`, `add_to_cart` estable |
| **M2** | `FE-05..07` Home LCP, `next/image`, CLS, INP | **C** | `FF_CWV_V1` (A/B 50/50) | Home LCP `5.58 s → ≤ 1.8 s`; CLS `≤ 0.05`; INP `≤ 100 ms`; transfer `≤ 1.5 MB` | `0` JS errors, RAM `storefront` `< 75%` |
| **M3** | `FE-08..09` WCAG 2.2 AA + TypeScript + Design System | **A / B** | Incremental por componente + CI `axe-core` | Violaciones AA `→ 0`; contrastes `12/12 PASS` | Sin regresiones de LCP/CLS/INP |
| **M4** | `BE-03` Search `tsvector`/`pg_trgm` (+ AI-Native) | **C** | `FF_SEARCH_V1` (A/B 50/50) | `search_zero_results` `-70%`; p95 Search `470 ms → ≤ 150 ms` | Relevancia en queries exactas (`Ethiopia`, `Espresso`) |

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
