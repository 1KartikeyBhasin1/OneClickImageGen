import { z } from "zod";

/**
 * Campaign-side contracts: the concept (S4), the deliverables (S5/S6), the
 * guardian verdict (S7) and the compiled render jobs (S8).
 *
 * Note the deliverables come back as three named arrays rather than one tagged
 * union array. A discriminated union turns into `anyOf` in JSON schema, which
 * strict structured output handles poorly; three arrays are unambiguous and let
 * each format carry exactly the fields it needs.
 */

const Aspect = z.enum(["1:1", "4:5", "9:16", "16:9"]);

// ── S4: the idea ──────────────────────────────────────────────────────────────

export const CampaignConcept = z.object({
  bigIdea: z.string().describe("One sentence. The organising thought."),
  rationale: z.string().describe("Why this idea, for this brand, for this audience, now"),
  tagline: z.string(),
  manifesto: z.string().describe("60-120 words in the brand's voice"),
  pillars: z.array(
    z.object({
      name: z.string(),
      angle: z.string(),
      emotion: z.string(),
    }),
  ),
  noveltyVsPrior: z
    .string()
    .describe("How this departs from priorCampaign.whatToAvoidRepeating"),
  selfScore: z.object({
    craft: z.number().int().min(1).max(10),
    onBrand: z.number().int().min(1).max(10),
    novelty: z.number().int().min(1).max(10),
    feasibility: z.number().int().max(10).min(1),
    reasoning: z.string(),
  }),
  rejected: z
    .array(z.object({ bigIdea: z.string(), whyNot: z.string() }))
    .describe("The ideas considered and dropped — kept so you can overrule the pick"),
});
export type CampaignConcept = z.infer<typeof CampaignConcept>;

// ── S5/S6: the deliverables ───────────────────────────────────────────────────

export const ImageBrief = z.object({
  id: z.string().describe("Stable slug, e.g. 'img-01-hero'"),
  pillar: z.string(),
  objective: z.string(),
  visualDirection: z
    .string()
    .describe("Subject, composition, lighting, grade. Written for an image model."),
  copy: z.object({
    headline: z.string(),
    subhead: z.string().nullable(),
    cta: z.string(),
  }),
  aspect: Aspect,
  placement: z.string().describe("e.g. 'Instagram feed', 'Meta static ad'"),
});

export const CarouselBrief = z.object({
  id: z.string(),
  pillar: z.string(),
  narrativeArc: z.string().describe("How the slides build, start to finish"),
  slides: z.array(
    z.object({
      role: z.string().describe("e.g. hook, problem, proof, payoff, CTA"),
      visualDirection: z.string(),
      headline: z.string(),
      body: z.string().nullable(),
    }),
  ),
  caption: z.string(),
  aspect: z.enum(["4:5", "1:1"]),
});

/**
 * ReelBrief is a *script pack*, not a render job — video generation happens
 * outside this system. `videoPrompt` is deliberately model-neutral and
 * self-contained so it pastes into any tool, and `keyFrameSpec` is what we
 * actually render here: the shot's first frame, built from the brand
 * reference kit, ready to drop into an image-to-video tool.
 */
export const ReelBrief = z.object({
  id: z.string(),
  pillar: z.string(),
  hook: z.string().describe("The first 2 seconds, in words"),
  totalDurationSec: z.number().int().min(6).max(60),
  aspect: z.literal("9:16"),
  shots: z.array(
    z.object({
      n: z.number().int(),
      beat: z.string().describe("What this shot does for the story"),
      durationSec: z.number().int().min(2).max(15),
      videoPrompt: z
        .string()
        .describe(
          "Paste-ready, self-contained: subject, action, camera move, lens, lighting, grade, audio cue",
        ),
      cameraMove: z.string(),
      lighting: z.string(),
      subjectAction: z.string(),
      keyFrameSpec: z.string().describe("Still-image prompt for this shot's first frame"),
      onScreenText: z.string().nullable(),
      voLine: z.string().nullable(),
      sfx: z.string().nullable(),
    }),
  ),
  musicDirection: z.string(),
  caption: z.string(),
  editingNotes: z.string().describe("Cut rhythm, transitions, text timing"),
});

export const DeliverablePlan = z.object({
  images: z.array(ImageBrief),
  carousels: z.array(CarouselBrief),
  reels: z.array(ReelBrief),
});

export type ImageBrief = z.infer<typeof ImageBrief>;
export type CarouselBrief = z.infer<typeof CarouselBrief>;
export type ReelBrief = z.infer<typeof ReelBrief>;
export type DeliverablePlan = z.infer<typeof DeliverablePlan>;

// ── S7: the guardian ──────────────────────────────────────────────────────────

export const GuardianVerdict = z.object({
  pass: z.boolean(),
  scores: z.object({
    onBrandVoice: z.number().int().min(1).max(10),
    onBrandVisual: z.number().int().min(1).max(10),
    noveltyVsPrior: z.number().int().min(1).max(10),
    mandatoriesCovered: z.number().int().min(1).max(10),
    formatFitness: z.number().int().min(1).max(10),
  }),
  violations: z.array(
    z.object({
      deliverableId: z.string(),
      rule: z.string().describe("Which brand rule or mandatory this breaks"),
      severity: z.enum(["blocker", "major", "minor"]),
      fix: z.string().describe("The specific edit that would resolve it"),
    }),
  ),
  summary: z.string(),
});
export type GuardianVerdict = z.infer<typeof GuardianVerdict>;

// ── S8: compiled render jobs ──────────────────────────────────────────────────

export const AssetSpec = z.object({
  id: z.string(),
  deliverableId: z.string(),
  type: z.enum(["still", "slide", "keyframe", "anchor"]),
  model: z.string(),
  prompt: z.string(),
  /** Reference-kit asset ids riding along on the edits call. Empty = pure generation. */
  referenceAssetIds: z.array(z.string()),
  aspect: Aspect,
  complexity: z.enum(["low", "medium", "high"]),
  /** Text the compose layer will overlay in code — NOT rendered by the model. */
  overlay: z
    .object({
      headline: z.string().nullable(),
      subhead: z.string().nullable(),
      cta: z.string().nullable(),
    })
    .nullable(),
});
export type AssetSpec = z.infer<typeof AssetSpec>;
