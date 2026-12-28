#!/usr/bin/env bash
# Verifica el puente MCP de Grafana sin depender de ningún agente.
#
# Comprueba, en orden: binario uvx, GRAFANA_URL, credencial legible, handshake
# MCP, catálogo de tools, y una llamada real a Grafana (list_datasources) —que
# es la única que detecta un token vencido o de otro stack, porque el handshake
# arranca igual con credenciales inválidas.
#
# Requiere python3 (solo stdlib). Uso y variables: --help.
#
#   exit 0  todo bien
#   exit 1  configuración incompleta (uvx, GRAFANA_URL o token)
#   exit 2  el server MCP no arrancó o no respondió
#   exit 3  Grafana rechazó la consulta (token inválido, stack inalcanzable)
set -uo pipefail

usage() {
  cat <<'EOF'
Uso: scripts/check-mcp.sh [opciones]

Verifica que el MCP de Grafana esté correctamente configurado y pueda
consultar el stack. Ver docs/observability/mcp-setup.md.

Opciones:
  -q, --quiet    solo errores
  -h, --help     esta ayuda

Variables de entorno:
  GRAFANA_URL                     obligatoria, https://<stack>.grafana.net
  GRAFANA_SERVICE_ACCOUNT_TOKEN   token de lectura (glsa_...)
  GRAFANA_SERVICE_ACCOUNT_TOKEN_FILE
                                  alternativa al token; si no se define
                                  ninguna, usa ~/.config/grafana-mcp/token
  UVX_BIN                         ruta a uvx si no está en el PATH

Códigos de salida: 0 ok · 1 configuración · 2 server MCP · 3 Grafana
EOF
}

QUIET=0
while [ $# -gt 0 ]; do
  case "$1" in
    -q|--quiet) QUIET=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Opción desconocida: $1" >&2; usage >&2; exit 1 ;;
  esac
  shift
done

if [ -t 1 ] && [ "$QUIET" -eq 0 ]; then
  C_OK=$'\033[32m'; C_BAD=$'\033[31m'; C_DIM=$'\033[2m'; C_RST=$'\033[0m'
else
  C_OK=''; C_BAD=''; C_DIM=''; C_RST=''
fi

step() { [ "$QUIET" -eq 0 ] && printf '  %s✓%s %s\n' "$C_OK" "$C_RST" "$1"; return 0; }
note() { [ "$QUIET" -eq 0 ] && printf '  %s·%s %s\n' "$C_DIM" "$C_RST" "$1"; return 0; }
fail() { printf '  %s✗%s %s\n' "$C_BAD" "$C_RST" "$1" >&2; }
title() { [ "$QUIET" -eq 0 ] && printf 'Grafana MCP — verificación\n\n'; return 0; }

title

# --- 1. uvx ---------------------------------------------------------------
UVX_BIN="${UVX_BIN:-$(command -v uvx 2>/dev/null || true)}"
if [ -z "$UVX_BIN" ]; then
  for candidate in /opt/homebrew/bin/uvx "$HOME/.local/bin/uvx" /usr/local/bin/uvx; do
    [ -x "$candidate" ] && { UVX_BIN="$candidate"; break; }
  done
fi
if [ -z "$UVX_BIN" ] || [ ! -x "$UVX_BIN" ]; then
  fail "uvx no encontrado. Instalá uv: https://docs.astral.sh/uv/ (o pasá UVX_BIN)"
  exit 1
fi
export UVX_BIN C_OK C_BAD C_DIM C_RST QUIET
step "uvx: $UVX_BIN"

# --- 2. GRAFANA_URL ------------------------------------------------------
if [ -z "${GRAFANA_URL:-}" ]; then
  fail "GRAFANA_URL no está definida (https://<tu-stack>.grafana.net)"
  note "Ojo: tiene que estar en el entorno, no en .env"
  exit 1
fi
GRAFANA_URL="${GRAFANA_URL%/}"
export GRAFANA_URL
step "GRAFANA_URL: $GRAFANA_URL"

# --- 3. credencial -------------------------------------------------------
if [ -n "${GRAFANA_SERVICE_ACCOUNT_TOKEN:-}" ]; then
  TOKEN_DESC="variable GRAFANA_SERVICE_ACCOUNT_TOKEN"
elif [ -n "${GRAFANA_SERVICE_ACCOUNT_TOKEN_FILE:-}" ]; then
  if [ ! -r "$GRAFANA_SERVICE_ACCOUNT_TOKEN_FILE" ]; then
    fail "GRAFANA_SERVICE_ACCOUNT_TOKEN_FILE no es legible: $GRAFANA_SERVICE_ACCOUNT_TOKEN_FILE"
    exit 1
  fi
  TOKEN_DESC="archivo $GRAFANA_SERVICE_ACCOUNT_TOKEN_FILE"
else
  DEFAULT_TOKEN_FILE="$HOME/.config/grafana-mcp/token"
  if [ ! -r "$DEFAULT_TOKEN_FILE" ]; then
    fail "sin credencial: definí GRAFANA_SERVICE_ACCOUNT_TOKEN o creá $DEFAULT_TOKEN_FILE"
    exit 1
  fi
  export GRAFANA_SERVICE_ACCOUNT_TOKEN_FILE="$DEFAULT_TOKEN_FILE"
  TOKEN_DESC="archivo $DEFAULT_TOKEN_FILE (por defecto)"
fi

# Un salto de línea al final del archivo de token es la causa silenciosa más
# común de un 401: el header Authorization viaja con un byte de más.
if [ -n "${GRAFANA_SERVICE_ACCOUNT_TOKEN_FILE:-}" ]; then
  if [ -s "$GRAFANA_SERVICE_ACCOUNT_TOKEN_FILE" ] && \
     [ "$(tail -c 1 "$GRAFANA_SERVICE_ACCOUNT_TOKEN_FILE" | wc -l)" -eq 1 ]; then
    note "el archivo de token termina en salto de línea; si Grafana responde 401, quitáselo"
  fi
fi
step "credencial: $TOKEN_DESC"

# --- 4. protocolo MCP ----------------------------------------------------
[ "$QUIET" -eq 0 ] && printf '\n'
python3 - <<'PY'
import atexit, json, os, queue, subprocess, sys, threading, time

C_OK = os.environ.get("C_OK", ""); C_BAD = os.environ.get("C_BAD", "")
C_RST = os.environ.get("C_RST", ""); QUIET = os.environ.get("QUIET") == "1"

def emit(sym, text):
    # flush explícito: con la salida pipeada stdout va con buffer de bloque y
    # los ✓ terminarían impresos después del ✗.
    if sym == "ok":
        if not QUIET:
            print(f"  {C_OK}✓{C_RST} {text}", flush=True)
    else:
        sys.stdout.flush()
        print(f"  {C_BAD}✗{C_RST} {text}", file=sys.stderr, flush=True)

def die(text, code):
    emit("bad", text)
    sys.exit(code)

proc = subprocess.Popen(
    [os.environ["UVX_BIN"], "mcp-grafana", "--disable-write", "--usage-stats=disabled"],
    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    text=True, bufsize=1,
)
# Si salimos por die(), el server no debe quedar corriendo.
atexit.register(lambda: proc.poll() is None and proc.terminate())
lines, stderr_tail = queue.Queue(), []
threading.Thread(target=lambda: [lines.put(("out", l)) for l in proc.stdout], daemon=True).start()
threading.Thread(target=lambda: [stderr_tail.append(l) for l in proc.stderr], daemon=True).start()

next_id = [0]
def rpc(method, params=None, timeout=90):
    next_id[0] += 1
    want = next_id[0]
    msg = {"jsonrpc": "2.0", "id": want, "method": method}
    if params is not None:
        msg["params"] = params
    proc.stdin.write(json.dumps(msg) + "\n")
    proc.stdin.flush()
    deadline = time.time() + timeout
    while True:
        remaining = deadline - time.time()
        if remaining <= 0:
            die(f"{method}: sin respuesta en {timeout}s", 2)
        try:
            tag, line = lines.get(timeout=remaining)
        except queue.Empty:
            die(f"{method}: sin respuesta en {timeout}s", 2)
        if tag != "out":
            continue
        try:
            reply = json.loads(line)
        except ValueError:
            continue
        if reply.get("id") == want:
            return reply

init = rpc("initialize", {
    "protocolVersion": "2024-11-05",
    "capabilities": {},
    "clientInfo": {"name": "check-mcp", "version": "1"},
})
if "result" not in init:
    die(f"initialize falló: {init.get('error')}", 2)
srv = init["result"].get("serverInfo", {})
name, version = srv.get("name", "?"), str(srv.get("version", "?"))
if not version.startswith("v"):
    version = "v" + version
emit("ok", f"server: {name} {version}")

proc.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}) + "\n")
proc.stdin.flush()

tools_reply = rpc("tools/list", {}, timeout=60)
tools = [t["name"] for t in tools_reply.get("result", {}).get("tools", [])]
if not tools:
    die(f"el server no expone tools: {tools_reply.get('error')}", 2)
emit("ok", f"tools: {len(tools)}")

for required in ("query_prometheus", "list_datasources"):
    if required not in tools:
        die(f"falta la tool {required} (¿el server corrió con otra versión?)", 2)

# Única prueba real de credenciales: el handshake no valida nada contra Grafana.
ds_reply = rpc("tools/call", {"name": "list_datasources", "arguments": {}}, timeout=90)
if "error" in ds_reply:
    die(f"Grafana rechazó list_datasources: {ds_reply['error'].get('message')}", 3)
result = ds_reply.get("result", {})
if result.get("isError"):
    detail = " ".join(
        c.get("text", "") for c in result.get("content", []) if isinstance(c, dict)
    ).strip()
    die(f"Grafana rechazó list_datasources: {detail or 'sin detalle'}", 3)

payload = result.get("content", [])
datasources = []
for block in payload:
    if isinstance(block, dict) and block.get("type") == "text":
        try:
            parsed = json.loads(block.get("text", ""))
        except ValueError:
            continue
        datasources = parsed if isinstance(parsed, list) else parsed.get("datasources", [])
        break
if not datasources:
    die("Grafana respondió sin datasources (¿stack vacío o credencial sin permisos?)", 3)

kinds = {}
for ds in datasources:
    kinds[ds.get("type", "?")] = kinds.get(ds.get("type", "?"), 0) + 1
summary = ", ".join(f"{k} {v}" for k, v in sorted(kinds.items()))
emit("ok", f"Grafana responde: {len(datasources)} datasources ({summary})")

proc.terminate()
PY
rc=$?

if [ $rc -ne 0 ]; then
  [ "$QUIET" -eq 0 ] && printf '\n%sRevisá %s%s\n' "$C_DIM" "docs/observability/mcp-setup.md §7" "$C_RST"
  exit $rc
fi

[ "$QUIET" -eq 0 ] && printf '\n%sOK — el puente MCP puede consultar el stack.%s\n' "$C_OK" "$C_RST"
exit 0
