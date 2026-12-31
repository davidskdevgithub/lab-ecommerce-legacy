"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { clientApiFetch } from "../lib/api";
import ProductCard from "./ProductCard";

// Deliberate CLS + redundant fetch antipattern:
// Loads dynamic sections AFTER hydration without reserving vertical space.
export default function DynamicHomeSections() {
  const [recentDrops, setRecentDrops] = useState([]);
  const [inlineBanner, setInlineBanner] = useState(null);
  const router = useRouter();

  useEffect(() => {
    const t = setTimeout(() => {
      clientApiFetch("/api/banners")
        .then((bData) => {
          const inline = (bData.banners || []).find((b) => b.placement === "inline");
          if (inline) setInlineBanner(inline);
        })
        .catch(() => {});

      clientApiFetch("/api/products")
        .then((pData) => {
          const all = pData.products || [];
          setRecentDrops(all.slice(4, 8));
        })
        .catch(() => {});
    }, 450);

    return () => clearTimeout(t);
  }, []);

  return (
    <>
      {inlineBanner ? (
        <div className="dynamic-roast-banner" data-testid="dynamic-roast-banner">
          <div>
            <div className="product-meta-muted" style={{ marginBottom: "6px" }}>
              RECURRING DELIVERY
            </div>
            {/* Deliberate broken heading level (h4 directly) */}
            <h4 style={{ fontFamily: "Cormorant Garamond, Georgia, serif", fontSize: "30px", fontWeight: 500 }}>
              {inlineBanner.title}
            </h4>
            <p style={{ fontSize: "14px", color: "#6a5e54", marginTop: "6px", maxWidth: "560px" }}>
              {inlineBanner.subtitle}
            </p>
          </div>
          <div
            className="btn-primary"
            onClick={() => router.push(inlineBanner.cta_href || "/shop")}
          >
            {inlineBanner.cta_text || "Explore"}
          </div>
        </div>
      ) : null}

      {recentDrops.length > 0 ? (
        <section className="section-block">
          <div className="section-heading-row">
            <div className="section-title-fake">Fresh From The Roaster</div>
            <span className="section-muted-link" onClick={() => router.push("/shop")}>
              Browse full catalog →
            </span>
          </div>
          <div className="product-grid">
            {recentDrops.map((product) => (
              <ProductCard key={product.id} product={product} />
            ))}
          </div>
        </section>
      ) : null}
    </>
  );
}
