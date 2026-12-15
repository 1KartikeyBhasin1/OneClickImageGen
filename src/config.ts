/**
 * Single source of truth for models, sizes and cost guards.
 *
 * Model IDs verified 2026-11-25. Two are easy to get wrong:
 *   - gpt-image-1 shut down 2026-10-23; the 2.6 pair replaced it.
 *   - Claude Opus 5.5 defaults to effort "medium" (not "high"), so every
 *     call site sets effort explicitly.
 */

export const MODELS = {
  /** Brand brief, ideation, creative direction, copy, reel scripts, vision QA. */
  thinking: process.env.MODEL_THINKING ?? "claude-opus-5-5",
  /** Guardian scoring and per-asset prompt compilation: cheap, repetitive. */
  worker: process.env.MODEL_WORKER ?? "claude-sonnet-5-5",
  /** Hero stills, key-frames, style anchor: consistency across edits. */
  imageHero: process.env.MODEL_IMAGE_HERO ?? "gpt-image-2.6-sunburst",
  /** Carousel slides and variants: speed tier. */
  imageVolume: process.env.MODEL_IMAGE_VOLUME ?? "gpt-image-2.6-flare",
} as const;

/** $ per 1M tokens. Cache reads are the third column. */
export const CLAUDE_PRICING: Record<string, { in: number; out: number; cacheRead: number }> = {
  "claude-opus-5-5": { in: 4, out: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { in: 2, out: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { in: 0.1, out: 0.5, cacheRead: 0.01 },
};

/** $ per 1M tokens, gpt-image-2.6. Image output is the dominant term. */
export const IMAGE_PRICING = { textIn: 5, imageIn: 8, imageOut: 30 } as const;

/**
 * The image API renders only these three sizes. Everything else is a crop.
 * Generating larger-then-cropping avoids upscaling, which is why 9:16 and 4:5
 * both come out of the 1024x1536 portrait render.
 */
export const RENDER_SIZES = ["1024x1024", "1024x1536", "1536x1024"] as const;
export type RenderSize = (typeof RENDER_SIZES)[number];

export type Aspect = "1:1" | "4:5" | "9:16" | "16:9";

export const ASPECT_PLAN: Record<Aspect, { render: RenderSize; crop: { w: number; h: number } }> = {
  "1:1": { render: "1024x1024", crop: { w: 1024, h: 1024 } },
  "4:5": { render: "1024x1536", crop: { w: 1024, h: 1280 } },
  "9:16": { render: "1024x1536", crop: { w: 864, h: 1536 } },
  "16:9": { render: "1536x1024", crop: { w: 1536, h: 864 } },
};

/**
 * Image generation is paused on the pdf-plans branch, which makes weekly plan
 * PDFs instead. Checked inside the image adapter, the one place every render,
 * edit and revision passes through, so no path through the studio, the API
 * routes or the scripts can reach a paid image call while it is off. Set
 * IMAGE_GENERATION=on to bring it back without touching code.
 */
export const IMAGES_PAUSED = process.env.IMAGE_GENERATION !== "on";

export class ImagesPausedError extends Error {
  constructor() {
    super(
      "Image generation is paused on this branch: it makes weekly plan PDFs instead. " +
        "Set IMAGE_GENERATION=on in .env.local to turn it back on.",
    );
  }
}

/** Cost guard: a runaway loop should hit this, not your card. */
export const MAX_RENDERS_PER_RUN = Number(process.env.MAX_RENDERS_PER_RUN ?? 48);

/** Where run artifacts live in local dev. */
export const RUNS_DIR = process.env.RUNS_DIR ?? "runs";

/**
 * Where client documents live, and where the UI puts an uploaded one.
 *
 * The folder is a convention the rest of the pipeline already depends on: a
 * standing brief is `<stem>.brief.md` beside the document, and the brand's mark
 * and look reference are found under `brand/<stem>/`. An upload that landed
 * anywhere else would quietly lose both, so it lands here.
 */
export const DECKS_DIR = process.env.DECKS_DIR ?? "decks";

/**
 * Where a client's own material lives: the mark, the look reference, and the
 * reference library under `brand/<stem>/references/`.
 *
 * Kept as one constant because a mark must never fall back to another client's
 * folder, and the loader enforces that by building every path from here.
 */
export const BRAND_DIR = process.env.BRAND_DIR ?? "brand";
