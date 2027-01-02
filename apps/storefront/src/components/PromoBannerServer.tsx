import Link from "next/link";
import { serverApiGet } from "../lib/api";
import { selectTopBarBanner } from "../lib/homeData";
import type { BannersResponse } from "../types/api";
import styles from "./PromoBannerServer.module.css";

interface IncomingHeadersLike {
  get(name: string): string | null;
}

interface PromoBannerServerProps {
  incomingHeaders: IncomingHeadersLike;
}

export default async function PromoBannerServer({
  incomingHeaders,
}: PromoBannerServerProps) {
  let bannersData: BannersResponse | null = null;
  try {
    bannersData = (await serverApiGet("/api/banners", incomingHeaders, {
      next: { revalidate: 60 },
    })) as BannersResponse;
  } catch {
    return null;
  }

  const banner = selectTopBarBanner(bannersData?.banners);
  if (!banner) return null;

  return (
    <div
      className={styles.bar}
      data-surface="dark"
      data-testid="promo-top-bar"
    >
      <strong className={styles.title}>{banner.title}</strong>
      {banner.promo_code ? (
        <span className={styles.code}> — Code: {banner.promo_code}</span>
      ) : null}
      <Link
        href={banner.cta_href || "/shop"}
        className={styles.cta}
        data-testid="promo-top-bar-cta"
      >
        {banner.cta_text || "Shop now"}
      </Link>
    </div>
  );
}
