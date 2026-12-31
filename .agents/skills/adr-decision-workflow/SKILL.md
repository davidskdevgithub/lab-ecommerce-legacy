---
name: adr-decision-workflow
description: Evidence-driven technical design and ADR authoring workflow for lab-ecommerce-legacy. Use when evaluating architectural trade-offs, designing a new milestone or subsystem, or authoring/updating documents in docs/adr/.
---

# ADR Decision Workflow (`lab-ecommerce-legacy`)

Este flujo codifica cómo tomar y documentar decisiones arquitectónicas en este repositorio **ancladas a evidencia real del código y de producción**, evitando diseño en abstracto o *big-bang rewrites*.

## Cuándo usar esta skill
- Antes de introducir una nueva librería, patrón de datos, arquitectura de styling, mecanismo de flags o cambio transversal en `apps/storefront`, `apps/api` o `apps/traffic-simulator`.
- Cuando se requiere redactar un nuevo `docs/adr/NNNN-*.md` o promover un ADR de `Proposed` a `Accepted`.

---

## Procedimiento Obligatorio (5 Pasos)

### Paso 1 — Anclar en evidencia empírica antes de opinar
**No crear ni modificar archivos todavía.** Leer en paralelo:
1. `AGENTS.md` y los ADRs vigentes en `docs/adr/` (para no contradecir invariantes de RAM, cardinalidad, WCAG o Carriles).
2. Evidencia relevante en `docs/baseline/v0/audit-report.md`, `docs/baseline/v0/v1-roadmap.md` o métricas en vivo (si aplica, vía Grafana Cloud MCP).
3. Los archivos fuente reales que se verán afectados (`apps/storefront`, `apps/api`, `apps/traffic-simulator`, `docker-compose.yml`, `pnpm-workspace.yaml`, `.github/workflows/deploy.yml`).

### Paso 2 — Detectar *Hidden Catches* en el codebase
Antes de proponer alternativas, revisar explícitamente estos 5 puntos de acoplamiento frecuentes en este repo:
- **Selectores sintéticos:** ¿afecta algún selector de `apps/traffic-simulator/src/runners/browser/scenarios.ts`?
- **Cardinalidad y observabilidad:** ¿agrega labels a Mimir (`< 10,000` series) o altera `ALLOWED_ENDPOINT_TEMPLATES` / `rum/contract.js` / CORS (`apps/api/internal/middleware/middleware.go`)?
- **Next.js App Router / Build:** ¿interactúa con `await headers()` en `layout.js`, `output: "standalone"`, `pnpm-workspace.yaml` (`allowBuilds`), o opciones globales de `next.config.mjs` durante A/B?
- **VPS 4 GB RAM:** ¿aumenta memoria en `storefront` (`768m`), `api` (`256m`) o `traffic-simulator` (`1536m`)?
- **Confounders de medición:** ¿toca `SIMULATED_LATENCY_MS`, `device_class` o el jitter de `/api/search`?

### Paso 3 — Presentar opciones con trade-offs honestos
Para cada eje de decisión:
- Presentar **2 opciones realistas** (máximo 3) con tabla o bullets de ventajas y **desventajas concretas** en este repositorio.
- Emitir una **recomendación clara** justificada por el foco **80% FE / 20% BE** y el riesgo de migración incremental.
- Señalar los *hidden catches* descubiertos en el Paso 2 con rutas exactas de archivo y línea.

### Paso 4 — Alinear decisiones incrementalmente con el ingeniero
- Cuando haya múltiples ejes arquitectónicos independientes, **alinear de a uno** sin apurar la implementación.
- No redactar el ADR como `Accepted` hasta tener confirmación explícita de las decisiones (si queda diferido a un milestone posterior, no sobre-documentar ni crear ADRs prematuros).

### Paso 5 — Redactar el ADR y sincronizar referencias
Una vez aprobadas las decisiones:
1. Crear o actualizar `docs/adr/NNNN-<slug>.md` siguiendo la estructura estándar del repo:
   - Metadata (`Status`, `Date`, `Scope`, `Related`)
   - `## Context` (anclado a métricas de `v0` y archivos reales)
   - `## Decisions` (decisiones concretas y verificables)
   - `## Alternatives Considered & Rejected` (razones concretas de descarte)
   - `## Consequences` (`Positive` y `Trade-offs`)
2. Si la decisión implica pasos operativos repetibles (Coolify, env vars, rollbacks), colocarlos en `docs/runbooks/` en lugar de inflar el ADR.
3. Si cambia invariantes globales o suma un nuevo ADR `Accepted`, actualizar los punteros en `AGENTS.md` y enlaces `Related` de ADRs afectados.
