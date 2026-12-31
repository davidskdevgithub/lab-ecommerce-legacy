import { headers } from "next/headers";
import { shouldRenderCwvV1Treatment } from "../../lib/cwvExperiment";
import { EXP_VARIANT_HEADER } from "../../lib/experiments";
import SearchClient from "./SearchClient";

export const dynamic = "force-dynamic";

export default async function SearchPage() {
  const incomingHeaders = await headers();
  const isCwvTreatment = shouldRenderCwvV1Treatment(
    process.env.EXP_ACTIVE,
    incomingHeaders.get(EXP_VARIANT_HEADER)
  );

  return <SearchClient cwvTreatment={isCwvTreatment} />;
}
