"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { clientApiFetch } from "../lib/api";

// Deliberate CLS antipattern: renders null initially, waits 350ms + fetches /api/banners,
// then injects a banner ABOVE the header without reserving space, shifting the whole page down.
export default function PromoBanner() {
  const [banner, setBanner] = useState(null);
  const router = useRouter();

  useEffect(() => {
    const timer = setTimeout(() => {
      clientApiFetch("/api/banners")
        .then((data) => {
          const top = (data.banners || []).find((b) => b.placement === "top_bar") || (data.banners || [])[0];
          if (top) setBanner(top);
        })
        .catch(() => {});
    }, 350);

    return () => clearTimeout(timer);
  }, []);

  if (!banner) return null;

  return (
    <div className="promo-top-bar" data-testid="promo-top-bar">
      <strong>{banner.title}</strong>
      {banner.promo_code ? <span> — Code: {banner.promo_code}</span> : null}
      {/* Deliberate WCAG violation: clickable span instead of link/button */}
      <span
        className="promo-cta"
        data-testid="promo-top-bar-cta"
        onClick={() => router.push(banner.cta_href || "/shop")}
      >
        {banner.cta_text || "Shop now"}
      </span>
    </div>
  );
}
