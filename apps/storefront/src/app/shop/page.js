import { headers } from "next/headers";
import { serverApiGet } from "../../lib/api";
import CatalogBrowser from "../../components/CatalogBrowser";

export const dynamic = "force-dynamic";

export default async function ShopPage() {
  const incomingHeaders = await headers();

  // Deliberate sequential SSR no-store fetches
  const categoriesRes = await serverApiGet("/api/categories", incomingHeaders);
  const productsRes = await serverApiGet("/api/products", incomingHeaders);

  return (
    <CatalogBrowser
      initialProducts={productsRes.products || []}
      categories={categoriesRes.categories || []}
      initialCategory="all"
      heading="All Coffee & Brew Gear"
    />
  );
}
