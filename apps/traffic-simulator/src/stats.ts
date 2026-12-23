import type { PercentileStats } from "./types.ts";

function round(value: number, decimals = 2): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(idx);
  const upper = Math.ceil(idx);
  if (lower === upper) return sorted[lower];
  const weight = idx - lower;
  return sorted[lower] * (1 - weight) + sorted[upper] * weight;
}

export function summarizeNumbers(values: Array<number | null | undefined>, decimals = 2): PercentileStats {
  const clean = values
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v))
    .sort((a, b) => a - b);

  if (clean.length === 0) {
    return { count: 0, min: 0, p50: 0, p75: 0, p95: 0, max: 0, avg: 0 };
  }

  const sum = clean.reduce((acc, v) => acc + v, 0);
  return {
    count: clean.length,
    min: round(clean[0], decimals),
    p50: round(percentile(clean, 50), decimals),
    p75: round(percentile(clean, 75), decimals),
    p95: round(percentile(clean, 95), decimals),
    max: round(clean[clean.length - 1], decimals),
    avg: round(sum / clean.length, decimals),
  };
}
