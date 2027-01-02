export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }

  const otlpEndpoint = (process.env.OTEL_EXPORTER_OTLP_ENDPOINT || "").replace(
    /\/$/,
    ""
  );
  if (!otlpEndpoint) {
    return;
  }

  const [
    { context, propagation },
    { W3CTraceContextPropagator },
    { Resource },
    { BatchSpanProcessor },
    { NodeTracerProvider },
    { OTLPTraceExporter },
  ] = await Promise.all([
    import("@opentelemetry/api"),
    import("@opentelemetry/core"),
    import("@opentelemetry/resources"),
    import("@opentelemetry/sdk-trace-base"),
    import("@opentelemetry/sdk-trace-node"),
    import("@opentelemetry/exporter-trace-otlp-http"),
  ]);

  const resource = new Resource({
    "service.name": "storefront-ssr",
    "service.version": process.env.APP_VERSION || "v0",
    "deployment.environment.name": process.env.DEPLOY_ENV || "production",
  });

  const exporter = new OTLPTraceExporter({
    url: `${otlpEndpoint}/v1/traces`,
    timeoutMillis: 5000,
  });

  const provider = new NodeTracerProvider({
    resource,
    spanProcessors: [
      new BatchSpanProcessor(exporter, {
        maxQueueSize: 512,
        maxExportBatchSize: 128,
        scheduledDelayMillis: 5000,
      }),
    ],
  });

  provider.register({
    propagator: new W3CTraceContextPropagator(),
  });

  // Expose active context/propagation reference for serverApiGet
  globalThis.__STOREFRONT_OTEL_API__ = { context, propagation };
}
