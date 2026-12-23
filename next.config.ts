import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The dev server only lets localhost load its scripts. Opened through this computer's
  // network address (the "Network:" line next dev prints, e.g. to try it on a phone), the
  // page drew but nothing on it responded. Hostname only, no port. If the router hands
  // this computer a new address, add that one here too.
  allowedDevOrigins: ["192.168.20.55"],
  // sharp and the PDF rasterizer are native modules; keep them out of the bundle.
  // pdfkit reads its built-in font metrics from its own folder at runtime,
  // which a bundled copy no longer has; pdfjs-dist loads its worker the same
  // way, and a bundled copy cannot read a single PDF.
  serverExternalPackages: ["sharp", "pdf-to-img", "@napi-rs/canvas", "pdfkit", "pdfjs-dist"],
};

export default nextConfig;
