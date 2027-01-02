// Stateless OTLP/HTTP JSON exporters for browser spans and attribution/error logs.

export type OtlpAttributeValue = string | number | boolean | null | undefined;
export type OtlpAttributeMap = Record<string, OtlpAttributeValue>;

export interface OtlpKeyValue {
  key: string;
  value:
    | { boolValue: boolean }
    | { intValue: string }
    | { doubleValue: number }
    | { stringValue: string };
}

export interface BrowserSpanRecord {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind?: number;
  startTimeMs: number;
  endTimeMs: number;
  isError?: boolean;
  errorMessage?: string;
  attributes?: OtlpAttributeMap;
}

export interface BrowserLogRecord {
  timestampMs?: number;
  severityNumber?: number;
  severityText?: string;
  body: string;
  traceId?: string;
  spanId?: string;
  attributes?: OtlpAttributeMap;
}

export interface RumResourceAttributes {
  "service.name": string;
  "service.version": string;
  "deployment.environment.name": string;
  [key: string]: string;
}

export function getOtlpBase(): string {
  return (process.env.OTEL_EXPORTER_OTLP_ENDPOINT || "").replace(/\/$/, "");
}

export function getResourceAttributes(): RumResourceAttributes {
  return {
    "service.name": "storefront-web",
    "service.version": process.env.APP_VERSION || "v0",
    "deployment.environment.name": process.env.DEPLOY_ENV || "production",
  };
}

function toOtlpAttributes(obj?: OtlpAttributeMap): OtlpKeyValue[] {
  const out: OtlpKeyValue[] = [];
  for (const [key, value] of Object.entries(obj || {})) {
    if (value === undefined || value === null || value === "") continue;
    if (typeof value === "boolean") {
      out.push({ key, value: { boolValue: value } });
    } else if (typeof value === "number" && Number.isFinite(value)) {
      out.push({
        key,
        value: Number.isInteger(value)
          ? { intValue: String(value) }
          : { doubleValue: value },
      });
    } else {
      out.push({ key, value: { stringValue: String(value) } });
    }
  }
  return out;
}

async function postOtlp(path: string, payload: unknown): Promise<void> {
  const endpoint = getOtlpBase();
  if (!endpoint) return;
  try {
    await fetch(`${endpoint}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(1500),
    });
  } catch {
    // Non-fatal: observability never impacts storefront availability
  }
}

export async function exportBrowserSpans(
  spans: BrowserSpanRecord[] | null | undefined
): Promise<void> {
  if (!spans || spans.length === 0) return;
  await postOtlp("/v1/traces", {
    resourceSpans: [
      {
        resource: { attributes: toOtlpAttributes(getResourceAttributes()) },
        scopeSpans: [
          {
            scope: { name: "storefront-browser-rum", version: "0.1.0" },
            spans: spans.map((s) => ({
              traceId: s.traceId,
              spanId: s.spanId,
              parentSpanId: s.parentSpanId || "",
              name: s.name,
              kind: s.kind || 3,
              startTimeUnixNano: String(Math.round(s.startTimeMs * 1e6)),
              endTimeUnixNano: String(Math.round(s.endTimeMs * 1e6)),
              attributes: toOtlpAttributes(s.attributes),
              status: {
                code: s.isError ? 2 : 1,
                message: s.errorMessage || "",
              },
            })),
          },
        ],
      },
    ],
  });
}

export async function exportBrowserLogs(
  records: BrowserLogRecord[] | null | undefined
): Promise<void> {
  if (!records || records.length === 0) return;
  await postOtlp("/v1/logs", {
    resourceLogs: [
      {
        resource: { attributes: toOtlpAttributes(getResourceAttributes()) },
        scopeLogs: [
          {
            scope: { name: "storefront-browser-rum", version: "0.1.0" },
            logRecords: records.map((r) => ({
              timeUnixNano: String(
                Math.round((r.timestampMs || Date.now()) * 1e6)
              ),
              severityNumber: r.severityNumber || 9,
              severityText: r.severityText || "INFO",
              body: { stringValue: r.body },
              traceId: r.traceId || "",
              spanId: r.spanId || "",
              attributes: toOtlpAttributes(r.attributes),
            })),
          },
        ],
      },
    ],
  });
}
