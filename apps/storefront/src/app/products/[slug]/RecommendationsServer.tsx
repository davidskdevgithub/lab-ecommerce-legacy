import ProductCard from "../../../components/ProductCard";
import ProductCardV1 from "../../../components/ProductCardV1";
import { serverApiGet } from "../../../lib/api";
import type {
  ProductCardItem,
  ProductRecommendationsResponse,
} from "../../../types/api";
import styles from "./PdpTreatment.module.css";

interface IncomingHeadersLike {
  get(name: string): string | null;
}

interface RecommendationsServerProps {
  productId: number;
  incomingHeaders: IncomingHeadersLike;
  useOptimizedImage?: boolean;
}

export default async function RecommendationsServer({
  productId,
  incomingHeaders,
  useOptimizedImage = false,
}: RecommendationsServerProps) {
  let recommendations: ProductCardItem[] = [];
  try {
    const data = (await serverApiGet(
      `/api/products/${productId}/recommendations?view=card`,
      incomingHeaders,
      { next: { revalidate: 60 } }
    )) as ProductRecommendationsResponse;
    recommendations = Array.isArray(data.recommendations)
      ? data.recommendations
      : [];
  } catch {
    recommendations = [];
  }

  return (
    <section
      className={styles.recommendationsSection}
      data-testid="pdp-recommendations-section"
    >
      <div className={styles.sectionHeadingRow}>
        <h2 className={styles.sectionHeading}>Pair With These Roasts</h2>
      </div>

      {recommendations.length > 0 ? (
        <div className={styles.recommendationsGrid}>
          {recommendations.map((rec) =>
            useOptimizedImage ? (
              <ProductCardV1 key={rec.id} product={rec} />
            ) : (
              <ProductCard key={rec.id} product={rec} />
            )
          )}
        </div>
      ) : (
        <p className={styles.emptySectionCopy}>
          Explore our full roastery catalog for additional pairings.
        </p>
      )}
    </section>
  );
}
