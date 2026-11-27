import { z } from "zod";
import { ASPECT_PLAN, MODELS, type Aspect } from "../config.ts";
import { structured } from "../providers/anthropic.ts";
import { renderImage } from "../providers/openai-image.ts";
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
  headline: z
    .string()
    .describe(
      "the large line in the frame. Under 40 characters — it has to be drawn, legibly",
    ),
  supportLine: z
    .string()
    .nullable()
    .describe(
      "the small line, or null. It is brand copy. It is NOT an app screen: no " +
        "status, confirmation, booking, date, time, price or field label, and " +
        "nothing else phrased as output from the product",
    ),
  cta: z
    .string()
    .describe(
      "one action, 1-3 words. The verb this brand wants from the viewer — not a slogan",
    ),
  closeLine: z
    .string()
    .describe(
      "the small line that closes the frame — the brand name and the one action, " +
        'written as "<brand name> · <action>". It has to appear in the image',
    ),
  caption: z.string().describe("the post caption, ready to paste"),
  accentHex: z
    .string()
    .regex(HEX)
    .describe("the single accent for this creative, from the brand's palette"),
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
 * sampling knobs. Range comes from the effort level and from the brief below,
 * which is the better lever anyway: temperature buys you noise, a brief that
 * demands six territories and kills five buys you range.
 */
export const MODES = {
  conceptual: `**Register: conceptual.** One visual metaphor, made literal, carrying the whole idea. The viewer should get it before reading a word, and the words should confirm the picture rather than explain it.

Test every frame this way: cover the type. Is the idea still there? If the picture stops meaning anything without its caption, the picture is decoration and you have not had an idea yet.

Four to six words of headline is plenty here — the image is doing the work, so stop writing when it has what it needs.

Before you commit to a metaphor, name the two most obvious images in this category — the ones any competitor would reach for first — and discard both. An empty landscape with type in the corner is not a concept; it is a stock photo with a caption.`,

  witty: `**Register: witty.** The line does the work and earns a half-second double-take: a reversal, a phrase bent out of shape, a straight sentence that turns out to mean two things. The image plays it completely straight — it is the deadpan to the line's joke, never a second punchline competing with the first.

Earn the laugh off a real tension in the category, never off a pun on the brand's name. If the joke survives swapping in a competitor's name, it is a joke about the category and you have not written one about this brand.

A groaner is worse than a plain line. If it is not actually funny, cut it and make it true instead.`,

  bold: `**Register: bold.** A flat declarative statement, set enormous. The type is the subject of the picture, not a label on it — it can fill a third of the frame, crop hard, run to the edge of the safe area.

One object, one gesture, one colour. No joke, no metaphor, nothing clever: the confidence is the idea. It has to read at thumbnail size, from across a room, in a feed, in a second.

Short lines only. Three words beats seven, and a full sentence is not this register.`,

  plain: `**Register: plain.** Documentary. No wordplay, no metaphor, no device. A real moment, plainly framed, described in the words the audience would use themselves.

Honesty is the whole proposition here: say the true thing clearly and get out. Flat light, ordinary distance, nothing staged. The restraint has to be a choice you can defend, not an absence of ideas — a plain frame still needs a reason to exist.`,
} as const;

export type Mode = keyof typeof MODES;

const SYSTEM = `You are a creative director. You get a brand's own document and you return its next set of image creatives, finished and ready to post.

Work from the document and nothing else. If it does not state a colour, a claim or a feature, you do not have one — put it in \`gaps\` rather than inventing it. Honour anything the document forbids.

The idea first: one line a stranger could repeat after hearing it once, specific to this brand, not a description of the product.

Before you pick it, find six. Six genuinely different territories — different *kinds* of idea, not six phrasings of one: a reframe, a demonstration, an admission, a ritual, a provocation, a piece of world-building. If two of them could share a tagline, one is not a territory. Then kill the ones that fail this test: could a competitor run it unchanged? Does it need a fact the brand cannot claim? Does it survive as a still image with nobody there to explain it? Commit hard to what is left.

Then each creative executes that idea by a *different mechanic*. Not the same frame reworded, and not the same scene twice with the copy swapped: if two of your creatives could trade headlines and both still work, you have one idea twice and have wasted a frame. Vary what the camera is even looking at — scale, distance, subject, time of day, indoors against out.

**How these assets are made.** The image model draws the type as part of the picture. There is no separate text layer and nothing is pasted on afterwards. So \`imagePrompt\` has to specify the words AND the design, and you are art-directing both at once.

Write \`imagePrompt\` as a single brief that covers, in this order:

1. **The scene.** What is visible, the light, the lens or distance, where the subject sits, and where the horizon falls. Name the palette in hex. The scene fills the frame edge to edge: this is a photograph with type set on it, not type with a picture underneath.
2. **The typography.** Quote every word that must appear, exactly as it should read, in double quotes. For each, give its position in the frame, its size relative to the frame, its face, and its colour. Follow the document's own typographic rules if it states any — which face carries a spoken line, which carries the product's own words.
3. **The close.** \`closeLine\` — the brand name and the one action — quoted, with a stated position and size, flush with the other type and small. Give it the same care as the headline: an element you describe vaguely is the element the model leaves out, and this is the one the brand cannot ship without.

Rules that come from how image models actually behave:

- **Keep every word well inside the frame.** The render is cropped to the final aspect afterwards and the crop takes a slice off the top and the bottom. Say that all lettering sits within the middle 80% of the frame height and at least a tenth of the width in from each side. Type set against the top edge comes back with its ascenders sliced off.
- **Do not empty the frame to make room for the type.** Asking for calm space gets you a blank sky filling three quarters of the picture. Instead say where the horizon sits — about a third down, or a third up — and set the type over the quiet part of the real scene. Never ask for a panel, a band, a block or a sheet of flat colour: the model paints one literally and leaves a seam across the frame.
- **Keep the total word count low.** Every extra word is another chance to misspell. Three short text elements in a frame is the working limit; four is pushing it.
- **Spell it out once, exactly.** Write it in this form: \`the words "…" set across the upper left at a tenth of the frame height, in the serif, in #111111\`. Do not paraphrase the same line twice in one prompt, and never ask for "a tagline" or "a headline" in the abstract — the model will invent words.
- **Ask for real typesetting**, not lettering effects: clean, flush-left, generous leading, no outlines, no drop shadows, no banners, no badges, no 3D, no handwriting unless the brand asks for it.
- **Nothing in the frame that you did not quote.** No stray labels, no watermark, no signature, and above all no invented product surface — no interface, screen, status, confirmation, date, time, price, field label, packaging copy, certificate or seal. Anything phrased as output from the product is a claim the brand has not made, and a surface you describe in words is a surface nobody designed. If the document says such things must be real, you cannot write one: leave it out of the frame.

The copy fields are recorded separately so a human can check the render against what was asked for. \`headline\`, \`supportLine\`, \`cta\` and \`closeLine\` must match the quoted words in \`imagePrompt\` character for character.

\`accentHex\` is a single colour from the brand's stated palette. If the document says never to mix two accents in one frame, that rule binds here.

Answer only through the schema.`;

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
  const seen = new Map<string, string>();
  const clashes: string[] = [];
  for (const c of creatives) {
    // Compare on content words, so "wooden stake" and "a stake, close" collide.
    const key = c.subject
      .toLowerCase()
      .replace(/[^a-z ]/g, " ")
      .split(/\s+/)
      .filter(
        (w) => w.length > 3 && !["with", "that", "into", "from"].includes(w),
      )
      .sort()
      .join(" ");
    const prior = seen.get(key);
    if (prior) clashes.push(`${prior} and ${c.id} are both "${c.subject}"`);
    else seen.set(key, c.id);
  }
  return clashes;
}

function promptGaps(c: LiteCreative): string[] {
  const missing: string[] = [];
  if (!c.imagePrompt.includes(c.headline)) missing.push("headline");
  if (c.supportLine && !c.imagePrompt.includes(c.supportLine)) {
    missing.push("support line");
  }
  if (!c.imagePrompt.includes(c.closeLine)) missing.push("close line");
  return missing;
}

export async function liteCampaign(opts: {
  runId: string;
  source: string;
  text: string;
  count: number;
  mode: Mode;
  steer?: string;
}): Promise<LiteCampaign> {
  const { data, usage } = await structured({
    schema: LiteCampaign,
    model: MODELS.worker,
    // `low` was a cost decision and it showed: it returned the safe idea every
    // time, and twice returned `bigIdea` verbatim identical to `tagline`.
    // Divergence is the one thing this call exists to do, so it gets room to
    // think. Roughly doubles the text leg — to about five cents. Worth it.
    effort: "medium",
    maxTokens: 12_000,
    system: [{ text: SYSTEM }, { text: MODES[opts.mode] }],
    content:
      `Here is the brand's own document, as extracted text.\n\n<document source="${opts.source}">\n${opts.text}\n</document>\n\n` +
      `Return the campaign with exactly ${opts.count} image creatives.` +
      (opts.steer
        ? `\n\nThe client has asked you to work within this: "${opts.steer}"`
        : ""),
  });

  for (const clash of sharedSubjects(data.creatives)) {
    console.warn(`  ! one subject, two frames: ${clash}`);
  }

  for (const c of data.creatives) {
    const missing = promptGaps(c);
    if (missing.length === 0) continue;
    console.warn(
      `  ! ${c.id}: ${missing.join(", ")} not quoted in the image prompt.`,
    );
    // The close is a brand mandatory, so append it rather than ship a frame
    // without it. The rest is only reported: bolting a headline onto the end of
    // a prompt puts it somewhere the art direction never accounted for.
    if (missing.includes("close line")) {
      c.imagePrompt += ` Set the words "${c.closeLine}" small and low in the frame, well inside the bottom edge.`;
      console.warn(`    appended the close line to the prompt.`);
    }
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
  const margin = Math.max(dx, dy) * 2;
  return (
    ` FRAMING, CRITICAL: this ${rw}x${rh} frame gets cut down to ${plan.crop.w}x${plan.crop.h} — ` +
    `${cut} is thrown away. Compose for that smaller rectangle. Every letter, including the full ` +
    `height of its ascenders and descenders, must sit at least ${margin}px clear of all four edges ` +
    `of the ${rw}x${rh} canvas. Type touching an edge comes back sliced in half.`
  );
}

export type Quality = "low" | "medium" | "high";

export async function liteRender(opts: {
  runId: string;
  campaign: LiteCampaign;
  quality: Quality;
}): Promise<{ saved: string[]; failed: string[] }> {
  const saved: string[] = [];
  const failed: string[] = [];

  for (const [i, c] of opts.campaign.creatives.entries()) {
    const label = `${i + 1}/${opts.campaign.creatives.length} ${c.id}`;
    try {
      console.log(`  → ${label} (${c.aspect}, ${opts.quality})…`);
      const render = () =>
        renderImage({
          prompt: c.imagePrompt + cropNote(c.aspect),
          aspect: c.aspect as Aspect,
          // The hero model for anything carrying type: the volume tier is the
          // speed tier, and legible lettering is the first thing speed costs you.
          model: MODELS.imageHero,
          quality: opts.quality,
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

      const rel = `images/${c.id}.png`;
      await saveBinary(opts.runId, rel, result.png);
      await record(opts.runId, {
        stage: "lite-render",
        kind: "image",
        model: MODELS.imageHero,
        costUsd: result.costUsd,
        detail: `${c.id} · ${c.aspect} · ${opts.quality} · type in-frame`,
      });
      saved.push(rel);
      console.log(`    saved ${rel} · $${result.costUsd.toFixed(4)}`);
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
    `_From ${opts.source} · ${c.creatives.length} creatives · ${opts.mode} register · type set by the image model · lite path, no guardian review._`,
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

  lines.push(`## Creatives`, ``);
  for (const [i, cr] of c.creatives.entries()) {
    const rel = `images/${cr.id}.png`;
    lines.push(
      `### ${i + 1}. ${cr.id} · ${cr.aspect} · accent ${cr.accentHex}`,
      ``,
      cr.concept,
      ``,
      opts.saved.includes(rel) ? `![${cr.id}](${rel})` : `_Not rendered._`,
      ``,
      `**Words asked for** — check these against the render, letter by letter:`,
      ``,
      `- Headline — "${cr.headline}"`,
      ...(cr.supportLine ? [`- Support — "${cr.supportLine}"`] : []),
      `- CTA — "${cr.cta}"`,
      `- Close — "${cr.closeLine}"`,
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
