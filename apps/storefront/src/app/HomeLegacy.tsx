import Link from "next/link";
import DynamicHomeSections from "../components/DynamicHomeSections";
import ProductCard from "../components/ProductCard";
import { serverApiGet } from "../lib/api";
import type {
  BannersResponse,
  CategoriesResponse,
  ProductsResponse,
} from "../types/api";

interface IncomingHeadersLike {
  get(name: string): string | null;
}

interface HomeLegacyProps {
  incomingHeaders: IncomingHeadersLike;
}

export default async function HomeLegacy({ incomingHeaders }: HomeLegacyProps) {
  // Deliberate SSR antipattern preserved for EXP_ACTIVE=cwv_v1 control arm:
  // 4 sequential no-store awaits instead of Promise.all + caching
  const bannersRes = (await serverApiGet(
    "/api/banners",
    incomingHeaders
  )) as BannersResponse;
  const categoriesRes = (await serverApiGet(
    "/api/categories",
    incomingHeaders
  )) as CategoriesResponse;
  const featuredRes = (await serverApiGet(
    "/api/products?featured=true",
    incomingHeaders
  )) as ProductsResponse;
  const allProductsRes = (await serverApiGet(
    "/api/products",
    incomingHeaders
  )) as ProductsResponse;

  const heroBanner = (bannersRes.banners || []).find(
    (b) => b.placement === "hero"
  ) || {
    title: "Small-batch specialty coffee, roasted to order.",
    subtitle:
      "Fresh East African and Latin American micro-lots dispatched within 48 hours of roasting.",
    cta_text: "Explore Single Origins",
    cta_href: "/shop/single-origin",
  };

  const categories = categoriesRes.categories || [];
  const featured = (featuredRes.products || []).slice(0, 8);
  const totalCatalog = (allProductsRes.products || []).length;

  return (
    <div>
      {/* Deliberate bad LCP: huge unoptimized raw PNG <img> with no width, height, or fetchPriority */}
      <section className="hero-section">
        <img src="/images/hero-roastery.png" className="hero-img-raw" />
        <div className="hero-overlay">
          <div className="hero-kicker">
            ROASTED DAILY · {totalCatalog} CURRENT LOTS &amp; GEAR
          </div>
          <h1 className="hero-title">{heroBanner.title}</h1>
          <p className="hero-subtitle">{heroBanner.subtitle}</p>
          <Link href={heroBanner.cta_href || "/shop"} className="btn-light">
            {heroBanner.cta_text || "Shop Catalog"}
          </Link>
        </div>
      </section>

      <div className="page-container">
        <section>
          <div className="section-heading-row">
            {/* Deliberate WCAG violation preserved in control: broken heading hierarchy */}
            <h4 className="section-title-fake">Shop by Category</h4>
            <Link href="/shop" className="section-muted-link">
              View all {totalCatalog} items →
            </Link>
          </div>
          <div className="category-grid">
            {categories.map((cat) => (
              <Link
                key={cat.id}
                href={"/shop/" + cat.slug}
                className="category-tile"
              >
                {/* Missing alt & dimensions preserved in control */}
                <img src={cat.hero_image} />
                <div className="cat-name">{cat.name}</div>
                <div className="cat-count">{cat.product_count} offerings</div>
              </Link>
            ))}
          </div>
        </section>

        <section className="section-block">
          <div className="section-heading-row">
            <div className="section-title-fake">
              Featured Micro-Lots &amp; Staples
            </div>
            <Link href="/shop/single-origin" className="section-muted-link">
              Single Origins →
            </Link>
          </div>
          <div className="product-grid">
            {featured.map((product) => (
              <ProductCard key={product.id} product={product} />
            ))}
          </div>
        </section>

        {/* Client-side dynamic injection without reserved space (CLS) */}
        <DynamicHomeSections />
      </div>
    </div>
  );
}
