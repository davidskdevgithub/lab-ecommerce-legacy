/**
 * Escapes all RegExp metacharacters so arbitrary user search queries can never throw SyntaxError.
 */
export function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Safe case-insensitive title match without constructing raw RegExp from untrusted query input.
 */
export function matchesProductTitle(
  title: string | null | undefined,
  query: string
): boolean {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return false;
  return (title ?? "").toLowerCase().includes(normalizedQuery);
}

export function countTitleMatches(
  products: readonly { name?: string | null }[],
  query: string
): number {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery || products.length === 0) return 0;

  let count = 0;
  for (const product of products) {
    if ((product.name ?? "").toLowerCase().includes(normalizedQuery)) {
      count += 1;
    }
  }
  return count;
}
