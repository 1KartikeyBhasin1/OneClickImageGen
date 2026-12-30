import { query } from "../db/client.ts";
import { saveJson } from "../run/store.ts";
import { readStatus, type Phase, type RunStatus } from "./run.ts";

/**
 * Close the runs a restart killed.
 *
 * A run's work lives in the process that started it. When that process dies
 * mid-flight — a deploy, a crash, a `next dev` restart — the status stays at
 * "rendering" forever and the page polls a run nobody is doing. Called once at
 * boot: anything still in a working phase that has not moved for a while is
 * written down as failed, with a sentence that says what to do.
 */

const WORKING: Phase[] = ["queued", "extracting", "thinking", "rendering"];
const STALE_MINUTES = 10;

export async function sweepStaleRuns(): Promise<number> {
  const r = await query<{ id: string }>(
    `SELECT id FROM runs
      WHERE phase = ANY($1::text[])
        AND updated_at < now() - make_interval(mins => $2)`,
    [WORKING, STALE_MINUTES],
  );

  let swept = 0;
  for (const { id } of r.rows) {
    const status = await readStatus(id);
    // The row and the checkpoint are written together, but check the
    // checkpoint itself: it is what the page reads.
    if (!status || !WORKING.includes(status.phase)) continue;
    const next: RunStatus = {
      ...status,
      phase: "failed",
      detail: "the run stopped",
      error: "The server restarted while this run was working. Start it again.",
      updatedAt: new Date().toISOString(),
    };
    await saveJson(id, "status", next);
    swept++;
  }
  if (swept > 0) console.log(`[runs] marked ${swept} interrupted run(s) as failed`);
  return swept;
}
