/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  // Keep OTel Node packages external to avoid webpack bundling warnings in standalone builds
  serverExternalPackages: [
    "@opentelemetry/api",
    "@opentelemetry/core",
    "@opentelemetry/exporter-metrics-otlp-http",
    "@opentelemetry/exporter-trace-otlp-http",
    "@opentelemetry/resources",
    "@opentelemetry/sdk-metrics",
    "@opentelemetry/sdk-trace-base",
    "@opentelemetry/sdk-trace-node",
  ],
  // Enable Next.js Image Optimization (AVIF/WebP via sharp) and server gzip compression (FE-05 / ADR 0004).
  // Note: during EXP_ACTIVE=cwv_v1, control vs. treatment diverge at the component/route level.
  images: {
    unoptimized: false,
    formats: ["image/avif", "image/webp"],
  },
  compress: true,
};

export default nextConfig;
