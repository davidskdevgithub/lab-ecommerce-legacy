# lab-ecommerce-legacy (`v0`)

Repositorio baseline (`v0`) de un laboratorio público de ingeniería de plataformas e-commerce: una tienda DTC de **café de especialidad** en producción "heredada" que funciona de punta a punta pero arrastra deuda técnica realista y medible.

> **Alcance de `v0`:** este repositorio NO incluye migración `v1`, BFF, Design System, tests automatizados ni AI Search. Sí incluye la capa base de **observabilidad end-to-end (`80% Frontend / 20% Backend`)** para capturar el baseline objetivo en producción antes de cualquier modernización. Ver [ADR 0001](docs/adr/0001-observability-architecture.md) y [Guía de Observabilidad](infra/observability/README.md).

---

## Arquitectura del monorepo (`pnpm workspaces`)

| Servicio | Ruta | Stack | Límite RAM (Compose) | Puerto interno |
| --- | --- | --- | --- | --- |
| Base de datos | `docker-compose.yml` (`postgres`) | PostgreSQL 16 (`alpine`) | `512m` | `5432` |
| Backend API | `apps/api` | Go 1.26 (`net/http` stdlib + OTel + `otelsql`) | `256m` | `8080` |
| Storefront Web | `apps/storefront` | Next.js 15 + React (JS plano + First-Party RUM + SSR OTel) | `768m` | `3000` |
| Traffic Simulator | `apps/traffic-simulator` | Bun + Hono + TypeScript + Playwright + SQLite + OTLP | `1536m` (`shm_size: 512m`) | `3001` |
| Telemetry Collector | `infra/observability` (`otel-collector`) | OpenTelemetry Collector Contrib (OTLP → Grafana Cloud) | `192m` | `4317` / `4318` |

### Decisiones de dominio y foco 80/20
- **Dominio:** café de especialidad DTC (orígenes únicos, blends, espresso, decaf, accesorios y bundles; peso 250g/500g/1kg, molienda, suscripciones cada 2/4/6 semanas vs. compra única).
- **Flujos implementados:** Home (`/`), PLP (`/shop` y `/shop/[category]`), Search (`/search` + barra en header), PDP (`/products/[slug]`), Sidecart (drawer global) y Checkout (`/checkout`).
- **80% Storefront (`apps/storefront`):**
  - **Core Web Vitals degradados de forma real:**
    - **LCP alto:** hero sin optimizar (`hero-roastery.png`, 1.2 MB sin `width`/`height`/`fetchPriority`), SSR con fetches secuenciales `cache: 'no-store'`, stylesheet de fuentes bloqueante y `compress: false`.
    - **CLS alto:** `PromoBanner` inyectado tarde client-side sobre el header, imágenes sin dimensiones explícitas, secciones dinámicas en Home y bloques de inventario/reviews/recomendaciones en PDP sin espacio reservado.
    - **INP alto:** trabajo síncrono bloqueante en main thread al filtrar/ordenar en PLP, tipear en Search y cambiar variantes en PDP + re-renders pesados y abuso de `'use client'`.
    - **Waterfall client-side en PDP:** 5 `useEffect` secuenciales (`product` → `variants` → `inventory` → `reviews` → `recommendations`).
  - **Violaciones reales de WCAG 2.2 AA:** `*:focus { outline: none !important }`, `<div>`/`<span>` clickeables sin roles ni soporte de teclado, imágenes sin `alt`, bajo contraste en metadatos/badges, inputs sin `<label>`, botones ícono sin `aria-label`, jerarquía de headings rota, selectores de variante sin ARIA y Sidecart sin `role="dialog"`, focus trap ni cierre con `Escape`.
  - **Search con race condition real:** sin debounce ni `AbortController` (combinado con la latencia inversa en `/api/search`).
  - **Lógica de negocio duplicada en JS plano:** descuento por suscripción (15%), bundle 3+ bolsas de café (10%), envío gratis ≥ $50 y promo codes (`FIRST10`, `ROAST15`, `FREESHIP`) repetidos en PDP, Sidecart y Checkout (incluyendo un drift sutil en Checkout).
- **20% Backend (`apps/api`):**
  - Auto-migración y auto-seed atómico e idempotente (`24` productos, `257` variantes, `84` reviews, `6` categorías, `3` banners, `3` promo codes).
  - Antipatrones realistas: endpoints chatty, `SELECT *` con payloads inflados sin paginar (~124 KB en `/api/products`), consultas N+1, sin `Cache-Control`, sin compresión, latencia variable configurable y búsqueda naive `ILIKE '%q%'`.
  - Reglas reales de carrito/checkout, rate limiting público (`429` + `Retry-After`) con bypass vía `x-synthetic-traffic-key`, marcado `synthetic: true` y limpieza vía `DELETE /api/synthetic/cleanup`.

---

## Arranque local (Docker Compose)

1. Copiar variables de entorno (opcional; el compose ya tiene defaults funcionales para local):
   ```bash
   cp .env.example .env
   ```
2. Construir y levantar los 4 servicios (carga automáticamente `docker-compose.override.yml` exponiendo puertos en `127.0.0.1`):
   ```bash
   pnpm docker:up
   ```
3. URLs locales:
   - Storefront: `http://localhost:3000`
   - API: `http://localhost:8080/health`
   - Traffic Simulator: `http://localhost:3001/health`
   - PostgreSQL 16: `127.0.0.1:5432`
4. Apagar el stack:
   ```bash
   pnpm docker:down
   ```

---

## Uso del Traffic Simulator (`apps/traffic-simulator`)

Hono está desacoplado en `apps/traffic-simulator/src/app.ts` del entrypoint de Bun (`src/index.ts`), de modo que migrar a Node (`@hono/node-server`) requiere ~3 líneas si alguna vez fuera necesario.

### 1. Corrida modo `api` (ráfaga HTTP concurrente)
```bash
curl -s -X POST http://localhost:3001/api/runs \
  -H "Content-Type: application/json" \
  -d '{
    "mode": "api",
    "sync": true,
    "api": {
      "requests": 60,
      "concurrency": 10,
      "profile": "mixed"
    }
  }'
```
Perfiles disponibles: `mixed`, `catalog`, `pdp-waterfall`, `search`.

### 2. Corrida modo `browser` (Playwright Chromium + 4G + CPU 4x)
Recorre **Home → PLP → Search → PDP → Sidecart → Checkout**, recolectando **LCP, INP, CLS, TTFB, bytes transferidos, requests y errores de consola/página** con percentiles **p50 / p75 / p95**:
```bash
curl -s -X POST http://localhost:3001/api/runs \
  -H "Content-Type: application/json" \
  -d '{
    "mode": "browser",
    "sync": true,
    "browser": {
      "iterations": 2,
      "concurrency": 1,
      "networkProfile": "4g",
      "cpuSlowdownRate": 4,
      "completeCheckout": true
    }
  }'
```
Perfiles de red: `4g` (4 Mbps / 80 ms RTT), `slow-4g` (1.6 Mbps / 150 ms RTT), `none`.

### 3. Consultar corridas y limpiar datos sintéticos
```bash
# Listar corridas recientes
curl -s http://localhost:3001/api/runs

# Ver detalle de una corrida específica
curl -s http://localhost:3001/api/runs/<run_id>

# Cancelar una corrida en curso
curl -s -X POST http://localhost:3001/api/runs/<run_id>/cancel

# Limpiar órdenes y carritos sintéticos en PostgreSQL
curl -s -X POST http://localhost:3001/api/synthetic/cleanup
```

---

## Deploy en VPS (4 GB RAM) con Coolify Self-Hosted + CI/CD

### 1. Configuración en Coolify (Free / Self-hosted)
1. Crear un recurso en Coolify desde este repo usando **Build Pack: Docker Compose** apuntando a `docker-compose.yml` (Coolify ignora `docker-compose.override.yml`).
2. Asignar dominios en Coolify a los puertos internos:
   - `storefront`: puerto `3000` (ej. `https://shop.tu-dominio.com`)
   - `api`: puerto `8080` (ej. `https://api.tu-dominio.com`)
   - `traffic-simulator` *(opcional, o mantener interno/protegido)*: puerto `3001`
3. Configurar variables de entorno en Coolify tomando `.env.example` como guía:
   - `POSTGRES_PASSWORD`: contraseña segura
   - `SYNTHETIC_TRAFFIC_KEY`: clave secreta compartida
   - `CORS_ALLOWED_ORIGIN`: `https://shop.tu-dominio.com,http://storefront:3000`
   - `NEXT_PUBLIC_API_URL`: `https://api.tu-dominio.com`
   - `SIMULATOR_MAX_CONCURRENCY`: `1` (recomendado en VPS de 4 GB RAM)

### 2. Secrets en GitHub Actions (`.github/workflows/deploy.yml`)
En **Settings → Secrets and variables → Actions**, cargar:
- `COOLIFY_WEBHOOK_URL`: URL del **Deploy Webhook** del recurso en Coolify (`https://coolify.tu-dominio.com/api/v1/deploy?uuid=...&force=false`).
- `COOLIFY_TOKEN`: API Token generado en Coolify (**Keys & Tokens → API Tokens**) con permiso de deploy.

En cada PR/push a `main`, el workflow valida `docker-compose.yml` y construye las imágenes Docker; en push a `main`, dispara el deploy en Coolify vía `POST`.
