import path from "node:path";
import { loadModes } from "../src/lite/house.ts";
import { readdir, readFile } from "node:fs/promises";
import { extractText } from "../src/lite/extract.ts";
import {
  liteCampaign,
  liteMarkdown,
  liteRender,
  type LiteCampaign,
  type Mode,
  type Quality,
} from "../src/lite/pipeline.ts";
import { createInterface } from "node:readline/promises";
import { loadBrandAssets } from "../src/lite/lockup.ts";
import { recompose, resolveRunId } from "../src/lite/recompose.ts";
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

/**
 * `--recompose <run-id|latest>` re-places the mark and the close line on frames
 * already rendered. No model call, no spend. This is the loop for anything to
 * do with type or the logo: change it, re-place it, look at it, repeat.
 */
const recomposeTarget = arg("--recompose");
if (recomposeTarget) {
  const runId = await resolveRunId(recomposeTarget);
  // runId is `<stamp>-<stem>-lite`, so the client's folder is recoverable.
  // `20261127-081644-jaladhaara-lite` — two numeric segments, then the stem.
  const brand = runId
    .split("-")
    .filter((p) => !/^\d+$/.test(p) && p !== "lite")
    .join("-");
  const assets = await loadBrandAssets({
    logo: arg("--logo"),
    look: arg("--ref"),
    brand,
  });
  for (const n of assets.notes) console.log(`  · ${n}`);
  console.log(
    `\n${runId} · re-placing ${assets.logo || assets.logoLight ? "mark + close line" : "close line only"} · $0.0000`,
  );
  const { done, skipped } = await recompose({ runId, assets });
  for (const id of done) console.log(`  ✓ images/${id}.png`);
  for (const s of skipped) console.log(`  ! ${s}`);
  process.exit(done.length > 0 ? 0 : 1);
}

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

/**
 * `--render <run-id|latest>` renders the prompts a `--dry` run already wrote.
 *
 * This is what makes --dry worth having. The text leg is the expensive,
 * non-repeatable half: ask for the ideas again and you get different ones, so
 * "render the two I just read" was impossible without paying to re-roll and
 * hoping. The campaign is already on disk in full, prompts included, so this
 * reads it back and goes straight to pixels. No model call, no new run folder,
 * no chance of rendering something other than what was approved.
 */
const renderTarget = arg("--render");
if (renderTarget) {
  const runId = await resolveRunId(renderTarget, "campaign");
  const brand = runId
    .split("-")
    .filter((p) => !/^\d+$/.test(p) && p !== "lite")
    .join("-");
  const campaign: LiteCampaign = JSON.parse(
    await readFile(path.join(runDir(runId), "lite-campaign.json"), "utf8"),
  );
  const assets = await loadBrandAssets({
    logo: arg("--logo"),
    look: arg("--ref"),
    brand,
  });
  for (const n of assets.notes) console.log(`  · ${n}`);

  // Rendering a run that already has frames is paying twice for the same
  // pictures. It is a legitimate thing to want - a failed frame, a changed
  // prompt - so it is allowed, but only when it is asked for by name.
  const existing = await readdir(path.join(runDir(runId), "images")).catch(
    () => [] as string[],
  );
  const done = existing.filter((f) => f.endsWith(".png"));
  if (done.length > 0 && !process.argv.includes("--again")) {
    console.error(
      `\n! ${runId} already has ${done.length} rendered frame(s). Rendering again would` +
        `\n  bill for the same pictures. Pass --again if that is what you want, or` +
        `\n  --recompose ${runId} to re-place the mark and close line for free.`,
    );
    process.exit(1);
  }

  const q = (arg("--quality") ?? "high") as Quality;
  const already = await runCost(runId);
  const perImage = (QUALITY_COST[q] ?? 0.05) * (assets.look ? 1.45 : 1);
  const n = campaign.creatives.length;
  console.log(
    `\n${runId} · rendering ${n} approved frame(s) (~$${(n * perImage).toFixed(2)})`,
  );
  for (const c of campaign.creatives) {
    console.log(`  · ${c.id} — "${c.headline}"`);
  }
  if (already.total + n * perImage > BUDGET) {
    console.error(
      `\n! That would put this run near $${(already.total + n * perImage).toFixed(2)}, over the $${BUDGET.toFixed(2)} budget.`,
    );
    process.exit(1);
  }

  const { saved, failed } = await liteRender({
    runId,
    campaign,
    quality: q,
    assets,
  });
  // Rewrite campaign.md so it links the frames instead of saying none were
  // rendered. The saved campaign holds the creatives but not the run's own
  // provenance line, so the document filename and the register come back off
  // the `_From x.pdf - N creatives - <register> register_` line the dry run
  // already wrote. Nothing to persist, nothing to pass twice.
  const priorMd = await readFile(
    path.join(runDir(runId), "campaign.md"),
    "utf8",
  ).catch(() => "");
  const prov = /_From (.+?) [^ ]+ \d+ creatives [^ ]+ (\S+) register/.exec(priorMd);
  await liteMarkdown({
    runId,
    campaign,
    source: prov?.[1] ?? `${brand}.pdf`,
    saved,
    mode: prov?.[2] ?? "conceptual",
  });
  const final = await runCost(runId);
  console.log(
    `\n✓ ${runId}\n` +
      `  ${runDir(runId)}\\campaign.md\n` +
      `  ${saved.length} image(s) rendered${failed.length > 0 ? `, ${failed.length} failed` : ""}\n` +
      `  total $${final.total.toFixed(4)}  (claude $${final.claude.toFixed(4)} · images $${final.image.toFixed(4)})`,
  );
  for (const f of failed) console.log(`  ! ${f}`);
  process.exit(failed.length > 0 ? 1 : 0);
}

const file = process.argv[2];
if (!file || file.startsWith("--")) {
  console.error(
    'Usage: npm run lite -- <file.pdf|file.txt|file.md> [--n 2] [--steer "..."] [--dry]\n' +
      "  --n      how many image creatives (default 2)\n" +
      "  --steer  a one-off constraint for this run; a standing brief lives in decks/<name>.brief.md\n" +
      "  --dry    write the prompts, render nothing, spend nothing on pixels\n" +
      "  --logo   the brand mark to composite, top left (default brand/logo.png)\n" +
      "  --ref    a finished creative whose look every render inherits (default brand/look.png)" +
      "\n  --render <run-id|latest>     render the prompts a --dry run wrote —\n" +
      "           no model call, exactly the creatives you reviewed\n" +
      "  --recompose <run-id|latest>  re-place the mark and close line on frames\n" +
      "           already rendered — no model call, no spend",
  );
  process.exit(1);
}

/**
 * The register is asked for, not assumed. "Be clever" and "be straight" are
 * different jobs and a silent default of either is wrong half the time — so if
 * the flag is missing and someone is sitting at the terminal, ask them. In a
 * script or a pipe there is nobody to ask, so it falls through to conceptual.
 *
 * The one-liner in the picker is the opening sentence of the register's own
 * file, so a new register in house/modes/ describes itself and there is no
 * second list in here to fall out of step with it.
 */
function blurb(body: string): string {
  const head = body.replace(/^[*]{2}Register:[^*]*[*]{2}\s*/, "");
  const first = head.split(/\r?\n/)[0] ?? "";
  const sentence = first.split(/(?<=[.])\s/)[0] ?? first;
  return sentence.length > 78 ? sentence.slice(0, 75).trimEnd() + "..." : sentence;
}

async function resolveMode(modes: Record<string, string>): Promise<Mode> {
  const keys = Object.keys(modes);
  const flag = arg("--mode");
  if (flag) {
    if (keys.includes(flag)) return flag;
    console.error(
      `! --mode must be one of ${keys.join(", ")} (got "${flag}").`,
    );
    process.exit(1);
  }
  const fallback = keys.includes("conceptual") ? "conceptual" : keys[0]!;
  if (!process.stdin.isTTY) return fallback;

  console.log("\nWhat kind of creative?");
  for (const [i, k] of keys.entries()) {
    console.log(`  ${i + 1}. ${k.padEnd(11)} ${blurb(modes[k]!)}`);
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (
    await rl.question(`\n  -> 1-${keys.length} (enter for ${fallback}): `)
  ).trim();
  rl.close();
  const picked =
    keys[Number(answer) - 1] ?? keys.find((k) => k === answer.toLowerCase());
  return picked ?? fallback;
}

const mode = await resolveMode(await loadModes());
const count = Number(arg("--n") ?? 2);
const steer = arg("--steer");

/**
 * A standing brief for the brand, picked up automatically: `<stem>.brief.md`
 * beside the document. The document is the brand's own reference material and
 * changes rarely; the brief is the client's current direction — audience,
 * angle, calls to action — and changes whenever they send a new one. Keeping
 * them apart means a change of direction never means editing the client's own
 * source document.
 */
async function loadBrief(doc: string): Promise<string | undefined> {
  const p = path.join(path.dirname(doc), `${path.parse(doc).name}.brief.md`);
  try {
    const t = (await readFile(p, "utf8")).trim();
    if (t) console.log(`  standing brief: ${p} · ${t.length} chars`);
    return t || undefined;
  } catch {
    return undefined;
  }
}
const dry = process.argv.includes("--dry");


/**
 * The mark and the close line are composited after the render rather than drawn
 * by the image model, which dropped the close line in three of the first five
 * frames and cannot draw a real mark at all. Both come from `brand/` unless a
 * flag says otherwise, and a missing file costs you that element, not the run.
 */
const assets = await loadBrandAssets({
  logo: arg("--logo"),
  look: arg("--ref"),
  brand: path.parse(file).name,
});

const source = path.basename(file);
const runId = newRunId(`${path.parse(file).name}-lite`);
await initRun(runId);

console.log(
  `\n${source} → run ${runId} · ${mode}${dry ? "  (dry: no pixels)" : ""}`,
);
console.log(
  `  assets: ${assets.logo || assets.logoLight ? "mark" : "no mark"} · ${assets.look ? "look reference" : "no look reference"}`,
);
for (const n of assets.notes) console.log(`  · ${n}`);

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
  brief: await loadBrief(file),
  // The same reference the renders inherit their look from. The creative
  // director sees it first, so the ideas are made knowing what this client
  // has already published rather than discovering it at render time.
  look: assets.look,
  steer,
});
console.log(`  "${campaign.bigIdea}"`);
console.log(`  ${campaign.tagline}`);
for (const c of campaign.creatives) {
  console.log(
    `  · ${c.id} (${c.aspect}, ${c.accentHex}) — "${c.headline}" / ${c.cta}`,
  );
  console.log(`      built as: ${c.treatment}`);
  console.log(`      without type: ${c.withoutType}`);
}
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
  // A style reference routes the render through images.edit, which bills the
  // reference in as input: measured at $0.067 a frame against $0.043 without.
  const perImage = (QUALITY_COST[quality] ?? 0.05) * (assets.look ? 1.45 : 1);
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
  ({ saved, failed } = await liteRender({ runId, campaign, quality, assets }));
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
