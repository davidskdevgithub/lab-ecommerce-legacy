# Experiment 002: Home LCP, Assets/Fonts, CLS & Main Thread / INP Bundle (`EXP_ACTIVE=cwv_v1`)

- **Status:** `Draft` *(pre-registered; pending post-deploy 24–48h A/B measurement window)*
- **Owner:** Frontend Architecture / Storefront Team
- **Track (ADR 0002):** `Carril C (A/B 50/50)`
- **Roadmap ID(s):** `FE-05`, `FE-06`, `FE-07` *(consumes backward-compatible `BE-02` `?view=card` and builds on `FE-04` `PdpTreatmentPage`)*
- **Related ADR(s):** [ADR 0002](../adr/0002-v1-release-and-measurement-strategy.md), [ADR 0003](../adr/0003-frontend-architecture-and-design-system.md), [ADR 0004](../adr/0004-data-architecture-and-api-evolution.md)
- **PR Expand / Experiment:** `PR M2.4 (pending)`
- **PR Contract / Cleanup:** `Pending until 100% graduation`

---

## 1. Configuración de Flags y Ventana

| Parámetro | Valor |
| --- | --- |
| `APP_VERSION` | `v1-rc` |
| `EXP_ACTIVE` / Flag | `cwv_v1` |
| `EXP_MODE` | `control` (dark launch) → `ab` (50/50 measurement window) |
| `DEFAULT_EXP_VARIANT` (simulator) | `ab` *(during active window; `none` while dark-launched)* |
| Ventana planificada | `TBD post-deploy` (`≥ 24–48h` continuas) |
| Tamaño mínimo de muestra | `n ≥ 100` iteraciones browser por variante (cubriendo `morning-rush` y `afternoon-rush`) |
| Check pre-flight series Grafana | `TBD / 10,000` (requisito obligatorio: `< 6,000` antes de encender `EXP_MODE=ab`) |

---

## 2. Hipótesis Pre-registrada

> **Si** aplicamos el bundle de Core Web Vitals (`FE-05`, `FE-06`, `FE-07`) en el brazo **`treatment`** de `EXP_ACTIVE=cwv_v1` —reemplazando `<img>` crudos por `next/image` (WebP/AVIF vía `sharp`, `priority`, `sizes` y `aspect-ratio` explícito), migrando Google Fonts a `next/font/local` auto-alojadas, renderizando `PromoBanner` y `DynamicHomeSections` en SSR, paralelizando los fetches SSR con `Promise.all` + `revalidate: 60` + `?view=card`, y eliminando el trabajo síncrono bloqueante de `legacySlowWork` (con `useTransition` en interacciones de catálogo/búsqueda)—, **entonces**:
> 1. **Home LCP p75** mejorará de **`5,580 ms`** (desktop) / **`5,552 ms`** (mobile) a **`≤ 1,800 ms`**;
> 2. **Journey transfer bytes p75** bajará de **`6.51 MB`** (`6,513,914 bytes`, `121` reqs) a **`≤ 1.50 MB`**;
> 3. **CLS p75** caerá a **`≤ 0.05`** en el `100%` de las rutas (`home`, `plp`, `search`, `pdp`, partiendo de `search 0.6608` desktop / `0.3589` mobile y `pdp 0.2071`); y
> 4. **INP p75** bajará de **`248–296 ms`** (PLP) / **`208 ms`** (mobile) / **`184 ms`** (PDP) a **`≤ 100 ms`**, con `blocking_time_ms` p75 **`≤ 200 ms`** y una reducción **`> 80%`** de Long Tasks,
> **sin degradar** errores, conversión desktop/mobile, paridad monetaria ni el presupuesto de memoria del VPS (`storefront < 75%` de `768m`, i.e., `< 576 MiB`).

### Brazos desplegados (`control` vs. `treatment`) y Nota Global de `next.config.mjs` (ADR 0004)

> **Caveat arquitectónico explícito (ADR 0004 §4 & Trade-offs):** en Next.js 15, `images.unoptimized: false` (con `formats: ["image/avif", "image/webp"]` y `sharp`) y `compress: true` en [`apps/storefront/next.config.mjs`](../../apps/storefront/next.config.mjs) son configuraciones globales de build/servidor que aplican al proceso Node completo. Por ello, durante la ventana A/B `EXP_ACTIVE=cwv_v1`, **`control` y `treatment` divergen limpiamente a nivel de componente y ruta**:

- **`control`:**
  - Imágenes servidas mediante `<img>` crudo (sin pasar por `/_next/image` ni `priority`/`sizes`/`aspect-ratio`).
  - Google Fonts render-blocking vía `<link rel="stylesheet">` en `<head>`.
  - `PromoBanner` cliente que devuelve `null` inicialmente e inyecta la barra tras `setTimeout(350ms)` + fetch `/api/banners`.
  - `DynamicHomeSections` cliente con refetch redundante post-hidratación.
  - Fetches SSR secuenciales con `cache: "no-store"` en Home/PLP (sin `Promise.all` ni `?view=card`).
  - `legacySlowWork` activo (`runHeavyCatalogTransform` en PLP/Search y `runHeavyVariantRecalculation` en PDP).
  - En PDP durante `cwv_v1`, `control` mantiene `legacySlowWork` + `<img>` crudo.
- **`treatment`:**
  - Imágenes optimizadas con `next/image` (WebP/AVIF vía `sharp`), `priority` en el hero, `sizes` y `aspect-ratio` explícito.
  - Fuentes cargadas con `next/font/local` (archivos `.woff2` variables SIL OFL auto-alojados en `apps/storefront/src/app/fonts/`, `display: "swap"`, sin stylesheet bloqueante ni dependencia de red en build time).
  - `PromoBanner` renderizado en SSR (cero inyección tardía sobre el header) y `DynamicHomeSections` en SSR (cero refetch redundante en cliente).
  - Fetches SSR en paralelo con `Promise.all` + `next: { revalidate: 60 }` + proyección `?view=card` (`BE-02`).
  - Cero `legacySlowWork` (eliminación de bucles síncronos/deep clones) + `useTransition` en interacciones de filtrado/ordenamiento/búsqueda.
  - **Comportamiento de PDP durante `cwv_v1`:** `treatment` renderiza `PdpTreatmentPage` con `runHeavyVariantRecalculation` desactivado y usando `next/image` (frente a `control` que retiene `legacySlowWork` + `<img>` crudo).

### Métricas objetivo

Todos los valores baseline `v0` provienen directamente de [`docs/baseline/v0/snapshot.json`](../baseline/v0/snapshot.json), [`docs/baseline/v0/audit-report.md`](../baseline/v0/audit-report.md) y [`docs/baseline/v0/v1-roadmap.md`](../baseline/v0/v1-roadmap.md) (`FE-05`, `FE-06`, `FE-07`):

| Tipo | Métrica | Fuente autoritativa | Baseline `v0` | Objetivo `treatment` |
| --- | --- | --- | ---: | ---: |
| **Primaria** | **Home LCP p75** | Simulator SQLite (`desktop:happy-path` / `mobile:happy-path`) | `5,580 ms` *(desktop)* · `5,552 ms` *(mobile)* | **`≤ 1,800 ms`** *(SLO `≤ 2,500 ms`)* |
| **Primaria** | **Journey transfer bytes p75** | Simulator SQLite (`desktop:happy-path`) | `6.51 MB` (`6,513,914 B`, `121` reqs) | **`≤ 1.50 MB`** *(SLO `≤ 1,500,000 B`)* |
| **Secundaria** | **CLS p75 todas las rutas** (`home`, `plp`, `search`, `pdp`) | Simulator SQLite (`desktop` / `mobile`) | `search 0.6608` *(desk)* / `0.3589` *(mob)* · `pdp 0.2071` · `home/plp 0.032` *(desk)* / `0.0725` *(mob)* | **`≤ 0.05`** en `100%` de rutas *(SLO `≤ 0.10`)* |
| **Secundaria** | **INP p75** (`plp`, `mobile`, `pdp`) | Simulator SQLite (`happy-path` / `edge-cases`) | `plp 248 ms` *(happy)* / `296 ms` *(edge)* · `mobile plp 208 ms` · `pdp 184 ms` | **`≤ 100 ms`** *(SLO `≤ 200 ms`)* |
| **Secundaria** | **Main Thread (`blocking_time_ms` p75 & Long Tasks 7d)** | Mimir RUM (`rum_blocking_time_ms`, `rum_long_tasks_total`) | `home 1,757.6 ms` · `plp 1,123.6 ms` · `search 927.8 ms` · `pdp 717.9 ms` · `27,694` Long Tasks | **`≤ 200 ms`** · **`> 80%`** reducción Long Tasks |

---

## 3. Guardrails y Criterios de Decisión

### Criterios de Aborto (activar Kill-Switch inmediato: `EXP_MODE=control`, `DEFAULT_EXP_VARIANT=none`)
- **Errores backend post-M1:** HTTP `5xx` en `ecommerce-api` `> 0` *(evaluado respecto a `control` post-M1 y con `0` 5xx inesperados, dado que M1 `BE-01` ya eliminó los `94` HTTP `500` de `VIPLEGACY` presentes en `v0`)*.
- **Errores cliente post-M1:** `rum_errors_total > 0` en escenarios nominales (`happy-path`) o cualquier regresión de errores JS/fetch respecto a `control` *(post-M1 `FE-02` ya remedió los `94` crashes `RegExp` de `v0`)*.
- **Conversión Desktop y Mobile (`390px`):** éxito E2E `< 99%` en desktop o mobile *(la línea base mobile proviene de Simulator SQLite + series RUM `device_class="mobile"` post-`FE-01`, dado que `v0` registraba `0` series `device_class="mobile"` en Mimir por el overflow del header y `0.0%` de éxito en `mobile:happy-path`)*.
- **Estabilidad visual (CLS):** regresión de CLS `> +0.02` respecto a `control` o `> 0.10` en cualquier ruta.
- **Presupuesto de RAM VPS (4 GB) con `sharp` habilitado:** el contenedor `storefront` (`mem_limit: 768m`; pico baseline `v0` = `79.4 MB` / `9.4%`) debe mantenerse estrictamente **`< 75%` (`< 576 MiB`)**, y cualquier otro contenedor `< 75%` de su límite Compose (`api: 256m`, `postgres: 512m`, `traffic-simulator: 1536m`, `otel-collector: 192m`), con `0` eventos OOM.
- **Cardinalidad Mimir:** series activas en Grafana Cloud `≥ 8,500` (check pre-flight `< 6,000` antes de encender `EXP_MODE=ab`).
- **Paridad monetaria y selectores:** cualquier discrepancia `UI total != order.pricing.total_cents` o ruptura del contrato `data-testid` en `apps/traffic-simulator/src/runners/browser/scenarios.ts` o `e2e/`.

### Criterio de Graduación (`100%` + PR Cleanup)
- Cumplir la hipótesis en las métricas primarias (**Home LCP p75 ≤ 1,800 ms** en desktop/mobile y **Journey transfer bytes p75 ≤ 1.50 MB**) y confirmar las metas secundarias (**CLS p75 ≤ 0.05** en todas las rutas, **INP p75 ≤ 100 ms**, **`blocking_time_ms` ≤ 200 ms**, **`> 80%`** reducción de Long Tasks) sobre `n ≥ 100` iteraciones pareadas por variante (`≥ 24h`) con **0 violaciones de guardrails** (incluyendo `storefront` RAM `< 576 MiB`).

### Confounders controlados en este experimento
- [x] **`SIMULATED_LATENCY_MS=80` constante en ambos brazos (`control` y `treatment`):** no se desactiva ni reduce la latencia simulada del backend.
- [x] **Jitter inverso de `/api/search` intacto:** se conserva sin cambios (su evaluación corresponde a `BE-03` en M4).
- [x] **Efecto global de `next.config.mjs` y fuentes auto-alojadas documentados:** `compress: true` e `images.unoptimized: false` son globales; además `treatment` utiliza `next/font/local` (archivos `.woff2` SIL OFL versionados en `apps/storefront/src/app/fonts/`), eliminando tanto el bug intermitente del loader `next/font/google` en Next.js 15.5.31 en CI como cualquier dependencia de red hacia Google Fonts en build/runtime (0 peticiones a `fonts.googleapis.com` en `treatment`). La diferencia `control` vs. `treatment` mide de forma limpia el impacto de `next/image`, `next/font/local`, SSR de `PromoBanner`/`DynamicHomeSections`, paralelización/caching SSR (`Promise.all` + `?view=card`) y eliminación de `legacySlowWork` + `useTransition`, mientras que la mejora global acumulada respecto a `v0` se audita contra `docs/baseline/v0/snapshot.json`.
- [x] **Sin otro experimento Carril C activo en paralelo:** `EXP_ACTIVE=cwv_v1` es exclusivo (máximo 1 experimento activo simultáneamente; cardinalidad `< 10,000` series Mimir).
- [x] **Comparación desagregada por `device_class` (`desktop` / `mobile`) y `traffic_type` (`synthetic` / `real`).**
- [x] **Selectores `data-testid` verificados en ambas variantes (`control` y `treatment`):** el pipeline CI (`.github/workflows/deploy.yml`) ejecuta los smoke tests bloqueantes desktop + mobile `390px` sobre ambos brazos (`control` y `EXP_ACTIVE=cwv_v1` / `EXP_MODE=treatment`), incluyendo smoke check de `/_next/image` (`sharp` AVIF/WebP).

---

## 4. Resultados Empíricos (`control` vs. `treatment`)

> **Pending:** Completar tras desplegar a producción y cerrar la ventana de medición A/B de `24–48h` (`EXP_ACTIVE=cwv_v1`, `EXP_MODE=ab`, `DEFAULT_EXP_VARIANT=ab`).

- **Ventana real:** *Pending post-deploy 24–48h window*
- **Muestras válidas:** `control: n = ___` · `treatment: n = ___`
- **Trazas representativas (Tempo):** `control: <trace_id>` · `treatment: <trace_id>`

| Métrica | `control` (p75) | `treatment` (p75) | Delta | Veredicto |
| --- | ---: | ---: | ---: | :---: |
| Home LCP p75 Desktop / Mobile *(primaria)* | *Pending* | *Pending* | *Pending* | ⏳ |
| Journey transfer bytes p75 *(primaria)* | *Pending* | *Pending* | *Pending* | ⏳ |
| Journey transfer bytes `control` vs. `v0` congelado (`6,513,914 B`) *(desglose `compress: true` vs. `next/image`)* | *Pending* | `6,513,914 B` *(v0)* | *Pending* | ⏳ |
| CLS p75 (`home` / `plp` / `search` / `pdp`) *(secundaria)* | *Pending* | *Pending* | *Pending* | ⏳ |
| INP p75 (`plp` / `mobile` / `pdp`) *(secundaria)* | *Pending* | *Pending* | *Pending* | ⏳ |
| `blocking_time_ms` p75 & Long Tasks *(secundaria)* | *Pending* | *Pending* | *Pending* | ⏳ |
| Guardrail: HTTP `5xx` / JS errors (`happy-path`) | *Pending* | *Pending* | *Pending* | ⏳ |
| Guardrail: Conversión Desktop / Mobile (`390px`) | *Pending* | *Pending* | *Pending* | ⏳ |
| Guardrail: Pico RAM `storefront` (`< 576 MiB`) / `api` | *Pending* | *Pending* | *Pending* | ⏳ |

---

## 5. Decisión Final y Sunset

> **Pending:** Completar al finalizar la evaluación empírica de la ventana de `24–48h`.

- **Decisión:** *Pending (`Graduar al 100%` | `Iterar` | `Rollback`)*
- **Aprendizajes clave:** *Pending*
- **Sunset / Limpieza:** *Pending — PR de Contract que elimina `cwvExperiment.ts`, `legacySlowWork.js` y las ramas `control` una vez graduado al `100%`.*
