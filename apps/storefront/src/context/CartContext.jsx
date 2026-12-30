"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { clientApiFetch } from "../lib/api";
import { trackFunnelEvent } from "../lib/rum/client";

const CartContext = createContext(null);

export function CartProvider({ children }) {
  const [cart, setCart] = useState({
    items: [],
    item_count: 0,
    promo_code: "",
    pricing: {
      subtotal_cents: 0,
      subscription_discount_cents: 0,
      bundle_discount_cents: 0,
      promo_discount_cents: 0,
      shipping_cents: 0,
      total_cents: 0,
      total_coffee_bags: 0,
      free_shipping_unlocked: false,
      free_shipping_remaining_cents: 5000,
      bundle_unlocked: false,
    },
  });
  const [isOpen, setIsOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [cartShippingMethod, setCartShippingMethod] = useState("standard");

  const refreshAbortRef = useRef(null);
  const refreshSeqRef = useRef(0);

  async function refreshCart(shippingMethod = "standard") {
    const resolvedMethod = shippingMethod === "express" ? "express" : "standard";
    if (refreshAbortRef.current) {
      refreshAbortRef.current.abort();
    }
    const controller = new AbortController();
    refreshAbortRef.current = controller;
    const seq = refreshSeqRef.current + 1;
    refreshSeqRef.current = seq;

    try {
      const data = await clientApiFetch(
        "/api/cart?shipping_method=" + encodeURIComponent(resolvedMethod),
        { signal: controller.signal }
      );
      if (controller.signal.aborted || seq !== refreshSeqRef.current) {
        return null;
      }
      setCart(data);
      setCartShippingMethod(resolvedMethod);
      return data;
    } catch (err) {
      if (
        err?.name === "AbortError" ||
        controller.signal.aborted ||
        seq !== refreshSeqRef.current
      ) {
        return null;
      }
      setError(err.message);
      return null;
    } finally {
      if (refreshAbortRef.current === controller) {
        refreshAbortRef.current = null;
      }
    }
  }

  useEffect(() => {
    refreshCart("standard");
    return () => {
      if (refreshAbortRef.current) {
        refreshAbortRef.current.abort();
        refreshAbortRef.current = null;
      }
    };
  }, []);

  async function addItem(payload) {
    setLoading(true);
    setError("");
    try {
      const data = await clientApiFetch("/api/cart/items", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setCart(data);
      setCartShippingMethod("standard");
      setIsOpen(true);
      trackFunnelEvent("add_to_cart");
      trackFunnelEvent("sidecart_opened");
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setLoading(false);
    }
  }

  async function updateItem(itemId, payload) {
    setLoading(true);
    setError("");
    try {
      const data = await clientApiFetch("/api/cart/items/" + itemId, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      setCart(data);
      setCartShippingMethod("standard");
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setLoading(false);
    }
  }

  async function removeItem(itemId) {
    setLoading(true);
    setError("");
    try {
      const data = await clientApiFetch("/api/cart/items/" + itemId, {
        method: "DELETE",
      });
      setCart(data);
      setCartShippingMethod("standard");
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setLoading(false);
    }
  }

  async function applyPromo(code, shippingMethod = "") {
    setLoading(true);
    setError("");
    try {
      const query = shippingMethod
        ? "?shipping_method=" + encodeURIComponent(shippingMethod)
        : "";
      const data = await clientApiFetch("/api/cart/promo" + query, {
        method: "POST",
        body: JSON.stringify({ code }),
      });
      setCart(data);
      setCartShippingMethod(shippingMethod === "express" ? "express" : "standard");
      if (String(code || "").trim() && !data?.pricing?.promo_error) {
        trackFunnelEvent("promo_applied");
      }
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setLoading(false);
    }
  }

  return (
    <CartContext.Provider
      value={{
        cart,
        setCart,
        isOpen,
        setIsOpen,
        openCart: () => {
          setIsOpen(true);
          trackFunnelEvent("sidecart_opened");
        },
        closeCart: () => setIsOpen(false),
        loading,
        error,
        cartShippingMethod,
        refreshCart,
        addItem,
        updateItem,
        removeItem,
        applyPromo,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}

/**
 * @returns {{
 *   cart: import("../types/api").CartResponse;
 *   setCart: (cart: import("../types/api").CartResponse) => void;
 *   isOpen: boolean;
 *   setIsOpen: (open: boolean) => void;
 *   openCart: () => void;
 *   closeCart: () => void;
 *   loading: boolean;
 *   error: string;
 *   cartShippingMethod: import("../types/api").ShippingMethod;
 *   refreshCart: (shippingMethod?: string) => Promise<import("../types/api").CartResponse | null>;
 *   addItem: (payload: Record<string, unknown>) => Promise<import("../types/api").CartResponse>;
 *   updateItem: (itemId: number, payload: Record<string, unknown>) => Promise<import("../types/api").CartResponse>;
 *   removeItem: (itemId: number) => Promise<import("../types/api").CartResponse>;
 *   applyPromo: (code: string, shippingMethod?: string) => Promise<import("../types/api").CartResponse>;
 * }}
 */
export function useCart() {
  return /** @type {any} */ (useContext(CartContext));
}
