# Runbook: A/B Testing, Kill-Switch & Release Playbook (`v0 → v1`)

> **Propósito:** Guía operativa paso a paso para ejecutar releases en los **3 carriles** definidos en [ADR 0002](../adr/0002-v1-release-and-measurement-strategy.md) sobre un **único VPS Hetzner de 4 GB con Coolify y auto-deploy en `main`**, sin duplicar infraestructura.

---

## 1. Principio Operativo: Deployment ≠ Release

Cada push a `main` dispara `.github/workflows/deploy.yml` y actualiza el stack único en Coolify. Para no mezclar deploy con exposición al usuario:

- **Un solo repositorio** con Release inmutable `v0` (`74de317`), PRs incrementales por milestone (`M0 → M1 → M2 → M3`) hacia `main`, y Release `v1` al cierre.
- **Un solo contenedor** de `storefront` y `api` contiene ambos code paths (`control` y `treatment`) cuando un cambio entra por **Carril B** o **Carril C**.
- **Control 100% declarativo por Env Vars en Coolify** (stateless, sin rebuild Docker; restart rápido ~15–20s).

### Tabla de Variables de Entorno (Coolify / `docker-compose.yml`)

| Variable | Servicio(s) | Valores permitidos | Default | Uso |
| --- | --- | --- | --- | --- |
| `APP_VERSION` | Todos | `v0` \| `v1-rc` \| `v1` | `v0` (`v1-rc` en M1–M3) | Etiqueta de versión en OTel/Grafana. **No crear valores ad-hoc por PR.** |
| `FF_SQL_BATCH` | `api` | `false` \| `true` | `false` (en Expand) | Kill-switch de Carril B (`BE-02` eliminación de N+1 SQL). |
| `EXP_ACTIVE` | `storefront`, `api` | `none` \| `pdp_rsc` \| `cwv_v1` \| `search_v1` | `none` | Experimento Carril C activo. **Máximo 1 a la vez.** |
| `EXP_MODE` | `storefront`, `api` | `control` \| `ab` \| `treatment` | `control` | `control` = dark launch / rollback; `ab` = 50/50; `treatment` = 100%. |
| `DEFAULT_EXP_VARIANT` | `traffic-simulator` | `none` \| `ab` \| `control` \| `treatment` | `none` | Evita editar las 5 Scheduled Tasks de Coolify al abrir o cerrar A/B. |

---

## 2. Procedimiento por Carril

### Carril A — Direct Fix (`FE-01`, `FE-02`, `BE-01`, `FE-03`)

Para bugs bloqueantes, crashes o drift monetario (sin A/B testing):

1. Abrir PR hacia `main` con unit/E2E tests en verde (Safety Net de M0).
2. Verificar que `data-testid` de `apps/traffic-simulator/src/runners/browser/scenarios.ts` siguen intactos.
3. Mergear a `main` → esperar webhook Coolify.
4. **Verificación smoke (primeros 15 min post-deploy):**
   - Disparar 1 corrida manual en el simulator (`mobile:happy-path` y `desktop:edge-cases`).
   - Revisar en Grafana Cloud: `http_server_requests_total{http_response_status_code=~"5.."} == 0`, `rum_errors_total == 0`, RAM por contenedor `< 75%`.
5. **Rollback:** `git revert <commit>` → push a `main`.

---

### Carril B — *Expand & Contract* + Paridad + Kill-Switch (`BE-02`)

Para refactors de SQL, contratos de API y payloads:

1. **Pre-requisito (Backend-first):** el PR de Backend **siempre** se mergea y valida antes de migrar consumidores en `storefront`.
2. **Paso 1 — Expand (deploy oscuro):**
   - Implementar el nuevo path detrás de `FF_SQL_BATCH` (default `false`) y parámetros opt-in (`?view=card`, `?include=variants`).
   - Confirmar que el test de paridad en Go compara `FF_SQL_BATCH=false` vs `true` con 100% de igualdad JSON.
   - Mergear a `main` con `FF_SQL_BATCH=false` → validar que nada cambia en producción.
3. **Paso 2 — Activar y Verificar:**
   - En Coolify, setear `FF_SQL_BATCH=true` en `api` y reiniciar el contenedor (~15s, sin rebuild).
   - Verificar en **Tempo** (`otelsql`) que `GET /shop` baja de `80` a `≤ 3` spans SQL y que `db_sql_connection_wait_total` tiende a `0`.
   - Verificar en **Mimir**: `5xx == 0`, latencia p95 `/api/products ≤ 100 ms`.
4. **Kill-switch (si falla algún guardrail):**
   - Setear `FF_SQL_BATCH=false` en Coolify + restart de `api` (~15s). Sin `git revert` ni espera de CI.
5. **Paso 3 — Migrate & Contract:**
   - Migrar `storefront` a `?view=card` / `?include=variants`.
   - Tras ≥ 24h estables, abrir PR de limpieza eliminando `hydrateProductsNPlusOne` y `FF_SQL_BATCH`.

---

### Carril C — A/B Testing Controlado 50/50 (`FE-04`, `FE-05..07`)

#### Pre-flight obligatorio (antes de abrir el PR)
1. **Ficha pre-registrada:** crear `docs/experiments/NNN-<nombre>.md` desde [TEMPLATE.md](../experiments/TEMPLATE.md) con hipótesis, métrica primaria, tamaño de muestra (`n ≥ 100` iteraciones/variante o `≥ 24h`) y criterios de aborto/graduación.
2. **Check de cardinalidad en Grafana Cloud:** verificar que `grafanacloud_instance_active_series < 6,000` (el salto de `mobile` + `exp_variant` agrega ~2,000–3,000 series; techo Free Tier: `10,000`).
3. **Regla de exclusividad:** confirmar que `EXP_ACTIVE=none` actualmente (no correr dos experimentos Carril C a la vez).

#### Paso 1 — Dark Launch (`PR #1: Expand + Flag`)
- Mantener el componente legacy (`control`) junto al nuevo (`treatment`) en la misma ruta, bifurcados según `x-exp-variant`.
- *Matiz para `FE-05` (`EXP_ACTIVE=cwv_v1`):* como `images.unoptimized: false` y `compress: true` son opciones globales de `next.config.mjs`, `control` y `treatment` divergen a nivel de componente (`<img>` crudo + `PromoBanner` cliente + `DynamicHomeSections` refetch + `legacySlowWork` vs. `<Image priority>` + `PromoBanner` SSR + `Promise.all` + main thread libre).
- Mergear a `main` con `EXP_ACTIVE=none` (o `EXP_MODE=control`) y `APP_VERSION=v1-rc`. Verificar CI verde y deploy sano.

#### Paso 2 — Encender Ventana A/B (24–48h)
En Coolify, actualizar las variables de entorno y reiniciar `storefront`, `api` y `traffic-simulator` (sin rebuild):
```env
APP_VERSION=v1-rc
EXP_ACTIVE=pdp_rsc        # o cwv_v1
EXP_MODE=ab
DEFAULT_EXP_VARIANT=ab    # en traffic-simulator
```
Qué sucede automáticamente:
- **Usuarios reales:** `middleware.ts` asigna `control`/`treatment` `50/50` determinista vía cookie `exp_variant` (`fnv1a32(exp_sid + ":" + EXP_ACTIVE)`).
- **Tráfico sintético 24/7:** `traffic-simulator` alterna iteración impar = `control` y par = `treatment` dentro del mismo run (neutralizando estacionalidad intradía) enviando `x-exp-variant` + `x-synthetic-traffic-key`, y guarda `exp_variant` en SQLite. En modo `ab`, los runs con `iterations` impar (p. ej. `iterations: 1` de las Scheduled Tasks recurrentes) se redondean automáticamente al par superior (`1 → 2`) para garantizar al menos un par completo `control` + `treatment` por disparo sin editar los crons de Coolify.

#### Paso 3 — Monitoreo In-Flight y Kill-Switch
Revisar durante la ventana (primeros 30 min, 6h, 24h):
- **Mimir (Grafana Cloud):** comparar `exp_variant="control"` vs `exp_variant="treatment"` desagregado por `device_class` y `traffic_type`.
- **Guardrails de aborto inmediato:**
  - Cualquier HTTP `5xx` inesperado en `api`.
  - `rum_errors_total > 0` en `happy-path`.
  - Éxito E2E `< 99%` en desktop o mobile.
  - Regresión de CLS `> +0.02` vs `control` o `> 0.10`.
  - RAM de contenedor `> 75%` del límite Compose o series activas `≥ 8,500`.
- **Ejecutar Kill-Switch:** cambiar `EXP_MODE=control` y `DEFAULT_EXP_VARIANT=none` en Coolify + restart (~15–20s). Documentar causa raíz en `docs/experiments/NNN-*.md`.

#### Paso 4 — Evaluación, Graduación y Limpieza (`PR #2: Contract`)
1. Alcanzar `n ≥ 100` iteraciones por variante (y ≥ 24h cubriendo `morning-rush` y `afternoon-rush`).
2. Exportar evidencia desde SQLite del simulator + Mimir/Tempo y completar la sección de resultados en `docs/experiments/NNN-*.md`.
3. Si cumple hipótesis y guardrails:
   - **Graduar al 100%:** setear `EXP_MODE=treatment` y `DEFAULT_EXP_VARIANT=none` en Coolify + restart. Confirmar estabilidad.
   - **PR de limpieza (*Contract*):** eliminar el componente `control` legacy, remover el branch del flag y volver `EXP_ACTIVE=none` en Coolify.

---

## 3. Cierre de `v1` y Diff Oficial `v0 vs. v1`

Una vez graduados y limpiados los flags de M1–M3:
1. Fijar `APP_VERSION=v1` y `EXP_ACTIVE=none` / `DEFAULT_EXP_VARIANT=none` en Coolify.
2. Acumular ventana limpia de `v1` (≥ 24–48h) con el `traffic-simulator`.
3. Capturar snapshot inmutable y generar diff automático contra `v0`:
   ```bash
   node scripts/capture-baseline.mjs capture \
     --version v1 \
     --sim-url http://sim.2.31.228.185.sslip.io \
     --out docs/baseline/v1/snapshot.json

   node scripts/capture-baseline.mjs diff \
     docs/baseline/v0/snapshot.json \
     docs/baseline/v1/snapshot.json
   ```
4. Crear tag y GitHub Release `v1` cerrando el *case study* en `README.md`.
