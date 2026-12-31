import { normalizeExpActive, normalizeExpVariant } from "./experiments.ts";

/**
 * Pure dispatcher guard for Carril C Experiment 002 (`EXP_ACTIVE=cwv_v1`).
 * Returns `true` only when `cwv_v1` is the active experiment AND the resolved
 * request variant is `treatment`.
 */
export function shouldRenderCwvV1Treatment(
  expActive: string | null | undefined,
  expVariantHeader: string | null | undefined
): boolean {
  return (
    normalizeExpActive(expActive) === "cwv_v1" &&
    normalizeExpVariant(expVariantHeader) === "treatment"
  );
}
