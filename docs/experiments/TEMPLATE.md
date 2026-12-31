# Experiment NNN: <Título conciso del experimento>

- **Status:** `Draft` | `Running` | `Graduated (100%)` | `Rolled Back`
- **Owner:** `<nombre>`
- **Track (ADR 0002):** `Carril B (Expand & Contract)` | `Carril C (A/B 50/50)`
- **Roadmap ID(s):** `<ej. FE-04, BE-02>`
- **Related ADR(s):** `<ej. ADR 0002, ADR 0004>`
- **PR Expand / Experiment:** `<#PR>`
- **PR Contract / Cleanup:** `<#PR (pendiente hasta graduación)>`

---

## 1. Configuración de Flags y Ventana

| Parámetro | Valor |
| --- | --- |
| `APP_VERSION` | `v1-rc` |
| `EXP_ACTIVE` / Flag | `<ej. pdp_rsc / FF_SQL_BATCH>` |
| `EXP_MODE` | `ab` (50/50) |
| `DEFAULT_EXP_VARIANT` (simulator) | `ab` |
| Ventana planificada | `YYYY-MM-DD HH:MM UTC` → `YYYY-MM-DD HH:MM UTC` (`≥ 24h`) |
| Tamaño mínimo de muestra | `n ≥ 100` iteraciones browser por variante (cubriendo `morning-rush` y `afternoon-rush`) |
| Check pre-flight series Grafana | `<actual> / 10,000` (requisito: `< 6,000` antes de encender) |

---

## 2. Hipótesis Pre-registrada

> **Si** implementamos `<cambio técnico concreto>`, **entonces** `<métrica primaria>` mejorará de `<valor control / baseline v0>` a `<objetivo cuantitativo>` en `<ruta / segmento>`, **sin degradar** los guardrails de errores, conversión, CLS ni memoria del VPS.

### Métricas objetivo

| Tipo | Métrica | Fuente autoritativa | Baseline `v0` / `control` | Objetivo `treatment` |
| --- | --- | --- | ---: | ---: |
| **Primaria** | `<ej. PDP resource_load_delay p75>` | Mimir RUM / Simulator SQLite | `<valor>` | `<objetivo>` |
| **Secundaria** | `<ej. PDP LCP p75>` | Simulator SQLite | `<valor>` | `<objetivo>` |
| **Secundaria** | `<ej. PDP CLS p75>` | Simulator SQLite | `<valor>` | `<objetivo>` |

---

## 3. Guardrails y Criterios de Decisión

### Criterios de Aborto (activar Kill-Switch inmediato)
- HTTP `5xx` en `ecommerce-api` `> 0`.
- `rum_errors_total > 0` en escenarios nominales (`happy-path`).
- Éxito E2E `< 99%` en desktop o mobile (`390px`).
- Regresión de CLS `> +0.02` respecto a `control` o `> 0.10`.
- Cualquier contenedor `> 75%` de su límite Compose o series activas Grafana `≥ 8,500`.
- Cualquier discrepancia monetaria `UI total != order.pricing.total_cents`.

### Criterio de Graduación (`100%` + PR Cleanup)
- Cumplir la hipótesis en la métrica primaria sobre `n ≥ 100` iteraciones pareadas por variante (`≥ 24h`) con **0 violaciones de guardrails**.

### Confounders controlados en este experimento
- [ ] `SIMULATED_LATENCY_MS` mantenido constante (`80 ms`) entre `control` y `treatment`.
- [ ] Comparación desagregada por `device_class` (`desktop` / `mobile`) y `traffic_type`.
- [ ] Sin otro experimento Carril C activo en paralelo (`EXP_ACTIVE` exclusivo).
- [ ] Selectores `data-testid` verificados en ambas variantes.

---

## 4. Resultados Empíricos (`control` vs. `treatment`)

*(Completar al cerrar la ventana de medición.)*

- **Ventana real:** `<inicio UTC>` → `<fin UTC>`
- **Muestras válidas:** `control: n = ___` · `treatment: n = ___`
- **Trazas representativas (Tempo):** `control: <trace_id>` · `treatment: <trace_id>`

| Métrica | `control` (p75) | `treatment` (p75) | Delta | Veredicto |
| --- | ---: | ---: | ---: | :---: |
| `<Métrica primaria>` | | | | |
| `<Métrica secundaria 1>` | | | | |
| `<Métrica secundaria 2>` | | | | |
| Guardrail: HTTP `5xx` / JS errors | | | | |
| Guardrail: Conversión Desktop / Mobile | | | | |
| Guardrail: Pico RAM `storefront` / `api` | | | | |

---

## 5. Decisión Final y Sunset

- **Decisión:** `<Graduar al 100% | Iterar | Rollback>`
- **Aprendizajes clave:** `<resumen de 2-3 bullets>`
- **Sunset / Limpieza:** `<link al PR de Contract que elimina el flag y el path control>`
