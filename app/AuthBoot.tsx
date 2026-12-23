"use client";

import { useEffect, useState } from "react";
import {
  authedFetch,
  isAuthStop,
  redirectToDashboard,
} from "@/auth/client.ts";

/**
 * What a page renders when the server could not admit it: no cookie yet (the
 * first visit from Prometrix), or a token that has expired.
 *
 * It asks /api/me with the token from localStorage, which refreshes the token
 * if it has to and copies it into the cookie, and then reloads, so the server
 * renders the real page. A refusal redirects from inside authedFetch.
 *
 * Reloads are counted, so a browser that will not keep the cookie lands on the
 * Prometrix dashboard instead of reloading for ever.
 */
const TRIES = "prometrix_boot_tries";

export default function AuthBoot() {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const now = Date.now();
    const last = JSON.parse(sessionStorage.getItem(TRIES) ?? "null") as {
      n: number;
      at: number;
    } | null;
    const n = last && now - last.at < 30_000 ? last.n : 0;
    if (n >= 2) {
      sessionStorage.removeItem(TRIES);
      redirectToDashboard();
      return;
    }
    sessionStorage.setItem(TRIES, JSON.stringify({ n: n + 1, at: now }));

    authedFetch("/api/me", { cache: "no-store" })
      .then((res) => {
        if (res.ok) location.reload();
        else setFailed(true);
      })
      .catch((err) => {
        if (!isAuthStop(err)) setFailed(true);
      });
  }, []);

  return (
    <main className="shell">
      <p className="empty">
        {failed
          ? "Could not reach Prometrix to sign you in. Reload to try again."
          : "Signing in…"}
      </p>
    </main>
  );
}
