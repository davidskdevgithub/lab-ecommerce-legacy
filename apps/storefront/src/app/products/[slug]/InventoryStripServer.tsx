import { serverApiGet } from "../../../lib/api";
import type { InventoryEntry, ProductInventoryResponse } from "../../../types/api";
import InventoryStripClient from "./InventoryStripClient";

interface IncomingHeadersLike {
  get(name: string): string | null;
}

interface InventoryStripServerProps {
  productId: number;
  defaultVariantId: number | null;
  incomingHeaders: IncomingHeadersLike;
}

export default async function InventoryStripServer({
  productId,
  defaultVariantId,
  incomingHeaders,
}: InventoryStripServerProps) {
  let inventory: InventoryEntry[] = [];
  try {
    const data = (await serverApiGet(
      `/api/products/${productId}/inventory`,
      incomingHeaders,
      { cache: "no-store" }
    )) as ProductInventoryResponse;
    inventory = Array.isArray(data.inventory) ? data.inventory : [];
  } catch {
    inventory = [];
  }

  return (
    <InventoryStripClient
      inventory={inventory}
      defaultVariantId={defaultVariantId}
    />
  );
}
