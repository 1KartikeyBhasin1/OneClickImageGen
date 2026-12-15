import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // sharp and the PDF rasterizer are native modules; keep them out of the bundle.
  // pdfkit reads its built-in font metrics from its own folder at runtime,
  // which a bundled copy no longer has; pdfjs-dist loads its worker the same
  // way, and a bundled copy cannot read a single PDF.
  serverExternalPackages: ["sharp", "pdf-to-img", "@napi-rs/canvas", "pdfkit", "pdfjs-dist"],
};

export default nextConfig;
