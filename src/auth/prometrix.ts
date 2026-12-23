/**
 * Admin-only sign-in, through Prometrix.
 *
 * The studio does not own identity. Prometrix issues the JWT; this module asks
 * Prometrix who the token belongs to and whether its tenant may use this agent,
 * then applies one rule of its own: only a Prometrix app admin gets in.
 *
 * `role` is never consulted. Every tenant owner is "Admin" of their own tenant,
 * so `role` says nothing about access here; only `is_app_admin` separates a
 * Prometrix admin from a customer.
 *
 * Authentication fails closed: if Prometrix is down or answers strangely,
 * nobody gets in.
 *
 * See docs/admin-only-auth.md for the scheme this follows.
 */

import { createHash } from "node:crypto";

export class AuthError extends Error {
  readonly status: number;
  readonly body: { error: string; code: string };

  constructor(status: number, body: { error: string; code: string }) {
    super(body.error);
    this.status = status;
    this.body = body;
  }
}

export type CurrentUser = {
  id: string;
  full_name: string;
  email: string;
  role: string;
  avatar_initials: string;
  tenant_id: string;
  is_verified: boolean;
  is_app_admin: boolean;
  created_at: string;
};

const unauthorized = (msg: string) =>
  new AuthError(401, { error: msg, code: "unauthenticated" });

const str = (v: unknown) => (v == null ? "" : String(v));

/** Reads only the fields this studio needs, so a new field cannot break it. */
function fromPayload(d: Record<string, unknown>): CurrentUser {
  return {
    id: str(d.id),
    full_name: str(d.full_name),
    email: str(d.email),
    role: str(d.role),
    avatar_initials: str(d.avatar_initials),
    tenant_id: str(d.tenant_id),
    is_verified: Boolean(d.is_verified),
    is_app_admin: Boolean(d.is_app_admin),
    created_at: str(d.created_at),
  };
}

const settings = () => ({
  status: process.env.STATUS ?? "",
  authUrl:
    process.env.PROMETRIX_AUTH_URL ?? "https://prometrix.ai/api/v1/users/me",
  cacheTtlSeconds: Number(process.env.AUTH_CACHE_TTL_SECONDS ?? 60) || 0,
  agentReferer: (process.env.PROMETRIX_AGENT_REFERER ?? "").trim(),
});

/**
 * Only the exact value "development" turns the bypass on, so a misspelled
 * STATUS on a server enforces auth instead of opening the studio to everyone.
 */
export function bypassActive(): boolean {
  return settings().status.trim().toLowerCase() === "development";
}

export function devUser(): CurrentUser {
  return {
    id: process.env.DEV_USER_ID ?? "",
    full_name: process.env.DEV_USER_NAME ?? "",
    email: process.env.DEV_USER_EMAIL ?? "",
    role: process.env.DEV_USER_ROLE ?? "Admin",
    avatar_initials: process.env.DEV_USER_INITIALS ?? "",
    tenant_id: process.env.DEV_TENANT_ID ?? "",
    is_verified: true,
    is_app_admin: true,
    created_at: "2026-01-01T00:00:00+00:00",
  };
}

/*
 * {sha256(token|referer): [user, expiresAt]}. Access depends on both halves, so
 * a key on the token alone would let one agent's verdict leak into another.
 * Kept on globalThis because Next bundles route handlers and pages separately,
 * and one cache per bundle would ask Prometrix the same question several times.
 */
type Cache = Map<string, [CurrentUser, number]>;
const CACHE_KEY = Symbol.for("prometrix.auth.cache");
const cache: Cache = ((globalThis as Record<symbol, unknown>)[CACHE_KEY] ??=
  new Map()) as Cache;
const PRUNE_AT = 1024;

function remember(key: string, user: CurrentUser): void {
  const now = Date.now();
  // Every refresh mints a new token, so old entries pile up unless swept.
  if (cache.size >= PRUNE_AT) {
    for (const [k, [, exp]] of cache) if (exp <= now) cache.delete(k);
  }
  cache.set(key, [user, now + settings().cacheTtlSeconds * 1000]);
}

/** For tests. */
export function clearAuthCache(): void {
  cache.clear();
}

async function validate(token: string, referer: string): Promise<CurrentUser> {
  const key = createHash("sha256").update(`${token}|${referer}`).digest("hex");
  const hit = cache.get(key);
  if (hit && hit[1] > Date.now()) return hit[0];

  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (referer) headers.Referer = referer;

  let resp: Response;
  try {
    resp = await fetch(settings().authUrl, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw unauthorized("Authentication failed");
  }

  if (resp.status === 403) {
    throw new AuthError(403, {
      error: "You don't have access to this agent.",
      code: "agent_access_denied",
    });
  }
  if (resp.status !== 200) throw unauthorized("Authentication failed");

  let payload: unknown;
  try {
    payload = await resp.json();
  } catch {
    throw unauthorized("Authentication failed");
  }
  if (!payload || typeof payload !== "object") {
    throw unauthorized("Authentication failed");
  }

  const user = fromPayload(payload as Record<string, unknown>);
  remember(key, user);
  return user;
}

/** The token from `Authorization: Bearer <token>`, or "". */
export function bearerOf(authorization: string | null | undefined): string {
  const raw = (authorization ?? "").trim();
  const at = raw.indexOf(" ");
  if (at < 0) return "";
  return raw.slice(0, at).toLowerCase() === "bearer"
    ? raw.slice(at + 1).trim()
    : "";
}

/**
 * The Referer to forward. Prometrix reads the agent's slug from the Referer's
 * first path segment, so the browser's own Referer is forwarded only when it
 * carries that slug; otherwise (no Referer, or a path in this studio such as
 * /runs/…) PROMETRIX_AGENT_REFERER is sent in its place.
 */
export function refererOf(browserReferer: string | null | undefined): string {
  const given = (browserReferer ?? "").trim();
  const configured = settings().agentReferer;
  if (!configured) return given;
  if (!given) return configured;
  const slug = firstSegment(configured);
  return slug && firstSegment(given) === slug ? given : configured;
}

function firstSegment(url: string): string {
  try {
    return new URL(url).pathname.split("/").filter(Boolean)[0] ?? "";
  } catch {
    return "";
  }
}

export type Credentials = {
  /** The bearer token, from the Authorization header or the session cookie. */
  token: string;
  /** The browser's Referer header, if any. */
  referer: string | null;
};

export async function currentUser(creds: Credentials): Promise<CurrentUser> {
  if (bypassActive()) return devUser();
  if (!creds.token) throw unauthorized("Authentication required");
  return validate(creds.token, refererOf(creds.referer));
}

export async function requireAdmin(creds: Credentials): Promise<CurrentUser> {
  const user = await currentUser(creds);
  if (!user.is_app_admin) {
    // Deliberately not `user.role`: see the note at the top of this file.
    throw new AuthError(403, {
      error: "Only a Prometrix admin can use this agent.",
      code: "admin_required",
    });
  }
  return user;
}
