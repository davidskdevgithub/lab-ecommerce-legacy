/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  // Deliberate legacy choice: disables Next.js image optimization
  images: {
    unoptimized: true,
  },
  // Deliberate legacy choice: disable gzip compression in Next server
  compress: false,
};

export default nextConfig;
