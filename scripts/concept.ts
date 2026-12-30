/**
 * P2 runner — Phase A, up to the approval gate. No pixels, no spend on images.
 *
 *   npm run concept -- <runId>
 *   npm run concept -- <runId> "lead on the travel size, spring launch"
 *
 * Reads runs/<runId>/brand-brief.json, then writes concept.json,
 * deliverables.json, guardian-pass*.json and campaign.md.
 *
 * Resumable at each checkpoint: a stage whose JSON is already on disk is
 * loaded rather than re-run. A crash or a refusal in S5 should not throw away
 * the S4 idea that was already paid for. `--fresh` re-runs everything.
 */

import { BrandBrief } from "../src/schemas/brand.ts";
import { CampaignConcept, DeliverablePlan } from "../src/schemas/campaign.ts";
import { ideate } from "../src/stages/s4-ideate.ts";
import { planDeliverables, summarise } from "../src/stages/s5-deliverables.ts";
import { guardAndRepair } from "../src/stages/s7-guardian.ts";
import { writeCampaignMarkdown } from "../src/run/report.ts";
import { exists, loadJson, runCost } from "../src/run/store.ts";
import { vagueCover } from "../src/vague/run.ts";

const args = process.argv.slice(2);
const fresh = args.includes("--fresh");
const noCover = args.includes("--no-cover");
const [runId, steer] = args.filter((a) => !a.startsWith("--"));

if (!runId) {
  console.error("Usage: npm run concept -- <runId> [\"optional steer\"] [--fresh] [--no-cover]");
  console.error("Run `npm run brief -- <pdf>` first to create a run.");
  process.exit(1);
}
if (!process.env.ANTHROPIC_API_KEY) {
  console.error("✗ ANTHROPIC_API_KEY is not set (expected in .env.local).");
  process.exit(1);
}

const brief = await loadJson(runId, "brand-brief", BrandBrief);
console.log(`→ ${brief.brand.name} · run ${runId}`);

// Resume rather than re-pay. S4 and S5 are the two expensive thinking stages,
// and a failure in S7 used to discard both of them.
const haveConcept = !fresh && (await exists(runId, "concept"));
console.log(
  haveConcept
    ? "\n→ S4 concept already on disk — loading it (--fresh to re-ideate)."
    : "\n→ S4 ideating (highest effort setting; this is the slow one, ~1-3min)…",
);
const concept = haveConcept
  ? await loadJson(runId, "concept", CampaignConcept)
  : await ideate({ runId, brief, steer });
console.log(`✓ ${concept.bigIdea}`);
console.log(`  tagline: ${concept.tagline}`);
console.log(`  pillars: ${concept.pillars.map((p) => p.name).join(" · ")}`);
const s = concept.selfScore;
console.log(
  `  self-score: craft ${s.craft} · on-brand ${s.onBrand} · novelty ${s.novelty} · feasibility ${s.feasibility}`,
);

const havePlan = !fresh && (await exists(runId, "deliverables"));
console.log(
  havePlan
    ? "\n→ S5 deliverables already on disk — loading them."
    : "\n→ S5 writing stills, carousels and reel packs in parallel…",
);
const planned = havePlan
  ? await loadJson(runId, "deliverables", DeliverablePlan)
  : await planDeliverables({ runId, brief, concept });
console.log(`✓ ${summarise(planned)}`);

console.log("\n→ S7 brand guardian…");
const { plan, verdict, repaired } = await guardAndRepair({ runId, brief, concept, plan: planned });
if (repaired.length > 0) console.log(`  repaired: ${repaired.join(", ")} — re-reviewed`);
console.log(`${verdict.pass ? "✓" : "✗"} ${verdict.pass ? "PASS" : "FAIL"} — ${verdict.summary}`);
for (const v of verdict.violations) {
  console.log(`  [${v.severity}] ${v.deliverableId}: ${v.rule}`);
  console.log(`      fix: ${v.fix}`);
}

const mdPath = await writeCampaignMarkdown(runId, { brief, concept, plan, verdict });

// The cover for the report that was just written. Its prompt is written by a
// model reading that report and the brand's own pictures, with no system
// prompt of ours in front of it — the vague prompt outdraws a specified one,
// so there is nothing here to specify. See src/vague/prompt.ts.
//
// Never fatal. The report above is the expensive thing and it is already on
// disk; a cover that failed to draw must not take it down with it.
if (!noCover) {
  console.log("\n→ cover: writing a vague prompt from the report…");
  try {
    const cover = await vagueCover({ runId });
    console.log(`  "${cover.prompt}"`);
    if (cover.image) console.log(`✓ ${cover.image.file} in ${cover.image.seconds.toFixed(1)}s`);
    else console.log(`· not drawn: ${cover.skipped}`);
  } catch (err) {
    console.log(`· no cover: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const cost = await runCost(runId);

console.log(`\n── gate ──────────────────────────────────────────────`);
console.log(`Read this, then decide whether to spend on renders:`);
console.log(`  ${mdPath}`);
console.log(`\nSpent so far: $${cost.total.toFixed(4)} (all thinking, no pixels)`);
console.log(
  `Next: ${plan.images.length} stills + ${plan.carousels.reduce((n, c) => n + c.slides.length, 0)} slides + ` +
    `${plan.reels.reduce((n, r) => n + r.shots.length, 0)} key-frames to render.`,
);
if (!verdict.pass) {
  console.log(
    `\n⚠ The guardian did not pass this. Fix campaign.md's outstanding items (or edit deliverables.json) before rendering.`,
  );
}
