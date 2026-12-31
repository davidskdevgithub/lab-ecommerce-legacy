import type { ProductVariant } from "../../../types/api.ts";

export const GRIND_LABELS: Record<string, string> = {
  whole_bean: "Whole Bean",
  espresso: "Espresso",
  pour_over: "Pour-Over (V60)",
  french_press: "French Press",
  aeropress: "AeroPress",
  none: "Standard",
};

export function getGrindLabel(grind: string): string {
  return GRIND_LABELS[grind] || grind;
}

export function getDefaultVariant(
  variants: readonly ProductVariant[] | null | undefined
): ProductVariant | null {
  if (!variants || variants.length === 0) return null;
  return variants.find((v) => v.is_default) ?? variants[0] ?? null;
}

export function getUniqueWeights(
  variants: readonly ProductVariant[] | null | undefined
): number[] {
  if (!variants || variants.length === 0) return [];
  const seen = new Set<number>();
  const weights: number[] = [];
  for (const variant of variants) {
    if (variant.weight_grams > 0 && !seen.has(variant.weight_grams)) {
      seen.add(variant.weight_grams);
      weights.push(variant.weight_grams);
    }
  }
  return weights;
}

export function getUniqueGrinds(
  variants: readonly ProductVariant[] | null | undefined
): string[] {
  if (!variants || variants.length === 0) return [];
  const seen = new Set<string>();
  const grinds: string[] = [];
  for (const variant of variants) {
    if (
      variant.grind_type &&
      variant.grind_type !== "none" &&
      !seen.has(variant.grind_type)
    ) {
      seen.add(variant.grind_type);
      grinds.push(variant.grind_type);
    }
  }
  return grinds;
}

export function resolveVariantForWeight(
  variants: readonly ProductVariant[] | null | undefined,
  weight: number,
  currentGrind: string | null
): ProductVariant | null {
  if (!variants || variants.length === 0) return null;
  return (
    variants.find(
      (v) => v.weight_grams === weight && v.grind_type === currentGrind
    ) ??
    variants.find((v) => v.weight_grams === weight) ??
    null
  );
}

export function resolveVariantForGrind(
  variants: readonly ProductVariant[] | null | undefined,
  grind: string,
  currentWeight: number | null
): ProductVariant | null {
  if (!variants || variants.length === 0) return null;
  return (
    variants.find(
      (v) => v.grind_type === grind && v.weight_grams === currentWeight
    ) ??
    variants.find((v) => v.grind_type === grind) ??
    null
  );
}

export function formatInventoryStatus(status: string | null | undefined): string {
  if (!status) return "unavailable";
  return status.replace(/_/g, " ");
}
