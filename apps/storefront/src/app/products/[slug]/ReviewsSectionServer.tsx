import { serverApiGet } from "../../../lib/api";
import type { ProductReviewsResponse } from "../../../types/api";
import styles from "./PdpTreatment.module.css";

interface IncomingHeadersLike {
  get(name: string): string | null;
}

interface ReviewsSectionServerProps {
  productId: number;
  incomingHeaders: IncomingHeadersLike;
}

export default async function ReviewsSectionServer({
  productId,
  incomingHeaders,
}: ReviewsSectionServerProps) {
  let reviewsData: ProductReviewsResponse | null = null;
  try {
    reviewsData = (await serverApiGet(
      `/api/products/${productId}/reviews`,
      incomingHeaders,
      { next: { revalidate: 60 } }
    )) as ProductReviewsResponse;
  } catch {
    reviewsData = null;
  }

  const reviews = Array.isArray(reviewsData?.reviews) ? reviewsData.reviews : [];
  const reviewCount = reviewsData?.review_count ?? reviews.length;
  const ratingAvg = reviewsData?.rating_avg ?? 0;

  return (
    <section className={styles.reviewsSection} data-testid="pdp-reviews-section">
      <div className={styles.sectionHeadingRow}>
        <h2 className={styles.sectionHeading}>
          Customer Reviews ({reviewCount})
        </h2>
        {reviewCount > 0 ? (
          <div className={styles.ratingSummary}>
            Average rating: <span aria-hidden="true">★</span> {ratingAvg} / 5
          </div>
        ) : null}
      </div>

      {reviews.length > 0 ? (
        <div className={styles.reviewsList}>
          {reviews.map((rev) => (
            <article
              key={rev.id}
              className={styles.reviewCard}
              data-testid="pdp-review-card"
            >
              <div className={styles.reviewHeader}>
                <strong>{rev.title}</strong>
                <span role="img" aria-label={`${rev.rating} out of 5 stars`}>
                  {"★".repeat(Math.max(0, Math.min(5, rev.rating)))}
                </span>
              </div>
              <p className={styles.reviewBody}>{rev.body}</p>
              <div className={styles.metaMuted}>
                {rev.author_name} · {rev.author_city} · Brewed with{" "}
                {rev.brew_method_used}
              </div>
            </article>
          ))}
        </div>
      ) : (
        <p className={styles.emptySectionCopy}>
          No customer reviews available for this roast yet.
        </p>
      )}
    </section>
  );
}
