import { headers } from "next/headers";
import { serverApiGet } from "../../../lib/api";
import CatalogBrowser from "../../../components/CatalogBrowser";

export const dynamic = "force-dynamic";

export default async function CategoryPage({ params }) {
  const { category } = await params;
  const incomingHeaders = await headers();

  // Deliberate sequential SSR no-store fetches (fetches full catalog even on category page)
  const categoriesRes = await serverApiGet("/api/categories", incomingHeaders);
  const productsRes = await serverApiGet("/api/products", incomingHeaders);

  const categories = categoriesRes.categories || [];
  const activeCat = categories.find((c) => c.slug === category);
  const filtered = (productsRes.products || []).filter((p) => p.category_slug === category);

  return (
    <CatalogBrowser
      initialProducts={filtered.length > 0 ? filtered : productsRes.products || []}
      categories={categories}
      initialCategory={category}
      heading={activeCat ? activeCat.name : "Catalog"}
    />
  );
}
