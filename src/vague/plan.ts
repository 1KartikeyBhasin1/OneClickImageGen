import type { Asset, Plan } from "../plans/schema.ts";
import { IMAGES_PAUSED } from "../config.ts";
import { drawVague, type DrawRef, type Drawn } from "./image.ts";

/**
 * A month's pictures, drawn from the prompts the plan already wrote.
 *
 * Nothing here decides what a frame looks like. The plan writer did that, one
 * `imagePrompt` per asset, while it had the campaign, the week's theme, the
 * client's library and the earlier months in front of it — which is the only
 * point in this system that knows what this particular post is for. By the
 * time we get here the thinking is finished and the job is clerical: find the
 * assets that have a prompt, send each one through unchanged, keep what comes
 * back.
 *
 * The prompts are deliberately loose (see house/planning.md), so the image
 * model is doing the composing. That is the arrangement, not a gap in it.
 *
 * Drawn one at a time rather than all at once. A month is twenty-odd assets
 * and a frame is real money, so a bad prompt should be visible after the first
 * one rather than after the twentieth, and `onDrawn` exists so the caller can
 * show them landing.
 */

/** The default: portrait, the nearest standard size to a feed post. */
const SIZE = "1024x1536" as const;

export type AssetDraw = {
  code: string;
  label: string;
  title: string;
  /** Exactly what was sent. Nothing is prepended, appended or rewritten. */
  prompt: string;
  drawn: Drawn | null;
  /** Set when this one asset failed; the rest of the month still runs. */
  error: string | null;
};

export type PlanDraw = {
  draws: AssetDraw[];
  /** Assets with no picture of their own, so nothing to draw. */
  skipped: number;
  costUsd: number;
};

/** The assets this would draw, without drawing them. */
export function drawable(plan: Plan, only?: string[]): Asset[] {
  const wanted = only?.length ? new Set(only.map((c) => c.toUpperCase())) : null;
  return plan.assets.filter(
    (a) => !!a.imagePrompt?.trim() && (!wanted || wanted.has(a.code.toUpperCase())),
  );
}

export async function drawPlanAssets(opts: {
  plan: Plan;
  /** Asset codes to draw. Omitted, every asset that has a prompt.  */
  only?: string[];
  /**
   * Pictures that must appear in every frame — a face, a product. Identity,
   * not art direction: see the note in image.ts.
   */
  refs?: DrawRef[];
  imageModel?: string;
  size?: "1024x1024" | "1024x1536" | "1536x1024";
  quality?: "low" | "medium" | "high";
  /** A ceiling on the spend, in frames. */
  limit?: number;
  onDrawn?: (d: AssetDraw, i: number, total: number) => void | Promise<void>;
}): Promise<PlanDraw> {
  if (IMAGES_PAUSED) {
    throw new Error(
      "Image generation is paused. Set IMAGE_GENERATION=on in .env.local to draw a month.",
    );
  }

  const all = drawable(opts.plan, opts.only);
  const chosen = opts.limit ? all.slice(0, opts.limit) : all;
  const draws: AssetDraw[] = [];
  let costUsd = 0;

  for (const [i, a] of chosen.entries()) {
    const prompt = a.imagePrompt!.trim();
    const base = { code: a.code, label: a.label, title: a.title, prompt };
    try {
      const drawn = await drawVague({
        prompt,
        refs: opts.refs,
        model: opts.imageModel,
        size: opts.size ?? SIZE,
        quality: opts.quality,
      });
      costUsd += drawn.costUsd;
      const d: AssetDraw = { ...base, drawn, error: null };
      draws.push(d);
      await opts.onDrawn?.(d, i, chosen.length);
    } catch (err) {
      // One asset failing is not the month failing. The prompt is kept either
      // way, because it is the thing worth looking at when a frame goes wrong.
      const d: AssetDraw = {
        ...base,
        drawn: null,
        error: err instanceof Error ? err.message : String(err),
      };
      draws.push(d);
      await opts.onDrawn?.(d, i, chosen.length);
    }
  }

  // Counted over the whole month, not over `only`: it answers "how much of
  // this plan has no picture", which does not change because one asset was
  // asked for.
  const withPrompt = opts.plan.assets.filter((a) => !!a.imagePrompt?.trim()).length;
  return { draws, skipped: opts.plan.assets.length - withPrompt, costUsd };
}
