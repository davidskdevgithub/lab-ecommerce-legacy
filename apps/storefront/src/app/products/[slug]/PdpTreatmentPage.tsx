import { Suspense } from "react";
import { serverApiGet } from "../../../lib/api";
import type { ProductBySlugResponse } from "../../../types/api";
import InventoryStripServer from "./InventoryStripServer";
import PdpInteractiveIsland from "./PdpInteractiveIsland";
import { PdpSelectedVariantProvider } from "./PdpSelectedVariantContext";
import {
  InventoryStripSkeleton,
  RecommendationsSkeleton,
  ReviewsSectionSkeleton,
} from "./PdpSkeletons";
import styles from "./PdpTreatment.module.css";
import { getDefaultVariant } from "./pdpVariantSelection";
import RecommendationsServer from "./RecommendationsServer";
import ReviewsSectionServer from "./ReviewsSectionServer";

interface IncomingHeadersLike {
  get(name: string): string | null;
}

interface PdpTreatmentPageProps {
  slug: string;
  incomingHeaders: IncomingHeadersLike;
  disableLegacySlowWork?: boolean;
  useOptimizedImage?: boolean;
}

export default async function PdpTreatmentPage({
  slug,
  incomingHeaders,
  disableLegacySlowWork = false,
  useOptimizedImage = false,
}: PdpTreatmentPageProps) {
  let data: ProductBySlugResponse;
  try {
    data = (await serverApiGet(
      `/api/products/${encodeURIComponent(slug)}?include=variants`,
      incomingHeaders,
      { next: { revalidate: 60 } }
    )) as ProductBySlugResponse;
  } catch (err) {
    const status =
      err && typeof err === "object" && "status" in err
        ? (err as { status?: number }).status
        : undefined;
    if (status === 404) {
      return (
        <div className={styles.pageContainer}>
          <h1 className={styles.notFoundTitle}>Product Not Found</h1>
          <p className={styles.notFoundCopy}>
            We could not find a coffee or item matching &ldquo;{slug}&rdquo;.
          </p>
        </div>
      );
    }
    throw err;
  }

  const product = data.product;
  const variants = Array.isArray(product.variants) ? product.variants : [];
  const defaultVariant = getDefaultVariant(variants);
  const defaultVariantId = defaultVariant?.id ?? null;

  return (
    <div className={styles.pageContainer}>
      <PdpSelectedVariantProvider
        key={product.id}
        defaultVariantId={defaultVariantId}
      >
        <PdpInteractiveIsland
          key={product.id}
          product={product}
          variants={variants}
          disableLegacySlowWork={disableLegacySlowWork}
          useOptimizedImage={useOptimizedImage}
          inventorySlot={
            <Suspense fallback={<InventoryStripSkeleton />}>
              <InventoryStripServer
                productId={product.id}
                defaultVariantId={defaultVariantId}
                incomingHeaders={incomingHeaders}
              />
            </Suspense>
          }
        />
      </PdpSelectedVariantProvider>

      <Suspense fallback={<ReviewsSectionSkeleton />}>
        <ReviewsSectionServer
          productId={product.id}
          incomingHeaders={incomingHeaders}
        />
      </Suspense>

      <Suspense fallback={<RecommendationsSkeleton />}>
        <RecommendationsServer
          productId={product.id}
          incomingHeaders={incomingHeaders}
          useOptimizedImage={useOptimizedImage}
        />
      </Suspense>
    </div>
  );
}
