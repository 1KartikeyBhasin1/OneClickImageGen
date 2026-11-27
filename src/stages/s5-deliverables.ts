import { z } from "zod";
import { MODELS } from "../config.ts";
import type { BrandBrief } from "../schemas/brand.ts";
import {
  CarouselBrief,
  type DeliverablePlan,
  ImageBrief,
  ReelBrief,
  type CampaignConcept,
} from "../schemas/campaign.ts";
import { briefBlock, conceptBlock } from "../prompts/brand-context.ts";
import { structured, type SystemBlock } from "../providers/anthropic.ts";
import { record, saveJson } from "../run/store.ts";

/**
 * S5 — the deliverables.
 *
 * Three calls, run in parallel, one per format. Not one big call, for two
 * reasons: a single response carrying five stills, two carousels and three
 * full reel scripts runs 20-30k output tokens and risks truncating mid-schema,
 * and each format needs genuinely different craft instructions that would
 * dilute each other in one prompt.
 *
 * All three are handed a byte-identical brand brief and concept, so they can't
 * drift into three slightly different campaigns. They do NOT share a prompt
 * cache: each has its own response schema, and the schema is part of the
 * cached prefix (see brand-context.ts), so three schemas means three cache
 * entries. Parallel costs nothing extra because of that, and buys back the
 * latency of the slowest one instead of the sum.
 *
 * Each format is separately re-runnable, which is what the guardian's repair
 * pass and the UI's per-deliverable regenerate both need — and those re-runs
 * are where the cache actually pays, since they reuse their own schema.
 */

const ImagesOut = z.object({ images: z.array(ImageBrief) });
const CarouselsOut = z.object({ carousels: z.array(CarouselBrief) });
const ReelsOut = z.object({ reels: z.array(ReelBrief) });

/** Shared across all three: how copy and pixels divide up in this system. */
const CRAFT = `How this system renders your work, which changes how you should write it:

**Headlines are never generated into the image.** They are typeset in code afterwards, in the brand's own fonts, at exact sizes. Never ask the image model for words, logos, labels, signage or prices — an image prompt that says "with the headline across the top" produces mangled letterforms and wastes a render.

This binds three fields specifically — \`visualDirection\`, each slide's \`visualDirection\`, and \`keyFrameSpec\` — because every one of them is sent verbatim to an image model. It is not advice about the finished asset; it is a constraint on those strings. The compositing layer appends "absolutely no text anywhere in the frame" to each of them, so a string that also asks for a headline sends the renderer two contradicting orders and you get garbage.

The consequence is counter-intuitive, so be explicit about it: **describe the empty space where type will go, never the type itself.** Not "the tagline in large serif above the wordmark" but "the lower third is flat, even colour, entirely empty". Not "a small uppercase letter-spaced eyebrow at the top" but "the top eighth is unbroken plain surface". Where a frame is pure typography — an end card, a tagline slide, a title — the correct \`keyFrameSpec\` or \`visualDirection\` is the empty field it is set on and nothing else: "flat Paper #F4F1EA, completely empty, no marks". Put the actual words in \`copy\`, \`headline\` or \`onScreenText\`, which is where the typesetter reads them from. A graphic element that is not a glyph — a rule, a dot, a bar of accent colour, a frame edge — is fine to describe.

**The type always lands in the bottom third.** That is fixed by the compositing layer, not a choice. So write \`visualDirection\` with the bottom third of the frame deliberately calm — an out-of-focus foreground, a plain road surface, a shadow, open water, bare wall — and put the subject, the faces and any detail that carries the idea in the upper two thirds. Reserving the top for type instead is wasted: it will be covered at the bottom regardless, and whatever you put there will be hidden.

**Visual direction is written for an image model, not for a human.** Concrete and physical: subject, what it is doing, framing and lens, where the light comes from and how hard it is, surface and texture, colour grade. "Aspirational and premium" renders nothing. "Low-angle on a matte sage bottle on wet concrete, single hard light from the left, long shadow, 35mm, cool desaturated grade, rain beading on the surface" renders something.

**Vary the set deliberately.** If every frame is a centred product on a plinth, the campaign reads as a catalogue. Move between scales — macro detail, product in hand, product in a room, no product at all — and between warmths. The through-line comes from the palette, the grade and the light, not from repeating the same composition.`;

const IMAGES_SYSTEM = `You are an art director writing the still-image executions for an approved campaign.

${CRAFT}

For each still:
- \`objective\` is the job this one frame does. Across the set, cover different jobs: stop the scroll, make the promise concrete, answer an objection, show the product honestly, land the line.
- \`copy.headline\` is six words or fewer where you can manage it, and in the brand's voice — check \`voice.lexicon.avoid\`.
- \`copy.cta\` is a real action, not "Learn more", unless the brand's own voice is that plain.
- \`aspect\` is "4:5" for feed-first work and "1:1" where the frame genuinely wants to be square. Use "9:16" only for a story-first execution.
- \`id\` is a stable slug like "img-01-hook".

Spread the set across all the campaign's pillars rather than loading one. Answer only through the provided schema.`;

const CAROUSELS_SYSTEM = `You are an art director writing the carousel executions for an approved campaign.

${CRAFT}

A carousel is a story with a swipe tax: every slide has to earn the next one.
- Slide 1 works entirely alone. It is the only slide most people see, and it is the thumbnail — so it must hook without depending on slide 2 to make sense.
- \`narrativeArc\` is the shape in one sentence: what the reader believes at slide 1 and what has changed by the last.
- Each slide's \`role\` names its job (hook, tension, reframe, proof, demonstration, payoff, CTA). No two adjacent slides do the same job.
- \`headline\` per slide: eight words maximum, readable at thumbnail size. \`body\` only where a line genuinely needs support — null is usually the better answer.
- The final slide carries the action.
- 5 to 7 slides. A 10-slide carousel is a sign the idea needed editing.
- \`caption\` is the post caption: written for the feed, in the brand's voice, not a summary of the slides.

Answer only through the provided schema.`;

const REELS_SYSTEM = `You are a director writing short vertical video scripts for an approved campaign.

Important: this system does NOT generate the video. You are writing a production pack that a human will take into a video generation tool. That shapes everything:

- \`videoPrompt\` must be completely self-contained and tool-neutral. Someone will paste that one string, with no other context, into a video model. It must therefore carry the subject, the action, the camera move, the lens, the lighting, the colour grade and the setting in that single string — no "same as shot 1", no "the bottle from before", no reference to the campaign. Write it as one dense paragraph of physical description.
- \`keyFrameSpec\` is a STILL image prompt for this shot's first frame, and it IS rendered by this system, from the brand's reference material, so the frames arrive matching the brand exactly and a human can drive image-to-video from them. Describe the frozen moment, not the motion — and because it goes straight to an image model, it is bound by the no-words rule above: no tagline, no wordmark, no action word, no serif/sans instruction, no underline under a word. Reserve the space instead.
- Both must describe something a video model can actually do: one continuous shot, one or two subjects, a single camera move. No crowd scenes, no dialogue that needs lip-sync, no text animating on screen, no cuts inside a shot.

Craft:
- The hook lands inside two seconds, and it is visual. Nobody has the sound on yet.
- The whole thing must be comprehensible silent. Voiceover and music are enrichment; \`onScreenText\` carries meaning.
- 3 to 5 shots. \`durationSec\` across the shots must sum exactly to \`totalDurationSec\`.
- 15 to 30 seconds total unless the idea genuinely needs otherwise.
- \`onScreenText\` is short enough to read at the pace of the cut. Null where the frame speaks for itself.
- \`editingNotes\` covers cut rhythm, transitions and text timing — what an editor needs that the shot list doesn't say.
- \`caption\` is the post caption in the brand's voice.
- Honour \`visual.motionStyle\` where the brief has one.

Answer only through the provided schema.`;

export type FormatOpts = {
  brief: BrandBrief;
  concept: CampaignConcept;
  count: number;
  /** Guardian violations to correct on a re-run. Omitted on the first pass. */
  fixes?: string;
};

function shared(o: FormatOpts): SystemBlock[] {
  // Cached blocks first, same order everywhere, or the prefix match breaks and
  // every call pays full price.
  return [briefBlock(o.brief), conceptBlock(o.concept)];
}

function task(o: FormatOpts, noun: string): string {
  const base = `Write ${o.count} ${noun} for this campaign.`;
  return o.fixes
    ? `${base}\n\nThis is a revision. A brand compliance review raised the following, and your new version must resolve every item while keeping everything that was already working:\n\n${o.fixes}`
    : base;
}

export async function planImages(o: FormatOpts) {
  return structured({
    schema: ImagesOut,
    model: MODELS.thinking,
    effort: "high",
    maxTokens: 20_000,
    system: [...shared(o), { text: IMAGES_SYSTEM }],
    content: task(o, "still-image executions"),
  });
}

export async function planCarousels(o: FormatOpts) {
  return structured({
    schema: CarouselsOut,
    model: MODELS.thinking,
    effort: "high",
    maxTokens: 20_000,
    system: [...shared(o), { text: CAROUSELS_SYSTEM }],
    content: task(o, "carousel executions"),
  });
}

export async function planReels(o: FormatOpts) {
  return structured({
    schema: ReelsOut,
    model: MODELS.thinking,
    effort: "high",
    maxTokens: 32_000,
    system: [...shared(o), { text: REELS_SYSTEM }],
    content: task(o, "short vertical video scripts"),
  });
}

export async function planDeliverables(opts: {
  runId: string;
  brief: BrandBrief;
  concept: CampaignConcept;
  counts?: { images?: number; carousels?: number; reels?: number };
}): Promise<DeliverablePlan> {
  const base = { brief: opts.brief, concept: opts.concept };

  const [images, carousels, reels] = await Promise.all([
    planImages({ ...base, count: opts.counts?.images ?? 5 }),
    planCarousels({ ...base, count: opts.counts?.carousels ?? 2 }),
    planReels({ ...base, count: opts.counts?.reels ?? 3 }),
  ]);

  const plan: DeliverablePlan = {
    images: images.data.images,
    carousels: carousels.data.carousels,
    reels: reels.data.reels,
  };

  const all = [images.usage, carousels.usage, reels.usage];
  const sum = (pick: (u: (typeof all)[number]) => number) => all.reduce((n, u) => n + pick(u), 0);
  const costUsd = sum((u) => u.costUsd);

  await saveJson(opts.runId, "deliverables", plan);
  await record(opts.runId, {
    stage: "s5-deliverables",
    kind: "claude",
    model: MODELS.thinking,
    costUsd,
    tokens: {
      in: sum((u) => u.inputTokens),
      out: sum((u) => u.outputTokens),
      cacheWrite: sum((u) => u.cacheWriteTokens),
      cacheRead: sum((u) => u.cacheReadTokens),
    },
    detail: summarise(plan),
  });

  return plan;
}

export function summarise(plan: DeliverablePlan): string {
  return (
    `${plan.images.length} stills · ` +
    `${plan.carousels.length} carousels (${plan.carousels.reduce((s, c) => s + c.slides.length, 0)} slides) · ` +
    `${plan.reels.length} reels (${plan.reels.reduce((s, r) => s + r.shots.length, 0)} shots)`
  );
}
