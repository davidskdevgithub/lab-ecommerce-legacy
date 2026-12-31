import { headers } from "next/headers";
import { shouldRenderCwvV1Treatment } from "../lib/cwvExperiment";
import { EXP_VARIANT_HEADER } from "../lib/experiments";
import HomeLegacy from "./HomeLegacy";
import HomeTreatment from "./HomeTreatment";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const incomingHeaders = await headers();
  const isCwvTreatment = shouldRenderCwvV1Treatment(
    process.env.EXP_ACTIVE,
    incomingHeaders.get(EXP_VARIANT_HEADER)
  );

  if (isCwvTreatment) {
    return <HomeTreatment incomingHeaders={incomingHeaders} />;
  }

  return <HomeLegacy incomingHeaders={incomingHeaders} />;
}
