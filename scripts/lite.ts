import path from "node:path";
import { extractText } from "../src/lite/extract.ts";
import {
  liteCampaign,
  liteMarkdown,
  liteRender,
  MODES,
  type Mode,
  type Quality,
} from "../src/lite/pipeline.ts";
import { createInterface } from "node:readline/promises";
import {
  initRun,
  newRunId,
  runCost,
  runDir,
  saveText,
} from "../src/run/store.ts";

/**
 * One command, one dollar: `npm run lite -- <file> [--n 2] [--steer "..."] [--dry]`
 *
 * Document in, image creatives out. See src/lite/pipeline.ts for what this
 * trades away against the full eleven-stage path.
 */

const BUDGET = Number(process.env.LITE_BUDGET_USD ?? 1);

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i === -1 ? undefined : process.argv[i + 1];
}

const file = process.argv[2];
if (!file || file.startsWith("--")) {
  console.error(
    'Usage: npm run lite -- <file.pdf|file.txt|file.md> [--n 2] [--steer "..."] [--dry]\n' +
      "  --n      how many image creatives (default 2)\n" +
      "  --steer  a constraint for the creative director\n" +
      "  --dry      write the prompts, render nothing, spend nothing on pixels",
  );
  process.exit(1);
}

/**
 * The register is asked for, not assumed. "Be clever" and "be straight" are
 * different jobs and a silent default of either is wrong half the time — so if
 * the flag is missing and someone is sitting at the terminal, ask them. In a
 * script or a pipe there is nobody to ask, so it falls through to conceptual.
 */
const MODE_BLURB: Record<Mode, string> = {
  conceptual:
    "one visual metaphor carries the idea; the line barely has to work",
  witty:
    "the line does the work — a reversal, a double meaning; image plays it straight",
  bold: "a flat declarative statement set enormous; type is the subject",
  plain: "documentary. No wordplay, no metaphor. The true thing, said clearly",
};

async function resolveMode(): Promise<Mode> {
  const flag = arg("--mode");
  if (flag) {
    if (flag in MODES) return flag as Mode;
    console.error(
      `! --mode must be one of ${Object.keys(MODES).join(", ")} (got "${flag}").`,
    );
    process.exit(1);
  }
  if (!process.stdin.isTTY) return "conceptual";

  const keys = Object.keys(MODES) as Mode[];
  console.log("\nWhat kind of creative?");
  for (const [i, k] of keys.entries()) {
    console.log(`  ${i + 1}. ${k.padEnd(11)} ${MODE_BLURB[k]}`);
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (
    await rl.question("\n  → 1-4 (enter for conceptual): ")
  ).trim();
  rl.close();
  const picked =
    keys[Number(answer) - 1] ?? keys.find((k) => k === answer.toLowerCase());
  return picked ?? "conceptual";
}

const mode = await resolveMode();
const count = Number(arg("--n") ?? 2);
const steer = arg("--steer");
const dry = process.argv.includes("--dry");

// High by default: the image model is drawing the lettering, and legibility is
// the first thing the cheaper tiers give up.
// Measured on 4:5, not guessed: high came back at $0.0424 a frame.
const QUALITY_COST: Record<Quality, number> = {
  low: 0.015,
  medium: 0.035,
  high: 0.05,
};
const quality = (arg("--quality") ?? "high") as Quality;
if (!(quality in QUALITY_COST)) {
  console.error(`! --quality must be low, medium or high (got "${quality}").`);
  process.exit(1);
}

const source = path.basename(file);
const runId = newRunId(`${path.parse(file).name}-lite`);
await initRun(runId);

console.log(
  `\n${source} → run ${runId} · ${mode}${dry ? "  (dry: no pixels)" : ""}`,
);

console.log("\n→ Extracting text…");
const { text, kind } = await extractText(file);
if (text.trim().length < 200) {
  // A scanned deck has no text layer at all. Better to say so than to send
  // three words to the model and bill the user for a confident guess.
  console.error(
    `\n! Only ${text.trim().length} characters came out of ${source}. If it is a scanned or\n` +
      "  image-only document there is no text layer to read — paste the content into a .txt\n" +
      "  and pass that, or use the full pipeline (npm run brief), which reads pages as images.",
  );
  process.exit(1);
}
await saveText(runId, "source.txt", text);
const estTokens = Math.round(text.length / 4);
console.log(`  ${kind} · ${text.length} chars · ~${estTokens} tokens in`);

console.log(`\n→ One Claude call: brief + idea + ${count} image prompts…`);
const campaign = await liteCampaign({
  runId,
  source,
  text,
  count,
  mode,
  steer,
});
console.log(`  "${campaign.bigIdea}"`);
console.log(`  ${campaign.tagline}`);
for (const c of campaign.creatives)
  console.log(
    `  · ${c.id} (${c.aspect}, ${c.accentHex}) — "${c.headline}" / ${c.cta}`,
  );
if (campaign.gaps.length > 0) {
  console.log(`  gaps the document left open: ${campaign.gaps.length}`);
}

const afterText = await runCost(runId);
console.log(`  text spend: $${afterText.total.toFixed(4)}`);

let saved: string[] = [];
let failed: string[] = [];

if (dry) {
  console.log("\n→ Dry run: skipping renders. The prompts are in campaign.md.");
} else {
  const perImage = QUALITY_COST[quality] ?? 0.05;
  const projected = afterText.total + count * perImage;
  if (projected > BUDGET) {
    console.error(
      `\n! ${count} renders would put this run near $${projected.toFixed(2)}, over the $${BUDGET.toFixed(2)} budget.\n` +
        "  Lower --n, or raise LITE_BUDGET_USD if that is what you want.",
    );
    process.exit(1);
  }
  console.log(
    `\n→ Rendering ${campaign.creatives.length} images (~$${(count * perImage).toFixed(2)})…`,
  );
  ({ saved, failed } = await liteRender({ runId, campaign, quality }));
}

await liteMarkdown({ runId, campaign, source, saved, mode });

const final = await runCost(runId);
console.log(
  `\n✓ ${runId}\n` +
    `  ${runDir(runId)}\\campaign.md\n` +
    `  ${saved.length} image(s) rendered${failed.length > 0 ? `, ${failed.length} failed` : ""}\n` +
    `  total $${final.total.toFixed(4)}  (claude $${final.claude.toFixed(4)} · images $${final.image.toFixed(4)})`,
);
if (failed.length > 0) for (const f of failed) console.log(`  ! ${f}`);
