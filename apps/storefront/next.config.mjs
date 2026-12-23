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
  // Deliberate legacy choice: disables Next.js image optimization
  images: {
    unoptimized: true,
  },
  // Deliberate legacy choice: disable gzip compression in Next server
  compress: false,
};

export default nextConfig;
