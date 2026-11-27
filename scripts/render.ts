import { existsSync } from "node:fs";
import path from "node:path";
import { BrandBrief } from "../src/schemas/brand.ts";
import { DeliverablePlan } from "../src/schemas/campaign.ts";
import { buildReferenceKit } from "../src/stages/s3-reference-kit.ts";
import { compileAssets } from "../src/stages/s8-compile.ts";
import { renderAll, renderSummary } from "../src/stages/s9-render.ts";
import { writeManifest, writeReelPacks } from "../src/stages/s11-package.ts";
import { exists, loadJson, runCost, runDir, saveJson } from "../src/run/store.ts";
import { MAX_RENDERS_PER_RUN } from "../src/config.ts";

/**
 * Phase B, past the gate: the paid half.
 *
 *   npm run render -- <runId> [--force] [--dry]
 *
 * --dry compiles the specs and writes assets.json without spending anything,
 * which is how you read the exact prompts that are about to be billed.
 * --force re-renders assets already on disk; by default they are reused.
 */

const args = process.argv.slice(2);
const runId = args.find((a) => !a.startsWith("--"));
const force = args.includes("--force");
const dry = args.includes("--dry");

if (!runId) {
  console.error("usage: npm run render -- <runId> [--force] [--dry]");
  process.exit(1);
}

if (!existsSync(runDir(runId))) {
  console.error(`No such run: ${runDir(runId)}`);
  process.exit(1);
}

if (!(await exists(runId, "deliverables"))) {
  console.error(
    `${runId} has no deliverables.json — it hasn't been through the gate yet.\n` +
      `Run:  npm run concept -- ${runId}`,
  );
  process.exit(1);
}

const brief = await loadJson(runId, "brand-brief", BrandBrief);
const plan = await loadJson(runId, "deliverables", DeliverablePlan);

// ── reference kit ─────────────────────────────────────────────────────────────
// Built once and reused. It is what makes every render look like the same
// campaign, so a run without it is a run of 30 unrelated images.
if (!dry) {
  if (await exists(runId, "reference/kit")) {
    console.log("Reference kit: reusing the existing one.");
  } else if (existsSync(path.join(runDir(runId), "source.pdf"))) {
    console.log("Building the reference kit from the deck…");
    const kit = await buildReferenceKit({ runId, brief });
    console.log(`  ${kit.entries.length} references: ${kit.entries.map((e) => e.id).join(", ")}`);
  } else {
    console.log("No source.pdf in this run — generating a style anchor only.");
    const kit = await buildReferenceKit({ runId, brief });
    console.log(`  ${kit.entries.length} reference: ${kit.entries.map((e) => e.id).join(", ")}`);
  }
}

// ── compile ───────────────────────────────────────────────────────────────────
const specs = compileAssets({ brief, plan });
await saveJson(runId, "assets", { specs });

console.log(`\n${renderSummary(plan, specs)}`);
if (specs.length > MAX_RENDERS_PER_RUN) {
  console.log(
    `\n⚠ ${specs.length} renders exceeds MAX_RENDERS_PER_RUN (${MAX_RENDERS_PER_RUN}).\n` +
      `  The run will stop at the cap. Raise it in .env.local to go further.`,
  );
}

if (dry) {
  console.log(`\nDry run. Specs written to ${runDir(runId)}\\assets.json — nothing was billed.`);
  const first = specs[0];
  if (first) {
    console.log(`\nFirst prompt (${first.id}), as it will be sent:\n`);
    console.log(first.prompt);
  }
  process.exit(0);
}

// ── render ────────────────────────────────────────────────────────────────────
console.log("");
const assets = await renderAll({
  runId,
  brief,
  specs,
  force,
  onProgress: (done, total, asset) => {
    const mark = asset.error ? "✗" : asset.skipped ? "·" : "✓";
    const cost = asset.costUsd > 0 ? ` $${asset.costUsd.toFixed(4)}` : "";
    console.log(
      `  ${mark} [${String(done).padStart(2)}/${total}] ${asset.specId}${cost}` +
        (asset.error ? ` — ${asset.error}` : ""),
    );
  },
});

// ── package ───────────────────────────────────────────────────────────────────
await writeReelPacks({ runId, plan, assets });
const manifest = await writeManifest({ runId, plan, assets });

const cost = await runCost(runId);
const ok = assets.filter((a) => a.error === null);
const paid = assets.filter((a) => !a.skipped && a.error === null);
const reused = assets.filter((a) => a.skipped).length;

console.log(`
${"─".repeat(64)}
${ok.length}/${assets.length} assets in ${runDir(runId)}
  ${paid.length} rendered this run · ${reused} reused from disk
  ${manifest}
  campaign.md   — the concept and the briefs
  deliverables.md — every file, by deliverable

Cost: $${cost.total.toFixed(4)} total · $${cost.claude.toFixed(4)} text · $${cost.image.toFixed(4)} pixels (${cost.renders} renders)
${"─".repeat(64)}`);

const failed = assets.filter((a) => a.error !== null);
if (failed.length > 0) {
  console.log(`\n${failed.length} failed. Re-run the same command to retry just those:`);
  for (const f of failed) console.log(`  ${f.specId}: ${f.error}`);
}
