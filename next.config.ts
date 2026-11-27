import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // sharp and the PDF rasterizer are native modules; keep them out of the bundle.
  serverExternalPackages: ["sharp", "pdf-to-img", "@napi-rs/canvas"],
};

export default nextConfig;
