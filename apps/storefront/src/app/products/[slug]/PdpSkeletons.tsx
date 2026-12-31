import styles from "./PdpTreatment.module.css";

export function InventoryStripSkeleton() {
  return (
    <div
      className={`${styles.inventorySkeleton} ${styles.skeletonPulse}`}
      aria-hidden="true"
    />
  );
}

export function ReviewsSectionSkeleton() {
  return (
    <section className={styles.reviewsSection} aria-hidden="true">
      <div className={`${styles.skeletonHeadingBar} ${styles.skeletonPulse}`} />
      <div className={styles.reviewsList}>
        <div className={`${styles.skeletonReviewCard} ${styles.skeletonPulse}`} />
        <div className={`${styles.skeletonReviewCard} ${styles.skeletonPulse}`} />
      </div>
    </section>
  );
}

export function RecommendationsSkeleton() {
  return (
    <section className={styles.recommendationsSection} aria-hidden="true">
      <div className={`${styles.skeletonHeadingBar} ${styles.skeletonPulse}`} />
      <div className={styles.recommendationsGrid}>
        <div className={`${styles.skeletonProductCard} ${styles.skeletonPulse}`} />
        <div className={`${styles.skeletonProductCard} ${styles.skeletonPulse}`} />
        <div className={`${styles.skeletonProductCard} ${styles.skeletonPulse}`} />
        <div className={`${styles.skeletonProductCard} ${styles.skeletonPulse}`} />
      </div>
    </section>
  );
}
