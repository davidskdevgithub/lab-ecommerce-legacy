import Image from "next/image";
import Link from "next/link";
import ProductCardV1 from "../components/ProductCardV1";
import { serverApiGet } from "../lib/api";
import {
  computeTotalCatalog,
  selectHeroBanner,
  selectInlineBanner,
} from "../lib/homeData";
import type {
  BannersResponse,
  CategoriesResponse,
  ProductsCardResponse,
} from "../types/api";
import styles from "./HomeTreatment.module.css";

interface IncomingHeadersLike {
  get(name: string): string | null;
}

interface HomeTreatmentProps {
  incomingHeaders: IncomingHeadersLike;
}

export default async function HomeTreatment({
  incomingHeaders,
}: HomeTreatmentProps) {
  const [bannersRes, categoriesRes, featuredRes, recentRes] = (await Promise.all(
    [
      serverApiGet("/api/banners", incomingHeaders, {
        next: { revalidate: 60 },
      }),
      serverApiGet("/api/categories?view=public", incomingHeaders, {
        next: { revalidate: 60 },
      }),
      serverApiGet(
        "/api/products?view=card&featured=true&limit=8",
        incomingHeaders,
        { next: { revalidate: 60 } }
      ),
      serverApiGet("/api/products?view=card&limit=8", incomingHeaders, {
        next: { revalidate: 60 },
      }),
    ]
  )) as [
    BannersResponse,
    CategoriesResponse,
    ProductsCardResponse,
    ProductsCardResponse,
  ];

  const banners = bannersRes.banners || [];
  const categories = categoriesRes.categories || [];
  const heroBanner = selectHeroBanner(banners);
  const inlineBanner = selectInlineBanner(banners);
  const totalCatalog = computeTotalCatalog(categories);
  const featured = (featuredRes.products || []).slice(0, 8);
  const recentDrops = (recentRes.products || []).slice(4, 8);

  return (
    <div>
      <section className={styles.heroSection} data-surface="dark">
        <Image
          src="/images/hero-roastery.png"
          alt="Small-batch specialty coffee roasting at Roastery"
          fill
          priority
          sizes="100vw"
          className={styles.heroImage}
        />
        <div className={styles.heroScrim} aria-hidden="true" />
        <div className={styles.heroOverlay}>
          <div className={styles.heroKicker}>
            ROASTED DAILY · {totalCatalog} CURRENT LOTS &amp; GEAR
          </div>
          <h1 className={styles.heroTitle}>{heroBanner.title}</h1>
          <p className={styles.heroSubtitle}>{heroBanner.subtitle}</p>
          <Link
            href={heroBanner.cta_href || "/shop"}
            className={styles.heroCta}
          >
            {heroBanner.cta_text || "Shop Catalog"}
          </Link>
        </div>
      </section>

      <div className={styles.pageContainer}>
        <section>
          <div className={styles.sectionHeadingRow}>
            <h2 className={styles.sectionTitle}>Shop by Category</h2>
            <Link href="/shop" className={styles.sectionLink}>
              View all {totalCatalog} items →
            </Link>
          </div>
          <div className={styles.categoryGrid}>
            {categories.map((cat) => (
              <Link
                key={cat.id}
                href={`/shop/${cat.slug}`}
                className={styles.categoryTile}
              >
                <div className={styles.categoryImageWrap}>
                  <Image
                    src={cat.hero_image}
                    alt=""
                    fill
                    sizes="(max-width: 767px) 50vw, (max-width: 1024px) 33vw, 16vw"
                    className={styles.categoryImage}
                  />
                </div>
                <div className={styles.categoryName}>{cat.name}</div>
                <div className={styles.categoryCount}>
                  {cat.product_count ?? 0} offerings
                </div>
              </Link>
            ))}
          </div>
        </section>

        <section className={styles.sectionBlock}>
          <div className={styles.sectionHeadingRow}>
            <h2 className={styles.sectionTitle}>
              Featured Micro-Lots &amp; Staples
            </h2>
            <Link href="/shop/single-origin" className={styles.sectionLink}>
              Single Origins →
            </Link>
          </div>
          <div className={styles.productGrid}>
            {featured.map((product) => (
              <ProductCardV1 key={product.id} product={product} />
            ))}
          </div>
        </section>

        {inlineBanner ? (
          <section
            className={styles.inlineBanner}
            data-testid="dynamic-roast-banner"
          >
            <div className={styles.inlineBannerCopy}>
              <div className={styles.inlineBannerKicker}>
                RECURRING DELIVERY
              </div>
              <h2 className={styles.inlineBannerTitle}>{inlineBanner.title}</h2>
              {inlineBanner.subtitle ? (
                <p className={styles.inlineBannerSubtitle}>
                  {inlineBanner.subtitle}
                </p>
              ) : null}
            </div>
            <Link
              href={inlineBanner.cta_href || "/shop"}
              className={styles.inlineBannerCta}
            >
              {inlineBanner.cta_text || "Explore"}
            </Link>
          </section>
        ) : null}

        {recentDrops.length > 0 ? (
          <section className={styles.sectionBlock}>
            <div className={styles.sectionHeadingRow}>
              <h2 className={styles.sectionTitle}>Fresh From The Roaster</h2>
              <Link href="/shop" className={styles.sectionLink}>
                Browse full catalog →
              </Link>
            </div>
            <div className={styles.productGrid}>
              {recentDrops.map((product) => (
                <ProductCardV1 key={product.id} product={product} />
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}
