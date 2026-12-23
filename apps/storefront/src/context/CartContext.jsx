"use client";

import { createContext, useContext, useEffect, useState } from "react";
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

  async function refreshCart(shippingMethod = "standard") {
    try {
      const data = await clientApiFetch(
        "/api/cart?shipping_method=" + encodeURIComponent(shippingMethod)
      );
      setCart(data);
      trackFunnelEvent("promo_applied");
      return data;
    } catch (err) {
      setError(err.message);
      return null;
    }
  }

  useEffect(() => {
    refreshCart();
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
      trackFunnelEvent("promo_applied");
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
      trackFunnelEvent("promo_applied");
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setLoading(false);
    }
  }

  async function applyPromo(code) {
    setLoading(true);
    setError("");
    try {
      const data = await clientApiFetch("/api/cart/promo", {
        method: "POST",
        body: JSON.stringify({ code }),
      });
      setCart(data);
      trackFunnelEvent("promo_applied");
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

export function useCart() {
  return useContext(CartContext);
}
