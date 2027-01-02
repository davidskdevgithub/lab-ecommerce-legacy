---
name: milestone-delivery-gate
description: Repeatable execution, deterministic verification (Safety Net), and PR-readiness workflow for lab-ecommerce-legacy milestones (M0, M1, M2, M3). Use when starting, implementing, or validating any roadmap initiative (FE-* / BE-*) before commit or PR.
---

# Milestone Delivery Gate (`lab-ecommerce-legacy`)

Flujo determinista para ejecutar y verificar entregas incrementales (`M0 → M3`) asegurando que cada cambio respete los **3 Carriles de [ADR 0002](../../../docs/adr/0002-v1-release-and-measurement-strategy.md)**, los invariantes de `AGENTS.md` y el Safety Net de CI antes de llegar a `main` (auto-deploy en Coolify).

## Cuándo usar esta skill
- Al iniciar la implementación de `M0` (CI Safety Net + `data-testid`) o cualquier iniciativa de `docs/baseline/v0/v1-roadmap.md` (`FE-01`..`FE-10`, `BE-01`..`BE-02`).
- Antes de declarar lista una rama/PR para commit, review o merge a `main`.

---

## Flujo Obligatorio (6 Etapas)

### Etapa 1 — Clasificación de Carril, Plan por Checkpoints y Pre-requisitos
Antes de escribir código, confirmar y declarar:
1. **IDs de Roadmap y Milestone:** ej. `M0`, `M1 (FE-01)`, `M2 (BE-02)`, `M2 (FE-04)`.
2. **Carril (ADR 0002):**
   - **Pre-req (`M0`):** infraestructura de tests, `tsconfig.json`, suite `e2e/` y contrato `data-testid`.
   - **Carril A (Direct Fix):** bugs bloqueantes, crashes o drift monetario.
   - **Carril B (*Expand & Contract*):** refactors SQL/API detrás de env var kill-switch (`FF_SQL_BATCH`) + **test de paridad JSON 1:1**. Confirmar regla **Backend despliega primero**.
   - **Carril C (A/B 50/50):** verificar que existe la ficha pre-registrada en `docs/experiments/NNN-*.md` (desde `docs/experiments/TEMPLATE.md`), que `EXP_ACTIVE` no se superpone con otro experimento y que el código nuevo soporta *dark launch* (`EXP_MODE=control`).
3. **Plan por Checkpoints (para milestones multi-servicio):** dividir el trabajo en checkpoints secuenciales y verificables (archivos a tocar + comando de verificación + criterio de salida), revisando el diff real al cierre de cada checkpoint antes de avanzar al siguiente.
4. **Aislamiento de workspace:** verificar `git status -s` para no tocar ni mezclar archivos untracked ajenos al milestone.

### Etapa 2 — Verificación de Invariantes (Checklist de Código)
Revisar los diffs contra estos guardrails antes de correr tests:
- [ ] **Selectores `traffic-simulator`:** ningún selector de `apps/traffic-simulator/src/runners/browser/scenarios.ts` se rompe; componentes nuevos/modificados exponen `data-testid` estables tanto en `control` como en `treatment`.
- [ ] **Cardinalidad Mimir (`< 10,000` series):** no se agregaron labels de alta cardinalidad a métricas; `exp_variant` usa solo `{"none", "control", "treatment"}`; `APP_VERSION` solo usa `v0 | v1-rc | v1`.
- [ ] **Integridad de benchmarks:** `SIMULATED_LATENCY_MS` intacto; `docs/baseline/v0/*` sin modificaciones.
- [ ] **Frontend & WCAG 2.2 AA (ADR 0003):** archivos nuevos/reescritos en `apps/storefront` están en `.ts`/`.tsx`, usan CSS Modules + tokens semánticos (0 hex inline), controles nativos o `@radix-ui/react-dialog`, `alt` y `<label>`/`aria-label`.
- [ ] **Backend & Datos (ADR 0004):** CORS incluye `x-exp-variant` cuando aplica; respuestas cacheables llevan `Vary: Accept-Encoding, x-exp-variant`; `/api/cart*`, `/api/checkout` e `/inventory` llevan `Cache-Control: no-store`.

### Etapa 3 — Ejecución del Safety Net Determinista
Correr **todos** los checks aplicables a los servicios tocados (y la suite completa antes de cerrar el milestone). Si alguno falla, corregir todos los errores y re-ejecutar:

```bash
# 1. Go API (unit + parity + race detector)
# Nota local macOS con GOTOOLCHAIN=auto: para sumar -cover anteponer PATH="$(go env GOROOT)/bin:$PATH"
cd apps/api && go test -count=1 -race ./...

# 2. Storefront (unit tests + TypeScript + Next build)
# Nota Node 22 native type-stripping: mantener globs entrecomillados ('src/**/*.test.mjs' 'src/**/*.test.ts'),
# evitar sintaxis TS que requiera emit (enum/namespace/parameter properties) y usar extensiones .ts/.js en imports relativos testeados.
pnpm --filter storefront test
pnpm --filter storefront build
pnpm --filter storefront typecheck

# 3. Traffic Simulator (validation + SQLite store + typecheck)
# Si `bun` no está en el PATH local, ejecutar dentro de la imagen Docker del simulador montando `src/` y `tsconfig.json`.
cd apps/traffic-simulator && bun test && ./node_modules/.bin/tsc --noEmit

# 4. Docker Compose (validar Coolify + build + E2E Playwright contra stack local)
docker compose -f docker-compose.yml config -q
docker compose -f docker-compose.yml build
docker compose up -d --no-build postgres api storefront
# Usar http://localhost:3000 (coincide con CORS_ALLOWED_ORIGIN) y no 127.0.0.1:3000
BASE_URL=http://localhost:3000 API_URL=http://localhost:8080 pnpm test:e2e
docker compose down -v --remove-orphans
```

Reglas de promoción de gates E2E:
- `e2e/smoke.desktop.spec.ts`: **bloqueante desde M0**.
- `e2e/smoke.mobile.spec.ts` (`390px`): **bloqueante en CI desde M1 (`FE-01`)** con `ENFORCE_MOBILE_SMOKE=1` (reportes en `test-results/blocking` y `playwright-report/blocking`, separados de `diagnostic`).
- `e2e/a11y.wcag.spec.ts` (`axe-core` WCAG 2.2 AA + teclado/ARIA): **bloqueante en CI desde `FE-08` / M3** con `ENFORCE_A11Y_GATE=1` (corriendo sobre `treatment-cwv_v1` con reportes en `test-results/blocking-a11y` y `playwright-report/blocking-a11y`), cubriendo las 3 capas complementarias de ADR 0003 §6: (1) `axe-core` con `0` violaciones en las 6 superficies desktop y el drawer mobile `390px`, (2) contraste matemático W3C + paridad bidireccional `tokens.ts ↔ tokens.css` en `tokens.contrast.test.ts`, y (3) pruebas explícitas de teclado, focus trap, retorno de foco, roles ARIA y labels de formulario. *Nota WCAG 2.5.3:* en botones con ícono + contador visible, usar `<span className={styles.srOnly}>` alrededor del contador en lugar de un `aria-label` con paréntesis/puntuación que dispara `label-content-name-mismatch`.
- Si se modifican `data-testid` o `scenarios.ts`, validar además una corrida real del `traffic-simulator` (`POST /api/runs`) y verificar que la imagen Docker de `storefront` siga libre de paquetes Playwright/`axe-core` buscando directorios de paquete (`-name '@playwright' -o -name 'playwright' -o -name '@axe-core'`), no substring `*playwright*` (pnpm incluye optional peer deps en el nombre de carpeta del virtual store de `next`).

### Etapa 4 — Validación de Rollback y Limpieza de Diff
1. Revisar `git status -s` y `git diff --stat`: asegurar que solo se modificaron archivos del alcance del milestone.
2. Confirmar el procedimiento exacto de rollback:
   - Carril A → `git revert <sha>` → push a `main`.
   - Carril B → `FF_SQL_BATCH=false` en Coolify + restart `api` (~15s).
   - Carril C → `EXP_MODE=control` y `DEFAULT_EXP_VARIANT=none` en Coolify + restart (~15–20s).
3. Si el usuario pidió no commitear ni abrir PR todavía, detenerse con el árbol limpio y verificado.

### Etapa 5 — Reporte de Evidencia para PR / Review
Presentar siempre un resumen estructurado con:
- **Milestone / IDs / Carril** (A, B, C o M0).
- **Cambios clave** con links a archivos modificados.
- **Matriz de verificación** (resultado real de cada comando ejecutado; nunca reportar un check como pasado sin haberlo corrido).
- **Plan de verificación post-deploy** (referenciando `docs/runbooks/ab-testing-and-release-playbook.md` y, si aplica, la ficha en `docs/experiments/`).
- **Plan de rollback** y (si es Carril B/C) recordatorio del futuro **PR de Contract/Cleanup**.

### Etapa 6 — Retrospectiva Post-Milestone (Skill & Harness Feedback Loop)
Al cerrar el milestone (antes de pasar al siguiente):
1. Revisar explícitamente qué **desvíos, trampas de entorno o supuestos incorrectos** aparecieron durante la ejecución (ej. gotchas de toolchain, CORS, globs de tests, límites de herramientas como `axe-core`).
2. Capturar los aprendizajes duraderos actualizando `AGENTS.md`, esta skill (`.agents/skills/milestone-delivery-gate/SKILL.md`) o el ADR afectado para que el siguiente milestone arranque con menos fricción y guardrails más precisos.

#### Aprendizajes consolidados en M2 (`BE-02`, `FE-04`, `FE-05..07`)
- **Next.js 15.5 Data Cache & tracing:** `incremental-cache` elimina automáticamente `traceparent`/`tracestate` al calcular las cache keys, por lo que `serverApiGet` puede propagar headers OTel junto con `next: { revalidate: 60 }` sin fragmentar el caché.
- **PostgreSQL `ANY($1::int[])` con `pgx/v5/stdlib` + `otelsql`:** pasar `[]int32` para aprovechar el fast-path nativo de `pgx` sin depender de adaptadores de arrays legacy.
- **Cookies de experimentos A/B (Carril C):** `EXP_MODE=control|treatment` (`forced_mode`) nunca escribe ni borra cookies (evita corromper sesiones asignadas durante dark-launch o kill-switch rollback); el valor de `exp_variant` usa formato con scope `<expActive>:<variant>` para impedir contaminación cruzada entre experimentos consecutivos.
- **Telemetría CDP de transferencia en `traffic-simulator`:** contabilizar `encodedDataLength` en `loadingFinished` incluyendo respuestas `0`-byte de caché caliente para reflejar fielmente la caída de bytes transferidos sin falsos ceros/omitidos.
- **Cobertura E2E en CI para Carril C + `sharp`:** el workflow CI (`.github/workflows/deploy.yml`) ejecuta los smoke tests bloqueantes (desktop + mobile `390px`) tanto en `control` como en el brazo `treatment` activo (`EXP_ACTIVE=cwv_v1`, `EXP_MODE=treatment`), verificando además `/_next/image` (`sharp` AVIF/WebP en imagen standalone `node:22-alpine`) y la verificación matemática de contraste AA en `tokens.contrast.test.ts`.
- **Fuentes deterministas en Next.js 15.5.31 (`next/font/local`):** el loader de `next/font/google` puede lanzar `TypeError: Cannot read properties of null (reading '1')` en CI cuando un POP de Google Fonts devuelve URLs sin extensión `.woff2` final; versionar los `.woff2` variables SIL OFL con `next/font/local` elimina el crash y toda dependencia de red en build time.

#### Aprendizajes consolidados en M3 (`FE-08`, `FE-09`)
- **`@radix-ui/react-dialog@1.3.8` en modo imperativo (sin `<Dialog.Trigger>`):** `onCloseAutoFocus` ejecuta `event.preventDefault(); triggerRef.current?.focus()` sobre `null` (rompiendo SC 2.4.3) y no emite `aria-modal="true"`; `DialogDrawer` emite `aria-modal="true"` explícitamente y acepta `returnFocusTo` (conectado a `CartContext` y omitido en links de navegación mediante `closeCart({ restoreFocus: false })`).
- **Foco `:focus-visible` en superficies oscuras (SC 1.4.11):** `--color-focus-ring` falla `< 2.4:1` sobre `#1f1916`/`#2c241f`; `--color-focus-ring-on-dark` (`7.84:1`) se cablea en `@layer base` para `[data-surface="dark"]` (y contenedores oscuros legacy), con paridad bidireccional 1:1 `tokens.ts ↔ tokens.css` verificada en `tokens.contrast.test.ts`.
- **`PillRadioGroup` sobre `<input type="radio">` nativo:** colocar `data-testid` en el `<label>` visible (nunca en el input *visually hidden*) para mantener clicks sin `{ force: true }`, y enganchar `onClick` de `allowReselect` directo en `<input>` (nunca en `<label>`, evitando doble disparo por burbujeo sintético).
- **Code-splitting del Design System:** usar imports por submódulo (`design-system/Button`, `FormField`, `PillRadioGroup`) en rutas sin dialog para no engrosar el chunk propio de `/checkout` o PDP con `@radix-ui/react-dialog` (~20 kB gzip; el chunk compartido del `layout` por `Header`/`Sidecart` lo sigue cargando en todas las rutas).
- **Cierre diferido post-*Contract* de M2:** al retirar los 6 archivos legacy en JS que bloquean `"allowJs": false` tras el fin de ventanas A/B de M2 (`PdpLegacyClient.jsx`, `CatalogBrowser.jsx`, `DynamicHomeSections.jsx`, `ProductCard.jsx`, `PromoBanner.jsx` y `legacySlowWork.js` junto con sus imports en `PdpInteractiveIsland.tsx`/`SearchClient.tsx`), activar `"allowJs": false` en `apps/storefront/tsconfig.json` y retirar `@layer legacy` de `apps/storefront/src/app/globals.css`.
