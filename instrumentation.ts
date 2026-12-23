/**
 * Runs once when the server starts.
 *
 * Everything here is Node-only (node:crypto in the auth module, pg, the AWS
 * SDK), so it is imported inside the runtime check: a top-level import would be
 * bundled into the Edge instrumentation too, and fail there.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { bypassActive } = await import("./src/auth/prometrix.ts");
  if (bypassActive()) {
    console.warn(
      "\n!!! STATUS=development: Prometrix sign-in is OFF. Every request is " +
        "served as the static dev user. Never run a server like this. !!!\n",
    );
  }

  const { env } = await import("./src/env.ts");
  env(); // fail at boot, with every missing variable named, not on the first request
  const { migrate } = await import("./src/db/migrate.ts");
  await migrate((s) => console.log(`[db] ${s}`));
  const { sweepStaleRuns } = await import("./src/lite/sweep.ts");
  await sweepStaleRuns().catch((err: unknown) =>
    console.error("[runs] stale-run sweep failed:", (err as Error).message),
  );
}
