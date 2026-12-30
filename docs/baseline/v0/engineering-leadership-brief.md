# Audit Brief de Ingeniería (`v0`) — Riesgo Operativo, Arquitectura y Observabilidad

> **Audiencia:** Engineering Leadership (VP of Engineering, Engineering Managers, Platform/SRE Leads y Staff Peers).  
> **Propósito:** Sintetizar el estado real de `v0` desde la perspectiva de riesgo operativo, puntos ciegos de observabilidad, deuda arquitectónica (80% Frontend / 20% Backend), capacidad de plataforma y fronteras de ownership. *Este documento presenta únicamente el diagnóstico objetivo de `v0`; las opciones de ejecución y asignación de capacidad en el Q se tratan por separado.*

- **Versión y ventana:** `service_version="v0"`, `2026-12-23T15:30Z` → `2026-12-28T16:05Z` (~5 días continuos en VPS Hetzner 4 GB vía Coolify).
- **Evidencia congelada:** [`snapshot.json`](./snapshot.json) (`608` browser runs / `648` iteraciones, `553` API runs / `18,790` requests, Mimir 7d `~39,130` API reqs y `~6,544` muestras RUM, trazas Tempo y logs Loki).
- **Documentos complementarios de esta auditoría:**
  - Vista de Producto y Negocio: [`executive-summary.md`](./executive-summary.md)
  - Reporte técnico completo (métricas detalladas, diagramas, contraste W3C y citas de código): [`audit-report.md`](./audit-report.md)

---

## 1. Hallazgo Crítico de Liderazgo: Falla Silenciosa + Punto Ciego en Observabilidad

El resultado más relevante para liderazgo de ingeniería no es solo que `v0` tenga deuda técnica esperada, sino la combinación de **falla total en mobile + observabilidad RUM ciega a esa falla**:

- **Falla activa:** `mobile:happy-path` (`390px`) tiene **0.0% de tasa de éxito (`0/118`)**. En Loki (`{service_name="traffic-simulator"} |= "iteration_failed"`), el 100% de las iteraciones aborta por intercepción del sticky header sobre `.variant-pill` (`500g`).
- **Punto ciego en RUM:** en Mimir (`rum_cwv_samples_total`, `rum_funnel_events_total`) existen **0 series con `device_class="mobile"`**. El overflow horizontal del header sin media query mobile ([`globals.css:67-109`](../../../apps/storefront/src/app/globals.css#L67-L109)) expande el layout viewport de Chromium a `>= 768px`, haciendo que [`client.js:24-26`](../../../apps/storefront/src/lib/rum/client.js#L24-L26) (`window.innerWidth < 768`) clasifique el 100% del tráfico mobile como `"desktop"`.
- **Lectura operativa:** hoy el monitoreo RUM de campo *no detecta* regresiones exclusivas de mobile; el único mecanismo que expuso el incidente fue el journey sintético E2E.

---

## 2. Matriz de Riesgo Técnico-Operativo (`v0`)

| Riesgo | Dominio | Severidad | Detectabilidad actual en `v0` | Evidencia medida |
| --- | :---: | :---: | :---: | --- |
| **Bloqueo mobile `390px` + clasificación RUM rota** | FE + Obs | 🔴 Crítica | 🔴 Ciega en RUM (solo visible en sintético/Loki) | `0/118` mobile OK; `0` series `device_class="mobile"` en Mimir |
| **Crashes JS sin `ErrorBoundary` en Search** | FE | 🔴 Crítica | 🟢 Visible en `rum_errors_total{error_kind="js"}` | `94` crashes RUM / `95` page errors (`new RegExp` sin escapar) |
| **Errores HTTP `500` correlacionados en Promos** | BE + FE | 🔴 Crítica | 🟢 Trazado E2E (`storefront-web` ↔ `ecommerce-api`) | `94` HTTP `500` (`POST /api/cart/promo`, `VIPLEGACY`) |
| **Duplicación de lógica de pricing (×3 JS + Go) con drift** | FE + BE | 🔴 Alta | 🔴 Ciega (no hay tests unitarios ni monitoreo de paridad) | Drift activo de `$6.95` en envío gratis en [`checkout/page.js:47`](../../../apps/storefront/src/app/checkout/page.js#L47) |
| **Amplificación N+1 SQL bajo baja carga** | BE + DB | 🟠 Alta (latente) | 🟢 Visible en Tempo (`otelsql`) + pool waits | `80` SQL/vista en `/shop`, `45` en PDP, `760` pool waits (`max_open=15`) |
| **Degradación severa de CWV y Main Thread** | FE | 🟠 Alta | 🟡 Parcial (LCP en RUM; CLS/INP dan `NaN` en RUM) | Home LCP `5,580 ms`, PDP `resource_load_delay` `2,249 ms`, Search CLS `0.66`, `27,694` Long Tasks |
| **Race conditions por falta de cancelación en Search** | FE | 🟠 Alta | 🟢 Visible en `rum_client_fetch_overlapping_total` | `4,405` fetches solapados en `search` (`641` en `home`) |
| **Incumplimiento sistémico WCAG 2.2 AA** | FE | 🟠 Alta | 🔴 Ciega (sin `axe-core` ni gates en CI) | `8` áreas críticas rotas; `11/12` tokens de contraste `< 4.5:1` |
| **Payloads sin paginación, compresión ni cache HTTP** | BE + FE | 🟡 Media-Alta | 🟢 Visible en Mimir response size y simulator bytes | `/api/products` `115.1 KB` avg; `6.51 MB` / `121 reqs` por journey |
| **Capacidad de cómputo y memoria en VPS** | Platform | 🟢 Baja | 🟢 Visible en `lab-ecom-03-vps-health` | Host `763 MB` used / `4 GB`; apps `< 10%` de su límite Compose |

---

## 3. Diagnóstico Arquitectónico (80% Frontend / 20% Backend)

### 3.1 Frontend Architecture (`apps/storefront` — 80% de la deuda)
- **Uso invertido de Next.js 15 App Router:** las rutas críticas pierden las ventajas de RSC/Streaming. PDP (`products/[slug]/page.js`) es 100% `'use client'` con **5 `useEffect` encadenados secuencialmente**, lo que explica que el **78.7% de su LCP (`2,249 ms`)** sea `resource_load_delay` puro (`trace_id: ba7dbfd8e0a40d35fbc57481b42b509a`). En Home, SSR ejecuta 4 awaits secuenciales `cache: 'no-store'` y luego `DynamicHomeSections` vuelve a pedir `/api/banners` y `/api/products` client-side.
- **Deuda de rendimiento en Main Thread y Assets:** `legacySlowWork.js` ejecuta trabajo síncrono bloqueante (85–95 ms + deep clone) dentro de handlers de interacción, llevando el Blocking Time p75 hasta **1,758 ms** (Home) y **1,124 ms** (PLP), con INP en **248–296 ms**. Se suma `images: { unoptimized: true }` (hero PNG crudo de **1.2 MB**), `compress: false` y stylesheet bloqueante de Google Fonts.
- **Ausencia de arquitectura UI / Design System:** una sola hoja CSS monolítica de 816 líneas ([`globals.css`](../../../apps/storefront/src/app/globals.css)), sin tokens de color validados, sin primitivas accesibles (roles/teclado/focus-trap) y sin breakpoints mobile para navegación. Esto convierte cada pantalla nueva en riesgo de regresión WCAG y CLS.
- **Acoplamiento de dominio sin contrato único:** JS plano sin TypeScript y **3 copias independientes de reglas de negocio** (`pdpPricing.js`, `Sidecart.jsx`, `checkout/page.js`) desalineadas de `pricing.go`. Ya produjo un bug monetario silencioso (`$6.95`).

### 3.2 Backend & Data (`apps/api` + PostgreSQL — 20% de la deuda)
- **Riesgo de escalabilidad no lineal (N+1):** una carga de `/shop` dispara **80 queries SQL** (`trace_id: 55a34da5d15d5635cb0f8a9fe2a16ff1`, 254 spans) y una vista PDP **45 queries**. Incluso con tráfico sintético moderado y 24 productos, el pool (`max_open = 15`) ya acumuló **760 esperas** (`db_sql_connection_wait_total`). Ante un aumento de concurrencia o catálogo (ej. 500 SKUs), este patrón satura conexiones antes que CPU o RAM.
- **Eficiencia de red y contratos chatty:** `GET /api/products` devuelve `115.1 KB` por respuesta (`SELECT *`, todas las variantes y campos largos sin paginar ni comprimir), `GET /api/search` `30.2 KB` (p95 `470.7 ms` con `ILIKE '%q%'` y jitter inverso), y PDP requiere 5 endpoints distintos para renderizar una ficha completa. No hay `Cache-Control`, `ETag` ni compresión HTTP.
- **Estabilidad de errores y Rate Limiting:** `POST /api/cart/promo` tiene una rama de error `500` en código (`VIPLEGACY`, `94` ocurrencias). El rate limiter token-bucket funciona correctamente frente a ráfagas anónimas (`580` HTTP `429` en Mimir; `33.3%` bloqueado en el perfil anónimo del simulator).

### 3.3 Plataforma, Observabilidad y QA/CI
- **Infraestructura sana (no es cuello de botella):** sobre el VPS Hetzner de 4 GB, el uso actual de memoria de los servicios de aplicación es mínimo: `storefront` **71.8 MB** (pico `79.4 MB`, `9.4%` del límite), `api` **13.3 MB** (`5.2%`), `postgres` **24.8 MB** (`4.8%`, DB `9.1 MB`), `otel-collector` **61.9 MB** (`32.2%`), `traffic-simulator` **417.9 MB** (`27.2%`).
- **Huecos en la cadena de detección:**
  1. **CI/CD sin quality gates:** `.github/workflows/deploy.yml` solo valida Docker build/compose; no existen tests unitarios de pricing, tests E2E mobile, escaneos `axe-core` ni budgets de CWV.
  2. **Brechas en RUM vs. Sintético:** además del sesgo `device_class="mobile"`, las métricas `rum_cwv_inp_ms` y `rum_cwv_cls` dan `NaN` en Mimir por el ciclo de vida de sesiones sintéticas cortas; hoy dependemos del SQLite del simulator para CLS/INP y retención mayor a 14 días (límite de Grafana Cloud Free).
  3. **Separación de señal real vs. sintética:** el `98.7%` del volumen en Mimir es sintético (`87` muestras reales desktop) y `ecommerce-api` contiene middleware de latencia simulada (`0.5x–1.5x baseMS`) + jitter en búsqueda; toda evaluación de mejoras debe separar ganancia real de arquitectura frente a cambios en esa configuración.

---

## 4. Frontera de Ownership y Dependencias Técnicas

Para entender qué áreas son independientes y dónde existe acoplamiento cross-team (sin definir aún planes de sprint):

| Frontera | Hallazgos contenidos en este dominio | Acoplamiento externo |
| --- | --- | --- |
| **100% Frontend (`apps/storefront`)** | Reflow mobile `390px` + fix `device_class` RUM · Debounce/`AbortController`/escape `RegExp`/`ErrorBoundary` en Search · Eliminación de `legacySlowWork.js` · `next/image`, `next/font`, `compress: true`, `PromoBanner` SSR/aspect-ratio · Remediación WCAG 2.2 AA y primitivas de Design System. | Ninguno — ejecutable sin cambios en Go API. |
| **100% Backend (`apps/api`)** | Fix `500` `VIPLEGACY` → error cliente controlado · Eliminación de N+1 SQL (`JOIN`/batching) en `ListProducts`, `ListCategories`, `GetProductInventory`, `GetProductRecommendations` · Compresión HTTP y headers `Cache-Control`/`ETag` · Indexación `tsvector`/`pg_trgm` para búsqueda. | Ninguno si se mantienen respuestas retrocompatibles. |
| **Contrato compartido (FE ↔ BE)** | **1) Pricing:** consolidar `CartResponse.pricing` como única fuente de verdad en Sidecart/Checkout (eliminando el drift de `$6.95`). **2) Contrato de PDP:** pasar de 5 endpoints secuenciales a payload compuesto/paralelo para RSC. **3) Paginación/proyección de catálogo:** reducir `/api/products` de `115 KB` a listados livianos paginados. | Requiere versionado o parámetros opt-in (`?include=`, `?limit=`) para despliegue incremental sin romper clientes. |
| **Observabilidad & CI** | Validar aparición de `device_class="mobile"` en Mimir, cubrir el gap de retención con snapshots (`scripts/capture-baseline.mjs`) y añadir gates automatizados (pricing tests, mobile smoke, `axe-core`) en CI. | Transversal a FE y BE. |
