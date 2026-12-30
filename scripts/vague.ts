/**
 * Draw a month's pictures from the prompts its plan already wrote.
 *
 *   npm run vague -- pradhan 2027-01              every asset that has a prompt
 *   npm run vague -- pradhan 2027-01 --list       read the prompts, draw nothing
 *   npm run vague -- pradhan 2027-01 --asset M1   just one
 *   npm run vague -- pradhan 2027-01 --limit 3    the first three, to sample
 *   npm run vague -- pradhan 2027-01 --ref face.png   a face that must appear
 *   npm run vague -- pradhan 2027-01 --flare --medium  the cheap tier
 *
 * The prompts come out of the plan, written by the model that planned the
 * month. Nothing here writes or edits one: the whole point is that the line
 * crosses to the image model exactly as the planner wrote it. If a frame is
 * wrong, the prompt in the plan is where the wrongness is, and `--list` is how
 * to read them before paying for any of it.
 *
 * Pictures land in plan-out/<client>/<month>/ beside a prompts.txt of what was
 * sent, so a frame can be traced to its line without the terminal scrollback.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { MODELS } from "../src/config.ts";
import { inrWithUsd } from "../src/lite/money.ts";
import { loadPlan } from "../src/plans/store.ts";
import { drawable, drawPlanAssets } from "../src/vague/plan.ts";
import type { DrawRef } from "../src/vague/image.ts";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const value = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const values = (name: string) =>
  args.flatMap((a, i) => (a === `--${name}` && args[i + 1] ? [args[i + 1]!] : []));

const [client, month] = args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));

if (!client || !month) {
  console.error("Usage: npm run vague -- <client> <month> [--list] [--asset M1] [--limit N]");
  console.error("                        [--ref picture.png] [--flare] [--low|--medium]");
  console.error("\nExample: npm run vague -- pradhan 2027-01 --list");
  process.exit(1);
}

const plan = await loadPlan(client, month);
const only = values("asset").flatMap((a) => a.split(",").map((s) => s.trim()));
const picked = drawable(plan, only);

console.log(`\n${plan.client.name} · ${month} · ${plan.campaign.line}`);
console.log(
  `${plan.assets.length} assets, ${picked.length} with a picture of their own.\n`,
);

if (picked.length === 0) {
  console.log("Nothing to draw. Assets get an imagePrompt when they have a picture of their own;");
  console.log("a plan written before that field existed has none, so regenerate the month first.");
  process.exit(0);
}

// Read them before paying for them. This is the cheap half of the loop and the
// half worth looking at: the prompt is the only thing a person can edit.
if (flag("list")) {
  for (const a of picked) {
    console.log(`── ${a.code}  ${a.label} — ${a.title}`);
    console.log(`   ${a.imagePrompt!.trim().replace(/\n/g, "\n   ")}\n`);
  }
  console.log(`${picked.length} prompts. Drop --list to draw them.`);
  process.exit(0);
}

const refs: DrawRef[] = await Promise.all(
  values("ref").map(async (f) => ({ name: basename(f), data: await readFile(f) })),
);

const out = resolve(process.cwd(), "plan-out", client, month);
await mkdir(out, { recursive: true });

const limit = value("limit") ? Number(value("limit")) : undefined;
const quality = flag("low") ? "low" : flag("medium") ? "medium" : "high";
const imageModel = flag("flare") ? MODELS.imageVolume : MODELS.imageHero;

console.log(`Drawing with ${imageModel} at ${quality}${refs.length ? `, ${refs.length} reference picture(s)` : ""}.`);
console.log(`→ ${out}\n`);

const lines: string[] = [];

const { draws, costUsd } = await drawPlanAssets({
  plan,
  only,
  refs,
  limit,
  quality,
  imageModel,
  onDrawn: async (d, i, total) => {
    const head = `[${i + 1}/${total}] ${d.code} ${d.label}`;
    if (d.drawn) {
      const file = `${d.code}-${d.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}.png`;
      await writeFile(`${out}/${file}`, d.drawn.png);
      console.log(`✓ ${head} · ${d.drawn.seconds.toFixed(1)}s · ${inrWithUsd(d.drawn.costUsd)} · ${file}`);
    } else {
      console.log(`✗ ${head} · ${d.error}`);
    }
    console.log(`   "${d.prompt}"\n`);
    lines.push(`${d.code}  ${d.label} — ${d.title}\n${d.prompt}\n`);
  },
});

await writeFile(`${out}/prompts.txt`, lines.join("\n"));

const drew = draws.filter((d) => d.drawn).length;
console.log(`── ${drew}/${draws.length} drawn · ${inrWithUsd(costUsd)} · ${out}`);
