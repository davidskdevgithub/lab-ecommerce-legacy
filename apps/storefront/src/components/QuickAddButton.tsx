"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useCart } from "../context/CartContext";
import styles from "./ProductCardV1.module.css";

interface QuickAddButtonProps {
  productId: number;
  productSlug: string;
  defaultVariantId: number | null;
  productName: string;
}

export default function QuickAddButton({
  productId,
  productSlug,
  defaultVariantId,
  productName,
}: QuickAddButtonProps) {
  const router = useRouter();
  const { addItem } = useCart();
  const [adding, setAdding] = useState(false);

  async function handleQuickAdd() {
    if (defaultVariantId == null) {
      router.push(`/products/${productSlug}`);
      return;
    }
    if (adding) return;
    setAdding(true);
    try {
      await addItem({
        product_id: productId,
        variant_id: defaultVariantId,
        quantity: 1,
        purchase_type: "one_time",
      });
    } catch {
      // CartContext surfaces error state to the user
    } finally {
      setAdding(false);
    }
  }

  return (
    <button
      type="button"
      className={styles.quickAddBtn}
      data-testid="product-card-quick-add"
      aria-busy={adding}
      disabled={adding}
      onClick={handleQuickAdd}
    >
      {adding ? "Adding..." : "+ Add"}
      <span className={styles.srOnly}> {productName}</span>
    </button>
  );
}
