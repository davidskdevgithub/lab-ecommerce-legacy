# ADR 0004: FE ↔ BE Data Architecture, *Expand & Contract* & Assets (`v1`)

- **Status:** Accepted
- **Date:** 2026-12-30
- **Scope:** Estrategia de lectura/escritura en Next.js 15 App Router, evolución retrocompatible de `apps/api` (`BE-02`), payload compuesto y Streaming Suspense en PDP (`FE-04`), compresión/caching HTTP y optimización de assets (`FE-05`).
- **Related:**
  - [ADR 0001: End-to-End Observability Architecture](./0001-observability-architecture.md)
  - [ADR 0002: `v1` Release, Experimentation & Measurement Strategy](./0002-v1-release-and-measurement-strategy.md)
  - [ADR 0003: Frontend Architecture & Design System](./0003-frontend-architecture-and-design-system.md)
  - [Auditoría Técnica `v0`](../baseline/v0/audit-report.md)
  - [Roadmap Priorizado `v1`](../baseline/v0/v1-roadmap.md)

---

## Context

La auditoría `v0` evidenció que los peores cuellos de botella de performance (LCP `5.58 s` en Home, `2.86 s` en PDP con `resource_load_delay` de `2,249 ms`, `6.51 MB` por journey y `80` queries SQL en `/shop`) provienen de decisiones acopladas entre Frontend y Backend:

1. **Lecturas secuenciales y redundantes en SSR y cliente:**
   - `apps/storefront/src/app/page.js` ejecuta 4 `await serverApiGet(..., { cache: "no-store" })` secuenciales —incluyendo un 4.º fetch de `115.1 KB` (`/api/products`) solo para calcular `totalCatalog = products.length` cuando `/api/categories` ya expone `product_count`.
   - `DynamicHomeSections.jsx` vuelve a descargar `/api/banners` y `/api/products` 450 ms después de hidratar.
   - `apps/storefront/src/app/products/[slug]/page.js` es 100% `'use client'` con un waterfall secuencial de 5 `useEffect` (`product` → `variants` → `inventory` → `reviews` → `recommendations`).
2. **Amplificación SQL N+1 y payloads inflados en Go (`apps/api`):**
   - `ListCategories` (`1 + 6`), `hydrateProductsNPlusOne` (`3N` queries por producto) y `GetProductInventory` (`N` queries por variante) producen **80 queries SQL** en `/shop`, **45** en PDP y **760 pool waits**.
   - `GET /api/products` devuelve `SELECT *` con `metadata`, `tasting_story`, `roaster_notes` y 257 variantes completas (`115.1 KB`), sin paginación, compresión ni `Cache-Control`.
3. **Assets sin optimizar:** `hero-roastery.png` (`1.2 MB`) servido sin `next/image`, `images: { unoptimized: true }`, `compress: false`, `pnpm-workspace.yaml` con `allowBuilds.sharp: false` y Google Fonts render-blocking en `<head>`.
4. **Pricing duplicado con drift monetario:** 3 implementaciones JS divergentes frente a `apps/api/internal/pricing/pricing.go` causando una diferencia de `$6.95` en Checkout.

---

## Decisions

### 1. Next.js 15 App Router: RSC + `Promise.all` + Streaming `<Suspense>` para Lecturas

- **Home (`/`) y PLP (`/shop`, `/shop/[category]`):**
  - Ejecutar fetches SSR en paralelo (`Promise.all`) contra `INTERNAL_API_URL` (`http://api:8080`) usando el **Data Cache de Next.js** (`next: { revalidate: 60 }`) para datos públicos de catálogo (`banners`, `categories`, `products`).
  - Eliminar el 4.º fetch redundante en `HomePage` derivando `totalCatalog` de la suma de `category.product_count` (o campo `total` paginado).
  - Migrar `DynamicHomeSections` a **Server Component** consumiendo los banners/productos ya cargados en SSR (cero refetch client-side, cero CLS).
- **PDP (`/products/[slug]`, `FE-04`) — RSC Crítico + Streaming `<Suspense>`:**
  - **Camino crítico (above-the-fold, 1 RTT):** el Server Component solicita `GET /api/products/{slug}?include=variants` (cacheable `revalidate: 60`) y renderiza en el primer chunk HTML la imagen hero (`priority` / `fetchPriority="high"`), título, precio y selector de variantes (`resource_load_delay`: `2,249 ms → ≤ 300 ms`).
  - **Secciones diferidas en paralelo (`<Suspense>` con skeletons de altura fija, `CLS ≤ 0.05`):**
    - `<InventoryStripServer />` → `GET /api/products/{id}/inventory` (`cache: "no-store"`, frescura en tiempo real sin contaminar el caché del producto).
    - `<ReviewsSectionServer />` → `GET /api/products/{id}/reviews` (`next: { revalidate: 60 }`).
    - `<RecommendationsServer />` → `GET /api/products/{id}/recommendations?view=card` (`next: { revalidate: 60 }`).
  - *Justificación:* separa frescura de datos (catálogo cacheable vs. stock live), evita bloquear el TTFB/LCP esperando reviews/recomendaciones y demuestra Streaming Suspense real de React 19 / Next.js 15.

---

### 2. Mutaciones (Cart, Promo, Checkout): Llamadas Directas al Go API + Pricing Server-Authoritative

- **Choice:** Mantener las mutaciones interactivas (`POST/PATCH/DELETE /api/cart/*`, `POST /api/checkout`) como **llamadas JSON directas cliente → Go API** vía `clientApiFetch`, en lugar de introducir Server Actions o un proxy BFF en Next.js durante M1–M2.
- **Fuente única de pricing (`FE-03`):**
  - `Sidecart` y `Checkout` consumen exclusivamente `CartResponse.pricing` calculado por `apps/api/internal/pricing/pricing.go` (eliminando estructuralmente el drift de `$6.95`).
  - Un módulo tipado único `apps/storefront/src/lib/pricing.ts` se usa solo para el preview interactivo en PDP antes de agregar al carrito y se valida con una suite de tests de paridad 1:1 contra Go en CI.
- **Por qué no Server Actions ni BFF proxy en `v1`:**
  - `Sidecart` es un estado interactivo global sobre cualquier ruta; usar Server Actions para cada `+1`/`-1` forzaría revalidaciones del árbol RSC y degradaría INP percibido.
  - Mantener transporte directo al Go API conserva intacta la topología de trazas en Tempo y métricas RUM de `v0` (comparabilidad científica limpia en Carril C) y evita sumar hop/carga al contenedor `storefront` (`768m`).
  - Se actualiza `middleware.CORS` en Go para permitir `x-exp-variant` en `Access-Control-Allow-Headers` y propagar `Vary`.

---

### 3. Evolución Retrocompatible de `apps/api` (*Expand & Contract*, `BE-02`)

Siguiendo la regla **Backend despliega primero** de [ADR 0002](./0002-v1-release-and-measurement-strategy.md):

1. **Eliminación de N+1 SQL detrás de `FF_SQL_BATCH` (Carril B):**
   - `ListCategories`: `1` query SQL (`LEFT JOIN products` + `GROUP BY`) en reemplazo de `1 + 6`.
   - `ListProducts`, `GetProductRecommendations`, `SearchProducts`: reemplazar `hydrateProductsNPlusOne` (`3N` queries) por **2 queries totales**:
     1. `SELECT` productos con `JOIN categories` + subconsulta agregada de `reviews` (`COUNT`, `AVG`).
     2. `SELECT` variantes en batch con `WHERE product_id = ANY($1) ORDER BY product_id, is_default DESC, id ASC` (solo cuando el modo de vista requiere todas las variantes).
   - `GetProductInventory`: `1` query `WHERE product_id = $1` en vez de N queries por variante.
   - Resultado objetivo en `/shop`: **`80 → ≤ 3` queries SQL** y caída de `db_sql_connection_wait_total` a `~0`.
   - **Test de paridad obligatorio en Go:** valida igualdad 1:1 de salida JSON entre `FF_SQL_BATCH=false` y `FF_SQL_BATCH=true` antes de habilitar el flag en producción.

2. **Proyección y Paginación opt-in en `GET /api/products`:**
   - Sin parámetros nuevos → conserva el contrato exacto de `v0` (retrocompatibilidad total).
   - `?view=card&limit=24&cursor=...` → omite `metadata`, `tasting_story`, `roaster_notes` y `description` larga, y devuelve `default_variant`, `variant_count` y `min_price_cents` en vez de las 257 variantes completas. Combinado con gzip reduce `/api/products` de **`115.1 KB → ≤ 20 KB`**.
   - `GET /api/categories`: en el contrato v1 se omite `internal_notes` (solo uso interno en DB).

3. **Payload compuesto opt-in en `GET /api/products/{slug}`:**
   - Soporte de `?include=variants` (y opcionalmente `inventory,reviews,recommendations` separados por coma) sobre la ruta existente, reutilizando el batching SQL optimizado.

4. **Compresión HTTP, `ETag` y `Cache-Control` en Go:**
   - Middleware `gzip` usando `compress/gzip` de la stdlib (respetando `Accept-Encoding`).
   - Catálogo público (`/api/banners`, `/api/categories`, `/api/products`, `/api/products/{slug}`, `/reviews`, `/recommendations`): `Cache-Control: public, max-age=30, stale-while-revalidate=120`, `ETag` débil y `Vary: Accept-Encoding, x-exp-variant`.
   - Rutas mutables/volátiles (`/api/cart*`, `/api/checkout`, `/inventory`): `Cache-Control: no-store`.

---

### 4. Optimización de Imágenes, Fonts y Compresión en `apps/storefront` (`FE-05`)

- **Next.js Image Optimization + `sharp`:**
  - Cambiar `images: { unoptimized: false }` y `compress: true` en `apps/storefront/next.config.mjs`, configurando `formats: ["image/avif", "image/webp"]`.
  - Habilitar `sharp` en `pnpm-workspace.yaml` (`allowBuilds.sharp: true`) e instalar `sharp` como dependencia explícita compatible con `node:22-alpine` (musl), verificando el guardrail de RAM `< 75%` del límite `768m` en `storefront`.
  - Migrar hero (`priority`, `sizes="100vw"`), categorías, cards y galería PDP a `next/image` con dimensiones/aspect-ratio explícitos (`transfer_bytes` journey: `6.51 MB → ≤ 1.50 MB`).
- **Fonts sin bloqueo de render:** reemplazar el `<link rel="stylesheet">` de Google Fonts en `layout.js` por `next/font/google` (`Cormorant_Garamond` e `Inter` con `display: "swap"` y CSS variables vinculadas a los Design Tokens de [ADR 0003](./0003-frontend-architecture-and-design-system.md)).

---

## Alternatives Considered & Rejected

1. **Un solo endpoint bloqueante en PDP (`?include=variants,inventory,reviews,recommendations`) sin Streaming:** más simple (1 RTT total), pero impide cachear el producto/reviews al mezclar inventario live (`no-store`) y desaprovecha Streaming `<Suspense>` para liberar el LCP inmediatamente.
2. **BFF Proxy same-origin en Next.js (`/api/store/*`) para todas las llamadas cliente:** eliminaría preflights CORS en mutaciones y `window.__STOREFRONT_API_URL__`, pero introduce un salto HTTP adicional en el contenedor Node, altera las plantillas de observabilidad RUM/Tempo durante A/B y agrega complejidad innecesaria frente a los objetivos de `v1`.
3. **Server Actions para mutaciones del carrito:** descartado porque el `Sidecart` requiere respuesta inmediata cliente-estado sin disparar revalidaciones de RSC en cada interacción.

---

## Consequences

- **Positive:**
  - Reducción combinada de latencia, payload y carga DB sin romper compatibilidad `v0` durante el despliegue incremental.
  - Separación clara de frescura de datos (catálogo cacheable vs. inventario y carrito `no-store`).
  - Eliminación estructural del drift monetario en Checkout y Sidecart.
- **Trade-offs:**
  - Mantener temporalmente las ramas legacy en Go detrás de `FF_SQL_BATCH` exige un PR posterior de *Contract* para retirar `hydrateProductsNPlusOne`.
  - En `FE-05`, `compress: true` e `images.unoptimized: false` son configuraciones de build/server globales: durante la ventana A/B `EXP_ACTIVE=cwv_v1`, `control` y `treatment` divergen a nivel de componente (`<img>` crudo + `PromoBanner` cliente + `legacySlowWork` vs. `<Image priority>` + `PromoBanner` SSR + main thread libre).
