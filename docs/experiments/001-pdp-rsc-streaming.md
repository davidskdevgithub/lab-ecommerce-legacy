# Experiment 001: PDP RSC + Streaming `<Suspense>` (`EXP_ACTIVE=pdp_rsc`)

- **Status:** `Draft` *(pre-registered; pending post-deploy 24–48h A/B measurement window)*
- **Owner:** Frontend Architecture / Storefront Team
- **Track (ADR 0002):** `Carril C (A/B 50/50)`
- **Roadmap ID(s):** `FE-04` *(consumes backward-compatible `BE-02` endpoints: `GET /api/products/{slug}?include=variants` and `?view=card`)*
- **Related ADR(s):** [ADR 0002](../adr/0002-v1-release-and-measurement-strategy.md), [ADR 0003](../adr/0003-frontend-architecture-and-design-system.md), [ADR 0004](../adr/0004-data-architecture-and-api-evolution.md)
- **PR Expand / Experiment:** `PR M2.3 (pending)`
- **PR Contract / Cleanup:** `Pending until 100% graduation`

---

## 1. Configuración de Flags y Ventana

| Parámetro | Valor |
| --- | --- |
| `APP_VERSION` | `v1-rc` |
| `EXP_ACTIVE` / Flag | `pdp_rsc` |
| `EXP_MODE` | `control` (dark launch) → `ab` (50/50 measurement window) |
| `DEFAULT_EXP_VARIANT` (simulator) | `ab` *(during active window; `none` while dark-launched)* |
| Ventana planificada | `TBD post-deploy` (`≥ 24–48h` continuas) |
| Tamaño mínimo de muestra | `n ≥ 100` iteraciones browser por variante (cubriendo `morning-rush` y `afternoon-rush`) |
| Check pre-flight series Grafana | `TBD / 10,000` (requisito obligatorio: `< 6,000` antes de encender `EXP_MODE=ab`) |

---

## 2. Hipótesis Pre-registrada

> **Si** migramos la ruta PDP (`/products/[slug]`) desde **`control`** (RSC dispatcher shell + waterfall cliente de 5 `useEffect` en `PdpLegacyClient`) a **`treatment`** (RSC critical fetch `GET /api/products/{slug}?include=variants` resuelto en el HTML inicial con imagen hero `<img fetchPriority="high" width={600} height={600}>` y `aspect-ratio` fijo + streams paralelos `<Suspense>` con skeletons de altura fija para inventario `no-store`, reviews y recomendaciones `?view=card`), **entonces** el **`resource_load_delay` p75 de PDP** bajará de **`2,249.4 ms`** (`v0`) a **`≤ 300 ms`**, reduciendo **PDP LCP p75** de **`2,856.8 ms`** (RUM) / **`2,812 ms`** (simulator) a **`≤ 1,600 ms`** y **PDP CLS p75** de **`0.2071`** a **`≤ 0.05`**, **sin degradar** los guardrails de errores, conversión desktop/mobile, paridad monetaria ni memoria del VPS.

### Brazos desplegados (`control` vs. `treatment`)
- **`control`:** RSC dispatcher shell (`apps/storefront/src/app/products/[slug]/page.tsx`) + waterfall cliente de 5 fetches encadenados (`PdpLegacyClient`).
- **`treatment`:** RSC critical fetch (`GET /api/products/{slug}?include=variants`, `revalidate: 60`) en el HTML inicial + `<PdpInteractiveIsland />` + streams paralelos `<Suspense>` (`InventoryStripServer` `no-store`, `ReviewsSectionServer` `revalidate: 60`, `RecommendationsServer` `?view=card`, `revalidate: 60`).

### Métricas objetivo

Valores `v0` congelados en [`docs/baseline/v0/snapshot.json`](../baseline/v0/snapshot.json), [`docs/baseline/v0/audit-report.md`](../baseline/v0/audit-report.md) y [`docs/baseline/v0/v1-roadmap.md`](../baseline/v0/v1-roadmap.md) (`FE-04`):

| Tipo | Métrica | Fuente autoritativa | Baseline `v0` | Objetivo `treatment` |
| --- | --- | --- | ---: | ---: |
| **Primaria** | **PDP `resource_load_delay` p75** | Mimir RUM (`rum_cwv_lcp_subpart_ms_milliseconds`) | `2,249.4 ms` | **`≤ 300 ms`** |
| **Secundaria** | **PDP LCP p75** | Mimir RUM / Simulator SQLite (`desktop:happy-path`) | `2,856.8 ms` *(RUM)* · `2,812 ms` *(Sim)* | **`≤ 1,600 ms`** |
| **Secundaria** | **PDP CLS p75** | Simulator SQLite (`desktop:happy-path`) | `0.2071` | **`≤ 0.05`** |

---

## 3. Guardrails y Criterios de Decisión

### Criterios de Aborto (activar Kill-Switch inmediato: `EXP_MODE=control`, `DEFAULT_EXP_VARIANT=none`)
- HTTP `5xx` en `ecommerce-api` `> 0` *(evaluado respecto a `control` post-M1, dado que M1 `BE-01` ya eliminó los HTTP `500` de `VIPLEGACY` presentes en `v0`)*.
- `rum_errors_total > 0` en escenarios nominales (`happy-path`) *(evaluado respecto a `control` post-M1, donde los crashes JS/fetch de `v0` ya están remediados)*.
- Éxito E2E `< 99%` en desktop o mobile (`390px`) *(la línea base mobile proviene de Simulator SQLite + series RUM `device_class="mobile"` post-`FE-01`, dado que `v0` tenía `0` series mobile en Mimir por overflow del header)*.
- Regresión de CLS `> +0.02` respecto a `control` o `> 0.10`.
- Cualquier contenedor `> 75%` de su límite Compose (`storefront`: `768m`, `api`: `256m`) o series activas Grafana `≥ 8,500`.
- Cualquier discrepancia monetaria `UI total != order.pricing.total_cents`.
- Cualquier ruptura del contrato `data-testid` en `apps/traffic-simulator/src/runners/browser/scenarios.ts` o `e2e/`.

### Criterio de Graduación (`100%` + PR Cleanup)
- Cumplir la hipótesis en la métrica primaria (**PDP `resource_load_delay` p75 ≤ 300 ms**) y confirmar mejora de **PDP LCP p75 (≤ 1,600 ms)** y **PDP CLS p75 (≤ 0.05)** sobre `n ≥ 100` iteraciones pareadas por variante (`≥ 24h`) con **0 violaciones de guardrails**.

### Confounders controlados y aislamiento de atribución
- [x] **`SIMULATED_LATENCY_MS=80` constante en ambos brazos (`control` y `treatment`):** no se desactiva ni reduce la latencia simulada del backend para aislar la ganancia real de eliminar el waterfall cliente de 5 pasos.
- [x] **`FF_SQL_BATCH` constante en ambos brazos:** ambos brazos hablan contra la misma configuración de backend `BE-02` desplegada previamente.
- [x] **`runHeavyVariantRecalculation` retenido intencionalmente en `treatment`:** la carga síncrona de [`apps/storefront/src/lib/legacySlowWork.js`](../../apps/storefront/src/lib/legacySlowWork.js) se mantiene deliberadamente en `pdp_rsc` para mantener limpia la atribución causal de **INP** reservada al experimento siguiente `EXP_ACTIVE=cwv_v1` (`FE-07`, PR M2.4).
- [x] **`next/image` + `sharp` diferido intencionalmente a `EXP_ACTIVE=cwv_v1` (`FE-05`, PR M2.4):** en `pdp_rsc`, el hero usa `<img fetchPriority="high" width={600} height={600}>` nativo con `aspect-ratio` fijo, aislando el impacto del descubrimiento temprano en SSR/RSC frente a la optimización de compresión/formatos de imagen.
- [x] **Sin otro experimento Carril C activo en paralelo:** `EXP_ACTIVE=pdp_rsc` es exclusivo (máximo 1 experimento activo a la vez; presupuesto de cardinalidad `< 10,000` series Mimir).
- [x] **Comparación desagregada por `device_class` (`desktop` / `mobile`) y `traffic_type` (`synthetic` / `real`).**
- [x] **Selectores `data-testid` verificados en ambas variantes (`control` y `treatment`).**

---

## 4. Resultados Empíricos (`control` vs. `treatment`)

> **Pending:** Completar tras desplegar a producción y cerrar la ventana de medición A/B de `24–48h` (`EXP_ACTIVE=pdp_rsc`, `EXP_MODE=ab`, `DEFAULT_EXP_VARIANT=ab`).

- **Ventana real:** *Pending post-deploy 24–48h window*
- **Muestras válidas:** `control: n = ___` · `treatment: n = ___`
- **Trazas representativas (Tempo):** `control: <trace_id>` · `treatment: <trace_id>`

| Métrica | `control` (p75) | `treatment` (p75) | Delta | Veredicto |
| --- | ---: | ---: | ---: | :---: |
| PDP `resource_load_delay` p75 *(primaria)* | *Pending* | *Pending* | *Pending* | ⏳ |
| PDP LCP p75 *(secundaria)* | *Pending* | *Pending* | *Pending* | ⏳ |
| PDP CLS p75 *(secundaria)* | *Pending* | *Pending* | *Pending* | ⏳ |
| Guardrail: HTTP `5xx` / JS errors | *Pending* | *Pending* | *Pending* | ⏳ |
| Guardrail: Conversión Desktop / Mobile | *Pending* | *Pending* | *Pending* | ⏳ |
| Guardrail: Pico RAM `storefront` / `api` | *Pending* | *Pending* | *Pending* | ⏳ |

---

## 5. Decisión Final y Sunset

> **Pending:** Completar al finalizar la evaluación empírica de la ventana de `24–48h`.

- **Decisión:** *Pending (`Graduar al 100%` | `Iterar` | `Rollback`)*
- **Aprendizajes clave:** *Pending*
- **Sunset / Limpieza:** *Pending — PR de Contract que retira `PdpLegacyClient.jsx`, `pdpExperiment.ts` y la rama `control` una vez graduado al `100%`.*
