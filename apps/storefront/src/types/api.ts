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
  rating_avg?: number;
  review_count?: number;
  variants?: ProductVariant[];
}

export interface ProductCardItem {
  id: number;
  slug: string;
  name: string;
  category_id: number;
  category_slug?: string;
  category_name?: string;
  product_type: string;
  origin?: string;
  roast_level?: string;
  flavor_notes?: string[];
  short_description?: string;
  image_url: string;
  base_price_cents: number;
  is_featured?: boolean;
  is_subscribable?: boolean;
  subscription_discount_pct?: number;
  bag_count?: number;
  rating_avg?: number;
  review_count?: number;
  default_variant?: ProductVariant;
  variant_count: number;
  min_price_cents: number;
  available_grinds: string[];
}

export type InventoryStatus = "in_stock" | "low_stock" | "out_of_stock";

export interface InventoryEntry {
  variant_id: number;
  sku: string;
  stock_quantity: number;
  status: InventoryStatus;
}

export interface ProductInventoryResponse {
  product_id: number;
  inventory: InventoryEntry[];
  checked_at: string;
}

export interface ProductReview {
  id: number;
  product_id: number;
  author_name: string;
  author_city: string;
  rating: number;
  title: string;
  body: string;
  brew_method_used: string;
  verified_purchase: boolean;
  created_at: string;
}

export interface ProductReviewsResponse {
  product_id: number;
  review_count: number;
  rating_avg: number;
  reviews: ProductReview[];
}

export interface ProductBySlugResponse {
  product: Product & { variants?: ProductVariant[] };
  inventory?: ProductInventoryResponse;
  reviews?: ProductReviewsResponse;
  recommendations?: ProductCardItem[];
}

export interface ProductRecommendationsResponse {
  product_id: number;
  recommendations: ProductCardItem[];
}

export interface Banner {
  id: number;
  slug: string;
  placement: string;
  title: string;
  subtitle?: string;
  cta_text?: string;
  cta_href?: string;
  promo_code?: string;
  active?: boolean;
  priority?: number;
}

export interface BannersResponse {
  banners: Banner[];
}

export interface Category {
  id: number;
  slug: string;
  name: string;
  description?: string;
  hero_image: string;
  display_order?: number;
  product_count?: number;
}

export interface CategoriesResponse {
  categories: Category[];
}

export interface ProductsResponse {
  products: Product[];
  total?: number;
}

export interface ProductsCardResponse {
  products: ProductCardItem[];
  total?: number;
  next_cursor?: string | null;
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

export interface ApiFetchError extends Error {
  status: number;
  data?: unknown;
}

export interface AddCartItemPayload {
  product_id: number;
  variant_id: number;
  quantity?: number;
  purchase_type?: PurchaseType;
  subscription_interval_weeks?: number | null;
}

export interface UpdateCartItemPayload {
  quantity?: number;
  purchase_type?: PurchaseType;
  subscription_interval_weeks?: number | null;
}

export interface ShippingAddress {
  line1: string;
  line2?: string;
  city: string;
  state: string;
  postal_code: string;
  country: string;
}

export interface CheckoutRequest {
  customer_email: string;
  customer_name: string;
  shipping_address: ShippingAddress;
  shipping_method: ShippingMethod;
  promo_code?: string;
}

export interface CheckoutOrder {
  id: number;
  order_number: string;
  status: string;
  synthetic?: boolean;
  customer_email: string;
  customer_name: string;
  shipping_method: ShippingMethod;
  shipping_address: ShippingAddress;
  items: CartItemView[];
  pricing: PricingBreakdown;
  created_at: string;
}

export interface CheckoutResponse {
  order: CheckoutOrder;
}
