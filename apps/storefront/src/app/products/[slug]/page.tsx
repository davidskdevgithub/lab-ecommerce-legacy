import { headers } from "next/headers";
import {
  EXP_ACTIVE_HEADER,
  EXP_VARIANT_HEADER,
} from "../../../lib/experiments";
import PdpLegacyClient from "./PdpLegacyClient";
import PdpTreatmentPage from "./PdpTreatmentPage";
import { shouldRenderPdpRscTreatment } from "./pdpExperiment";

export const dynamic = "force-dynamic";

interface ProductDetailRouteProps {
  params: Promise<{ slug: string }>;
}

export default async function ProductDetailPage({
  params,
}: ProductDetailRouteProps) {
  const { slug } = await params;
  const incomingHeaders = await headers();
  const expActive =
    incomingHeaders.get(EXP_ACTIVE_HEADER) ?? process.env.EXP_ACTIVE;
  const expVariantHeader = incomingHeaders.get(EXP_VARIANT_HEADER);

  if (shouldRenderPdpRscTreatment(expActive, expVariantHeader)) {
    return <PdpTreatmentPage slug={slug} incomingHeaders={incomingHeaders} />;
  }

  return <PdpLegacyClient slug={slug} />;
}
