import {
  normalizeExpActive,
  normalizeExpVariant,
} from "../../../lib/experiments.ts";

export type PdpRenderMode = "legacy" | "pdp_rsc" | "cwv_v1";

export interface ResolvedPdpMode {
  mode: PdpRenderMode;
  disableLegacySlowWork: boolean;
  useOptimizedImage: boolean;
}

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

/**
 * Resolves PDP rendering mode and per-experiment behavior flags:
 * - `pdp_rsc` + `treatment` -> RSC/Streaming with `legacySlowWork` & native `<img>` retained (isolates Experiment 001 attribution).
 * - `cwv_v1` + `treatment`  -> RSC/Streaming with `legacySlowWork` disabled & `next/image` enabled (Experiment 002 FE-05/06/07).
 * - all other combinations  -> legacy client PDP (`control`).
 */
export function resolvePdpMode(
  expActive: string | null | undefined,
  expVariantHeader: string | null | undefined
): ResolvedPdpMode {
  const active = normalizeExpActive(expActive);
  const variant = normalizeExpVariant(expVariantHeader);

  if (variant === "treatment" && active === "pdp_rsc") {
    return {
      mode: "pdp_rsc",
      disableLegacySlowWork: false,
      useOptimizedImage: false,
    };
  }

  if (variant === "treatment" && active === "cwv_v1") {
    return {
      mode: "cwv_v1",
      disableLegacySlowWork: true,
      useOptimizedImage: true,
    };
  }

  return {
    mode: "legacy",
    disableLegacySlowWork: false,
    useOptimizedImage: false,
  };
}
