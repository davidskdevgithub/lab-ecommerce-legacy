import {
  normalizeExpActive,
  normalizeExpVariant,
} from "../../../lib/experiments.ts";

/**
 * Pure dispatcher guard for Carril C Experiment 001 (`EXP_ACTIVE=pdp_rsc`).
 * Returns `true` only when `pdp_rsc` is the active experiment AND the resolved
 * request variant is `treatment`.
 */
export function shouldRenderPdpRscTreatment(
  expActive: string | null | undefined,
  expVariantHeader: string | null | undefined
): boolean {
  return (
    normalizeExpActive(expActive) === "pdp_rsc" &&
    normalizeExpVariant(expVariantHeader) === "treatment"
  );
}
