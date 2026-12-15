import { readdir, readFile } from "node:fs/promises";
import { verdictsBlock } from "./verdicts.ts";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { artDirection, loadModes } from "./house.ts";
import { ASPECT_PLAN, MODELS, RUNS_DIR, type Aspect } from "../config.ts";
import { structured } from "../providers/anthropic.ts";
import { renderImage } from "../providers/openai-image.ts";
import { allReferences, applyLockup, type BrandAssets } from "./lockup.ts";
import { inr } from "./money.ts";
import { forThinking, type Reference } from "./references.ts";
import { record, saveBinary, saveJson, saveText } from "../run/store.ts";

/**
 * The lite path: document in, postable image creatives out, one Claude call in
 * between.
 *
 * The full pipeline is eleven stages, Opus at xhigh, a guardian review loop and
 * a repair pass. It produces better work and it costs $5-15. This path exists
 * because most of the time you want to see whether the idea is any good before
 * you pay for the idea to be made properly.
 *
 * Three decisions carry the cost down by roughly fiftyfold:
 *   1. Sonnet, not Opus, at effort `low` — thinking tokens are the dominant
 *      cost term in the full pipeline, and they are billed as output.
 *   2. The PDF arrives as an extracted text layer, not a native document
 *      block: ~1.3k input tokens instead of ~39k.
 *   3. One call does brief, idea and prompts together, so the brand material
 *      is sent once rather than once per stage.
 *
 * **The type is set by the image model, not composited.** gpt-image-2.6 draws
 * typography as part of the picture, so the copy is specified inside the image
 * prompt — exact words, position, relative size, serif or sans — and comes back
 * as one integrated frame. Nothing is drawn on top afterwards.
 *
 * What that buys: type that sits in the scene's own light, wraps around the
 * subject, and looks designed rather than stamped on. What it costs: the words
 * are pixels, so a misspelling means a re-render, and the only reliable control
 * is to keep the word count low and the instructions exact. The copy fields are
 * still returned separately so you can read what was asked for and check it
 * against what came back.
 *
 * It is deliberately missing the guardian review loop and the vision QA pass.
 * Nothing here checks the output against the brand's mandatories, so read what
 * it gives you before you publish it.
 */

const ASPECTS = ["1:1", "4:5", "9:16", "16:9"] as const;
const HEX = /^#[0-9a-fA-F]{6}$/;

export const LiteCreative = z.object({
  id: z.string().describe("kebab-case, derived from the concept"),
  concept: z
    .string()
    .describe("one sentence: what this creative does and why it works"),
  treatment: z
    .string()
    .describe(
      "three to six words naming how this frame is BUILT — its construction and " +
        "typographic system, never its subject. \"Type fills the frame\", " +
        "\"flat colour ground, one object\", \"page shot from above\", " +
        "\"small line, huge picture\", \"words painted in the scene\". No two " +
        "creatives in a set may be built the same way",
    ),
  withoutType: z
    .string()
    .describe(
      "cover every word in this frame: say what is left and what it tells the " +
        "viewer. If the honest answer is a surface, a colour, a prop or a pretty " +
        "photograph of nothing, the creative has failed and the picture must " +
        "change. Name what has happened in the frame",
    ),
  words: z
    .array(
      z.object({
        text: z
          .string()
          .describe("the words themselves, exactly as they are drawn, punctuation and all"),
        role: z
          .string()
          .describe(
            "what this piece of type is doing in THIS frame, in your own words: " +
              "'the line that stops the scroll', 'four words in the margin', " +
              "'what the form actually asks', 'the only sentence in the frame'. " +
              "Not a slot name",
          ),
      }),
    )
    .describe(
      "every word drawn in this frame, in reading order. THERE IS NO REQUIRED " +
        "SHAPE: no headline field, no line beneath it, no sign-off, no minimum and " +
        "no maximum. One element or ten. A single word at the scale of the frame, " +
        "a paragraph somebody has to stop and read, a label on an object, a line " +
        "of handwriting, a sentence broken across the picture, or an empty list " +
        "when the frame is strongest with no type at all. Decide what THIS idea " +
        "needs, and do not reach for the same arrangement as the frame before it. " +
        "Whatever is here is quoted in imagePrompt as well",
    ),
  cta: z
    .string()
    .describe(
      "one action, two or three words: the verb this brand wants plus what it acts " +
        'on — "Book a survey", never a bare "Book". Not a slogan',
    ),
  caption: z.string().describe("the post caption, ready to paste"),
  accentHex: z
    .string()
    .regex(HEX)
    .describe(
      "the single accent for this creative, from the brand's palette. Where it " +
        "goes — a word, a rule, an object, the ground, or nowhere at all — is " +
        "yours to decide in imagePrompt",
    ),
  subject: z
    .string()
    .describe(
      "two or three words naming the one thing the camera is looking at in this " +
        "frame. No two creatives in the set may name the same thing — not the same " +
        "object at a different distance, not the same object in another colour",
    ),
  aspect: z.enum(ASPECTS),
  imagePrompt: z
    .string()
    .describe(
      "the complete prompt, including the typography. Every word that must appear " +
        "in the frame is quoted in it, with its position, size and face.",
    ),
});

export const LiteCampaign = z.object({
  brand: z.object({
    name: z.string(),
    whatTheyDo: z.string(),
    audience: z.string(),
    voice: z.string(),
    palette: z
      .array(
        z.object({
          hex: z.string().regex(HEX),
          role: z.string().describe("e.g. paper, text, accent, background"),
        }),
      )
      .describe(
        "colours the document actually states; empty if it states none",
      ),
  }),
  bigIdea: z.string(),
  tagline: z.string(),
  rejected: z
    .array(z.string())
    .min(3)
    .describe(
      "the three most obvious images for this category — the ones any competitor " +
        "would reach for first, and the ones you thought of first — named plainly " +
        "and thrown away. None of them may appear in the creatives",
    ),
  gaps: z
    .array(z.string())
    .describe(
      "anything a creative team would need that the document does not say",
    ),
  creatives: z.array(LiteCreative),
});
export type LiteCampaign = z.output<typeof LiteCampaign>;
export type LiteCreative = z.output<typeof LiteCreative>;

/**
 * The register. The pipeline asks for one rather than assuming, because "make it
 * clever" and "keep it straight" are different jobs and a default of either is
 * wrong half the time.
 *
 * Note on temperature: there isn't one. `claude-sonnet-5-5` returns a 400 on a
 * non-default `temperature`, `top_p` or `top_k`, and from API version
 * 2026-10-21 so does every other model — adaptive thinking replaced the
 * sampling knobs. Range comes from the effort level and from house/, which is
 * the better lever anyway: temperature buys you noise, while a brief that
 * demands six territories and kills five buys you range.
 */
export type Mode = string;




/**
 * The prompt is the only thing the image model sees. A copy line that never made
 * it in there is a line that will not be in the frame, so this catches the
 * failure before it costs a render rather than after.
 */
/**
 * Two frames of the same prop at two distances is one idea, shot twice. The
 * prompt already forbids it and the model still did it — a stake with cloth tied
 * to it, wide and then close — so the subject is now a field the model has to
 * name, and naming it out loud is most of the fix. This only reports: swapping a
 * subject after the fact would leave the rest of the art direction describing
 * something that is no longer in the frame.
 */
function sharedSubjects(creatives: LiteCreative[]): string[] {
  const clashes: string[] = [];
  // Two frames can collide two ways: same thing photographed, or same thing
  // photographed differently but built identically. The second is the one that
  // makes a set look like a template, so it is checked the same way.
  for (const field of ["subject", "treatment"] as const) {
    const seen = new Map<string, string>();
    for (const c of creatives) {
      // Compare on content words, so "wooden stake" and "a stake, close" collide.
      const key = c[field]
        .toLowerCase()
        .replace(/[^a-z ]/g, " ")
        .split(/\s+/)
        .filter(
          (w) => w.length > 3 && !["with", "that", "into", "from"].includes(w),
        )
        .sort()
        .join(" ");
      const prior = seen.get(key);
      if (prior) {
        clashes.push(
          field === "subject"
            ? `${prior} and ${c.id} are both "${c.subject}"`
            : `${prior} and ${c.id} are both built as "${c.treatment}"`,
        );
      } else seen.set(key, c.id);
    }
  }
  return clashes;
}

/**
 * Why the same frame kept coming back.
 *
 * Twelve runs off this deck produced the headline "Is there water under this
 * land?" seven times, and a wooden stake in a dry field in four of five
 * landowner frames. Nothing was broken: every run started from the same
 * document with the same prompt and no knowledge that it had ever run before,
 * so it re-derived the same obvious answer every time. The six-territories
 * instruction cannot help, because the model is not choosing badly among six —
 * it is generating the same six.
 *
 * So the run is told what it has already made. This is the cheapest fix in the
 * pipeline: it reads from disk, costs no tokens beyond the list itself, and
 * turns a stateless call into one that has to move.
 */
async function priorWork(sourceStem: string): Promise<{
  lines: string[];
  subjects: string[];
  treatments: string[];
  ideas: string[];
}> {
  const lines = new Set<string>();
  const subjects = new Set<string>();
  const treatments = new Set<string>();
  const ideas = new Set<string>();
  try {
    const dirs = await readdir(RUNS_DIR, { withFileTypes: true });
    const mine = dirs
      .filter((d) => d.isDirectory() && d.name.endsWith(`-${sourceStem}-lite`))
      .map((d) => d.name)
      // Newest first: recent work is what the model must get away from.
      .sort()
      .reverse()
      .slice(0, 25);
    for (const dir of mine) {
      try {
        const raw = await readFile(
          path.join(RUNS_DIR, dir, "lite-campaign.json"),
          "utf8",
        );
        const past = JSON.parse(raw) as Partial<LiteCampaign>;
        if (past.bigIdea) ideas.add(past.bigIdea);
        for (const c of past.creatives ?? []) {
          const line = dominantLine(c);
          if (line) lines.add(line);
          if (c.subject) subjects.add(c.subject);
          if (c.treatment) treatments.add(c.treatment);
        }
      } catch {
        // A half-written or hand-edited run is not worth failing a campaign for.
      }
    }
  } catch {
    // No runs directory yet. First run of a new brand: nothing to avoid.
  }
  return {
    lines: [...lines],
    subjects: [...subjects],
    treatments: [...treatments],
    ideas: [...ideas],
  };
}

/**
 * Telling the model not to reword an old headline got it most of the way: the
 * subjects moved, the ideas moved, and then it returned "Be the light they
 * find." against an earlier "Be the one they find." A prose rule cannot catch
 * that; counting words can. Reported rather than regenerated — a second call
 * doubles the text leg, and a human can see in one glance whether the echo is
 * laziness or the brand's actual line.
 */
function echoesPrior(line: string, prior: string[]): string | null {
  const words = (t: string) =>
    new Set(
      t
        .toLowerCase()
        .replace(/[^a-z ]/g, " ")
        .split(/[ ]+/)
        .filter((w) => w.length > 2),
    );
  const now = words(line);
  if (now.size === 0) return null;
  for (const old of prior) {
    const was = words(old);
    if (was.size === 0) continue;
    let shared = 0;
    for (const w of now) if (was.has(w)) shared += 1;
    // Over half the content words in common is a rewrite, not a new line.
    if (shared / Math.min(now.size, was.size) > 0.5) return old;
  }
  return null;
}

/** Whitespace is where a quoted line and a prompt disagree for no reason. */
const flat = (t: string) => t.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * The one thing the copy is still checked for: that the words recorded as
 * being in the frame are the words the renderer was actually asked to draw.
 *
 * It used to check a headline and a support line, because those were the only
 * two things a creative could have. A frame now carries whatever type its idea
 * needs, so the check follows that list rather than a shape — which is the
 * point of the list. A prompt may break a long line across several quoted
 * fragments, so a line that fails whole is tried again piece by piece before
 * it is reported.
 */
function promptGaps(c: LiteCreative): string[] {
  const prompt = flat(c.imagePrompt);
  const missing: string[] = [];
  for (const w of c.words) {
    const whole = flat(w.text);
    if (whole.length === 0) continue;
    if (prompt.includes(whole)) continue;
    const parts = w.text
      .split(/[\n;]+/)
      .map(flat)
      .filter((part) => part.length > 1);
    if (parts.length > 1 && parts.every((part) => prompt.includes(part))) continue;
    missing.push(`"${w.text.replace(/\s+/g, " ").trim()}"`);
  }
  return missing;
}

/**
 * Runs made before the copy was freed carry `headline`, `supportLine` and
 * `accentWord`, and no `words`. They are read back as a list so that the run
 * page, a tweak and a re-render all see one shape, whenever the run was made.
 *
 * Nothing is rewritten on disk. A finished run is the record of what was
 * actually made and what it cost; migrating it in place would edit history to
 * match today's schema. This translates on the way in instead.
 */
export function withWords(campaign: LiteCampaign): LiteCampaign {
  return {
    ...campaign,
    creatives: campaign.creatives.map((c) => {
      if (Array.isArray(c.words)) return c;
      const old = c as unknown as { headline?: string; supportLine?: string | null };
      const words = [
        ...(old.headline ? [{ text: old.headline, role: "headline" }] : []),
        ...(old.supportLine ? [{ text: old.supportLine, role: "support line" }] : []),
      ];
      return { ...c, words };
    }),
  };
}

/**
 * The longest thing a frame says, which is what an earlier run is remembered
 * by. Not a headline — there is no such field any more — just the line with
 * the most in it, which is the one worth not writing twice.
 */
export function dominantLine(c: {
  words?: { text: string }[];
  headline?: string;
}): string | undefined {
  const texts = (c.words ?? []).map((w) => w.text.trim()).filter(Boolean);
  // Runs made before the copy was freed have a headline and no list.
  if (texts.length === 0) return c.headline?.trim() || undefined;
  return texts.sort((a, b) => b.length - a.length)[0];
}

/**
 * Media types used to be sniffed off the magic number here, because a
 * reference arrived as whatever bytes the client sent and a wrong `media_type`
 * is a 400. Every reference is now decoded and re-encoded as PNG the moment it
 * is loaded — see `references.ts` and `loadBrandAssets` — so there is one
 * answer and nothing left to guess.
 */

/**
 * Puts the client's own published creative in front of the creative director,
 * ahead of the document.
 *
 * What the reference MEANS is not something this function can know, and the
 * first version of it guessed wrong. A reference arrives for one of two
 * opposite reasons:
 *
 *   - this is what the client already has, so go somewhere else; or
 *   - this is what the client approved, so work in this register.
 *
 * Hardcoding "do not re-make it" served the first and actively fought the
 * second - handed an approved creative, it would steer away from the one thing
 * the client said they wanted. So the stance is not stated here. The block
 * below carries only what is true either way (read the register, the crop, the
 * type weight, the colours in use off it) and says the client brief decides the
 * rest, with "treat it as already made" as the default when no brief speaks.
 * The brief is a file the account team edits; this is not.
 */
async function withReferences(
  opts: { look?: Buffer; cast?: Buffer; references: Reference[] },
  text: string,
): Promise<string | Anthropic.ContentBlockParam[]> {
  const { look, cast, references } = opts;
  if (!look && !cast && references.length === 0) return text;

  const blocks: Anthropic.ContentBlockParam[] = [];

  const picture = async (data: Buffer): Promise<Anthropic.ContentBlockParam> => ({
    type: "image",
    source: {
      type: "base64",
      media_type: "image/png",
      // Read to think with, not to draw from. Full resolution here would cost
      // input tokens on every run for detail the brief never uses.
      data: (await forThinking(data)).toString("base64"),
    },
  });

  if (look) blocks.push(...lookBlocks(await picture(look)));
  if (cast) blocks.push(...castBlocks(await picture(cast)));

  for (const r of references) {
    blocks.push(await picture(r.data));
    blocks.push({
      type: "text",
      text:
        r.role === "frame"
          ? `Above is ${r.label}, and it is not a mood reference: it is the real ` +
            "thing, and it has to be in the work. Its shape, its proportions, its " +
            "colour and whatever is written on it are facts — a frame that draws it " +
            "from memory is wrong even when it is beautiful. At least one creative " +
            "in this set is built around it, and for that creative `subject` names " +
            "it and `imagePrompt` says, in as many words, that the object shown in " +
            "the attached reference image is the object in the frame, then describes " +
            "how it is lit, held, placed and cropped. Do not invent a variant of it, " +
            "a different size of it, or a second one beside it."
          : `Above is ${r.label}, handed to you as a register to work in. Read it ` +
            "for its grade, its contrast, how much type it carries, how it crops and " +
            "which colours are actually in use. Do not reuse its subject, its scene " +
            "or its words: matching a register means meeting the same standard, not " +
            "rebuilding the same frame.",
    });
  }

  blocks.push({ type: "text", text });
  return blocks;
}

/**
 * This brand's cast, shown to the director before any ideas are written.
 *
 * It is shown here rather than only at render time because characters change
 * what the ideas are. A set written blind and then handed a mascot gets the
 * mascot pasted into the corner of six frames that did not want one.
 */
function castBlocks(
  image: Anthropic.ContentBlockParam,
): Anthropic.ContentBlockParam[] {
  return [
    image,
    {
      type: "text",
      text:
        "Above are this brand's characters, exactly as they are drawn. This " +
        "sheet is attached to every frame of this set, so any frame that uses " +
        "them gets them right: their build, their proportions, their colour, " +
        "their faces and anything they wear are facts, and a frame that draws " +
        "them from memory is wrong even when it is beautiful." +
        "\n\nThis is not an instruction to put them in the picture. Whether a " +
        "frame carries the cast, which of them, what they are doing and at what " +
        "size is yours to decide, and the client brief is where the rules for " +
        "them live — read it. A set in which they appear in every frame, at the " +
        "same scale, in the same corner, is a set that stopped deciding. When a " +
        "frame does use them, `imagePrompt` says so in as many words: which " +
        "character, where in the scene, how large, and what they are reacting " +
        "to.",
    },
  ];
}

/** The standing look reference, and the one thing nobody can state for it. */
function lookBlocks(
  image: Anthropic.ContentBlockParam,
): Anthropic.ContentBlockParam[] {
  return [
    image,
    {
      type: "text",
      text:
        "Above is a finished creative this client has already published. Read it " +
        "for what it tells you: the register they are comfortable in, how much " +
        "type they will carry, how they crop, what their category looks like in " +
        "their hands, and which colours they actually use in market. Their " +
        "published colour is observed in use - it is not an approved palette " +
        "unless the document says so, and where the document says the palette is " +
        "undetermined, say so in `gaps` even while you work from what you can see." +
        "\n\nWhy you are being shown it is set by the client brief, and the two " +
        "reasons are opposite. A brief may say this is work the client has " +
        "approved and wants more of, in which case its register, its directness " +
        "and its level of explanation are the standard to meet, and departing " +
        "from them is the error. A brief may instead say this is simply what " +
        "exists already, in which case it is the territory that is taken and the " +
        "work has to go somewhere it has not been. Read the brief and take the " +
        "stance it gives you." +
        "\n\nIf no brief speaks to it, treat it as already made: do not repeat its " +
        "layout, its headline or its subject. Either way it is never a template " +
        "to trace - matching a register means meeting the same standard of " +
        "clarity, not rebuilding the same frame.",
    },
  ];
}

export async function liteCampaign(opts: {
  runId: string;
  source: string;
  text: string;
  count: number;
  mode: Mode;
  /**
   * The client's standing direction for this brand: who to talk to, which
   * problems to lead on, which calls to action. Separate from the document,
   * which is the brand's own reference material, and separate from `steer`,
   * which is a one-off instruction for a single run.
   */
  brief?: string;
  /** What the account team said about earlier frames. See verdicts.ts. */
  verdicts?: string;
  /**
   * A finished creative of the client's own, if one exists. The render leg has
   * always had this as a style reference; the creative director had not seen
   * it, which was the wrong way round. What the client has already published
   * tells you their register, their crop, how much type they are comfortable
   * with and what their category looks like in their hands - and it tells you
   * what has already been said, so the new work can go somewhere else.
   */
  look?: Buffer;
  /** This brand's characters, shown before the ideas. See `castBlocks`. */
  cast?: Buffer;
  /**
   * Pictures handed to this run: a register to work in, or a thing that has to
   * be in the frame. The creative director sees them before writing anything,
   * because "build a frame around this bottle" changes what the ideas are, not
   * just how they are drawn.
   */
  references?: Reference[];
  steer?: string;
  /**
   * The art direction the renders will carry. The director is shown it for the
   * same reason the references are: "there is a bottle in this picture" or
   * "shoot it overcast" changes what the ideas are, not only how they are
   * drawn. A frame whose `withoutType` describes one picture while the render
   * draws another is a frame nobody can review.
   */
  artNote?: string;
  /**
   * Whether this brand has a mark on disk to composite. It decides whether any
   * part of the frame is spoken for, so the director has to know before it
   * composes anything. See `markRule`.
   */
  hasMark?: boolean;
}): Promise<LiteCampaign> {
  const [house, modes] = await Promise.all([artDirection(), loadModes()]);
  const register = modes[opts.mode];
  if (!register) {
    throw new Error(
      `unknown register "${opts.mode}" — add house/modes/${opts.mode}.md`,
    );
  }

  const seen = await priorWork(opts.source.replace(/[.][^.]+$/, ""));
  if (seen.lines.length > 0) {
    console.log(
      `  avoiding ${seen.lines.length} line(s) and ${seen.subjects.length} subject(s) from earlier runs`,
    );
  }

  const { data, usage } = await structured({
    schema: LiteCampaign,
    model: MODELS.worker,
    // `low` was a cost decision and it showed: it returned the safe idea every
    // time, and twice returned `bigIdea` verbatim identical to `tagline`.
    // Divergence is the one thing this call exists to do, so it gets room to
    // think. Roughly doubles the text leg — to about five cents. Worth it.
    // Raised from medium after a set came back as type on a blank ledger page
    // and type on a bare wall: well made, and about nothing. Freeing the layout
    // only pays off if the idea underneath is strong enough to need one.
    effort: "high",
    // Scales with the set, because the longest thing this call writes is the
    // per-frame image prompt — 600 to 900 tokens apiece, and more once a
    // client brief gets specific about layout. A fixed ceiling is really a
    // ceiling on `--n`, which is not what it is for: five frames against a
    // 22k-character brief hit 16k and returned nothing at all, after paying
    // for the thinking. Budget the fixed parts once, then per frame.
    maxTokens: Math.min(48_000, 14_000 + opts.count * 4_000),
    system: [{ text: house }, { text: markRule(opts.hasMark) }, { text: register }],
    content: await withReferences(
      { look: opts.look, cast: opts.cast, references: opts.references ?? [] },
      `Here is the brand's own document, as extracted text.\n\n<document source="${opts.source}">\n${opts.text}\n</document>\n\n` +
      (opts.brief
        ? `The client has a standing brief for this brand. It sets who the work is for, which problems to lead on, and what to ask the reader to do. It outranks your own reading of the document on those three questions, and it does not outrank the document on facts: where the brief implies a claim the document cannot support, put it in \`gaps\` and work around it. Where the brief names a call to action, use it.

It also sets what a finished frame for this client has to CONTAIN, and that is a different question from the register you were given. The register decides how a frame looks: its scale, its restraint, how much type it carries comfortably, whether it is spare or dense. The brief decides what has to be in it. Where the two disagree on that, the brief wins and the register bends — a register is a house default and the brief is the client's standing law. A register that asks for short lines is not permission to leave out something the brief says every frame must carry; it is direction about how to set it.

<client-brief>
${opts.brief}
</client-brief>

`
        : "") +
      `Return the campaign with exactly ${opts.count} image creatives.` +
      (opts.steer
        ? `\n\nThe client has asked you to work within this: "${opts.steer}"`
        : "") +
      // Said to the director as binding rather than as a preference, because
      // it is: the same words are appended to every image prompt, so a scene
      // written around something else will simply be overruled at render time.
      (opts.artNote
        ? `\n\nThe client has also given art direction for the pictures themselves: "${opts.artNote}"\n\nThat is attached verbatim to every render and outranks the scene you write, so write the scenes to it rather than around it: if it names something that must be in the frame, build the frame on that thing; if it names a light, a palette, a camera position or a texture, that is the one each frame has. Keep it out of the copy — it is direction for the picture, not a line to set in type.`
        : "") +
      // ...and what anyone thought of it. Knowing what it made stops the flow
      // repeating itself; knowing what landed stops it repeating a mistake.
      (opts.verdicts ? verdictsBlock(opts.verdicts) : "") +
      // The run is told what it has already made for this brand. Without it,
      // every run re-derives the same obvious answer from the same document.
      (seen.lines.length > 0
        ? `\n\n<already-made>\nThis brand has been through this process before. Everything below has already been produced for it. Producing any of it again is a failure of the brief, not a near miss.\n\n` +
          `Lines already used:\n${seen.lines.map((h) => `- ${h}`).join("\n")}\n\n` +
          (seen.subjects.length > 0
            ? `Subjects already photographed:\n${seen.subjects.map((x) => `- ${x}`).join("\n")}\n\n`
            : "") +
          (seen.treatments.length > 0
            ? `Constructions already built — reach for one not on this list:\n${seen.treatments.map((x) => `- ${x}`).join("\n")}\n\n`
            : "") +
          `Ideas already run:\n${seen.ideas.map((i) => `- ${i}`).join("\n")}\n\n` +
          `Do not reuse any of them, and do not reuse a rewording or a near-synonym either: a stake, a post, a marker and a pin in a field are all one subject. Go where this list has not been. If the obvious territory is used up, that is the point — find the one nobody reached for.\n</already-made>`
        : ""),
    ),
  });

  for (const c of data.creatives) {
    const line = dominantLine(c);
    const echo = line ? echoesPrior(line, seen.lines) : null;
    if (echo) {
      console.warn(
        `  ! ${c.id}: "${line}" is a rewrite of an earlier run's "${echo}"`,
      );
    }
  }

  for (const clash of sharedSubjects(data.creatives)) {
    console.warn(`  ! two frames alike: ${clash}`);
  }

  for (const c of data.creatives) {
    const missing = promptGaps(c);
    if (missing.length === 0) continue;
    console.warn(
      `  ! ${c.id}: ${missing.join(", ")} not quoted in the image prompt.`,
    );
  }

  await saveJson(opts.runId, "lite-campaign", data);
  await record(opts.runId, {
    stage: "lite-campaign",
    kind: "claude",
    model: MODELS.worker,
    costUsd: usage.costUsd,
    tokens: {
      in: usage.inputTokens,
      out: usage.outputTokens,
      cacheWrite: usage.cacheWriteTokens,
      cacheRead: usage.cacheReadTokens,
    },
    detail: `${opts.mode} · "${data.bigIdea.slice(0, 80)}" · ${data.creatives.length} creatives · ${data.gaps.length} gaps`,
  });

  return data;
}

/**
 * The render is cropped to the final aspect afterwards, and for every aspect but
 * 1:1 that cuts a strip off the frame the model composed. Telling the creative
 * director to "keep type well inside the frame" did not work — the image model
 * still set a headline flush to the top edge and lost its ascenders. So the
 * warning is stated in pixels, by the same code that does the cutting, where it
 * stays arithmetically right whatever ASPECT_PLAN says.
 */
function cropNote(aspect: Aspect): string {
  const plan = ASPECT_PLAN[aspect];
  const [rw, rh] = plan.render.split("x").map(Number) as [number, number];
  const dx = Math.round((rw - plan.crop.w) / 2);
  const dy = Math.round((rh - plan.crop.h) / 2);
  if (dx === 0 && dy === 0) return "";
  const cut = [
    dy > 0 ? `${dy}px off the top and ${dy}px off the bottom` : "",
    dx > 0 ? `${dx}px off each side` : "",
  ]
    .filter(Boolean)
    .join(", and ");
  // Stated as one box rather than four edge distances. "160px clear of all
  // four edges" was already arithmetically right and the model still set a
  // line flush to the left crop boundary — it is better at keeping type inside
  // a named rectangle than at subtracting margins from an edge it cannot see.
  const pad = Math.round(Math.min(plan.crop.w, plan.crop.h) * 0.06);
  const safeW = plan.crop.w - pad * 2;
  const safeH = plan.crop.h - pad * 2;
  return (
    ` FRAMING, CRITICAL: this ${rw}x${rh} frame gets cut down to ${plan.crop.w}x${plan.crop.h} — ` +
    `${cut} is thrown away. Compose for that smaller rectangle. There is a live area: a ` +
    `${safeW}x${safeH}px box centred on the ${rw}x${rh} canvas. Every letter of every word, ` +
    `including the full height of its ascenders and descenders, sits inside that box — no word ` +
    `runs to the edge of the canvas, and none is set against the outer ${dx > 0 ? dx + pad : pad}px ` +
    `of either side. Type outside the live area comes back sliced or jammed against an edge.`
  );
}

/**
 * How long the art note may be. It is appended to every frame's prompt, so it
 * is a paragraph of direction and not a second brief: past this it starts
 * competing with the scene it is meant to be steering, and the model answers
 * one of them and drops the other.
 */
export const ART_LIMIT = 1_200;

/**
 * What the client said the picture itself has to be.
 *
 * `steer` reaches the creative director and stops there, so a note about the
 * picture — put the bottle in it, keep it overcast, shoot it from above — was
 * read once, paraphrased into a scene, and then gone by the time anything was
 * drawn. This block is appended to every frame's prompt by the same code that
 * appends the crop geometry, so it reaches the model actually making the
 * picture, and it says so to the director as well.
 *
 * It outranks the scene, because that is the point of asking for it: the
 * director wrote the scene without knowing this, and a note that loses every
 * disagreement is decoration. One thing it cannot touch — the words, which are
 * quoted above and checked against the campaign. Where a mark is being placed,
 * `markNote` says so separately and after this, so a note asking for a logo of
 * its own is answered by the sentence that follows it.
 */
function artBlock(note?: string): string {
  const art = note?.trim();
  if (!art) return "";
  return (
    ` THE CLIENT'S ART DIRECTION FOR THIS FRAME: ${art}` +
    ` Where that disagrees with the scene described above, follow it and not the scene —` +
    ` it was written afterwards, by the person the work is for. If it names something that has` +
    ` to be in the frame, that thing is in the frame, lit and placed like everything else in the` +
    ` scene rather than pasted onto it. One thing it does not change: every word reads exactly` +
    ` as quoted above.`
  );
}

/**
 * What this run is placing over the frames, said to the creative director
 * before it writes anything.
 *
 * It is a fact about a folder on disk — whether `brand/<client>/logo.png`
 * exists — and the whole layout depends on it, so it cannot live in the house
 * doctrine, which is one file for every client. A brand with no mark gets no
 * reserved corner at all, which is the ordinary case and used to cost every
 * such frame its top 15%.
 */
function markRule(hasMark?: boolean): string {
  return hasMark
    ? "**This run's mark.** This brand has supplied a real mark, and it is " +
        "composited into the top-left corner of every frame after the frame is " +
        "drawn — about 5.5% of the frame height, inset 5.5% from the left edge. " +
        "That corner is the one part of the frame you are not composing: state " +
        "in each `imagePrompt` that no lettering of any kind appears in the top " +
        "15% of the frame, and keep the picture calm up there — not empty, just " +
        "not busy. Nothing else in the frame is reserved."
    : "**This run's mark.** This brand has supplied no mark file, so nothing " +
        "whatsoever is composited onto these frames. Every pixel is drawn by the " +
        "image model to your brief, and no corner, strip or margin is reserved " +
        "for anything. Compose the type wherever the picture is best served.";
}

/**
 * The one piece of the frame the model is not composing: the corner a supplied
 * brand mark is placed into afterwards.
 *
 * Said here, at render time, rather than left to the brief, because whether it
 * is true at all depends on a file on disk and not on anything the director
 * knows. A brand with no mark gets no sentence and no reserved corner: the
 * whole frame is the model's to compose, which is the point.
 */
function markNote(hasMark: boolean): string {
  if (!hasMark) return "";
  return (
    ` THE BRAND MARK: the client's own mark is placed over the top-left corner of` +
    ` this frame after it is drawn. Leave the top 15% of the frame free of lettering` +
    ` and keep the picture quiet there, and draw no logo, wordmark, signature or` +
    ` watermark of your own anywhere in the frame.`
  );
}

export type Quality = "low" | "medium" | "high";

/**
 * Tell the image model what the attachments are for.
 *
 * The first version of this said only "use the attached image as a reference"
 * and the reference leaked its scene rather than its look: every frame drifted
 * back to an open dry field at low sun, because that is what the reference
 * happened to show. So each attachment is named, in order, with what it is —
 * and the two roles are given opposite instructions, because a look reference
 * must not be copied and a pack shot must not be reinvented.
 */
function referenceNote(assets: BrandAssets): string {
  const refs = allReferences(assets);
  if (refs.length === 0) return "";

  const lines = [
    ` ATTACHED IMAGES. ${refs.length} ${refs.length === 1 ? "image is" : "images are"} attached after the blank canvas, in this order:`,
  ];
  let n = 0;
  if (assets.look) {
    n += 1;
    lines.push(
      ` (${n}) a finished creative of this brand's: a reference for colour grade, contrast, type weight and layout ONLY. Do not copy its subject, its scene, its location, its time of day or its words.`,
    );
  }
  if (assets.cast) {
    n += 1;
    lines.push(
      ` (${n}) this brand's characters. Draw them exactly as this sheet draws them — their build, their proportions, their colour, their faces and anything they wear — wherever the scene above says they appear. Do not restyle them, re-proportion them or invent another one. If the scene above does not mention them, they are not in this frame: do not add them.`,
    );
  }
  for (const r of assets.references) {
    n += 1;
    lines.push(
      r.role === "frame"
        ? ` (${n}) ${r.label}: the actual object that appears in this frame. Reproduce it as it is — its shape, its proportions, its colour, its labelling and any lettering on it. Do not redesign it, restyle it, relabel it or draw a variant of it. Light it and place it as the scene above describes.`
        : ` (${n}) ${r.label}: a reference for grade, contrast, type weight and layout ONLY. Do not copy its subject, its scene or its words.`,
    );
  }
  lines.push(" The scene described above is the scene.");
  return lines.join("");
}

export async function liteRender(opts: {
  runId: string;
  campaign: LiteCampaign;
  quality: Quality;
  assets: BrandAssets;
  /** The client's direction for the pictures, on every frame. See `artBlock`. */
  artNote?: string;
}): Promise<{ saved: string[]; failed: string[] }> {
  const saved: string[] = [];
  const failed: string[] = [];
  // Resolved once: the same attachments, in the same order, on every frame of
  // the set. That sameness is what makes a set look like one campaign.
  const references = allReferences(opts.assets);
  // Whether anything at all is placed over the render afterwards. A brand with
  // no mark file gets no composite and no reserved corner, so the model is
  // composing the whole frame and should not be told to leave room in it.
  const hasMark = Boolean(opts.assets.logo || opts.assets.logoLight);

  for (const [i, c] of opts.campaign.creatives.entries()) {
    const label = `${i + 1}/${opts.campaign.creatives.length} ${c.id}`;
    try {
      console.log(`  → ${label} (${c.aspect}, ${opts.quality})…`);
      const render = () =>
        renderImage({
          prompt:
            c.imagePrompt +
            artBlock(opts.artNote) +
            markNote(hasMark) +
            cropNote(c.aspect) +
            referenceNote(opts.assets),
          aspect: c.aspect as Aspect,
          // The hero model for anything carrying type: the volume tier is the
          // speed tier, and legible lettering is the first thing speed costs you.
          model: MODELS.imageHero,
          quality: opts.quality,
          // A finished frame the client already approved is worth more than any
          // amount of prose about grade and type weight, and a real pack shot
          // is worth more than any description of one. References route the
          // call through images.edit, which bills each of them in as input on
          // every frame — about $0.024 apiece — and is comfortably worth it.
          ...(references.length > 0 ? { references } : {}),
        });

      // These renders run well over a minute, which is long enough for a
      // connection to drop ("terminated"), and losing a finished campaign frame
      // to a dead socket is silly. One retry, and only for the transport: a
      // prompt the model refuses will refuse again, so retrying it just bills
      // twice for the same answer.
      let result: Awaited<ReturnType<typeof render>>;
      try {
        result = await render();
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        if (
          !/terminated|ECONNRESET|socket|network|timeout|502|503|504/i.test(why)
        )
          throw err;
        console.warn(
          `    ! connection dropped (${why.slice(0, 60)}); retrying once…`,
        );
        result = await render();
      }

      // The mark goes on here, in code, because the model cannot draw it. If
      // the brand has no mark file this is a no-op and the render is already
      // the finished frame — every word in it was composed by the model.
      const lock = await applyLockup({
        png: result.png,
        logo: opts.assets.logo,
        logoLight: opts.assets.logoLight,
      });
      for (const note of lock.notes) console.warn(`    ! ${note}`);

      // Keep the bare render too. The lockup is cheap and deterministic, so a
      // logo supplied later can be placed onto frames already paid for.
      await saveBinary(opts.runId, `images/raw/${c.id}.png`, result.png);

      const rel = `images/${c.id}.png`;
      await saveBinary(opts.runId, rel, lock.png);
      await record(opts.runId, {
        stage: "lite-render",
        kind: "image",
        model: MODELS.imageHero,
        costUsd: result.costUsd,
        detail:
          `${c.id} · ${c.aspect} · ${opts.quality}` +
          (hasMark ? " · mark composited" : ""),
      });
      saved.push(rel);
      console.log(`    saved ${rel} · ${inr(result.costUsd)}`);
    } catch (err) {
      // One bad prompt shouldn't cost you the frames that did render.
      const why = err instanceof Error ? err.message : String(err);
      console.warn(`    ! ${c.id} failed: ${why.slice(0, 160)}`);
      failed.push(`${c.id}: ${why.slice(0, 200)}`);
    }
  }

  return { saved, failed };
}

export async function liteMarkdown(opts: {
  runId: string;
  campaign: LiteCampaign;
  source: string;
  saved: string[];
  mode: Mode;
  /**
   * The run never meant to draw anything (`--ideas`). A creative with no image
   * is then the deliverable rather than a failure, so the document says that
   * once at the top instead of reporting every frame as "not rendered" — and it
   * carries the material you review ideas on: what was thrown away, and what
   * each frame is with its words taken off.
   */
  ideasOnly?: boolean;
  /** Pictures this run worked from, named so the set can be reproduced. */
  references?: Reference[];
  /** The art direction given, written down for the same reason. */
  artNote?: string;
}): Promise<string> {
  const c = opts.campaign;
  const fence = "```";
  const lines: string[] = [
    `# ${c.brand.name} — campaign`,
    ``,
    `**${c.tagline}**`,
    ``,
    c.bigIdea,
    ``,
    `_From ${opts.source} · ${c.creatives.length} creatives · ${opts.mode} register · ${
      opts.ideasOnly
        ? "ideas only, nothing drawn"
        : "type set by the image model"
    } · lite path, no guardian review._`,
    ``,
    `## The brand, as the document describes it`,
    ``,
    `- **What they do** — ${c.brand.whatTheyDo}`,
    `- **Audience** — ${c.brand.audience}`,
    `- **Voice** — ${c.brand.voice}`,
    `- **Palette** — ${
      c.brand.palette.length > 0
        ? c.brand.palette.map((p) => `${p.hex} ${p.role}`).join(", ")
        : "not stated in the document"
    }`,
    ``,
  ];

  const refs = opts.references ?? [];
  if (refs.length > 0) {
    lines.push(
      `## Worked from`,
      ``,
      `Pictures attached to this run. A look reference sets grade, contrast and`,
      `type weight and its own subject is never copied; an in-frame reference is`,
      `the actual thing, reproduced as it is.`,
      ``,
      ...refs.map(
        (r) =>
          `- **${r.role === "frame" ? "in frame" : "look"}** — ${r.label} · \`${r.origin}\``,
      ),
      ``,
    );
  }

  if (opts.artNote?.trim()) {
    lines.push(
      `## Art direction given`,
      ``,
      `Attached to every frame's prompt, and it outranks the scene where the two`,
      `disagree:`,
      ``,
      `> ${opts.artNote.trim().replace(/\s*\n\s*/g, " ")}`,
      ``,
    );
  }

  if (c.gaps.length > 0) {
    lines.push(
      `## Not in the document`,
      ``,
      `The campaign below works around these rather than guessing:`,
      ``,
      ...c.gaps.map((g) => `- ${g}`),
      ``,
    );
  }

  if (opts.ideasOnly) {
    lines.push(
      `## Nothing drawn`,
      ``,
      `The thinking only: this run was billed for the text leg and nothing else.`,
      `Every creative below carries the complete prompt it would be drawn from.`,
      `When the set is worth seeing, this draws exactly these prompts — same`,
      `ideas, same words, no second round:`,
      ``,
      fence,
      `npm run lite -- --render ${opts.runId}`,
      fence,
      ``,
      `## Thrown away first`,
      ``,
      `The obvious images for this category, named so they could be refused:`,
      ``,
      ...c.rejected.map((r) => `- ${r}`),
      ``,
    );
  }

  lines.push(`## Creatives`, ``);
  for (const [i, cr] of c.creatives.entries()) {
    const rel = `images/${cr.id}.png`;
    lines.push(
      `### ${i + 1}. ${cr.id} · ${cr.aspect} · accent ${cr.accentHex}`,
      "",
      `*Built as: ${cr.treatment}*`,
      ``,
      cr.concept,
      ``,
      ...(opts.saved.includes(rel)
        ? [`![${cr.id}](${rel})`]
        : opts.ideasOnly
          ? // No image, by design. What stands in for it is the honest read of
            // the frame with its words taken off — the thing to judge an idea
            // on before paying to see it.
            [
              `**Subject** — ${cr.subject}`,
              ``,
              `**With the words taken off** — ${cr.withoutType}`,
            ]
          : [`_Not rendered._`]),
      ``,
      opts.ideasOnly
        ? `**Words in the frame** — these are what the render will be checked against:`
        : `**Words asked for** — check these against the render, letter by letter:`,
      ``,
      ...(cr.words.length > 0
        ? cr.words.map((w) => `- ${w.role} — "${w.text.replace(/\s+/g, " ").trim()}"`)
        : [`- _Nothing. This frame carries no type._`]),
      ``,
      `The action for the caption is "${cr.cta}". It is in the picture only if it is in the list above.`,
      ``,
      `**Caption** — ready to paste:`,
      ``,
      `${fence}text`,
      cr.caption,
      fence,
      ``,
      `**Image prompt** — the scene and the typography in one brief:`,
      ``,
      `${fence}text`,
      cr.imagePrompt,
      fence,
      ``,
    );
  }

  const md = lines.join("\n");
  await saveText(opts.runId, "campaign.md", md);
  return md;
}
