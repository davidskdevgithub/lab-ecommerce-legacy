"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { clientApiFetch } from "../lib/api";
import { trackFunnelEvent } from "../lib/rum/client";
import type {
  AddCartItemPayload,
  CartResponse,
  ShippingMethod,
  UpdateCartItemPayload,
} from "../types/api";

export interface CloseCartOptions {
  restoreFocus?: boolean;
}

export interface CartContextValue {
  cart: CartResponse;
  setCart: Dispatch<SetStateAction<CartResponse>>;
  isOpen: boolean;
  setIsOpen: Dispatch<SetStateAction<boolean>>;
  openCart: (triggerEl?: HTMLElement | null) => void;
  closeCart: (options?: CloseCartOptions) => void;
  consumeReturnFocusElement: () => HTMLElement | null;
  loading: boolean;
  error: string;
  cartShippingMethod: ShippingMethod;
  refreshCart: (shippingMethod?: ShippingMethod) => Promise<CartResponse | null>;
  addItem: (payload: AddCartItemPayload) => Promise<CartResponse>;
  updateItem: (
    itemId: number,
    payload: UpdateCartItemPayload
  ) => Promise<CartResponse>;
  removeItem: (itemId: number) => Promise<CartResponse>;
  applyPromo: (
    code: string,
    shippingMethod?: ShippingMethod | ""
  ) => Promise<CartResponse>;
}

const INITIAL_CART: CartResponse = {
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
};

function isAbortError(err: unknown): boolean {
  return (
    err !== null &&
    typeof err === "object" &&
    "name" in err &&
    (err as { name?: unknown }).name === "AbortError"
  );
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  if (
    err !== null &&
    typeof err === "object" &&
    "message" in err &&
    typeof (err as { message?: unknown }).message === "string"
  ) {
    return (err as { message: string }).message;
  }
  return "Request failed";
}

const CartContext = createContext<CartContextValue | null>(null);

interface CartProviderProps {
  children: ReactNode;
}

export function CartProvider({ children }: CartProviderProps) {
  const [cart, setCart] = useState<CartResponse>(INITIAL_CART);
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string>("");
  const [cartShippingMethod, setCartShippingMethod] =
    useState<ShippingMethod>("standard");

  const refreshAbortRef = useRef<AbortController | null>(null);
  const refreshSeqRef = useRef<number>(0);
  const returnFocusElRef = useRef<HTMLElement | null>(null);
  const shouldRestoreFocusRef = useRef<boolean>(true);

  function captureActiveFocusElement(
    triggerEl?: HTMLElement | null
  ): HTMLElement | null {
    if (triggerEl) {
      return triggerEl;
    }
    if (
      typeof document !== "undefined" &&
      document.activeElement instanceof HTMLElement
    ) {
      return document.activeElement;
    }
    return null;
  }

  function openCart(triggerEl?: HTMLElement | null) {
    returnFocusElRef.current = captureActiveFocusElement(triggerEl);
    shouldRestoreFocusRef.current = true;
    setIsOpen(true);
    trackFunnelEvent("sidecart_opened");
  }

  function closeCart(options?: CloseCartOptions) {
    shouldRestoreFocusRef.current = options?.restoreFocus !== false;
    setIsOpen(false);
  }

  function consumeReturnFocusElement(): HTMLElement | null {
    const shouldRestore = shouldRestoreFocusRef.current;
    const target = returnFocusElRef.current;
    returnFocusElRef.current = null;
    shouldRestoreFocusRef.current = true;
    if (!shouldRestore) {
      return null;
    }
    return target && target.isConnected ? target : null;
  }

  async function refreshCart(
    shippingMethod: ShippingMethod = "standard"
  ): Promise<CartResponse | null> {
    const resolvedMethod: ShippingMethod =
      shippingMethod === "express" ? "express" : "standard";
    if (refreshAbortRef.current) {
      refreshAbortRef.current.abort();
    }
    const controller = new AbortController();
    refreshAbortRef.current = controller;
    const seq = refreshSeqRef.current + 1;
    refreshSeqRef.current = seq;

    try {
      const data = await clientApiFetch<CartResponse>(
        "/api/cart?shipping_method=" + encodeURIComponent(resolvedMethod),
        { signal: controller.signal }
      );
      if (controller.signal.aborted || seq !== refreshSeqRef.current) {
        return null;
      }
      setCart(data);
      setCartShippingMethod(resolvedMethod);
      return data;
    } catch (err: unknown) {
      if (
        isAbortError(err) ||
        controller.signal.aborted ||
        seq !== refreshSeqRef.current
      ) {
        return null;
      }
      setError(getErrorMessage(err));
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

  async function addItem(payload: AddCartItemPayload): Promise<CartResponse> {
    const triggerEl = captureActiveFocusElement();
    setLoading(true);
    setError("");
    try {
      const data = await clientApiFetch<CartResponse>("/api/cart/items", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setCart(data);
      setCartShippingMethod("standard");
      returnFocusElRef.current = triggerEl;
      shouldRestoreFocusRef.current = true;
      setIsOpen(true);
      trackFunnelEvent("add_to_cart");
      trackFunnelEvent("sidecart_opened");
      return data;
    } catch (err: unknown) {
      setError(getErrorMessage(err));
      throw err;
    } finally {
      setLoading(false);
    }
  }

  async function updateItem(
    itemId: number,
    payload: UpdateCartItemPayload
  ): Promise<CartResponse> {
    setLoading(true);
    setError("");
    try {
      const data = await clientApiFetch<CartResponse>(
        "/api/cart/items/" + itemId,
        {
          method: "PATCH",
          body: JSON.stringify(payload),
        }
      );
      setCart(data);
      setCartShippingMethod("standard");
      return data;
    } catch (err: unknown) {
      setError(getErrorMessage(err));
      throw err;
    } finally {
      setLoading(false);
    }
  }

  async function removeItem(itemId: number): Promise<CartResponse> {
    setLoading(true);
    setError("");
    try {
      const data = await clientApiFetch<CartResponse>(
        "/api/cart/items/" + itemId,
        {
          method: "DELETE",
        }
      );
      setCart(data);
      setCartShippingMethod("standard");
      return data;
    } catch (err: unknown) {
      setError(getErrorMessage(err));
      throw err;
    } finally {
      setLoading(false);
    }
  }

  async function applyPromo(
    code: string,
    shippingMethod: ShippingMethod | "" = ""
  ): Promise<CartResponse> {
    setLoading(true);
    setError("");
    try {
      const query = shippingMethod
        ? "?shipping_method=" + encodeURIComponent(shippingMethod)
        : "";
      const data = await clientApiFetch<CartResponse>(
        "/api/cart/promo" + query,
        {
          method: "POST",
          body: JSON.stringify({ code }),
        }
      );
      setCart(data);
      setCartShippingMethod(
        shippingMethod === "express" ? "express" : "standard"
      );
      if (String(code || "").trim() && !data?.pricing?.promo_error) {
        trackFunnelEvent("promo_applied");
      }
      return data;
    } catch (err: unknown) {
      setError(getErrorMessage(err));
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
        openCart,
        closeCart,
        consumeReturnFocusElement,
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

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) {
    throw new Error("useCart must be used within a CartProvider");
  }
  return ctx;
}
