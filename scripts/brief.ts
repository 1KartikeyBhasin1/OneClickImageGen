/**
 * P1 runner: PDF in, BrandBrief out.
 *
 *   npm run brief -- "C:/path/to/deck.pdf"
 *   npm run brief -- "C:/path/to/deck.pdf" "focus on the refill range for the UK market"
 *
 * Writes runs/<runId>/brand-brief.json and prints the run id, which every later
 * phase takes as its argument.
 */

import { ingestPdf } from "../src/stages/s1-ingest.ts";
import { extractBrandBrief } from "../src/stages/s2-brand-brief.ts";
import { initRun, newRunId, runCost } from "../src/run/store.ts";
import path from "node:path";

const pdfPath = process.argv[2];
const note = process.argv[3];

if (!pdfPath) {
  console.error('Usage: npm run brief -- "path/to/deck.pdf" ["optional note"]');
  process.exit(1);
}
if (!process.env.ANTHROPIC_API_KEY) {
  console.error("✗ ANTHROPIC_API_KEY is not set (expected in .env.local).");
  process.exit(1);
}

const runId = newRunId(path.basename(pdfPath, path.extname(pdfPath)));
await initRun(runId);

const ingested = await ingestPdf({ runId, pdfPath });
console.log(
  `→ ${ingested.filename} · ${(ingested.bytes / 1024 / 1024).toFixed(1)}MB · ` +
    `${ingested.estimatedPages ?? "?"} pages`,
);
console.log(`→ run ${runId}`);
console.log("→ reading the deck (this is the expensive-thinking stage, ~30-90s)…\n");

const brief = await extractBrandBrief({ runId, pdf: ingested.pdf, note });

console.log(`✓ ${brief.brand.name} — ${brief.brand.category}`);
console.log(`  does:        ${brief.brand.whatTheyDo}`);
console.log(`  building on: ${brief.brand.whatTheyreBuildingOn}`);
console.log(`  promise:     ${brief.positioning.promise}`);
console.log(`  audience:    ${brief.audience.primary}`);
console.log(`  voice:       ${brief.voice.tone.join(", ")}`);
console.log(
  `  palette:     ${brief.visual.palette.map((p) => `${p.hex} (${p.role})`).join("  ") || "none stated"}`,
);
console.log(`  products:    ${brief.products.map((p) => p.name).join(", ") || "none listed"}`);
console.log(`\n  prior campaign: ${brief.priorCampaign.idea}`);
console.log(`  must not repeat: ${brief.priorCampaign.whatToAvoidRepeating}`);

if (brief.mandatories.length > 0) {
  console.log(`\n  mandatories:`);
  for (const m of brief.mandatories) console.log(`    · ${m}`);
}

console.log(`\n  inferred (not read from the deck) — ${brief.confidence.length}:`);
for (const c of brief.confidence) console.log(`    · ${c.field}: ${c.note}`);

console.log(`\n  reference material spotted — ${brief.assetHints.length}:`);
for (const a of brief.assetHints) console.log(`    · p${a.page} ${a.kind}: ${a.describe}`);

const cost = await runCost(runId);
console.log(`\n  cost so far: $${cost.total.toFixed(4)}`);
console.log(`\nFull brief: runs/${runId}/brand-brief.json`);
console.log(`Review it, fix anything wrong, then pass "${runId}" to the next phase.`);
