/**
 * Where the Prometrix check meets Next: one gate for route handlers, one for
 * pages.
 *
 * The check runs inside each route and page rather than in proxy.ts. Proxy
 * buffers request bodies (10 MB by default), which would cut off a large
 * document upload, and Next's own guidance is to authorize next to the data
 * rather than in front of it.
 */

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  AuthError,
  bearerOf,
  requireAdmin,
  type CurrentUser,
} from "./prometrix.ts";
import { PROMETRIX_ORIGIN, TOKEN_COOKIE } from "./cookie.ts";

/** Methods that may authenticate with the cookie: the ones that only read. */
const READS = new Set(["GET", "HEAD"]);

function cookieToken(header: string | null): string {
  for (const part of (header ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== TOKEN_COOKIE) continue;
    try {
      return decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      return "";
    }
  }
  return "";
}

/**
 * Admits a route-handler request or answers it. Returns the user, or the
 * Response to send instead:
 *
 *   const user = await admit(request);
 *   if (user instanceof Response) return user;
 */
export async function admit(request: Request): Promise<CurrentUser | Response> {
  const h = request.headers;
  const token =
    bearerOf(h.get("authorization")) ||
    (READS.has(request.method.toUpperCase()) ? cookieToken(h.get("cookie")) : "");
  try {
    return await requireAdmin({ token, referer: h.get("referer") });
  } catch (err) {
    if (!(err instanceof AuthError)) throw err;
    const extra: Record<string, string> =
      err.status === 401 ? { "WWW-Authenticate": "Bearer" } : {};
    return Response.json(err.body, {
      status: err.status,
      headers: { "cache-control": "no-store", ...extra },
    });
  }
}

/**
 * Admits a page render. Call it before reading any data:
 *
 *   const user = await admitPage();
 *   if (!user) return <AuthBoot />;
 *
 * Returns null when the browser has to sign in again (no cookie yet, or a
 * stale token): the page then renders the boot screen, which refreshes the
 * token from localStorage and reloads. Refusals redirect straight away.
 */
export async function admitPage(): Promise<CurrentUser | null> {
  const h = await headers();
  const token = (await cookies()).get(TOKEN_COOKIE)?.value ?? "";
  try {
    return await requireAdmin({ token, referer: h.get("referer") });
  } catch (err) {
    if (!(err instanceof AuthError)) throw err;
    if (err.body.code === "admin_required") redirect(`${PROMETRIX_ORIGIN}/`);
    if (err.body.code === "agent_access_denied") {
      redirect(`${PROMETRIX_ORIGIN}/dashboard`);
    }
    return null;
  }
}
