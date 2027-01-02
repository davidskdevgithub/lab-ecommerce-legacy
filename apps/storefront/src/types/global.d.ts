import type { ContextAPI, PropagationAPI } from "@opentelemetry/api";
import type { RumInstruments } from "../lib/rum/server/otelMetrics";

export interface StorefrontOtelApi {
  context: ContextAPI;
  propagation: PropagationAPI;
}

declare global {
  interface Window {
    __STOREFRONT_API_URL__?: string;
    __STOREFRONT_EXP_VARIANT__?: string;
  }

  // eslint-disable-next-line no-var
  var __STOREFRONT_OTEL_API__: StorefrontOtelApi | undefined;
  // eslint-disable-next-line no-var
  var __STOREFRONT_RUM_OTEL__: RumInstruments | undefined;
}
