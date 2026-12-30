# Auditoría Baseline de Producción — `v0` (`lab-ecommerce-legacy`)

> **Propósito:** Establecer la línea base empírica e inmutable de `v0` en producción como evidencia objetiva (*antes vs. después*) para justificar, priorizar y validar la modernización arquitectónica hacia **`v1`**.  
> **Enfoque:** 80% Frontend Architecture, Web Performance & Accessibility / 20% Backend, Database & Platform.

- **Versión auditada:** `service_version="v0"` (`main` en `davidskdevgithub/lab-ecommerce-legacy`)
- **Entorno:** Producción (VPS Hetzner 4 GB RAM vía Coolify) — Storefront (`shop.2.31.228.185.sslip.io`), API (`api.2.31.228.185.sslip.io`), Simulator (`sim.2.31.228.185.sslip.io`)
- **Ventana de datos congelada:** `2026-12-23T15:30:51Z` → `2026-12-28T16:05:37Z` (~5 días continuos)
- **Volumen de evidencia:** **608 browser runs** (**648 iteraciones** Playwright 4G / 4x CPU) + **553 API runs** (**18,790 requests** en SQLite) + **~39,130 requests API** y **~6,544 muestras CWV** en Grafana Cloud (`broadbullfrog3255`)
- **Snapshot inmutable:** [`docs/baseline/v0/snapshot.json`](./snapshot.json)
- **Roadmap derivado:** [`docs/baseline/v0/v1-roadmap.md`](./v1-roadmap.md)

---

## 1. Resumen Ejecutivo y Scorecard de SLOs (`v0` vs. Objetivo `v1`)

La tienda `v0` completa el flujo end-to-end en desktop, pero presenta **fallos severos en conversión mobile, Core Web Vitals, resiliencia de búsqueda, accesibilidad WCAG 2.2 AA y eficiencia de datos**. La plataforma subyacente (VPS Hetzner 4 GB) opera con amplio margen de memoria, lo que confirma que los cuellos de botella son **arquitectónicos (código y diseño de datos)** y no de infraestructura.

| Dominio | Métrica | Baseline `v0` | Objetivo `v1` (SLO) | Fuente autoritativa | Estado |
| --- | --- | ---: | ---: | --- | :---: |
| **FE · Conversión Mobile** | Tasa de éxito `mobile:happy-path` (`390px`) | **0.0%** (`0/118`) | **≥ 99.0%** | Simulator SQLite + Loki | 🔴 Crítico |
| **FE · Conversión Desktop** | Tasa de éxito `desktop:happy-path` | **100.0%** (`412/412`) | **≥ 99.0%** | Simulator SQLite | 🟢 Cumple |
| **FE · CWV LCP (Home)** | LCP p75 Desktop / Mobile (4G + 4x CPU) | **5,580 ms** / **5,552 ms** | **≤ 2,500 ms** | Simulator SQLite | 🔴 Poor |
| **FE · CWV LCP (PDP)** | LCP p75 RUM / Sintético Desktop | **2,856.8 ms** / **2,812 ms** | **≤ 2,500 ms** | Mimir RUM + Simulator | 🟠 Needs Impr. |
| **FE · LCP Sub-part (PDP)** | `resource_load_delay` p75 (waterfall) | **2,249.4 ms** (~78% LCP) | **≤ 400 ms** | Mimir RUM (`web-vitals`) | 🔴 Crítico |
| **FE · CWV CLS** | CLS p75 `search` / `pdp` (Desktop) | **0.6608** / **0.2071** | **≤ 0.10** | Simulator SQLite | 🔴 Poor |
| **FE · CWV INP** | INP p75 `plp` (happy / edge) / `mobile` | **248 ms** / **296 ms** / **208 ms** | **≤ 200 ms** | Simulator SQLite | 🟠 Needs Impr. |
| **FE · Main Thread** | Blocking Time p75 `home` / Long Tasks (7d) | **1,757.6 ms** / **27,694** | **≤ 200 ms** / mínimo | Mimir RUM | 🔴 Crítico |
| **FE · Peso por Journey** | Transferencia p75 Desktop `happy-path` | **6.51 MB** (`121 reqs`) | **≤ 1.50 MB** (`≤ 40 reqs`) | Simulator SQLite | 🔴 Crítico |
| **FE · Estabilidad Search** | Fetches solapados (7d) / Crashes JS (7d) | **4,405** / **94** (95 sim) | **0** / **0** | Mimir RUM + Simulator | 🔴 Crítico |
| **FE · Accesibilidad** | Fallos críticos WCAG 2.2 AA / Contraste AA | **8 áreas** / **11/12 fallan** | **0 críticos** / **100% AA** | Auditoría de código + W3C | 🔴 Crítico |
| **BE · N+1 PostgreSQL** | Queries SQL en `GET /shop` / vista PDP | **80** / **45** queries | **≤ 3** / **≤ 4** queries | Tempo (`otelsql`) | 🔴 Crítico |
| **BE · Payload API** | Tamaño medio `GET /api/products` | **115.1 KB** (sin gzip) | **≤ 25 KB** (paginado+gzip) | Mimir API | 🔴 Crítico |
| **BE · Latencia API** | p95 `GET /api/search` / `GET /api/products` | **470.7 ms** / **265.0 ms** | **≤ 150 ms** / **≤ 100 ms** | Mimir API | 🟠 Degradado |
| **BE · Confiabilidad** | HTTP `500` en 7d (`POST /api/cart/promo`) | **94** (`VIPLEGACY`) | **0** | Mimir API + Tempo | 🔴 Crítico |
| **Platform · VPS RAM** | Uso actual host / pico `storefront` / `api` | **763 MB** / **79 MB** / **17 MB** | **< 75% límites** | Mimir Infra | 🟢 Saludable |

---

## 2. Deep-Dive Frontend Architecture & Web Performance (80%)

### 2.1 Core Web Vitals y Transferencia por Ruta (Playwright 4G / 4x CPU — `n = 608 runs`)

Datos agregados sobre las iteraciones crudas persistidas en SQLite (`docs/baseline/v0/snapshot.json`):

| Perfil / Ruta | LCP p50 | LCP p75 | LCP p95 | TTFB p75 | CLS p75 | INP p75 | Transfer p75 | Reqs p75 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Desktop `happy-path`** (`412 iters`, 100% OK) | | | | | | | **6,513.9 KB** | **121** |
| └ `home` | 5,520 ms | **5,580 ms** | 5,697 ms | 565.8 ms | 0.0320 | — | 2,488.2 KB | 32 |
| └ `plp` | 1,104 ms | 1,160 ms | 1,244 ms | 305.4 ms | 0.0320 | **248 ms** | 1,469.4 KB | 25 |
| └ `search` | 496 ms | 540 ms | 620 ms | 32.4 ms | **0.6608** | 104 ms | 1,575.8 KB | 32 |
| └ `pdp` | 2,678 ms | **2,812 ms** | 3,006 ms | 515.8 ms | **0.2071** | 184 ms | 976.0 KB | 27 |
| └ `sidecart` | — | — | — | — | 0.0000 | 88 ms | 11.7 KB | 3 |
| └ `checkout` | — | — | — | — | 0.0000 | 88 ms | 1.6 KB | 2 |
| **Desktop `edge-cases`** (`118 iters`, 100% OK*) | | | | | | | **6,398.8 KB** | **119** |
| └ `plp` (filtros/orden intensivo) | 1,128 ms | 1,180 ms | 1,248 ms | 308.6 ms | 0.0003 | **296 ms** | 1,469.4 KB | 25 |
| └ `search` (incluye crash `RegExp`) | 512 ms | 559 ms | 698 ms | 33.7 ms | **0.1395** | 120 ms | 1,551.6 KB | 32 |
| └ `pdp` (incluye promo `VIPLEGACY`) | — | — | — | — | **0.1605** | 126 ms | 374.5 KB | 13 |
| **Mobile `happy-path`** (`118 iters`, **0% OK**) | | | | | | | **5,595.2 KB** | **90** |
| └ `home` | 5,500 ms | **5,552 ms** | 5,633 ms | 560.4 ms | 0.0725 | — | 2,488.2 KB | 32 |
| └ `plp` | 866 ms | 929 ms | 1,020 ms | 301.6 ms | 0.0725 | **208 ms** | 1,469.4 KB | 25 |
| └ `search` *(aborta al pasar a PDP)* | 484 ms | 512 ms | 572 ms | 31.2 ms | **0.3589** | 104 ms | 1,575.8 KB | 32 |

*\*`desktop:edge-cases` completa el guion registrando 213 errores de consola, 95 page errors (`RegExp`) y 213 errores HTTP (`400`/`500`).*

### 2.2 Anatomía del LCP: Home (5.58 s) y Waterfall de 5 `useEffect` en PDP (2.86 s)

1. **Home (`5,580 ms` p75):** cuatro causas acumulativas verificadas en código:
   - Imagen hero cruda [`public/images/hero-roastery.png`](../../../apps/storefront/public/images/hero-roastery.png) de **1.2 MB** servida vía `<img src="/images/hero-roastery.png" />` sin `next/image`, sin `width`/`height` ni `fetchPriority="high"` ([`src/app/page.js:35`](../../../apps/storefront/src/app/page.js#L35)), con `images: { unoptimized: true }` y `compress: false` en [`next.config.mjs:16-20`](../../../apps/storefront/next.config.mjs#L16-L20).
   - **4 fetches SSR secuenciales** con `cache: 'no-store'` (`/api/banners` → `/api/categories` → `/api/products?featured=true` → `/api/products`) en [`src/app/page.js:13-16`](../../../apps/storefront/src/app/page.js#L13-L16) (`TTFB p75 = 565.8 ms`).
   - Stylesheet render-blocking de Google Fonts en [`src/app/layout.js:27-30`](../../../apps/storefront/src/app/layout.js#L27-L30).
   - Doble fetch client-side redundante en [`DynamicHomeSections.jsx:17-29`](../../../apps/storefront/src/components/DynamicHomeSections.jsx#L17-L29) que vuelve a descargar `/api/banners` y `/api/products` (~115 KB) 450 ms después de hidratar.

2. **PDP (`2,856.8 ms` RUM p75):** la descomposición de sub-partes de `web-vitals/attribution` en Mimir demuestra que el **78.7% del LCP** es `resource_load_delay` puro:

| Ruta (RUM 7d) | `ttfb` p75 | `resource_load_delay` p75 | `resource_load_duration` p75 | `element_render_delay` p75 | Cuello de botella dominante |
| --- | ---: | ---: | ---: | ---: | --- |
| **`pdp`** | 524.7 ms | **2,249.4 ms** | 525.0 ms | 127.0 ms | **Discovery tardío de imagen hero** (página 100% `'use client'` + waterfall) |
| **`plp`** | 349.3 ms | 228.0 ms | 571.2 ms | 327.4 ms | Descarga de imágenes sin optimizar + render JS |
| **`search`** | 38.7 ms | 37.5 ms | 37.5 ms | **535.8 ms** | Render/hydration client-side (`runHeavyCatalogTransform`) |

La traza real de Tempo **`ba7dbfd8e0a40d35fbc57481b42b509a`** (**169 spans, 3,695 ms**) captura exactamente el encadenamiento de los 5 `useEffect` en [`src/app/products/[slug]/page.js:46-114`](../../../apps/storefront/src/app/products/%5Bslug%5D/page.js#L46-L114) más el error `500` correlacionado al aplicar `VIPLEGACY`:

```mermaid
sequenceDiagram
    autonumber
    participant Browser as "storefront-web (PDP 'use client')"
    participant API as "ecommerce-api (Go)"
    participant DB as "PostgreSQL (otelsql)"

    Note over Browser: trace_id: ba7dbfd8e0a40d35fbc57481b42b509a (169 spans, 3,695 ms)
    Browser->>API: 1. GET /api/products/{slug}
    API->>DB: SELECT product + category (2 queries)
    DB-->>API: product JSON
    API-->>Browser: 200 OK (imagen hero recien descubierta aqui -> resource_load_delay 2,249 ms)

    Browser->>API: 2. GET /api/products/{id}/variants (espera step 1)
    API->>DB: SELECT product_variants
    API-->>Browser: 200 OK

    Browser->>API: 3. GET /api/products/{id}/inventory (espera step 2)
    API->>DB: N+1 stock_quantity por cada variante
    API-->>Browser: 200 OK (inyecta .inventory-strip sin espacio -> CLS)

    Browser->>API: 4. GET /api/products/{id}/reviews (espera step 3)
    API->>DB: SELECT reviews
    API-->>Browser: 200 OK (inyecta seccion reviews -> CLS)

    Browser->>API: 5. GET /api/products/{id}/recommendations (espera step 4)
    API->>DB: N+1 category + reviews + variants x 4 recs
    API-->>Browser: 200 OK (total 45 sql.conn.query en la vista)

    Browser->>API: POST /api/cart/promo {"code": "VIPLEGACY"}
    API-->>Browser: 500 Internal Server Error (span error + rum_errors_total fetch=94)
```

### 2.3 Fallo Bloqueante Mobile (`0.0%` éxito) y Hallazgo de Telemetría en RUM

El **100% de las iteraciones mobile** (`118/118`) fracasan al intentar seleccionar una variante (`500g`) en PDP después del paso `search`:
- **Evidencia en Loki** (`{service_name="traffic-simulator"} |= "iteration_failed"`, ej. `trace_id: 2dc9824debd571d8329d9b9588867ddb`): `click: Timeout 12000ms exceeded — waiting for locator('.variant-pill').filter({ hasText: '500g' })`.
- **Causa raíz en CSS:** [`globals.css:67-109`](../../../apps/storefront/src/app/globals.css#L67-L109) define `.site-header { position: sticky; top: 0; z-index: 40; }` y `.header-inner` con navegación horizontal fija (`.main-nav` de 6 ítems + input `210px` + botón carrito) **sin breakpoint ni reflow para `< 960px`** ([`globals.css:796-816`](../../../apps/storefront/src/app/globals.css#L796-L816) solo colapsa grids, no el header).
- **Efecto secundario crítico descubierto en RUM:** al desbordar horizontalmente el header en un viewport de `390px`, el layout viewport de Chromium con `isMobile: true` se expande a `>= 768px`. Como [`src/lib/rum/client.js:24-26`](../../../apps/storefront/src/lib/rum/client.js#L24-L26) determina `device_class` mediante `window.innerWidth < 768`, **el 100% del tráfico mobile queda mal clasificado como `desktop` en Grafana Mimir** (`0` series `device_class="mobile"` en métricas RUM). Esto constituye un **defecto doble**: impide comprar en mobile y deja ciego al monitoreo RUM mobile.

### 2.4 Main Thread, CLS, Search Race Conditions y Pricing Drift

- **Hydration & Main Thread (Mimir RUM 7d):**
  - `rum_hydration_ms` p75: Home **2,657 ms**, PLP **2,625 ms**, PDP **1,325 ms**, Search **1,324 ms**.
  - `rum_blocking_time_ms` p75: Home **1,757.6 ms**, PLP **1,123.6 ms**, Search **927.8 ms**, PDP **717.9 ms** (**27,694 Long Tasks** acumuladas).
  - Causa directa del INP degradado (`plp` **248–296 ms**, `pdp` **184 ms**): trabajo síncrono bloqueante en [`src/lib/legacySlowWork.js:4-66`](../../../apps/storefront/src/lib/legacySlowWork.js#L4-L66) (`runHeavyCatalogTransform` quema ~95 ms + deep clone `JSON.parse(JSON.stringify(...))` por filtro/búsqueda; `runHeavyVariantRecalculation` quema ~85 ms por click en variante).
- **CLS severo (`search` 0.6608, `pdp` 0.2071):**
  - [`PromoBanner.jsx:13-24`](../../../apps/storefront/src/components/PromoBanner.jsx#L13-L24) devuelve `null` inicialmente y 350 ms después + fetch `/api/banners` inserta una barra sobre el header empujando todo el viewport.
  - Imágenes sin `width`/`height`/`aspect-ratio` en Home, PLP, Search y PDP.
  - Bloques dinámicos (`.inventory-strip`, reviews, recomendaciones en PDP; `DynamicHomeSections` en Home) sin altura reservada ni skeletons.
- **Search Race Conditions, Crash JS y Zero-Results:**
  - **4,405 fetches solapados** en `search` (`rum_client_fetch_overlapping_total`) y **641** en `home`: ni [`Header.jsx:16-30`](../../../apps/storefront/src/components/Header.jsx#L16-L30) ni [`search/page.js:23-51`](../../../apps/storefront/src/app/search/page.js#L23-L51) implementan debounce ni `AbortController`; combinado con el jitter inverso de `/api/search` (queries cortas tardan 220–340 ms extra), respuestas viejas pisan resultados nuevos.
  - **94 errores JS en RUM** (`rum_errors_total{route_template="search", error_kind="js"}`) y **95 page errors** en el simulator: [`search/page.js:68`](../../../apps/storefront/src/app/search/page.js#L68) ejecuta `new RegExp(activeQuery, "gi")` sin escapar metacaracteres ni `ErrorBoundary`, crasheando la página ante consultas como `"roast [light"`.
  - **188 eventos `search_zero_results`** sobre 5,145 búsquedas: `/api/search` usa `ILIKE '%q%'` solo sobre `name` y `description`, ignorando `flavor_notes`, `brew_methods`, `roast_level` y typos.
- **Lógica de negocio duplicada con drift real:**
  - Las reglas de suscripción (-15%), bundle 3+ bolsas (-10%), envío gratis (≥ $50) y promo codes (`FIRST10`, `ROAST15`, `FREESHIP`) están copiadas en **3 archivos JS** ([`pdpPricing.js`](../../../apps/storefront/src/lib/pdpPricing.js), [`Sidecart.jsx:10-70`](../../../apps/storefront/src/components/Sidecart.jsx#L10-L70) y [`checkout/page.js:12-66`](../../../apps/storefront/src/app/checkout/page.js#L12-L66)) además de Go ([`pricing.go`](../../../apps/api/internal/pricing/pricing.go)).
  - **Drift activo en Checkout (`checkout/page.js:47`):** evalúa `subtotal >= 5000` *antes* del descuento promocional, mientras que el backend Go y Sidecart evalúan el importe *post-descuento*, provocando diferencias de `$6.95` entre el total estimado en UI y el total cobrado al confirmar la orden.

### 2.5 Auditoría de Accesibilidad — WCAG 2.2 AA

Se realizó una auditoría estática exhaustiva sobre `apps/storefront/src/` y medición matemática de contraste (fórmula de luminancia relativa W3C) sobre todos los tokens muted de `globals.css`.

#### Violaciones estructurales detectadas

| Criterio WCAG 2.2 AA | Severidad | Evidencia verificada en código |
| --- | :---: | --- |
| **2.4.7 Focus Visible** | 🔴 Crítica | [`globals.css:15-23`](../../../apps/storefront/src/app/globals.css#L15-L23) elimina globalmente el foco (`*:focus { outline: none !important; box-shadow: none !important; }`). |
| **2.1.1 Keyboard** & **4.1.2 Name, Role, Value** | 🔴 Crítica | Controles interactivos construidos con `<div>`/`<span>` sin `role`, `tabIndex` ni handlers de teclado en [`Header.jsx:42-64`](../../../apps/storefront/src/components/Header.jsx#L42-L64), [`ProductCard.jsx:31,57`](../../../apps/storefront/src/components/ProductCard.jsx#L31-L59), [`CatalogBrowser.jsx:79-140`](../../../apps/storefront/src/components/CatalogBrowser.jsx#L79-L140), [`products/[slug]/page.js:250-375`](../../../apps/storefront/src/app/products/%5Bslug%5D/page.js#L250-L375) (variantes, suscripción, stepper, Add to Bag), [`PromoBanner.jsx:32`](../../../apps/storefront/src/components/PromoBanner.jsx#L32) y [`Footer.jsx:29-40`](../../../apps/storefront/src/components/Footer.jsx#L29-L40). |
| **4.1.2 / 2.1.2 / 2.4.3 Dialog Modal** | 🔴 Crítica | [`Sidecart.jsx:99-111`](../../../apps/storefront/src/components/Sidecart.jsx#L99-L111) carece de `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, focus trap, retorno de foco al cerrar y cierre con tecla `Escape`. |
| **2.4.11 Focus Not Obscured** & **1.4.10 Reflow** | 🔴 Crítica | Sticky header sin adaptación mobile en [`globals.css:67-86`](../../../apps/storefront/src/app/globals.css#L67-L86) provoca scroll horizontal en `390px` y oculta/intercepta elementos interactivos. |
| **1.1.1 Non-text Content** | 🟠 Alta | `<img>` sin atributo `alt` en [`page.js:35,58`](../../../apps/storefront/src/app/page.js#L35-L58), [`Header.jsx:95`](../../../apps/storefront/src/components/Header.jsx#L95), [`ProductCard.jsx:34`](../../../apps/storefront/src/components/ProductCard.jsx#L34), [`products/[slug]/page.js:206,216`](../../../apps/storefront/src/app/products/%5Bslug%5D/page.js#L206-L216) y [`Sidecart.jsx:153`](../../../apps/storefront/src/components/Sidecart.jsx#L153). |
| **1.3.1 / 3.3.2 Labels & Instructions** | 🟠 Alta | Inputs sin `<label>` ni `aria-label` (solo `placeholder`) en [`Header.jsx:71`](../../../apps/storefront/src/components/Header.jsx#L71), [`search/page.js:90`](../../../apps/storefront/src/app/search/page.js#L90), [`CatalogBrowser.jsx:152`](../../../apps/storefront/src/components/CatalogBrowser.jsx#L152) (`<select>`), [`Sidecart.jsx:233`](../../../apps/storefront/src/components/Sidecart.jsx#L233), [`checkout/page.js:211-285`](../../../apps/storefront/src/app/checkout/page.js#L211-L285) (9 campos) y [`Footer.jsx:70`](../../../apps/storefront/src/components/Footer.jsx#L70). Botón carrito solo ícono sin `aria-label` en [`Header.jsx:126`](../../../apps/storefront/src/components/Header.jsx#L126). |
| **1.3.1 Heading Hierarchy** | 🟡 Media | Saltos de `<h1>` a `<h4>` y títulos visuales en `<div>` en [`page.js:49,69`](../../../apps/storefront/src/app/page.js#L49-L69), [`DynamicHomeSections.jsx:44,61`](../../../apps/storefront/src/components/DynamicHomeSections.jsx#L44-L61), [`products/[slug]/page.js:417,444`](../../../apps/storefront/src/app/products/%5Bslug%5D/page.js#L417-L444), [`checkout/page.js:207,315`](../../../apps/storefront/src/app/checkout/page.js#L207-L315) y [`Footer.jsx:16`](../../../apps/storefront/src/components/Footer.jsx#L16). |

#### Contraste medido — SC 1.4.3 Contrast Minimum (umbral AA texto normal: `≥ 4.5:1`)

De **12 tokens auditados**, **11 fallan WCAG AA** (el único que pasa es `.promo-cta` con `5.01:1`, desmintiendo el comentario del CSS legacy):

| Selector (`globals.css`) | Foreground | Background | Ratio medido | Veredicto AA |
| --- | :---: | :---: | ---: | :---: |
| `.header-search-input::placeholder` | `#b4aba1` | `#f8f6f2` | **2.10:1** | 🔴 FAIL |
| `.product-sub-hint` | `#b4aaa0` | `#fdfcfa` | **2.23:1** | 🔴 FAIL |
| `.legacy-input::placeholder` | `#b5aca2` | `#ffffff` | **2.24:1** | 🔴 FAIL |
| `.cat-count` | `#b2a89d` | `#fdfcfa` | **2.28:1** | 🔴 FAIL |
| `.brand-sub` | `#b0a69b` | `#fdfcfa` | **2.33:1** | 🔴 FAIL |
| `.product-meta-muted` | `#ada49a` | `#fdfcfa` | **2.39:1** | 🔴 FAIL |
| `.section-muted-link` | `#a79e94` | `#f8f6f2` | **2.44:1** | 🔴 FAIL |
| `.product-notes-line` | `#9f958b` | `#fdfcfa` | **2.87:1** | 🔴 FAIL |
| `.filter-group-title` | `#9e948a` | `#fdfcfa` | **2.90:1** | 🔴 FAIL |
| `.footer-muted` | `#70655c` | `#1f1916` | **3.06:1** | 🔴 FAIL |
| `.variant-label` | `#8f8479` | `#f8f6f2` | **3.39:1** | 🔴 FAIL |
| `.promo-cta` | `#9e8f81` | `#2b211b` | **5.01:1** | 🟢 PASS |

---

## 3. Deep-Dive Backend, Database & Platform (20%)

### 3.1 Amplificación SQL N+1 (Tempo + `otelsql`) y Presión en el Pool

La traza **`55a34da5d15d5635cb0f8a9fe2a16ff1`** (`storefront-ssr GET /shop`, **254 spans totales, 432.4 ms**) evidencia **80 `sql.conn.query`** para renderizar una sola página de catálogo:

```mermaid
flowchart LR
    SSR["storefront-ssr: GET /shop<br/>(432.4 ms, 254 spans)"] --> CAT["GET /api/categories"]
    SSR --> PROD["GET /api/products<br/>(115.1 KB promedio)"]

    CAT --> Q1["1x SELECT * FROM categories"]
    CAT --> Q2["6x SELECT COUNT(*) FROM products<br/>(N+1 en ListCategories)"]

    PROD --> Q3["1x SELECT * FROM products<br/>(24 filas, sin paginacion)"]
    PROD --> HYD["hydrateProductsNPlusOne()<br/>(3 queries x 24 productos = 72 queries)"]
    HYD --> Q4["24x SELECT category"]
    HYD --> Q5["24x SELECT COUNT/AVG reviews"]
    HYD --> Q6["24x SELECT * product_variants"]

    Q1 & Q2 & Q3 & Q4 & Q5 & Q6 --> PG[("PostgreSQL 16<br/>80 sql.conn.query por vista<br/>760 pool waits acumulados")]
```

El mismo patrón ocurre en [`handlers.go:205-212`](../../../apps/api/internal/handlers/handlers.go#L205-L212) (`ListCategories`), [`handlers.go:341-359`](../../../apps/api/internal/handlers/handlers.go#L341-L359) (`GetProductInventory`: N+1 por cada variante), [`handlers.go:445`](../../../apps/api/internal/handlers/handlers.go#L445) (`GetProductRecommendations`) y [`handlers.go:512`](../../../apps/api/internal/handlers/handlers.go#L512) (`SearchProducts`), generando **760 esperas en el pool** (`db_sql_connection_wait_total` con `max_open = 15`).

### 3.2 Payloads, Latencia API y Errores (Mimir 7d + Simulator API `n = 553 runs`)

| Endpoint (`ecommerce-api`) | Latencia p50 | Latencia p95 | Payload medio | Observación `v0` |
| --- | ---: | ---: | ---: | --- |
| `GET /api/products` | 131.5 ms | **265.0 ms** | **115.1 KB** | `SELECT *`, 257 variantes + `metadata`/`tasting_story`, sin paginación ni gzip/cache. |
| `GET /api/search` | 141.5 ms | **470.7 ms** | **30.2 KB** | `ILIKE '%q%'` + N+1 + jitter inverso por longitud de query (`220–340 ms` en `len <= 3`). |
| `GET /api/products/{id}/recommendations` | 99.2 ms | 169.2 ms | **25.4 KB** | N+1 de hidratación sobre 4 recomendaciones con todas sus variantes. |
| `GET /api/categories` | 93.5 ms | 160.5 ms | 2.3 KB | N+1 de conteo por categoría + `internal_notes` expuesto en JSON. |
| `GET /api/products/{slug}` | 91.0 ms | 150.0 ms | 2.5 KB | Fragmentado deliberadamente para forzar el waterfall de 5 llamadas en PDP. |
| `GET /api/products/{id}/variants` | 88.0 ms | 153.6 ms | 3.9 KB | Llamada separada del PDP. |
| `GET /api/products/{id}/inventory` | 95.6 ms | 149.6 ms | 1.4 KB | N+1 por variante (`SELECT stock_quantity WHERE id = $1`). |
| `POST /api/cart/promo` | 91.6 ms | 144.0 ms | 0.6 KB | **94 × HTTP `500`** (`VIPLEGACY` en [`cart_checkout.go:329-342`](../../../apps/api/internal/handlers/cart_checkout.go#L329-L342)) + **117 × `400`**. |

- **Distribución de códigos HTTP (Mimir 7d, ~39,130 requests):** `200`: 37,933 · `201`: 406 · `429`: **580** (`GET /api/*` anónimo — confirmado en simulator: 600 × `429` sobre 1,800 reqs = 33.3% en perfil `catalog:anonymous`) · `400`: 117 · `500`: **94**.
- **Ancho de banda en 553 API runs:** **390.9 MB** transferidos en 18,790 requests (**20.8 KB/req** promedio sin compresión).

### 3.3 Salud del VPS (Hetzner 4 GB RAM)

| Contenedor | RAM actual | Pico 7d | % de límite Compose | Estado |
| --- | ---: | ---: | ---: | :---: |
| `traffic-simulator` (límite `1536m`) | 417.9 MB | 626.8 MB | 27.2% | 🟢 |
| `storefront` (límite `768m`) | 71.8 MB | 79.4 MB | 9.4% | 🟢 |
| `otel-collector` (límite `192m`) | 61.9 MB | 114.6 MB | 32.2% | 🟢 |
| `postgres` (límite `512m`) | 24.8 MB | 38.5 MB | 4.8% | 🟢 |
| `api` (límite `256m`) | 13.3 MB | 17.3 MB | 5.2% | 🟢 |
| `coolify-proxy` | 26.6 MB | 40.3 MB | 0.7% | 🟢 |

Memoria del host: **763 MB used** / **2,251 MB page cache** / **482 MB free** (`load_1m = 1.22`, PostgreSQL DB size = **9.1 MB**, 4 backends activos sobre `max = 60`). El VPS tiene margen holgado para incorporar caching/compresión y un servicio de búsqueda/BFF liviano en `v1`.

---

## 4. Caveats Metodológicos y Reproducibilidad

1. **Composición de tráfico (98.7% sintético / 1.3% real):** las 6,544 muestras RUM en Mimir incluyen solo 87 muestras reales (`traffic_type="real"`, todas desktop). Toda lectura comparativa en `v1` debe segmentarse explícitamente por `traffic_type`.
2. **Sesgo de clasificación `device_class="mobile"` en RUM:** como se demostró en la §2.3, el overflow del header en `390px` impide que `window.innerWidth < 768` se cumpla en `v0`. En `v1`, al corregir el reflow responsive (y reforzar la detección en `client.js`), las series `device_class="mobile"` aparecerán en Mimir por primera vez.
3. **`NaN` en INP/CLS de RUM Mimir:** en sesiones sintéticas cortas sin cierre de pestaña estándar, `web-vitals` reporta principalmente LCP/TTFB/FCP; la fuente autoritativa de CLS e INP para `v0` es la telemetría Playwright/CDP del `traffic-simulator`.
4. **Retención de 14 días en Grafana Cloud Free:** todos los datos de Mimir, Tempo, Loki y SQLite quedaron congelados en [`docs/baseline/v0/snapshot.json`](./snapshot.json).
5. **Latencia simulada en API:** [`middleware.go:81-104`](../../../apps/api/internal/middleware/middleware.go#L81-L104) inyecta `0.5x–1.5x` `SIMULATED_LATENCY_MS` y [`handlers.go:473-490`](../../../apps/api/internal/handlers/handlers.go#L473-L490) agrega jitter inverso en `/api/search`. Al evaluar `v1`, se reportará por separado la ganancia real (eliminación de N+1, payload, caching y compresión) frente al ajuste de latencia sintética.

### Cómo capturar `v1` y generar el diff automático `v0 vs. v1`

```bash
# 1. Capturar snapshot de v1 contra el traffic-simulator
node scripts/capture-baseline.mjs capture \
  --version v1 \
  --sim-url http://sim.2.31.228.185.sslip.io \
  --out docs/baseline/v1/snapshot.json

# 2. Imprimir tabla comparativa Markdown v0 vs. v1 con deltas y estado de SLOs
node scripts/capture-baseline.mjs diff \
  docs/baseline/v0/snapshot.json \
  docs/baseline/v1/snapshot.json
```
