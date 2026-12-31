"use client";

import type { InventoryEntry } from "../../../types/api";
import { usePdpSelectedVariant } from "./PdpSelectedVariantContext";
import { formatInventoryStatus } from "./pdpVariantSelection";
import styles from "./PdpTreatment.module.css";

interface InventoryStripClientProps {
  inventory: InventoryEntry[];
  defaultVariantId: number | null;
}

export default function InventoryStripClient({
  inventory,
  defaultVariantId,
}: InventoryStripClientProps) {
  const { selectedVariantId } = usePdpSelectedVariant();
  const targetVariantId = selectedVariantId ?? defaultVariantId;

  const liveStock =
    targetVariantId != null
      ? inventory.find((row) => row.variant_id === targetVariantId) ?? null
      : inventory[0] ?? null;

  if (!liveStock) {
    return (
      <div className={styles.inventoryStrip} data-testid="pdp-inventory-strip">
        Warehouse status: <strong>unavailable</strong>
      </div>
    );
  }

  return (
    <div className={styles.inventoryStrip} data-testid="pdp-inventory-strip">
      Warehouse status: <strong>{formatInventoryStatus(liveStock.status)}</strong> (
      {liveStock.stock_quantity} units available · SKU {liveStock.sku})
    </div>
  );
}
