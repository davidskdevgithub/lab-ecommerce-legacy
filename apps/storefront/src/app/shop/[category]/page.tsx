import { headers } from "next/headers";
import CatalogBrowser from "../../../components/CatalogBrowser";
import CatalogBrowserTreatment from "../../../components/CatalogBrowserTreatment";
import { serverApiGet } from "../../../lib/api";
import { shouldRenderCwvV1Treatment } from "../../../lib/cwvExperiment";
import { EXP_VARIANT_HEADER } from "../../../lib/experiments";
import type {
  CategoriesResponse,
  ProductsCardResponse,
  ProductsResponse,
} from "../../../types/api";

export const dynamic = "force-dynamic";

interface CategoryPageProps {
  params: Promise<{ category: string }>;
}

export default async function CategoryPage({ params }: CategoryPageProps) {
  const { category } = await params;
  const incomingHeaders = await headers();
  const isCwvTreatment = shouldRenderCwvV1Treatment(
    process.env.EXP_ACTIVE,
    incomingHeaders.get(EXP_VARIANT_HEADER)
  );

  if (isCwvTreatment) {
    const [categoriesRes, productsRes] = (await Promise.all([
      serverApiGet("/api/categories?view=public", incomingHeaders, {
        next: { revalidate: 60 },
      }),
      serverApiGet("/api/products?view=card", incomingHeaders, {
        next: { revalidate: 60 },
      }),
    ])) as [CategoriesResponse, ProductsCardResponse];

    const categories = categoriesRes.categories || [];
    const products = productsRes.products || [];
    const activeCat = categories.find((c) => c.slug === category);
    const hasMatches = products.some((p) => p.category_slug === category);

    return (
      <CatalogBrowserTreatment
        key={category}
        initialProducts={products}
        categories={categories}
        initialCategory={hasMatches ? category : "all"}
        heading={activeCat ? activeCat.name : "Catalog"}
      />
    );
  }

  // Deliberate sequential SSR no-store fetches preserved in control arm
  const categoriesRes = (await serverApiGet(
    "/api/categories",
    incomingHeaders
  )) as CategoriesResponse;
  const productsRes = (await serverApiGet(
    "/api/products",
    incomingHeaders
  )) as ProductsResponse;

  const categories = categoriesRes.categories || [];
  const activeCat = categories.find((c) => c.slug === category);
  const filtered = (productsRes.products || []).filter(
    (p) => p.category_slug === category
  );

  return (
    <CatalogBrowser
      initialProducts={
        filtered.length > 0 ? filtered : productsRes.products || []
      }
      categories={categories}
      initialCategory={category}
      heading={activeCat ? activeCat.name : "Catalog"}
    />
  );
}
