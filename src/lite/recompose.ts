import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { RUNS_DIR } from "../config.ts";
import { runDir, saveBinary } from "../run/store.ts";
import { applyLockup, type BrandAssets } from "./lockup.ts";

/**
 * Re-place the brand mark on frames that were already paid for.
 *
 * Four runs on 2026-11-27 cost $0.17 each to verify changes that touched only
 * the compositing step — where the mark sits, which version of it is used.
 * Worse, cross-run memory means a re-run never reproduces the creative it is
 * supposed to be checking, so each one answered a question nobody asked. The
 * bare render is now kept at `images/raw/`, which makes every one of those
 * checks free, instant, and against the same frame.
 */

/** `latest` resolves to the newest run that has raw frames to work from. */
/**
 * What a caller means by `latest`.
 *
 * `--recompose` wants the newest run that HAS frames, because it re-places type
 * onto them. `--render` wants the newest run that has a campaign, frames or
 * not, because it is about to make them. Resolving both against "newest run
 * with frames" silently hands --render a finished run and re-renders it, which
 * is billable and looks like a feature working. So the requirement is stated by
 * the caller instead of assumed here.
 */
export type RunWants = "frames" | "campaign";

export async function resolveRunId(
  given: string,
  wants: RunWants = "frames",
): Promise<string> {
  if (given !== "latest") return path.basename(given.replace(/[\/]+$/, ""));
  const dirs = (await readdir(RUNS_DIR, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && !d.name.startsWith("_"))
    .map((d) => d.name)
    .sort()
    .reverse();
  for (const d of dirs) {
    try {
      if (wants === "campaign") {
        await readdir(path.join(RUNS_DIR, d));
        const files = await readdir(path.join(RUNS_DIR, d));
        if (files.includes("lite-campaign.json")) return d;
        continue;
      }
      const raw = await readdir(path.join(RUNS_DIR, d, "images", "raw"));
      if (raw.some((f) => f.endsWith(".png"))) return d;
    } catch {
      // that run does not qualify — keep looking
    }
  }
  throw new Error(
    wants === "campaign"
      ? "no run has a saved campaign to render."
      : "no run has raw frames yet. Renders from before this feature kept only " +
        "the finished image, so there is nothing to re-place type onto.",
  );
}

export async function recompose(opts: {
  runId: string;
  assets: BrandAssets;
}): Promise<{ done: string[]; skipped: string[] }> {
  // With no mark on disk this writes each raw render back over its finished
  // frame, which is not a no-op: it is how a set drawn when something was
  // still being composited on top gets that something taken off, free, from
  // the copy that was kept before it was placed.
  const dir = runDir(opts.runId);
  const campaign = JSON.parse(
    await readFile(path.join(dir, "lite-campaign.json"), "utf-8"),
  ) as { creatives: { id: string }[] };

  const done: string[] = [];
  const skipped: string[] = [];

  for (const c of campaign.creatives) {
    let png: Buffer;
    try {
      png = await readFile(path.join(dir, "images", "raw", `${c.id}.png`));
    } catch {
      skipped.push(`${c.id} — no raw frame kept for this one`);
      continue;
    }
    const lock = await applyLockup({
      png,
      logo: opts.assets.logo,
      logoLight: opts.assets.logoLight,
    });
    for (const n of lock.notes) console.warn(`    ! ${n}`);
    await saveBinary(opts.runId, `images/${c.id}.png`, lock.png);
    done.push(c.id);
  }

  return { done, skipped };
}
