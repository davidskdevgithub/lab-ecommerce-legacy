# ADR 0003: Frontend Architecture, Styling & Accessible Design System (`v1`)

- **Status:** Accepted
- **Date:** 2026-12-30
- **Scope:** Arquitectura Frontend (80% del portfolio) para `apps/storefront` en la modernización `v0 → v1`: styling, Design Tokens WCAG 2.2 AA, primitivas accesibles, límites Server/Client, migración a TypeScript estricto y contrato de selectores con `traffic-simulator`.
- **Related:**
  - [ADR 0001: End-to-End Observability Architecture](./0001-observability-architecture.md)
  - [ADR 0002: `v1` Release, Experimentation & Measurement Strategy](./0002-v1-release-and-measurement-strategy.md)
  - [ADR 0004: FE ↔ BE Data Architecture & API Evolution](./0004-data-architecture-and-api-evolution.md)
  - [Auditoría Técnica `v0`](../baseline/v0/audit-report.md)
  - [Roadmap Priorizado `v1`](../baseline/v0/v1-roadmap.md)

---

## Context

La auditoría congelada de `v0` ([`docs/baseline/v0/audit-report.md`](../baseline/v0/audit-report.md)) identificó deuda estructural severa en `apps/storefront`:

1. **CSS monolítico sin tokens ni reflow mobile:** `apps/storefront/src/app/globals.css` concentra **816 líneas** globales con overrides ad-hoc, `*:focus { outline: none !important; }`, falta de adaptación responsive para `< 768px` (`0%` éxito mobile en `390px` y punto ciego RUM) y colores hardcoded repetidos inline en JSX (`Header.jsx`, `Sidecart.jsx`, `search/page.js`).
2. **Incumplimiento crítico de WCAG 2.2 AA:** **8 categorías críticas** fallidas (`<div>`/`<span>` clickeables, `Sidecart` sin `role="dialog"` / focus trap / `Escape`, inputs sin `<label>`, imágenes sin `alt`, headings rotos) y **11 de 12 tokens de contraste por debajo de `4.5:1`** (`2.10:1` – `3.39:1`).
3. **Exceso de JavaScript cliente y tipado nulo:** JavaScript plano sin contratos de API y abuso de `'use client'` (por ejemplo, `ProductCard.jsx` hidrata toda la card en cliente solo por `useRouter` y el botón `+ Add`), contribuyendo a `2,657 ms` de hydration p75, `1,758 ms` de Blocking Time y `296 ms` de INP en PLP.
4. **Acoplamiento de testing sintético a clases CSS:** `apps/traffic-simulator/src/runners/browser/scenarios.ts` depende directamente de ~15 selectores de clase legacy (`.variant-pill`, `.filter-chip`, `.sidecart-drawer`, `.purchase-option`, etc.) y atributos `placeholder` de Checkout. Refactorizar estilos sin desacoplar ese contrato rompería el monitoreo 24/7 y las ventanas A/B del Carril C.

Necesitamos una arquitectura Frontend que permita **migrar incrementalmente** (conviviendo `control` legacy y `treatment` moderno durante Carril C), **garantice WCAG 2.2 AA por construcción**, **minimice el bundle JS/CSS** y **no bloquee los fixes P0 de M1**.

---

## Decisions

### 1. Styling: CSS Modules + Design Tokens CSS Nativos (`@layer`)

- **Choice:** Reemplazar progresivamente `globals.css` mediante **CSS Modules (`*.module.css`)** por componente/ruta apoyados en **CSS Custom Properties nativos** organizados en capas explícitas:
  ```css
  @layer tokens, base, legacy, components;
  ```
- **Por qué gana sobre Tailwind CSS v4 en este proyecto:**
  - **Cero runtime y code-splitting automático por ruta** en Next.js 15, manteniendo el peso CSS mínimo.
  - **Convivencia limpia en migración brownfield + A/B (Carril C):** las reglas heredadas permanecen encapsuladas en `@layer legacy` mientras `control` siga existiendo, sin colisiones de especificidad ni resets globales (Preflight) que puedan alterar `control` durante experimentos 50/50.
  - **Señal de dominio de estándares web:** demuestra uso riguroso de `@layer`, custom properties semánticos, `:focus-visible`, `scroll-margin-top` (para sticky header offset en mobile) y `aspect-ratio` (anti-CLS) sin introducir framework de utilidades extra para un catálogo acotado (~10–12 primitivas).

---

### 2. Design Tokens Semánticos + Prohibición de Hex Inline + Test de Contraste AA en CI

- **Arquitectura de tokens en 2 niveles:**
  1. **Primitivos** (`tokens.css` / `tokens.ts`): paleta editorial de café de especialidad (`--palette-cream-50`, `--palette-espresso-900`, etc.).
  2. **Semánticos:** roles de UI (`--color-bg`, `--color-surface`, `--color-border`, `--color-text-primary`, `--color-text-secondary`, `--color-text-muted`, `--color-text-on-dark`, `--color-accent`, `--color-focus-ring`, `--color-danger`).
- **Invariante de código:** **prohibido usar colores hexadecimales inline** (`style={{ color: "#a59b90" }}`) en componentes migrados; todo color consume un token semántico.
- **Verificación matemática automatizada en CI:** un módulo tipado (`src/design-system/tokens.ts`) define los pares `(foreground, background)` autorizados y un test unitario calcula la **luminancia relativa W3C** fallando el pipeline si cualquier par de texto normal baja de **`4.5:1`** (WCAG 2.2 AA SC 1.4.3) o si un indicador de foco/control UI baja de **`3.0:1`** (SC 1.4.11).
- **Focus visible garantizado:** se elimina `*:focus { outline: none !important }` y se define un anillo global `:focus-visible` de alto contraste (`>= 3:1`) basado en `--color-focus-ring`.

---

### 3. Primitivas Accesibles: HTML Nativo + Radix Selectivo

Aplicamos criterio de **Build vs. Buy según complejidad de interacción**:

- **HTML semántico nativo (0 KB JS extra):**
  - Navegación en `Header`, `Footer` y `ProductCard`: `<Link href="...">` en reemplazo de `<div>`/`<span>` con `router.push`.
  - Acciones (`Add to Bag`, `+ Add`, `Apply`, stepper `-`/`+`, cerrar): `<button type="button">` nativos con `aria-label` explícito cuando son solo ícono.
  - Selectores de variantes (`500g`, `Pour-Over`) y tipo de compra (`One-time` / `Subscribe`): `<fieldset>` + `<legend>` + `<input type="radio">` (o `role="radiogroup"` con gestión de teclado).
  - Filtros en PLP: `<button type="button" aria-pressed={isActive}>`.
  - Formularios (Checkout, Search, Promo): primitiva `<FormField>` con `<label htmlFor>` asociado, `aria-invalid`, `aria-describedby` para errores y `aria-live="polite"` para mensajes de estado.
- **Headless Primitive selectiva (`@radix-ui/react-dialog`, ~6 KB gzipped):**
  - Reservada exclusivamente para overlays complejos donde replicar a mano el comportamiento cross-browser es propenso a bugs: **`Sidecart` drawer** y **Mobile Navigation Drawer** (`FE-01`).
  - Garantiza por construcción `role="dialog"`, `aria-modal="true"`, focus trap, `inert`/aislamiento del fondo, cierre con `Escape`, scroll lock y retorno automático de foco al disparador.

---

### 4. Límites Server / Client (React 19 / Next.js 15)

- Todo componente de presentación o navegación pura nace como **Server Component** (sin `'use client'`).
- Las hojas interactivas se aíslan en **Client Islands mínimas**:
  - Ejemplo clave: `ProductCard` pasa de 100% `'use client'` a **Server Component** (`<Link>` + `next/image`), delegando únicamente `<QuickAddButton />` a una isla cliente.
  - `Footer` y `PromoBanner` pasan a renderizarse en servidor (eliminando el CLS de inyección tardía de `PromoBanner` en `FE-06`).
- Reducción estructural de JS hidratado para sostener `INP ≤ 100 ms` y `Blocking Time ≤ 200 ms` (`FE-07`).

---

### 5. Migración Incremental a TypeScript Estricto

- **M0 (Safety Net):** introducir `apps/storefront/tsconfig.json` con `strict: true`, `allowJs: true`, `checkJs: false` y agregar `pnpm --filter storefront typecheck` (`tsc --noEmit`) como gate obligatorio en CI.
- **M1 (P0):** todo archivo nuevo o reescrito nace en `.ts`/`.tsx` (`src/types/api.ts`, `src/lib/pricing.ts`, `src/lib/experiments.ts`, `src/hooks/useProductSearch.ts`).
- **M2–M3:** migrar páginas y componentes conforme se refactorizan a RSC y primitivas del Design System.
- **Cierre de M3:** migrar los archivos restantes y cerrar con `allowJs: false` (100% TypeScript estricto en `apps/storefront`).

---

### 6. Contrato de Selectores `data-testid` (Desacoplamiento del `traffic-simulator`)

- **En M0 (antes de cualquier refactor visual):** agregar atributos `data-testid` estables a los controles críticos de `apps/storefront` y actualizar `apps/traffic-simulator/src/runners/browser/scenarios.ts` para localizar elementos vía `[data-testid="..."]`.
- **Beneficio doble:**
  1. Permite migrar libremente `globals.css` → CSS Modules con nombres de clase hasheados y ejecutar ventanas A/B (`control` vs `treatment`) con un único conjunto de escenarios sintéticos sin falsos negativos.
  2. **Verificación WCAG 2.2 AA en 3 capas complementarias (`FE-08`):** el baseline automatizado de M0 confirmó que `@axe-core/playwright` detecta 12 violaciones de reglas (`color-contrast`, `image-alt`, `select-name`), pero no puede detectar estáticamente `<div>` clickeables ni ausencia de focus trap/`Escape` en `Sidecart`. Por ello, el cierre de `FE-08` exige pasar las 3 capas: (a) `ENFORCE_A11Y_GATE=1` (`axe-core` con `0` violaciones), (b) test unitario matemático de contraste W3C sobre `tokens.ts`, y (c) assertions explícitas de teclado y roles ARIA en Playwright (`getByRole("dialog")`, cierre con `Escape`, navegación `Tab`/`Enter` y `getByLabel` en Checkout).

---

## Alternatives Considered & Rejected

1. **Tailwind CSS v4 + librería UI completa (shadcn/MUI/Chakra):** descartado por fricción de Preflight durante la convivencia con `globals.css` en ventanas A/B de Carril C y por sumar superficie innecesaria para ~10–12 primitivas editoriales.
2. **React Aria Components completo:** excelente accesibilidad, pero mayor peso y complejidad de integración cuando solo `Sidecart` y el mobile drawer requieren gestión compleja de dialog/focus-trap (cubierta atómicamente por `@radix-ui/react-dialog`).
3. **Reescritura Big Bang a TypeScript antes de M1:** descartada porque retrasaría los fixes P0 de producción (`0%` éxito mobile, crash JS de Search, drift `$6.95`).

---

## Consequences

- **Positive:**
  - Cumplimiento verificable de WCAG 2.2 AA (contraste matemático en unit tests + `axe-core` en CI + navegación teclado + Radix Dialog).
  - Menor JS enviado e hidratado en el cliente gracias a Server Components + Client Islands mínimas.
  - Migración progresiva segura y compatible con ventanas A/B 50/50 sin romper `traffic-simulator`.
- **Trade-offs:**
  - Durante M1–M2 convivirán temporalmente `@layer legacy` y `*.module.css` hasta completar M3 (retiro total de `globals.css` legacy).
  - Requiere disciplina para mantener actualizado `tokens.ts` en sincronía con `tokens.css` (validable en el mismo test unitario de contraste).
