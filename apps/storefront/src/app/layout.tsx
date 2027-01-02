import type { Metadata } from "next";
import localFont from "next/font/local";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import "./globals.css";
import Footer from "../components/Footer";
import Header from "../components/Header";
import PromoBanner from "../components/PromoBanner";
import PromoBannerServer from "../components/PromoBannerServer";
import RumProvider from "../components/RumProvider";
import Sidecart from "../components/Sidecart";
import { CartProvider } from "../context/CartContext";
import { shouldRenderCwvV1Treatment } from "../lib/cwvExperiment";
import { EXP_VARIANT_HEADER, normalizeExpVariant } from "../lib/experiments";
import layoutStyles from "./layout.module.css";

const cormorant = localFont({
  src: "./fonts/cormorant-garamond-latin.woff2",
  weight: "400 600",
  style: "normal",
  display: "swap",
  variable: "--font-cormorant",
  fallback: ["Georgia", "serif"],
});

const inter = localFont({
  src: "./fonts/inter-latin.woff2",
  weight: "400 600",
  style: "normal",
  display: "swap",
  variable: "--font-inter",
  fallback: ["-apple-system", "BlinkMacSystemFont", "Segoe UI", "sans-serif"],
});

export const metadata: Metadata = {
  title: "Roastery — Specialty Coffee",
  description:
    "Small-batch specialty coffee, subscriptions, and brewing equipment.",
};

interface RootLayoutProps {
  children: ReactNode;
}

export default async function RootLayout({ children }: RootLayoutProps) {
  const incomingHeaders = await headers();
  const host = incomingHeaders.get("host") || "";
  const isInternalDockerHost =
    host.startsWith("storefront:") || host === "storefront";
  const runtimeApiUrl = isInternalDockerHost
    ? process.env.INTERNAL_API_URL || "http://api:8080"
    : process.env.NEXT_PUBLIC_API_URL || "http://localhost:8080";
  const expVariant = normalizeExpVariant(
    incomingHeaders.get(EXP_VARIANT_HEADER)
  );
  const isCwvTreatment = shouldRenderCwvV1Treatment(
    process.env.EXP_ACTIVE,
    expVariant
  );

  return (
    <html
      lang="en"
      className={
        isCwvTreatment ? `${cormorant.variable} ${inter.variable}` : undefined
      }
    >
      <head>
        {!isCwvTreatment ? (
          /* Deliberate render-blocking external font stylesheet (legacy CWV control arm) */
          <link
            rel="stylesheet"
            href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@400;500;600&family=Inter:wght@400;500;600&display=swap"
          />
        ) : null}
        <script
          dangerouslySetInnerHTML={{
            __html: `window.__STOREFRONT_API_URL__ = ${JSON.stringify(runtimeApiUrl)};window.__STOREFRONT_EXP_VARIANT__ = ${JSON.stringify(expVariant)};`,
          }}
        />
      </head>
      <body className={isCwvTreatment ? layoutStyles.treatmentBody : undefined}>
        <a
          href="#main-content"
          className={layoutStyles.skipLink}
          data-testid="skip-to-main"
        >
          Skip to main content
        </a>
        <RumProvider />
        <CartProvider>
          {isCwvTreatment ? (
            <PromoBannerServer incomingHeaders={incomingHeaders} />
          ) : (
            /* PromoBanner injects late client-side above Header causing measurable CLS in control */
            <PromoBanner />
          )}
          <Header />
          <main id="main-content" tabIndex={-1}>
            {children}
          </main>
          <Footer />
          <Sidecart />
        </CartProvider>
      </body>
    </html>
  );
}
