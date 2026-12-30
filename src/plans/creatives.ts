import { z } from "zod";
import { MODELS } from "../config.ts";
import { query } from "../db/client.ts";
import { structured } from "../providers/anthropic.ts";
import { blobStore } from "../storage/blob.ts";
import { planCreativeKey, planCreativesPrefix } from "../storage/keys.ts";
import { logSpend } from "./generate.ts";
import type { Asset, Plan } from "./schema.ts";
import { loadPlan } from "./store.ts";

/**
 * The pictures a month's plan asks for: the four-line prompt each one is drawn
 * from, and the draw that was kept.
 *
 * The prompts are written here and nowhere else, because the finding they come
 * from is easy to undo by accident. A short prompt beats a long one: handed
 * four lines the image model writes its own headline, lays the frame out and
 * sets the type, and does all three better than a prompt that dictates them.
 * Every sentence added to a prompt takes a decision away from the model that
 * the model was making well. So this file's whole job is to say little.
 *
 * Drawing is not done here. The board posts the prompt to /plain, the bare
 * route that sends a prompt to the image model untouched, and a kept draw
 * comes back to keepCreative below. Nothing between the prompt and the image
 * model reads or rewrites the prompt — that is the point of the experiment.
 */

/** What the writer is told. Drawn from house/planning.md; see the doctrine there. */
const DOCTRINE = `You write prompts for an image model, one per social-media asset in an
agency's monthly plan. You write nothing else.

A prompt is three or four sentences and its shortness is the point. This is the
bench prompt every one of yours is modelled on, in full:

  A quiet educational image for a urologist's social media post about kidney
  stones. The whole idea is that the thing people are terrified of is far
  smaller than they imagine it. Work out how to show that. Calm and plain, no
  medical drama.

That is the whole prompt. Four moves, in order:

1. What the post is and who it is for — "an educational social post for a
   urologist" — so the model knows the register.
2. The one idea the post has to land, said as an idea and not as a picture.
   Not "a boulder beside a lentil": "the thing you are frightened of is
   smaller than you think".
3. "Work out how to show that", said out loud. This is the move most worth
   copying and it goes in nearly every prompt.
4. One clause of mood. Then stop.

Everything else belongs to the model. It writes the on-frame copy itself and
writes it well: given the prompt above it produced a headline, a boulder beside
a lentil with their measurements under them, and a three-point footer, none of
which was in those four lines. A prompt that dictates the copy gets a worse
picture than one that does not, every time, because specifying crowds out
composing.

So: do not write the headline or any on-frame wording into the prompt. Do not
describe the layout. Name no colours, positions, crops, sizes, typefaces or
composition. Do not list bans — "no text", "no logos" — a ban is specifying by
another name and it is what made the earlier frames dull and empty. The brand's
own material rides along separately as a reference picture and carries the
palette, the type and the portrait better than any sentence about them.

Each asset carries a VISUAL field written by the planner, and most of them
stage the frame for you: "paper-white 4:5, one small teal tick, slightly
off-centre". Read that field for what the picture is about and for whether it
is a picture at all. Do not carry its staging into the prompt. A planner's
frame described back to the image model is the long prompt in disguise, and it
is the thing this is replacing.

Name the client, and the real place, only where the person himself is in the
frame. Some assets are simply him talking to camera: those are portraits and
the prompt should say so plainly.

Invent no fact. No figure, price, interval, timeline or claim that the plan in
front of you does not already give. The idea is the plan's idea, said shorter.

An asset with no picture of its own gets null: a blog, a website task, an
audit, a reel that is filmed rather than drawn, or a post that reuses another
asset's image. Do not invent work. Judge from the asset's own channel and
visual brief.

Write in English, whatever language the plan's own copy is in. The prompt is an
instruction to a model, not a line of the post.`;

const Written = z.object({
  prompts: z
    .array(
      z.object({
        code: z.string().describe("the asset's code, exactly as the plan gives it"),
        prompt: z
          .string()
          .nullable()
          .describe(
            "three or four sentences for the image model, modelled on the bench prompt. " +
              "null when this asset has no picture of its own",
          ),
      }),
    )
    .describe("one entry per asset in the plan, in the plan's own order"),
});

/** One asset's picture, as the board shows it. */
export type Creative = {
  code: string;
  label: string;
  title: string;
  platform: string;
  /** The asset's VISUAL field: the designer's record, shown for comparison. */
  visual: string;
  /** The four lines sent to the image model, or null when it has no picture. */
  prompt: string | null;
  /** Whether a draw has been kept against this asset. */
  kept: boolean;
};

function visualOf(a: Asset): string {
  const f = a.fields.find((x) => x.label.toLowerCase() === "visual");
  return f?.text ?? "";
}

/** What the model is shown: the month's idea, then each asset in its own words. */
function brief(plan: Plan): string {
  const lines: string[] = [
    `Client: ${plan.client.name} — ${plan.client.descriptor}`,
    `Month: ${plan.period.start} to ${plan.period.end}`,
    `Campaign: ${plan.campaign.line} — ${plan.campaign.focus}`,
    `Headline: ${plan.creative.headline} / ${plan.creative.subline}`,
    `The month's idea: ${plan.creative.body}`,
    "",
    "The assets:",
  ];
  for (const a of plan.assets) {
    lines.push(
      "",
      `[${a.code}] ${a.label} — ${a.title}`,
      `  Channel: ${a.platform}`,
      ...a.fields.map((f) => `  ${f.label}: ${f.text}`),
    );
  }
  return lines.join("\n");
}

/**
 * Write a four-line prompt for every asset that has a picture, and keep them.
 *
 * One call for the whole month, so the twelve prompts are written knowing about
 * each other and do not all land on the same idea. Saved straight into the plan
 * document, leaving the verdict and updated_at alone: a prompt is not a change
 * to the plan the account lead approved, and writing one must not quietly
 * un-approve a month or make its PDF look stale.
 */
export async function writePrompts(client: string, key: string): Promise<Creative[]> {
  const plan = await loadPlan(client, key);

  const { data, usage } = await structured({
    schema: Written,
    model: MODELS.worker,
    effort: "medium",
    maxTokens: 16_000,
    system: [{ text: DOCTRINE, cache: true }],
    content: brief(plan),
  });

  const byCode = new Map(data.prompts.map((p) => [p.code, p.prompt?.trim() || null]));
  const next: Plan = {
    ...plan,
    assets: plan.assets.map((a) =>
      byCode.has(a.code) ? { ...a, imagePrompt: byCode.get(a.code) ?? null } : a,
    ),
  };

  // Deliberately not savePlan(): that clears the verdict and bumps updated_at.
  await query(`UPDATE plans SET doc = $3 WHERE client = $1 AND key = $2`, [
    client,
    key,
    JSON.stringify(next),
  ]);
  await logSpend(client, key, "image prompts", MODELS.worker, usage);

  return withKept(client, key, next);
}

/** The month's pictures as they stand, without writing anything. */
export async function readCreatives(client: string, key: string): Promise<Creative[]> {
  return withKept(client, key, await loadPlan(client, key));
}

async function withKept(client: string, key: string, plan: Plan): Promise<Creative[]> {
  const kept = await keptCodes(client, key);
  return plan.assets.map((a) => ({
    code: a.code,
    label: a.label,
    title: a.title,
    platform: a.platform,
    visual: visualOf(a),
    prompt: a.imagePrompt,
    kept: kept.has(a.code),
  }));
}

/** Which assets have a kept draw, read from the store rather than a column. */
export async function keptCodes(client: string, key: string): Promise<Set<string>> {
  const prefix = planCreativesPrefix(client, key);
  const objects = await (await blobStore()).list(prefix).catch(() => []);
  return new Set(
    objects
      .map((o) => o.key.slice(prefix.length))
      .filter((n) => n.endsWith(".png"))
      .map((n) => n.slice(0, -4)),
  );
}

/** Keep one draw against an asset. Replaces whatever was kept there before. */
export async function keepCreative(
  client: string,
  key: string,
  code: string,
  png: Buffer,
): Promise<string> {
  const blob = planCreativeKey(client, key, code);
  await (await blobStore()).put(blob, png, {
    contentType: "image/png",
    cacheControl: "no-store",
  });
  return blob;
}

/** Throw the kept draw away. Silent when there was none. */
export async function dropCreative(client: string, key: string, code: string): Promise<void> {
  await (await blobStore()).delete(planCreativeKey(client, key, code));
}

/** The kept draw's bytes, or null. */
export async function readCreative(
  client: string,
  key: string,
  code: string,
): Promise<Buffer | null> {
  return (await blobStore()).get(planCreativeKey(client, key, code));
}
