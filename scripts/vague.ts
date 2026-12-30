/**
 * The vague cover for a run's report.
 *
 *   npm run vague -- <runId>                 write the prompt, then draw it
 *   npm run vague -- <runId> --prompt-only   write it and stop, to read first
 *   npm run vague -- <runId> --flare --low   the cheap tier, for trying it out
 *
 * Reads runs/<runId>/campaign.md and the brand's own reference pictures, asks
 * for one vague line with no system prompt, and draws that line verbatim.
 * Writes vague-prompt.txt and images/vague-cover.png into the run.
 *
 * `npm run concept` already does this at the end of a report. This is for
 * re-drawing one, or for drawing a cover for a report that predates it.
 */

import { IMAGES_PAUSED, MODELS } from "../src/config.ts";
import { inrWithUsd } from "../src/lite/money.ts";
import { vagueCover } from "../src/vague/run.ts";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const runId = args.find((a) => !a.startsWith("--"));

if (!runId) {
  console.error('Usage: npm run vague -- <runId> [--prompt-only] [--flare] [--low|--medium]');
  process.exit(1);
}
if (!process.env.ANTHROPIC_API_KEY) {
  console.error("✗ ANTHROPIC_API_KEY is not set (expected in .env.local).");
  process.exit(1);
}

const promptOnly = flag("prompt-only");
if (!promptOnly && IMAGES_PAUSED) {
  console.log("· Image generation is paused; the prompt will be written but not drawn.");
  console.log("  Set IMAGE_GENERATION=on in .env.local to draw it.\n");
}

const result = await vagueCover({
  runId,
  draw: !promptOnly,
  imageModel: flag("flare") ? MODELS.imageVolume : MODELS.imageHero,
  quality: flag("low") ? "low" : flag("medium") ? "medium" : "high",
});

console.log(`\n── the prompt ────────────────────────────────────────`);
console.log(result.prompt);
console.log(`──────────────────────────────────────────────────────`);
console.log(
  `\nWritten from campaign.md and ${result.sawImages.length} brand picture` +
    `${result.sawImages.length === 1 ? "" : "s"}` +
    `${result.sawImages.length ? ` (${result.sawImages.join(", ")})` : ""}, with no system prompt.`,
);
console.log(`  runs/${runId}/vague-prompt.txt · ${inrWithUsd(result.promptCostUsd)}`);

if (result.image) {
  console.log(`\n✓ Drawn in ${result.image.seconds.toFixed(1)}s by ${result.image.model}`);
  console.log(`  ${result.image.file} · ${inrWithUsd(result.image.costUsd)}`);
  console.log(`\nTotal: ${inrWithUsd(result.promptCostUsd + result.image.costUsd)}`);
} else {
  console.log(`\n· No picture: ${result.skipped}.`);
}
