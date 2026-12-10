"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { Product, ProductVariant } from "@/lib/data";
import { calculateHdcpTax } from "@/lib/hdcp-tax";

export type CartItem = Product & {
  quantity: number;
  variantId?: string;
  cartKey: string;
};
type CartContextValue = {
  items: CartItem[];
  add: (product: Product, quantity?: number, variant?: ProductVariant) => void;
  remove: (key: string) => void;
  setQuantity: (key: string, quantity: number) => void;
  clear: () => void;
  refresh: () => Promise<void>;
  count: number;
  subtotal: number;
  hdcpTax: number;
  total: number;
  pricingPending: boolean;
  notice: string | null;
};

type CartResponse = {
  items: CartItem[];
  removedUnavailable?: number;
  quantitiesReduced?: boolean;
};

function inventoryNotice(cart: CartResponse) {
  const messages: string[] = [];
  if (cart.removedUnavailable)
    messages.push("Unavailable items were removed from your cart.");
  if (cart.quantitiesReduced)
    messages.push("Some quantities were reduced to match current stock.");
  return messages.join(" ") || null;
}

const CartContext = createContext<CartContextValue | null>(null);

export function CartProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<CartItem[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    const response = await fetch("/api/buyer/cart", { cache: "no-store" });
    if (!response.ok) return;
    const result = (await response.json()) as CartResponse;
    setItems(result.items);
    setNotice(inventoryNotice(result));
    setAuthenticated(true);
  }, []);
  useEffect(() => {
    let active = true;
    void fetch("/api/buyer/cart", { cache: "no-store" })
      .then(async (response) => {
        if (!active) return;
        if (response.ok) {
          const result = (await response.json()) as CartResponse;
          if (!active) return;
          setItems(result.items);
          setNotice(inventoryNotice(result));
          setAuthenticated(true);
        }
      })
      .finally(() => {
        if (active) setHydrated(true);
      });
    const clearBuyerCart = () => {
      setItems([]);
      setAuthenticated(false);
      setNotice(null);
    };
    window.addEventListener("hifive-buyer-session-change", clearBuyerCart);
    return () => {
      active = false;
      window.removeEventListener("hifive-buyer-session-change", clearBuyerCart);
    };
  }, []);
  useEffect(() => {
    if (!hydrated || !authenticated) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void fetch("/api/buyer/cart", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: items.map(({ id, variantId, quantity }) => ({
            id,
            variantId,
            quantity,
          })),
        }),
      }).then(async (response) => {
        if (response.status !== 409) return;
        const result = (await response.json()) as {
          inventoryChanged?: boolean;
          message?: string;
        };
        if (active && result.inventoryChanged && result.message)
          setNotice(result.message);
      }).catch(() => undefined);
    }, 150);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [authenticated, hydrated, items]);
  const add = (product: Product, quantity = 1, variant?: ProductVariant) =>
    setItems((current) => {
      const available = Math.min(999, variant?.availableQuantity ?? product.availableQuantity ?? 0);
      if (available < 1) return current;
      const variantId = variant?.id;
      const cartKey = `${product.id}:${variantId ?? "default"}`;
      return current.some((item) => item.cartKey === cartKey)
        ? current.map((item) =>
            item.cartKey === cartKey
              ? { ...item, availableQuantity: available, quantity: Math.min(available, item.quantity + quantity) }
              : item,
          )
        : [...current, { ...product, availableQuantity: available, variantId, cartKey, quantity: Math.min(available, quantity) }];
    });
  const remove = (key: string) =>
    setItems((current) => current.filter((item) => item.cartKey !== key));
  const setQuantity = (key: string, quantity: number) =>
    setItems((current) =>
      quantity < 1
        ? current.filter((item) => item.cartKey !== key)
        : current.map((item) =>
            item.cartKey === key
              ? { ...item, quantity: Math.min(999, item.availableQuantity ?? 0, quantity) }
              : item,
          ),
    );
  const clear = () => setItems([]);
  const subtotalCents = items.reduce(
    (sum, item) =>
      sum + Math.round((item.casePrice ?? 0) * 100) * item.quantity,
    0,
  );
  const hdcpTaxCents = items.reduce(
    (sum, item) =>
      sum +
      calculateHdcpTax({
        profile: item.hdcpTaxProfile,
        value: item.hdcpTaxValue,
        unitsPerCase: item.unitsPerCase,
        quantityCases: item.quantity,
        casePriceCents: Math.round((item.casePrice ?? 0) * 100),
      }).totalTaxCents,
    0,
  );
  const value = useMemo(
    () => ({
      items,
      add,
      remove,
      setQuantity,
      clear,
      refresh,
      count: items.reduce((sum, item) => sum + item.quantity, 0),
      subtotal: subtotalCents / 100,
      hdcpTax: hdcpTaxCents / 100,
      total: (subtotalCents + hdcpTaxCents) / 100,
      pricingPending: items.some((item) => item.casePrice === null),
      notice,
    }),
    [hdcpTaxCents, items, notice, refresh, subtotalCents],
  );
  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart() {
  const value = useContext(CartContext);
  if (!value) throw new Error("useCart must be used inside CartProvider");
  return value;
}
