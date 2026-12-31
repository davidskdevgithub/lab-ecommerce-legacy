"use client";

import { createContext, useContext, useState, type ReactNode } from "react";

interface PdpSelectedVariantContextValue {
  selectedVariantId: number | null;
  setSelectedVariantId: (variantId: number | null) => void;
}

const PdpSelectedVariantContext =
  createContext<PdpSelectedVariantContextValue | null>(null);

interface PdpSelectedVariantProviderProps {
  defaultVariantId: number | null;
  children: ReactNode;
}

export function PdpSelectedVariantProvider({
  defaultVariantId,
  children,
}: PdpSelectedVariantProviderProps) {
  const [selectedVariantId, setSelectedVariantId] = useState<number | null>(
    defaultVariantId
  );

  return (
    <PdpSelectedVariantContext.Provider
      value={{ selectedVariantId, setSelectedVariantId }}
    >
      {children}
    </PdpSelectedVariantContext.Provider>
  );
}

export function usePdpSelectedVariant(): PdpSelectedVariantContextValue {
  const ctx = useContext(PdpSelectedVariantContext);
  if (!ctx) {
    throw new Error(
      "usePdpSelectedVariant must be used within a PdpSelectedVariantProvider"
    );
  }
  return ctx;
}
