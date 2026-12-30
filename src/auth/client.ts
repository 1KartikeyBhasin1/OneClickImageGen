/**
 * The browser half of Prometrix sign-in.
 *
 * The Prometrix shell keeps the tokens in localStorage. This studio only reads
 * them, and writes them back after a refresh; there is no login form. Every
 * request to this studio's API goes through `authedFetch`.
 */

import { withBase } from "../base-path.ts";
import { PROMETRIX_ORIGIN, TOKEN_COOKIE } from "./cookie.ts";

const ACCESS = "prometrix_access_token";
const REFRESH = "prometrix_refresh_token";

const getToken = () => localStorage.getItem(ACCESS) || "";
const getRefreshToken = () => localStorage.getItem(REFRESH) || "";

export const redirectToDashboard = () => {
  location.href = `${PROMETRIX_ORIGIN}/dashboard`;
};
const redirectToHome = () => {
  location.href = `${PROMETRIX_ORIGIN}/`;
};

/**
 * Copies the access token into the cookie that page loads, images and download
 * links carry (see cookie.ts). Called before every request, so the cookie never
 * lags behind a token the shell or a refresh has replaced.
 */
export function syncTokenCookie(): void {
  const token = getToken();
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = token
    ? `${TOKEN_COOKIE}=${encodeURIComponent(token)}; Path=/; SameSite=Lax${secure}`
    : `${TOKEN_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
}

// One refresh shared by every request that got a 401 at the same moment.
let refreshing: Promise<string> | null = null;
function tryRefresh(): Promise<string> {
  if (!refreshing) {
    refreshing = (async () => {
      const refresh_token = getRefreshToken();
      if (!refresh_token) throw new Error("No refresh token");
      const res = await fetch(`${PROMETRIX_ORIGIN}/api/v1/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token }),
      });
      if (!res.ok) throw new Error("Refresh failed");
      const data = (await res.json()) as {
        access_token: string;
        refresh_token?: string;
      };
      localStorage.setItem(ACCESS, data.access_token);
      if (data.refresh_token) localStorage.setItem(REFRESH, data.refresh_token);
      syncTokenCookie();
      return data.access_token;
    })().finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

/** Thrown after a redirect has started; callers should stay quiet. */
export class AuthStop extends Error {
  constructor() {
    super("Redirecting to Prometrix");
  }
}

export const isAuthStop = (err: unknown) => err instanceof AuthStop;

export async function authedFetch(
  input: string,
  options: RequestInit = {},
  retried = false,
): Promise<Response> {
  const headers = new Headers(options.headers);
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  syncTokenCookie();

  // App paths ("/api/...") are served under the base path; see base-path.ts.
  const res = await fetch(withBase(input), { ...options, headers });

  if (res.status === 401) {
    if (!retried) {
      try {
        await tryRefresh();
      } catch {
        redirectToDashboard();
        throw new AuthStop();
      }
      return authedFetch(input, options, true);
    }
    redirectToDashboard();
    throw new AuthStop();
  }

  if (res.status === 403) {
    const body = (await res
      .clone()
      .json()
      .catch(() => ({}))) as { code?: string; detail?: { code?: string } };
    const code = body.code ?? body.detail?.code;
    if (code === "agent_access_denied") {
      redirectToDashboard();
      throw new AuthStop();
    }
    if (code === "admin_required") {
      redirectToHome();
      throw new AuthStop();
    }
  }

  return res;
}
