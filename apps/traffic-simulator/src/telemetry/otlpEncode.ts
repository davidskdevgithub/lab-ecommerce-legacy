export type PrimitiveAttrValue = string | number | boolean | undefined;

export function randomHex(bytes: number): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function toOtlpAttrs(attrs: Record<string, PrimitiveAttrValue>) {
  const out: Array<{ key: string; value: Record<string, unknown> }> = [];
  for (const [key, val] of Object.entries(attrs)) {
    if (val === undefined || val === "") continue;
    if (typeof val === "boolean") {
      out.push({ key, value: { boolValue: val } });
    } else if (typeof val === "number") {
      out.push({
        key,
        value: Number.isInteger(val) ? { intValue: String(val) } : { doubleValue: val },
      });
    } else {
      out.push({ key, value: { stringValue: val } });
    }
  }
  return out;
}

export function buildGaugeMetric(
  name: string,
  unit: string,
  value: number,
  timeUnixNano: string,
  attrs: Record<string, PrimitiveAttrValue>
) {
  return {
    name,
    unit,
    gauge: {
      dataPoints: [{ attributes: toOtlpAttrs(attrs), timeUnixNano, asDouble: value }],
    },
  };
}

export function buildCumulativeSumMetric(
  name: string,
  value: number,
  startTimeUnixNano: string,
  timeUnixNano: string,
  attrs: Record<string, PrimitiveAttrValue>
) {
  return {
    name,
    unit: "1",
    sum: {
      aggregationTemporality: 2, // CUMULATIVE (Mimir / Prometheus native)
      isMonotonic: true,
      dataPoints: [
        {
          attributes: toOtlpAttrs(attrs),
          startTimeUnixNano,
          timeUnixNano,
          asInt: String(Math.round(value)),
        },
      ],
    },
  };
}

export function counterKey(name: string, attrs: Record<string, PrimitiveAttrValue>): string {
  return (
    name +
    "|" +
    Object.entries(attrs)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join(",")
  );
}
