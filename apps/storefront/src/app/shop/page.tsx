import { headers } from "next/headers";
import CatalogBrowser from "../../components/CatalogBrowser";
import CatalogBrowserTreatment from "../../components/CatalogBrowserTreatment";
import { serverApiGet } from "../../lib/api";
import { shouldRenderCwvV1Treatment } from "../../lib/cwvExperiment";
import { EXP_VARIANT_HEADER } from "../../lib/experiments";
import type {
  CategoriesResponse,
  ProductsCardResponse,
  ProductsResponse,
} from "../../types/api";

export const dynamic = "force-dynamic";

export default async function ShopPage() {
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

    return (
      <CatalogBrowserTreatment
        initialProducts={productsRes.products || []}
        categories={categoriesRes.categories || []}
        initialCategory="all"
        heading="All Coffee & Brew Gear"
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

  return (
    <CatalogBrowser
      initialProducts={productsRes.products || []}
      categories={categoriesRes.categories || []}
      initialCategory="all"
      heading="All Coffee & Brew Gear"
    />
  );
}
