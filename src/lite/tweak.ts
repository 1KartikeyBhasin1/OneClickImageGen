import {
  appendFile,
  readdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { editImage } from "../providers/openai-image.ts";
import {
  assertRenderBudget,
  record,
  runCost,
  runDir,
  saveBinary,
  stemFromRunId,
} from "../run/store.ts";
import { MODELS } from "../config.ts";
import { overBudgetTweak } from "./cost.ts";
import { applyLockup, loadBrandAssets } from "./lockup.ts";
import type { LiteCreative, Quality } from "./pipeline.ts";
import { loadCampaign } from "./run.ts";

/**
 * Change one frame that has already been drawn, from a sentence.
 *
 * The gap this fills: a frame comes back right in every way except one — a
 * word misspelled in the lettering, a sky too bright behind the type, a second
 * object nobody asked for. Until now the only answer was to draw the whole set
 * again, at full price, and get a different set, because the model does not
 * reproduce a frame twice. So the one fixable thing cost six new pictures and
 * usually lost the five that were already right.
 *
 * Two rules make this safe to use:
 *
 * 1. **The change is made to the raw frame, never the finished one.** The
 *    brand mark is composited by `applyLockup`, not drawn, and handing the
 *    model a frame that already has it back is how you get a hand-drawn
 *    forgery of the logo. So the edit goes to
 *    `images/raw/<id>.png` and the lockup is re-applied afterwards — the same
 *    arrangement `recompose` relies on.
 * 2. **Nothing is overwritten without being kept.** The outgoing raw frame is
 *    renamed to `<id>.v<n>.png` before the new one lands, so a change that
 *    made things worse is one `revertFrame` away rather than a re-render.
 */

/** Long enough for a sentence about one change, short enough to stay one. */
export const TWEAK_LIMIT = 500;

export type TweakRecord = {
  at: string;
  /** The creative's id, which is also the frame's filename. */
  slug: string;
  note: string;
  /** Which version of the frame this change produced. The first render is 1. */
  version: number;
  costUsd: number;
  quality: Quality;
};

function tweakLog(runId: string): string {
  return path.join(runDir(runId), "tweaks.jsonl");
}

/**
 * Every change asked for on this run, oldest first.
 *
 * Read by the run page so the notes already sent are visible under the frame:
 * the second most likely thing after a change is the same change again, worded
 * differently, and that is a thing to see rather than pay for twice.
 */
export async function listTweaks(runId: string): Promise<TweakRecord[]> {
  try {
    const raw = await readFile(tweakLog(runId), "utf8");
    return raw
      .split("\n")
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as TweakRecord);
  } catch {
    return [];
  }
}

/** The versions of a frame kept on disk: `[1, 2]` means two are recoverable. */
async function keptVersions(runId: string, slug: string): Promise<number[]> {
  const files = await readdir(path.join(runDir(runId), "images", "raw")).catch(
    () => [] as string[],
  );
  const re = new RegExp(`^${slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.v(\\d+)\\.png$`);
  return files
    .map((f) => re.exec(f)?.[1])
    .filter((n): n is string => Boolean(n))
    .map(Number)
    .sort((a, b) => a - b);
}

/**
 * What to say to the model.
 *
 * Everything here other than the note itself exists to stop the model doing
 * more than it was asked. An image edit is not a patch — the whole frame comes
 * back redrawn — so the prompt has to name what must not move, and it has to
 * name the words, because lettering is the first thing a redraw reinvents.
 *
 * The copy comes off the saved campaign rather than out of the picture, which
 * is what makes "fix the spelling" work: the frame is wrong and the campaign is
 * right, so the correct string is simply stated.
 */
function tweakPrompt(c: LiteCreative, note: string, hasMark: boolean): string {
  // Whatever this particular frame says — one line or eight, or nothing.
  const words = c.words.map((w) => w.text.trim()).filter((w) => w.length > 0);

  return [
    "This is a finished advertising frame. Make one change to it and change nothing else.",

    `THE CHANGE: ${note}`,

    "Everything the change does not name stays exactly as it is: the same " +
      "composition and crop, the same subject in the same position at the same " +
      "scale, the same light and shadow, the same colours, the same typeface, " +
      "type size, weight and placement for every word. Do not re-stage, " +
      "re-light, tidy, improve or re-interpret the picture. This is a " +
      "correction to one thing, not another attempt at the brief.",

    words.length > 0
      ? `The words in the frame are, exactly: ${words
          .map((w) => `"${w}"`)
          .join(" and ")}. Unless the change above says otherwise they must ` +
        "read exactly that, spelled exactly that way, with no other words, " +
        "letters or numbers anywhere in the frame."
      : "No words, letters or numbers appear anywhere in the frame.",

    hasMark
      ? "Keep the top 15% of the frame clear of lettering, as it is now: the " +
        "brand's own mark is composited into that corner afterwards, over " +
        "whatever is there. Draw no logo, signature, watermark or border " +
        "anywhere in the frame."
      : "Draw no logo, signature, watermark or border anywhere in the frame.",
  ].join("\n\n");
}

/**
 * Make the change, re-place the mark, and bill it.
 *
 * Awaited by its caller rather than fired off like a render: it is one image
 * call on one frame, the person is looking at that frame, and a change you
 * cannot see land is indistinguishable from one that did not happen.
 */
export async function tweakFrame(opts: {
  runId: string;
  /** The creative's id. */
  slug: string;
  note: string;
  quality: Quality;
}): Promise<{
  slug: string;
  version: number;
  costUsd: number;
  /** The run's total after this change, so the page's money line stays true. */
  total: number;
  /** Anything the lockup had to work around, said once. */
  notes: string[];
  record: TweakRecord;
}> {
  const { runId, slug } = opts;
  const note = opts.note.trim();

  if (note.length === 0) throw new Error("Say what to change.");
  if (note.length > TWEAK_LIMIT) {
    throw new Error(
      `That note is ${note.length} characters. A change to one frame should fit ` +
        `in ${TWEAK_LIMIT} — anything longer is a new frame, not a correction.`,
    );
  }

  const campaign = await loadCampaign(runId);
  const creative = campaign.creatives.find((c) => c.id === slug);
  if (!creative) {
    throw new Error(`This run has no frame called ${slug}.`);
  }

  const dir = runDir(runId);
  const current = path.join(dir, "images", "raw", `${slug}.png`);
  let png: Buffer;
  try {
    png = await readFile(current);
  } catch {
    throw new Error(
      `No raw copy of ${slug} was kept, so there is nothing safe to change: ` +
        "editing the finished frame would have the model redraw the brand mark. " +
        "Draw this run again to get one.",
    );
  }

  // Both guards, in the order that costs least to be wrong about: the hard
  // per-run render cap first, then the money.
  await assertRenderBudget(runId);
  const spent = await runCost(runId);
  const over = overBudgetTweak({ spent: spent.total, quality: opts.quality });
  if (over) throw new Error(over);

  // Loaded before the call rather than after it: whether a corner is spoken
  // for is part of what the model is being told, and a file on disk says.
  const assets = await loadBrandAssets({ brand: stemFromRunId(runId) });
  const hasMark = Boolean(assets.logo || assets.logoLight);

  const result = await editImage({
    image: png,
    prompt: tweakPrompt(creative, note, hasMark),
    aspect: creative.aspect,
    model: MODELS.imageHero,
    quality: opts.quality,
  });

  // The outgoing frame is kept before the new one is written, and the version
  // numbers count renders: the first draw is 1, so the first change makes 2.
  const kept = await keptVersions(runId, slug);
  const outgoing = (kept.at(-1) ?? 0) + 1;
  const version = outgoing + 1;
  await rename(current, path.join(dir, "images", "raw", `${slug}.v${outgoing}.png`));
  await saveBinary(runId, `images/raw/${slug}.png`, result.png);

  const lock = await applyLockup({
    png: result.png,
    logo: assets.logo,
    logoLight: assets.logoLight,
  });
  await saveBinary(runId, `images/${slug}.png`, lock.png);

  await record(runId, {
    stage: "lite-tweak",
    kind: "image",
    model: result.model,
    costUsd: result.costUsd,
    detail: `${slug} · v${version} · ${opts.quality} · ${note}`,
  });

  const entry: TweakRecord = {
    at: new Date().toISOString(),
    slug,
    note,
    version,
    costUsd: result.costUsd,
    quality: opts.quality,
  };
  await appendFile(tweakLog(runId), `${JSON.stringify(entry)}\n`, "utf8");

  return {
    slug,
    version,
    costUsd: result.costUsd,
    total: spent.total + result.costUsd,
    notes: [...assets.notes, ...lock.notes],
    record: entry,
  };
}

/**
 * Put the previous version of a frame back, free.
 *
 * The other half of keeping the old raw copy. A change that went wrong is the
 * normal case — the model is being asked to leave a picture alone, which is
 * not what it is for — and the way out of it must not be another image call.
 */
export async function revertFrame(opts: {
  runId: string;
  slug: string;
}): Promise<{ slug: string; version: number; notes: string[] }> {
  const { runId, slug } = opts;
  const campaign = await loadCampaign(runId);
  const creative = campaign.creatives.find((c) => c.id === slug);
  if (!creative) throw new Error(`This run has no frame called ${slug}.`);

  const kept = await keptVersions(runId, slug);
  const back = kept.at(-1);
  if (back === undefined) {
    throw new Error(`${slug} has not been changed, so there is nothing to undo.`);
  }

  const dir = path.join(runDir(runId), "images", "raw");
  const png = await readFile(path.join(dir, `${slug}.v${back}.png`));
  await saveBinary(runId, `images/raw/${slug}.png`, png);
  // The archive it came from goes, so undoing twice walks two changes back
  // instead of handing back the same picture.
  await unlink(path.join(dir, `${slug}.v${back}.png`));

  // `tweaks.jsonl` says what has been asked of each frame and is still true,
  // so the undone change comes out of it. The money is not rewritten: the
  // ledger keeps both the charge and this free line, because it was spent.
  const log = await listTweaks(runId);
  const last = log.map((t) => t.slug).lastIndexOf(slug);
  if (last >= 0) {
    const left = log.filter((_, i) => i !== last);
    await writeFile(
      tweakLog(runId),
      left.map((t) => `${JSON.stringify(t)}
`).join(""),
      "utf8",
    );
  }

  const assets = await loadBrandAssets({ brand: stemFromRunId(runId) });
  const lock = await applyLockup({
    png,
    logo: assets.logo,
    logoLight: assets.logoLight,
  });
  await saveBinary(runId, `images/${slug}.png`, lock.png);

  await record(runId, {
    stage: "lite-tweak",
    kind: "note",
    model: "-",
    costUsd: 0,
    detail: `${slug} · back to v${back} · no charge`,
  });

  return { slug, version: back, notes: [...assets.notes, ...lock.notes] };
}
