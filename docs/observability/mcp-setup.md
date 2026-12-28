# Grafana MCP — instalación y registro

Cómo conectar tu agente (pi, Claude Code, Cursor, Antigravity) al stack de Grafana Cloud de este proyecto para consultar métricas, logs y traces en lenguaje natural.

El puente es [`grafana/mcp-grafana`](https://github.com/grafana/mcp-grafana) en modo **read-only** (`--disable-write`). Expone 70 tools de lectura: PromQL, LogQL, TraceQL, dashboards y alerting, sin `create`/`update`/`delete`.

Qué consultar una vez conectado: [`metrics-catalog.md`](./metrics-catalog.md) — datasources, UIDs, nombres de métricas y labels ya verificados contra el stack real.

## 1. Requisitos

- [`uv`](https://docs.astral.sh/uv/) instalado (`uvx` tiene que estar en el `PATH` del agente).
- Acceso al stack de Grafana Cloud del proyecto (`GRAFANA_OTLP_ENDPOINT` en `.env` te dice cuál es la región; el host es el mismo, sin el path `/otlp`).
- Un **Service Account** con rol `Viewer`.

Si no tenés Grafana Cloud, el MCP no aplica: corré el stack local con `otel-collector-local.yaml` (exporter `debug`), que no necesita credenciales.

## 2. Crear el Service Account (una vez por stack)

En Grafana: **Administration → Users and access → Service accounts → Add service account**.

- Nombre: `mcp-readonly`
- Rol: `Viewer`

Después, **Add token** en esa cuenta y copiá el valor (`glsa_...`). Se muestra una sola vez.

> **No reutilices el token de ingesta OTLP.** `GRAFANA_OTLP_BASIC_AUTH` del `.env` se construye con un token de **escritura** y sirve para que el collector envíe telemetría. El del MCP es de **lectura** y va aparte: así, si el token del agente se filtra, no puede escribir en el stack.

## 3. Exportar las variables

| Variable | Valor |
| --- | --- |
| `GRAFANA_URL` | `https://<tu-stack>.grafana.net` |
| `GRAFANA_SERVICE_ACCOUNT_TOKEN` | el `glsa_...` del paso 2 |

```bash
export GRAFANA_URL="https://<tu-stack>.grafana.net"
export GRAFANA_SERVICE_ACCOUNT_TOKEN="glsa_..."
```

Para que persistan, agregalas a tu perfil de shell (`~/.zshrc`, `~/.bashrc`).

> **Si tu agente es una app GUI** (Antigravity, un IDE, una app de escritorio), exportar en el shell no alcanza: en macOS las apps abiertas desde Finder o el Dock no heredan `~/.zshrc`. Para esos clientes usá valores literales en su config global, que no se versiona (ver §6).

> **No las pongas en `.env`.** El `.env` del repo lo consume `docker compose` (Postgres, API, storefront). El proceso del agente **no lo lee**: si las dejás ahí, el MCP falla con `Failed to resolve MCP server "grafana" env "GRAFANA_URL" from environment variable` y vas a perder tiempo buscando el problema en el lugar equivocado.
>
> Tampoco hay un `.env` que el agente cargue automáticamente. Tienen que estar en el entorno del proceso que lo inicia.

## 4. Configs que provee el repo

| Archivo | Cliente | Cómo se activa |
| --- | --- | --- |
| `.pi/mcp.json` | pi | Automático, con project trust (ver §5) |
| `.mcp.json` | Claude Code, Cursor y otros | Automático al abrir el proyecto en la carpeta |

Los dos leen las variables del paso 3 y declaran el server con el nombre `grafana`. Ninguno contiene secretos: podés versionarlos sin riesgo.

## 5. pi: project trust

`.pi/mcp.json` es un **recurso protegido**: pi no lo carga hasta que aprobés el proyecto. En el primer arranque interactivo te lo pregunta; la decisión se guarda en `~/.pi/agent/trust.json` y aplica a ese directorio y sus hijos.

Dos consecuencias que conviene tener presentes:

- **La entrada del proyecto reemplaza la de usuario con el mismo nombre.** Si además tenés un `grafana` en `~/.pi/agent/mcp.json`, al confiar el proyecto pasa a mandar `.pi/mcp.json` — y con eso, las variables exportadas. Sin ellas el server queda en `failed`, no cae silenciosamente al de usuario.
- **En modo no interactivo** (print, JSON, RPC, o un agente que corre pi por vos) no hay prompt de trust: los recursos protegidos se saltean salvo que tengas `defaultProjectTrust: "always"`. En ese caso el `grafana` de usuario, si existe, se sigue usando.

Verificación:

```bash
pi mcp list
# grafana: connected, 70 tools (deferred, global)
```

La exposición `deferred` es deliberada: las tools no se declaran al modelo hasta que `tool_search` carga una coincidencia. Es lo que mantiene el prompt chico con 70 tools disponibles.

## 6. Antigravity

Antigravity guarda la config **global**, no por proyecto (`~/.gemini/config/mcp_config.json`), así que no se versiona — cada uno la pega en su máquina.

Como es personal y no se versiona, van los valores literales: es la única forma de que una app GUI los vea sin exportar nada en el shell. El token se lee de un archivo para no dejarlo escrito en el JSON.

```json
{
  "mcpServers": {
    "grafana": {
      "command": "/opt/homebrew/bin/uvx",
      "args": ["mcp-grafana", "--disable-write"],
      "env": {
        "GRAFANA_URL": "https://<tu-stack>.grafana.net",
        "GRAFANA_SERVICE_ACCOUNT_TOKEN_FILE": "~/.config/grafana-mcp/token"
      }
    }
  }
}
```

`GRAFANA_SERVICE_ACCOUNT_TOKEN_FILE` es del propio `mcp-grafana`: lee el token de ese archivo (permisos `600`) en lugar de la variable. Acepta `~`, así que el path es portable entre máquinas. Si preferís la variable, usá `GRAFANA_SERVICE_ACCOUNT_TOKEN` con el valor literal.

> **Cómo verificarlo en Antigravity.** Las tools no aparecen con `tool_search`. En el driver de Antigravity la búsqueda disponible es `t3-code.tool_search`, que sólo indexa las tools de T3 Code: devuelve `{"tools":[]}` para `grafana` aunque el server esté conectado. Buscá el server en el contexto de la sesión, con las tools declaradas de forma lazy. Un resultado vacío **no** significa que el MCP no esté conectado.

## 7. Problemas frecuentes

Antes de perseguir un síntoma a mano, corré `./scripts/check-mcp.sh` (o `pnpm mcp:check`). Verifica binario, variables, credencial legible, handshake, catálogo de tools y una llamada real a Grafana — esta última es la única que detecta un token vencido, porque el handshake MCP arranca igual con credenciales inválidas.

```
  ✓ server: mcp-grafana v2.10.0
  ✓ tools: 70
  ✓ Grafana responde: 13 datasources (loki 3, prometheus 2, tempo 1, ...)
```

Sale con `0` si está todo bien, `1` si falta configuración, `2` si el server no arranca y `3` si Grafana rechaza la consulta. Con `--quiet` no imprime nada: sirve para CI.

| Síntoma | Causa |
| --- | --- |
| `Failed to resolve MCP server "grafana" env "GRAFANA_URL"` | La variable no está exportada en el entorno del agente (§3) |
| Conecta desde la terminal pero no desde una app GUI | La app no hereda el shell: usá valores literales en su config (§6) |
| `failed` con `401` | Token revocado, de ingesta en lugar de lectura, o de otro stack |
| Conecta pero `query_loki_logs` pide `datasourceUid` | Loki tiene 3 datasources y ninguna default: pasá `grafanacloud-logs` (§1 de `metrics-catalog.md`) |
| `uvx: command not found` | `uv` no instalado, o el agente no hereda tu `PATH` — usá la ruta absoluta (`/opt/homebrew/bin/uvx`, `~/.local/bin/uvx`) |
| Un p75 devuelve `NaN` | Ventana sin muestras, no es 0 ms. Ampliá la ventana antes de concluir |

## 8. Límites

- `--disable-write` está pensado para que el agente no pueda cambiar nada del stack. No lo saques para "probar": si necesitás escribir, hacelo desde la UI de Grafana.
- El tráfico del proyecto es mayormente sintético. Cruzá `traffic_type` antes de leer cualquier CWV como experiencia real (§7 de `metrics-catalog.md`).
- Retención de Grafana Cloud Free: **14 días**. Para comparaciones más largas usá el export del simulator (`GET /api/runs/export`).
