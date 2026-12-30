import { z } from "zod";
import { MODELS } from "../config.ts";
import { query } from "../db/client.ts";
import { structured } from "../providers/anthropic.ts";
import { blobStore } from "../storage/blob.ts";
import { brandKey, contentTypeOf, planCreativeKey, planCreativesPrefix } from "../storage/keys.ts";
import { logSpend } from "./generate.ts";
import { BRAND_SLOTS } from "./brand-slots.ts";
import type { Asset, Plan } from "./schema.ts";
import { readSources, saveSources } from "./sources.ts";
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

/**
 * What a draw needs: the prompts, and the brand material they assume.
 *
 * These travel together on purpose. A prompt is short because the brand rides
 * along as a reference picture, and for a while the two halves of that bargain
 * were decided in different places — the writer left the logo out of the
 * prompt, and a separate widget in the browser decided what to attach, which
 * was nothing. Neither half knew the other had failed, so every client drew
 * confident frames wearing invented logos. One response now carries both, so
 * no surface can read the prompts without being handed what they rely on.
 */
export type CreativeBoard = { creatives: Creative[]; brand: BrandPicture[] };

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

You are told which of the brand's own pictures will be attached to the draw.
Read that list before you write a word, because it decides what you may leave
out. Where a logo is attached, never describe it: the model copies it from the
picture and invents one from any sentence about it. Where a cast is attached,
the figures' looks are carried for you; name them and say what they are doing,
nothing more.

Where the list is empty, the bargain this whole approach rests on is off. Say
the client's name and what kind of place it is, so at least the name on the
frame is right, and let the model find the rest. Still do not describe a logo
or invent a mark — a wrong logo drawn confidently is worse than none.

The plan also sets rules for the month, and they are not all of one kind.
Two kinds belong in a prompt:

- A figure that recurs. If the brand's pictures are led by named characters,
  name them and say what each is doing. A reference picture carries their
  faces; only the prompt can say they are in this one at all.
- A limit on what may be shown — no photography, no patients, no named
  condition. Say it in a short clause. This is not the ban-list warned about
  below: a brand that may not show patients and does is in breach, not merely
  off-brand, and one clause is cheaper than a frame that cannot be posted.

The rest stay out, for the usual reason: palette, hex codes, type, the layout
of the card, the wording of a closing line and any disclosure block. The
reference picture carries all of it, and an image model given the reference
sets them better than a sentence can.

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

/**
 * A picture the brand already owns, to ride along with every draw.
 *
 * `name` is "{stem}/{file}", because one plan client can draw on more than
 * one studio stem and the file name alone would not say which.
 */
export type BrandPicture = { name: string; label: string; bytes: number };

/** Only plain picture files, and only straight inside the brand's folder. */
const PICTURE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(png|jpe?g|webp)$/;

/**
 * Which of a brand's pictures matter most to a draw, best first.
 *
 * The logo leads because it is the one thing the image model cannot invent
 * and cannot be told: handed four lines and no logo it draws a plausible one,
 * which is worse than none. Then the cast, so recurring figures stay the same
 * people month to month, then the look plate for palette and type.
 *
 * One of each kind before a second of any: only three or four pictures reach
 * the image model, and a folder holding "logo.png", "logo light.png",
 * "look.png" and "look source.png" was spending two of those slots on logos
 * and then handing over the source file instead of the look plate. Within a
 * kind the plain name wins, since "look.png" is the plate and "look
 * source.png" is what it was cut from.
 */
const RANK = ["logo", "cast", "look"];
const rank = (file: string) => {
  const i = RANK.findIndex((r) => file.toLowerCase().startsWith(r));
  return i === -1 ? RANK.length : i;
};

/** Best of each kind, in RANK order, then the second of each, and so on. */
function bestFirst(found: BrandPicture[]): BrandPicture[] {
  const byKind = new Map<number, BrandPicture[]>();
  for (const p of [...found].sort(
    (a, b) => file(a.name).length - file(b.name).length || a.name.localeCompare(b.name),
  )) {
    const k = rank(file(p.name));
    byKind.set(k, [...(byKind.get(k) ?? []), p]);
  }

  const kinds = [...byKind.keys()].sort((a, b) => a - b);
  const out: BrandPicture[] = [];
  for (let round = 0; out.length < found.length; round++) {
    for (const k of kinds) {
      const one = byKind.get(k)?.[round];
      if (one) out.push(one);
    }
  }
  return out;
}

/**
 * The brand material this client already has in the store.
 *
 * The plan names its studio stems in plan_clients.sources; the pictures live
 * under brands/{stem}/. Only the folder's own files, never references/ or the
 * thumbnails under it — those are a picker's business, not a draw's.
 *
 * `skipped` is the stems it could not even ask about. One client's studio
 * names "Lex", which brandKey refuses, and a stem it refuses used to throw
 * past this function and fail the whole listing — leaving a client with real
 * pictures looking exactly like one with none. A bad stem now costs that stem
 * only, and is reported rather than swallowed, because "we cannot address
 * that folder" and "this client has no logo" want different answers from
 * whoever reads it.
 */
export async function brandStudio(
  client: string,
): Promise<{ pictures: BrandPicture[]; skipped: string[] }> {
  const { studio } = await readSources(client);
  const store = await blobStore();
  const found: BrandPicture[] = [];
  const skipped: string[] = [];

  for (const stem of studio) {
    let prefix: string;
    try {
      prefix = brandKey(stem);
    } catch {
      skipped.push(stem);
      continue;
    }
    for (const o of await store.list(prefix).catch(() => [])) {
      const file = o.key.slice(prefix.length);
      if (file.includes("/") || !PICTURE.test(file)) continue;
      found.push({
        name: `${stem}/${file}`,
        label: label(file),
        bytes: o.size,
      });
    }
  }

  return { pictures: bestFirst(found), skipped };
}

/** Just the pictures, for callers with nothing to say about a bad stem. */
export async function brandPictures(client: string): Promise<BrandPicture[]> {
  return (await brandStudio(client)).pictures;
}

const file = (name: string) => name.slice(name.indexOf("/") + 1);

/** What a picture is called on screen: its file name, without the plumbing. */
const label = (file: string) =>
  file
    .replace(/\.[^.]+$/, "")
    .replace(/[-_]/g, " ")
    .trim();

/** The bytes behind one brand picture, or null. Validates the name itself. */
export async function readBrandPicture(
  client: string,
  name: string,
): Promise<{ bytes: Buffer; type: string } | null> {
  // Checked against what this client actually has rather than parsed and
  // trusted: a name off the wire never reaches a key it was not listed under.
  const known = await brandPictures(client);
  if (!known.some((p) => p.name === name)) return null;

  const cut = name.indexOf("/");
  const bytes = await (await blobStore()).get(brandKey(name.slice(0, cut), name.slice(cut + 1)));
  return bytes ? { bytes, type: contentTypeOf(name) } : null;
}

/**
 * The kinds of brand picture a draw knows what to do with.
 *
 * The same three the ranking reads, plus "other" for everything else. The
 * kind is not decoration: a picture is named after it, and the name is the
 * only thing bestFirst and the writer's brief have to go on. Letting people
 * upload "WhatsApp Image 2026-12-30.png" and calling it a logo would put the
 * ranking back where it was — spending the slots in upload order.
 */
export const BRAND_KINDS = ["logo", "cast", "look", "other"] as const;
export type BrandKind = (typeof BRAND_KINDS)[number];

/** The same ceiling /plain puts on one reference picture. */
export const BRAND_MAX_BYTES = 10 * 1024 * 1024;

const EXTENSION = /\.(png|jpe?g|webp)$/i;

/**
 * Which folder this client's own uploads go into, making one if it has none.
 *
 * Reading the brand was never the problem; having nowhere to put one was.
 * Five clients name no studio folder at all and one names "Lex", which the
 * store cannot address, so for them "upload a logo" had no destination and
 * every draw went out bare. A client key is a valid stem by construction —
 * CLIENT is a subset of STEM — so the client's own key is the folder, and it
 * is written into the roster rather than guessed at again on the next read.
 */
export async function brandStem(client: string): Promise<string> {
  const sources = await readSources(client);
  for (const stem of sources.studio) {
    try {
      brandKey(stem);
      return stem;
    } catch {
      // Named but unaddressable. Not this client's upload folder.
    }
  }

  brandKey(client);
  await saveSources(client, { ...sources, studio: [...sources.studio, client] });
  return client;
}

/**
 * The name a picture is filed under: its kind, so the ranking can read it.
 *
 * A second logo becomes "logo-2.png" rather than overwriting the first, and
 * bestFirst takes the plain name ahead of it. "other" keeps the uploader's
 * own name, cleaned, because there is nothing better to call it.
 */
function pictureName(kind: BrandKind, filename: string, taken: Set<string>): string {
  const ext = (EXTENSION.exec(filename)?.[1] ?? "png").toLowerCase();
  const base =
    kind === "other"
      ? filename
          .split(/[\\/]/)
          .pop()!
          .replace(EXTENSION, "")
          .replace(/[^A-Za-z0-9._-]+/g, "-")
          .replace(/^[^A-Za-z0-9]+/, "")
          .slice(0, 48) || "picture"
      : kind;

  for (let n = 1; ; n++) {
    const name = `${n === 1 ? base : `${base}-${n}`}.${ext}`;
    if (PICTURE.test(name) && !taken.has(name.toLowerCase())) return name;
  }
}

/**
 * Put one picture in this client's brand folder, where every draw will find it.
 *
 * Deliberately the same folder brandStudio lists rather than a second store
 * beside it. The attaching, the ranking and the writer's brief all read one
 * place, and a picture uploaded here is attached to the next draw without
 * anything else being told about it.
 */
export async function addBrandPicture(
  client: string,
  kind: BrandKind,
  filename: string,
  bytes: Buffer,
  type: string,
): Promise<BrandPicture> {
  if (bytes.byteLength > BRAND_MAX_BYTES) throw new Error("That picture is over 10 MB.");
  if (!EXTENSION.test(filename)) throw new Error("Only PNG, JPEG and WebP pictures.");

  const stem = await brandStem(client);
  const prefix = brandKey(stem);
  const store = await blobStore();
  const taken = new Set(
    (await store.list(prefix).catch(() => [])).map((o) => o.key.slice(prefix.length).toLowerCase()),
  );

  const name = pictureName(kind, filename, taken);
  await store.put(brandKey(stem, name), bytes, {
    contentType: type.startsWith("image/") ? type : contentTypeOf(name),
  });

  return {
    name: `${stem}/${name}`,
    label: label(name),
    bytes: bytes.byteLength,
  };
}

/** Take one back out. Checked against what this client has, like the read is. */
export async function removeBrandPicture(client: string, name: string): Promise<boolean> {
  const known = await brandPictures(client);
  if (!known.some((p) => p.name === name)) return false;

  const cut = name.indexOf("/");
  await (await blobStore()).delete(brandKey(name.slice(0, cut), name.slice(cut + 1)));
  return true;
}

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
function brief(plan: Plan, all: BrandPicture[]): string {
  // Only what the draw will actually carry. The list is ranked, the panel
  // attaches the first BRAND_SLOTS of it, and a writer told about a fifth
  // picture leaves out something that is not in fact coming along.
  const brand = all.slice(0, BRAND_SLOTS);
  const lines: string[] = [
    `Client: ${plan.client.name} — ${plan.client.descriptor}`,
    `Month: ${plan.period.start} to ${plan.period.end}`,
    `Campaign: ${plan.campaign.line} — ${plan.campaign.focus}`,
    `Headline: ${plan.creative.headline} / ${plan.creative.subline}`,
    `The month's idea: ${plan.creative.body}`,
    "",
    brand.length > 0
      ? `Riding along with every draw, as reference pictures: ${brand
          .map((b) => b.label)
          .join(", ")}. Do not describe what these carry.`
      : "No brand picture will be attached to these draws: this client has none in the studio. " +
        "Write accordingly — name the client plainly, and do not describe or invent a logo.",
  ];

  // The rules are where a brand says who recurs in its pictures and what it
  // may not show. Leaving them out is how a clinic with two named figures and
  // a no-photography rule got a frame full of stock patients.
  if (plan.creative.rules.length > 0) {
    lines.push("", "The month's rules, as the plan sets them:");
    for (const r of plan.creative.rules) lines.push(`  ${r.label}: ${r.text}`);
  }

  lines.push("", "The assets:");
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
export async function writePrompts(client: string, key: string): Promise<CreativeBoard> {
  const [plan, brand] = await Promise.all([loadPlan(client, key), brandPictures(client)]);

  const { data, usage } = await structured({
    schema: Written,
    model: MODELS.worker,
    effort: "medium",
    maxTokens: 16_000,
    system: [{ text: DOCTRINE, cache: true }],
    content: brief(plan, brand),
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

  return { creatives: await withKept(client, key, next), brand };
}

/** The month's pictures as they stand, without writing anything. */
export async function readCreatives(client: string, key: string): Promise<CreativeBoard> {
  const [plan, brand] = await Promise.all([loadPlan(client, key), brandPictures(client)]);
  return { creatives: await withKept(client, key, plan), brand };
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
