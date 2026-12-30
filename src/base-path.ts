/**
 * The path the app is served under: https://prometrix.ai/content_planner.
 *
 * Next's basePath (next.config.ts) prefixes <Link>, the router and redirect()
 * by itself, but not fetch(), a plain <a href> or an <img src>. Those go
 * through withBase. authedFetch applies it for every API call.
 *
 * Set BASE_PATH at build time to change it ("" serves the app at the root).
 * It is inlined into the browser bundle, so changing it needs a rebuild.
 */
export const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH ?? "/content_planner").replace(/\/+$/, "");

/** "/api/runs" -> "/content_planner/api/runs". Leaves full URLs and already-prefixed paths alone. */
export function withBase(path: string): string {
  if (!path.startsWith("/") || path.startsWith("//")) return path;
  if (BASE_PATH && (path === BASE_PATH || path.startsWith(`${BASE_PATH}/`) || path.startsWith(`${BASE_PATH}?`))) return path;
  return `${BASE_PATH}${path}`;
}
