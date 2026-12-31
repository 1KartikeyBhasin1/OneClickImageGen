import type { NextConfig } from "next";

// Served at https://prometrix.ai/content_planner. BASE_PATH="" serves it at the root.
const basePath = (process.env.BASE_PATH ?? "/content_planner").replace(/\/+$/, "");

const nextConfig: NextConfig = {
  basePath,
  // Read by src/base-path.ts in the browser too, for fetch, <a href> and <img src>.
  env: { NEXT_PUBLIC_BASE_PATH: basePath },
  // The dev server only lets localhost load its scripts. Opened through this computer's
  // network address (the "Network:" line next dev prints, e.g. to try it on a phone), the
  // page drew but nothing on it responded. Hostname only, no port. If the router hands
  // this computer a new address, add that one here too.
  allowedDevOrigins: ["192.168.20.55"],
  // sharp and the PDF rasterizer are native modules; keep them out of the bundle.
  // pdfkit reads its built-in font metrics from its own folder at runtime,
  // which a bundled copy no longer has; pdfjs-dist loads its worker the same
  // way, and a bundled copy cannot read a single PDF.
  // The bare address (localhost:3000/) has nothing on it: send it to the app.
  // No "Rendering…" / "Compiling…" badge in the corner: each page shows its own
  // skeleton while it loads (app/Skeleton.tsx). Errors still show.
  devIndicators: false,
  async redirects() {
    return basePath ? [{ source: "/", destination: basePath, basePath: false, permanent: false }] : [];
  },
  serverExternalPackages: ["sharp", "pdf-to-img", "@napi-rs/canvas", "pdfkit", "pdfjs-dist"],
};

export default nextConfig;
