CREATE TABLE IF NOT EXISTS categories (
    id SERIAL PRIMARY KEY,
    slug TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    hero_image TEXT NOT NULL,
    display_order INT NOT NULL DEFAULT 0,
    internal_notes TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS products (
    id SERIAL PRIMARY KEY,
    slug TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    category_id INT NOT NULL REFERENCES categories(id),
    product_type TEXT NOT NULL, -- coffee | accessory | bundle
    origin TEXT NOT NULL DEFAULT '',
    region TEXT NOT NULL DEFAULT '',
    farm TEXT NOT NULL DEFAULT '',
    roast_level TEXT NOT NULL DEFAULT 'none', -- light | medium | dark | none
    process TEXT NOT NULL DEFAULT '',
    altitude TEXT NOT NULL DEFAULT '',
    flavor_notes JSONB NOT NULL DEFAULT '[]'::jsonb,
    brew_methods JSONB NOT NULL DEFAULT '[]'::jsonb,
    short_description TEXT NOT NULL,
    description TEXT NOT NULL,
    tasting_story TEXT NOT NULL DEFAULT '',
    roaster_notes TEXT NOT NULL DEFAULT '',
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    image_url TEXT NOT NULL,
    gallery_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
    base_price_cents INT NOT NULL,
    is_featured BOOLEAN NOT NULL DEFAULT FALSE,
    is_subscribable BOOLEAN NOT NULL DEFAULT FALSE,
    subscription_discount_pct INT NOT NULL DEFAULT 15,
    bag_count INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS product_variants (
    id SERIAL PRIMARY KEY,
    product_id INT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    sku TEXT UNIQUE NOT NULL,
    label TEXT NOT NULL,
    weight_grams INT NOT NULL DEFAULT 0,
    grind_type TEXT NOT NULL DEFAULT 'none', -- whole_bean | espresso | pour_over | french_press | aeropress | none
    price_cents INT NOT NULL,
    compare_at_price_cents INT NOT NULL DEFAULT 0,
    stock_quantity INT NOT NULL DEFAULT 25,
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS reviews (
    id SERIAL PRIMARY KEY,
    product_id INT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    author_name TEXT NOT NULL,
    author_city TEXT NOT NULL DEFAULT '',
    rating INT NOT NULL CHECK (rating BETWEEN 1 AND 5),
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    brew_method_used TEXT NOT NULL DEFAULT '',
    verified_purchase BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS banners (
    id SERIAL PRIMARY KEY,
    slug TEXT UNIQUE NOT NULL,
    placement TEXT NOT NULL, -- top_bar | hero | inline
    title TEXT NOT NULL,
    subtitle TEXT NOT NULL,
    cta_text TEXT NOT NULL,
    cta_href TEXT NOT NULL,
    promo_code TEXT NOT NULL DEFAULT '',
    active BOOLEAN NOT NULL DEFAULT TRUE,
    priority INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS promo_codes (
    code TEXT PRIMARY KEY,
    description TEXT NOT NULL,
    discount_type TEXT NOT NULL, -- percent | free_shipping
    discount_value INT NOT NULL, -- percentage points or 0 for free_shipping
    min_subtotal_cents INT NOT NULL DEFAULT 0,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS carts (
    id SERIAL PRIMARY KEY,
    session_id TEXT UNIQUE NOT NULL,
    promo_code TEXT NOT NULL DEFAULT '',
    synthetic BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cart_items (
    id SERIAL PRIMARY KEY,
    cart_id INT NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
    product_id INT NOT NULL REFERENCES products(id),
    variant_id INT NOT NULL REFERENCES product_variants(id),
    quantity INT NOT NULL CHECK (quantity > 0),
    purchase_type TEXT NOT NULL DEFAULT 'one_time', -- one_time | subscription
    subscription_interval_weeks INT, -- NULL | 2 | 4 | 6
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS orders (
    id SERIAL PRIMARY KEY,
    order_number TEXT UNIQUE NOT NULL,
    session_id TEXT NOT NULL,
    customer_email TEXT NOT NULL,
    customer_name TEXT NOT NULL,
    shipping_address JSONB NOT NULL,
    shipping_method TEXT NOT NULL,
    subtotal_cents INT NOT NULL,
    subscription_discount_cents INT NOT NULL DEFAULT 0,
    bundle_discount_cents INT NOT NULL DEFAULT 0,
    promo_discount_cents INT NOT NULL DEFAULT 0,
    shipping_cents INT NOT NULL DEFAULT 0,
    total_cents INT NOT NULL,
    promo_code TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'confirmed',
    synthetic BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS order_items (
    id SERIAL PRIMARY KEY,
    order_id INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id INT NOT NULL REFERENCES products(id),
    variant_id INT NOT NULL REFERENCES product_variants(id),
    product_name TEXT NOT NULL,
    variant_label TEXT NOT NULL,
    sku TEXT NOT NULL,
    quantity INT NOT NULL,
    purchase_type TEXT NOT NULL,
    subscription_interval_weeks INT,
    unit_price_cents INT NOT NULL,
    line_total_cents INT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_products_category_id ON products(category_id);
CREATE INDEX IF NOT EXISTS idx_product_variants_product_id ON product_variants(product_id);
CREATE INDEX IF NOT EXISTS idx_reviews_product_id ON reviews(product_id);
CREATE INDEX IF NOT EXISTS idx_cart_items_cart_id ON cart_items(cart_id);
CREATE INDEX IF NOT EXISTS idx_orders_synthetic ON orders(synthetic);
CREATE INDEX IF NOT EXISTS idx_carts_synthetic ON carts(synthetic);
