export type PurchaseType = "one_time" | "subscription";
export type ShippingMethod = "standard" | "express";
export type PromoDiscountType = "percent" | "free_shipping";

export interface PricingBreakdown {
  subtotal_cents: number;
  subscription_discount_cents: number;
  bundle_discount_cents: number;
  promo_discount_cents: number;
  shipping_cents: number;
  total_cents: number;
  total_coffee_bags: number;
  free_shipping_unlocked: boolean;
  free_shipping_remaining_cents: number;
  bundle_unlocked: boolean;
  applied_promo_code?: string;
  promo_error?: string;
}

export interface CartItemView {
  id: number;
  product_id: number;
  product_slug: string;
  product_name: string;
  product_type: string;
  image_url: string;
  is_subscribable: boolean;
  subscription_discount_pct: number;
  bag_count: number;
  variant_id: number;
  variant_label: string;
  sku: string;
  unit_price_cents: number;
  stock_quantity: number;
  quantity: number;
  purchase_type: PurchaseType;
  subscription_interval_weeks?: number | null;
  line_subtotal_cents: number;
}

export interface CartResponse {
  cart_id?: number;
  session_id?: string;
  promo_code: string;
  synthetic?: boolean;
  item_count: number;
  items: CartItemView[];
  pricing: PricingBreakdown;
}

export interface ProductVariant {
  id: number;
  product_id: number;
  sku: string;
  label: string;
  weight_grams: number;
  grind_type: string;
  price_cents: number;
  compare_at_price_cents: number;
  stock_quantity: number;
  is_default: boolean;
}

export interface Product {
  id: number;
  slug: string;
  name: string;
  category_id: number;
  category_name?: string;
  category_slug?: string;
  product_type: string;
  origin?: string;
  region?: string;
  farm?: string;
  roast_level?: string;
  process?: string;
  altitude?: string;
  flavor_notes?: string[];
  brew_methods?: string[];
  short_description?: string;
  description?: string;
  image_url: string;
  gallery_urls?: string[];
  base_price_cents: number;
  is_featured?: boolean;
  is_subscribable?: boolean;
  subscription_discount_pct?: number;
  bag_count?: number;
  variants?: ProductVariant[];
}

export interface SearchResponse {
  query: string;
  products: Product[];
  total: number;
}

export interface ApiErrorPayload {
  error?: string;
  code?: string;
}
