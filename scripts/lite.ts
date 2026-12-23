import path from "node:path";
import { loadModes } from "../src/lite/house.ts";
import { createInterface } from "node:readline/promises";
import { loadBrandAssets } from "../src/lite/lockup.ts";
import { recompose, resolveRunId } from "../src/lite/recompose.ts";
import { findFrame, mark } from "../src/lite/verdicts.ts";
import { isQuality, QUALITIES, REFERENCE_COST } from "../src/lite/cost.ts";
import { inr, inrWithUsd } from "../src/lite/money.ts";
import { handlesFromPaths } from "../src/lite/references.ts";
import { ART_LIMIT, dominantLine, type Mode, type Quality } from "../src/lite/pipeline.ts";
import {
  createRun,
  executeRun,
  readStatus,
  renderExisting,
  type RunEvent,
} from "../src/lite/run.ts";
import { runCost, runDir } from "../src/run/store.ts";

/**
 * One command, under a hundred rupees: `npm run lite -- <file> [--n 2]
 * [--steer "..."] [--art "..."] [--ideas]`
 *
 * Document in, image creatives out. See src/lite/pipeline.ts for what this
 * trades away against the full eleven-stage path.
 *
 * The order of operations lives in src/lite/run.ts, not here, because the web
 * UI needs the same one. What is left in this file is the part that is actually
 * about a terminal: flags, the register picker, and printing.
 */

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i === -1 ? undefined : process.argv[i + 1];
}

/**
 * Every value given to a repeatable flag, in the order they were typed.
 *
 * `--look-ref` and `--in-frame` both take one picture at a time, because a set
 * can need the register of last year's campaign AND the actual bottle, and
 * neither is a substitute for the other.
 */
function args(flag: string): string[] {
  const found: string[] = [];
  process.argv.forEach((a, i) => {
    if (a !== flag) return;
    const value = process.argv[i + 1];
    if (value && !value.startsWith("--")) found.push(value);
  });
  return found;
}

/** The pictures this invocation hands to the work. See src/lite/references.ts. */
function referenceHandles(): string[] {
  return handlesFromPaths({ look: args("--look-ref"), frame: args("--in-frame") });
}

/**
 * `--art "..."` is direction for the picture, and it is the one instruction
 * that reaches the image model: it is appended to every frame's prompt as well
 * as being shown to the writer. `--steer` is spent on the writer alone, which
 * is the right place for a line to say and the wrong one for a camera position.
 *
 * Checked here rather than on the run, because a note that is too long should
 * cost nothing to find out about.
 */
function artNote(): string | undefined {
  const given = arg("--art")?.trim();
  if (!given) return undefined;
  if (given.length > ART_LIMIT) {
    console.error(
      `! that --art note is ${given.length} characters. It rides on every frame's ` +
        `prompt, so keep it under ${ART_LIMIT} — anything longer is a brief, and ` +
        `decks/<name>.brief.md is where a brief lives.`,
    );
    process.exit(1);
  }
  return given;
}

/**
 * `--mark <slug> good|bad ["why"]` records what you thought of a frame.
 *
 * The slug is the frame's own name, so it can be read straight off the file
 * you were just looking at, and the run it came from is found for you.
 */
const markTarget = arg("--mark");
if (markTarget) {
  const i = process.argv.indexOf("--mark");
  const verdict = process.argv[i + 2];
  if (verdict !== "good" && verdict !== "bad") {
    console.error(
      'Usage: npm run lite -- --mark <frame-slug> good|bad "why"' + "\n" +
        "  the slug is the image's filename without .png",
    );
    process.exit(1);
  }
  const note = process.argv[i + 3];
  const found = await findFrame(markTarget.replace(/[.]png$/, ""));
  if (!found) {
    console.error(`  ! no frame called "${markTarget}" in any run`);
    process.exit(1);
  }
  const c = found.creative as Record<string, string>;
  const file = await mark({
    stem: found.stem,
    runId: found.runId,
    slug: markTarget.replace(/[.]png$/, ""),
    verdict,
    note: note && !note.startsWith("--") ? note : undefined,
    line: dominantLine(c as never),
    treatment: c["treatment"],
    subject: c["subject"],
    aspect: c["aspect"],
  });
  console.log(
    "\n" + `${verdict === "good" ? "liked" : "rejected"} · ${markTarget} · ${found.stem}`,
  );
  console.log(`  → ${file}`);
  if (!note || note.startsWith("--")) {
    console.log(
      `  ! no reason given. Edit it via /api/brands/${found.stem}/feedback and say why — the verdict alone` + "\n" +
        "    tells the next run almost nothing.",
    );
  }
  process.exit(0);
}

/**
 * `--recompose <run-id|latest>` rebuilds the finished frames from the raw
 * renders kept beside them. No model call, no spend. It is the loop for
 * anything to do with the mark — drop a new logo in, re-place, look, repeat —
 * and, for a brand with no mark, the free way to strip whatever an older run
 * composited on top. It does nothing for the type, which the image model drew
 * into the picture and only a re-render or a `--tweak` can change.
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
    `\n${runId} · ` +
      (assets.logo || assets.logoLight
        ? "re-placing the brand mark"
        : "no mark for this brand — putting each frame back to exactly what the model drew") +
      " · free",
  );
  const { done, skipped } = await recompose({ runId, assets });
  for (const id of done) console.log(`  ✓ images/${id}.png`);
  for (const s of skipped) console.log(`  ! ${s}`);
  process.exit(done.length > 0 ? 0 : 1);
}

const quality = (arg("--quality") ?? "high") as Quality;
if (!isQuality(quality)) {
  console.error(
    `! --quality must be ${QUALITIES.join(", ")} (got "${quality}").`,
  );
  process.exit(1);
}

/** The CLI's own voice. Everything the run reports, printed. */
function print(e: RunEvent): void {
  switch (e.kind) {
    case "phase":
      if (e.phase === "extracting") console.log("\n→ Extracting text…");
      if (e.phase === "thinking") console.log(`\n→ ${e.detail}…`);
      break;
    case "note":
      console.log(`  · ${e.text}`);
      break;
    case "extracted":
      console.log(
        `  ${e.from} · ${e.chars} chars · ~${Math.round(e.chars / 4)} tokens in`,
      );
      break;
    case "campaign": {
      const c = e.campaign;
      console.log(`  "${c.bigIdea}"`);
      console.log(`  ${c.tagline}`);
      for (const cr of c.creatives) {
        console.log(
          `  · ${cr.id} (${cr.aspect}, ${cr.accentHex}) — "${dominantLine(cr) ?? "no type"}" / ${cr.cta}`,
        );
        console.log(`      built as: ${cr.treatment}`);
        console.log(`      without type: ${cr.withoutType}`);
      }
      if (c.gaps.length > 0) {
        console.log(`  gaps the document left open: ${c.gaps.length}`);
      }
      break;
    }
    case "spend":
      console.log(`  ${e.label} spend: ${inr(e.usd)}`);
      break;
    case "rendering":
      console.log(
        `\n→ Rendering ${e.count} images (~${inr(e.estimate)})…`,
      );
      break;
    case "rendered":
      break;
  }
}

/**
 * `--render <run-id|latest>` renders the prompts an `--ideas` run already wrote:
 * no model call, no new run folder, exactly the creatives that were reviewed.
 */
const renderTarget = arg("--render");
if (renderTarget) {
  const runId = await resolveRunId(renderTarget, "campaign");
  try {
    const { saved, failed } = await renderExisting({
      runId,
      quality,
      again: process.argv.includes("--again"),
      only: args("--only"),
      logo: arg("--logo"),
      look: arg("--ref"),
      // Given here it replaces what the run was started with: the prompts are
      // already written, so this is the last thing about the picture that can
      // still be changed without paying to think again.
      artNote: artNote(),
      report: print,
    });
    const final = await runCost(runId);
    console.log(
      `\n✓ ${runId}\n` +
        `  ${runDir(runId)}\\campaign.md\n` +
        `  ${saved.length} image(s) rendered${failed.length > 0 ? `, ${failed.length} failed` : ""}\n` +
        `  total ${inrWithUsd(final.total)}  (claude ${inr(final.claude)} · images ${inr(final.image)})`,
    );
    for (const f of failed) console.log(`  ! ${f}`);
    process.exit(failed.length > 0 ? 1 : 0);
  } catch (err) {
    console.error(`\n! ${err instanceof Error ? err.message : String(err)}`);
    console.error(
      `  --again renders them anyway, --recompose ${runId} re-places the brand` +
        "\n  mark for free.",
    );
    process.exit(1);
  }
}

const file = process.argv[2];
if (!file || file.startsWith("--")) {
  console.error(
    'Usage: npm run lite -- <file.pdf|file.txt|file.md> [--n 2] [--steer "..."] [--art "..."] [--ideas]\n' +
      "  --n      how many image creatives (default 2)\n" +
      "  --steer  a one-off constraint for this run; a standing brief lives in decks/<name>.brief.md\n" +
      "  --art    what the picture shows and how it looks: the only instruction\n" +
      "           that reaches the image model, appended to every frame’s prompt\n" +
      "           word for word. It outranks the scene the writer invents, and it\n" +
      "           cannot change what those words say.\n" +
      "  --ideas  the thinking only — brief, big idea, copy and the full image\n" +
      "           prompt for every frame. Nothing drawn, no pixel spend.\n" +
      "           (--dry is the old name for the same thing)\n" +
      "  --logo   the brand mark to composite, top left (default brand/logo.png)\n" +
      "  --ref    a finished creative whose look every render inherits (default brand/look.png)\n" +
      "  --look-ref <file>  one more picture to read for grade, type weight and\n" +
      "           crop. Repeatable. Its subject is never copied.\n" +
      "  --in-frame <file>  a picture of something that has to BE in the work: a\n" +
      "           pack, a product, a place. Repeatable. Reproduced as it is, not\n" +
      "           redrawn from memory, and the ideas are written knowing about it.\n" +
      `           Each reference is billed in on every frame, about ${inr(REFERENCE_COST)} apiece.` +
      "\n  --render <run-id|latest>     render the prompts an --ideas run wrote —\n" +
      "           no model call, exactly the creatives you reviewed\n" +
      "  --only <frame-slug>  with --render, draw just that frame and leave the\n" +
      "           rest of the set alone. Repeatable. Fixing one word in one frame\n" +
      "           then costs one frame, not the whole set.\n" +
      "  --recompose <run-id|latest>  re-place the brand mark on frames already\n" +
      "           rendered — no model call, no spend\n" +
      '  --mark <frame-slug> good|bad "why"  record what you thought of a frame;\n' +
      "           later runs for that brand read it back\n" +
      "\n  There is a UI for all of this: npm run dev",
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

/**
 * `--ideas` stops after the thinking: the brand brief, the big idea, the obvious
 * ones named and thrown away, the copy for every frame, and the complete image
 * prompt each frame would be drawn from. All of it lands in campaign.md and
 * lite-campaign.json. Nothing is drawn, so the run is billed for the text leg
 * alone — a rupee or two rather than fifty.
 *
 * It is worth having as its own thing because the two legs are not alike. The
 * thinking is the half that cannot be repeated: ask for the ideas again and you
 * get different ones. The pixels are only money. So the ideas come back first
 * and in full, and when a set is worth seeing, `--render <run-id>` draws exactly
 * those prompts later, with no re-roll and no chance of drawing something else.
 *
 * `--dry` was the original name and still works. It said what the run was not
 * doing; this says what it is for.
 */
const ideasOnly =
  process.argv.includes("--ideas") || process.argv.includes("--dry");

const runId = await createRun({
  file,
  mode,
  count,
  steer: arg("--steer"),
  artNote: artNote(),
  ideasOnly,
  quality,
  logo: arg("--logo"),
  look: arg("--ref"),
  references: referenceHandles(),
  // `--look-ref` and `--in-frame` arrive as `path/...` handles, which only a
  // run started here is allowed to read.
  fromCli: true,
});

console.log(
  `\n${path.basename(file)} → run ${runId} · ${mode}${ideasOnly ? "  (ideas only: no pixels)" : ""}`,
);

await executeRun(runId, print);

const status = await readStatus(runId);
const final = await runCost(runId);

if (status?.phase === "failed") {
  console.error(`\n! ${status.error}`);
  process.exit(1);
}

console.log(
  `\n✓ ${runId}\n` +
    `  ${runDir(runId)}\\campaign.md\n` +
    `  ${status?.detail ?? ""}\n` +
    `  total ${inrWithUsd(final.total)}  (claude ${inr(final.claude)} · images ${inr(final.image)})`,
);
if (status?.budgetNote) {
  console.log(
    `\n  ! ${status.budgetNote}\n` +
      `    The ideas are kept. Raise the budget and run:\n` +
      `      npm run lite -- --render ${runId}`,
  );
} else if (ideasOnly) {
  console.log(
    `\n  To draw exactly these, if and when you want them:\n` +
      `    npm run lite -- --render ${runId}`,
  );
}
