/**
 * Pure accessibility & DOM-attribute helpers for Design System primitives.
 * Kept React-free so they run directly under Node 22 native type-stripping tests.
 */

/**
 * Joins non-empty, deduplicated DOM IDs for `aria-describedby` / `aria-labelledby`.
 * Returns `undefined` when no valid IDs are provided so attributes are cleanly omitted.
 */
export function buildDescribedBy(
  ...ids: ReadonlyArray<string | false | null | undefined>
): string | undefined {
  const seen = new Set<string>();
  const valid: string[] = [];

  for (const raw of ids) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    valid.push(trimmed);
  }

  return valid.length > 0 ? valid.join(" ") : undefined;
}

/**
 * Resolves the `aria-describedby` value for Radix Dialog.Content.
 * Returns `undefined` when `description` is omitted or blank so Radix suppresses
 * missing-description warnings while avoiding empty `aria-describedby=""`.
 */
export function resolveDialogDescribedBy(
  description: string | undefined,
  descriptionId: string
): string | undefined {
  if (typeof description !== "string" || description.trim().length === 0) {
    return undefined;
  }
  const cleanId = descriptionId.trim();
  return cleanId.length > 0 ? cleanId : undefined;
}

/**
 * Produces a deterministic, HTML-safe DOM `id` for an option inside a radio/option group.
 */
export function resolveOptionDomId(
  groupId: string,
  value: string,
  index: number
): string {
  const safeGroup = groupId.trim() || "group";
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug ? `${safeGroup}-${slug}-${index}` : `${safeGroup}-opt-${index}`;
}

/**
 * Joins optional CSS class names without leaving extra whitespace.
 */
export function joinClassNames(
  ...names: ReadonlyArray<string | false | null | undefined>
): string {
  return names
    .filter((name): name is string => typeof name === "string" && name.trim().length > 0)
    .map((name) => name.trim())
    .join(" ");
}
