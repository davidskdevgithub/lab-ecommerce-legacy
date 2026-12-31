import { headers } from "next/headers";
import "./globals.css";
import { CartProvider } from "../context/CartContext";
import PromoBanner from "../components/PromoBanner";
import Header from "../components/Header";
import Sidecart from "../components/Sidecart";
import Footer from "../components/Footer";
import RumProvider from "../components/RumProvider";
import { EXP_VARIANT_HEADER, normalizeExpVariant } from "../lib/experiments";

export const metadata = {
  title: "Roastery — Specialty Coffee",
  description: "Small-batch specialty coffee, subscriptions, and brewing equipment.",
};

export default async function RootLayout({ children }) {
  const incomingHeaders = await headers();
  const host = incomingHeaders.get("host") || "";
  const isInternalDockerHost = host.startsWith("storefront:") || host === "storefront";
  const runtimeApiUrl = isInternalDockerHost
    ? process.env.INTERNAL_API_URL || "http://api:8080"
    : process.env.NEXT_PUBLIC_API_URL || "http://localhost:8080";
  const expVariant = normalizeExpVariant(incomingHeaders.get(EXP_VARIANT_HEADER));

  return (
    <html lang="en">
      <head>
        {/* Deliberate render-blocking external font stylesheet (legacy CWV issue) */}
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@400;500;600&family=Inter:wght@400;500;600&display=swap"
        />
        <script
          dangerouslySetInnerHTML={{
            __html: `window.__STOREFRONT_API_URL__ = ${JSON.stringify(runtimeApiUrl)};window.__STOREFRONT_EXP_VARIANT__ = ${JSON.stringify(expVariant)};`,
          }}
        />
      </head>
      <body>
        <RumProvider />
        <CartProvider>
          {/* PromoBanner injects late client-side above Header causing measurable CLS */}
          <PromoBanner />
          <Header />
          <main>{children}</main>
          <Footer />
          <Sidecart />
        </CartProvider>
      </body>
    </html>
  );
}
