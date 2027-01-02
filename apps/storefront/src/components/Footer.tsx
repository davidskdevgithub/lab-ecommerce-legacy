import Link from "next/link";
import { FooterNewsletterForm } from "./FooterNewsletterForm";
import styles from "./Footer.module.css";

const CATALOG_LINKS = [
  { href: "/shop/single-origin", label: "Single Origin" },
  { href: "/shop/blends", label: "Signature Blends" },
  { href: "/shop/decaf", label: "Decaf" },
  { href: "/shop/accessories", label: "Brew Gear" },
] as const;

const SUBSCRIPTION_BENEFITS = [
  "Every 2, 4, or 6 weeks",
  "Save 15% automatically",
  "Stack 3+ bags for 10% off",
  "Free standard shipping $50+",
] as const;

export default function Footer() {
  return (
    <footer className={styles.footer} data-surface="dark">
      <div className={styles.inner}>
        <div className={styles.column}>
          <p className={styles.brand}>ROASTERY</p>
          <p className={styles.description}>
            Small-batch specialty coffee roasted to order. Single origins,
            seasonal blends, subscriptions, and precision brew gear.
          </p>
        </div>

        <div className={styles.column}>
          <h2 className={styles.columnTitle}>Catalog</h2>
          <nav aria-label="Footer catalog" className={styles.nav}>
            {CATALOG_LINKS.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className={styles.navLink}
              >
                {item.label}
              </Link>
            ))}
          </nav>
        </div>

        <div className={styles.column}>
          <h2 className={styles.columnTitle}>Subscriptions</h2>
          <ul className={styles.benefitList}>
            {SUBSCRIPTION_BENEFITS.map((benefit) => (
              <li key={benefit}>{benefit}</li>
            ))}
          </ul>
        </div>

        <div className={styles.column}>
          <h2 className={styles.columnTitle}>Roast Dispatch</h2>
          <FooterNewsletterForm />
        </div>
      </div>
    </footer>
  );
}
