/**
 * Where this folder's route handler answers.
 *
 * The app is served under a base path (/content_planner by default), and Next
 * prefixes <Link> and the router but not fetch() or an <img src> — so a bare
 * "/plain/api/generate" misses by exactly that prefix. next.config.ts inlines
 * NEXT_PUBLIC_BASE_PATH into the browser bundle, which is all this needs.
 *
 * Deliberately a copy of src/base-path.ts's one useful line rather than an
 * import of it: the spike owes nothing to src/ and is still one `rm -r` away
 * from gone.
 */

const BASE = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/+$/, "");

/** The endpoint, and with a file name the PNG it wrote. */
export function plainApi(file?: string): string {
  const url = `${BASE}/plain/api/generate`;
  return file ? `${url}?file=${encodeURIComponent(file)}` : url;
}

/** Another page in this folder: plainPage("plan") -> "/content_planner/plain/plan". */
export function plainPage(sub = ""): string {
  return `${BASE}/plain${sub ? `/${sub}` : ""}`;
}
