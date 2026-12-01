import { inr, USD_INR } from "./money.ts";
import type { Quality } from "./pipeline.ts";

/**
 * What a frame costs, and what a run is allowed to spend.
 *
 * This lived in `scripts/lite.ts`, which meant anything that was not the CLI —
 * the web UI, in particular — had to keep its own copy of the numbers. Two
 * copies of a price table is one wrong price table, so they live here and both
 * callers read them.
 */

/**
 * High by default: the image model is drawing the lettering, and legibility is
 * the first thing the cheaper tiers give up.
 *
 * Measured on 4:5, not guessed — high came back at $0.0424 a frame, about
 * ₹3.7. The dollar figures stay in these comments because that is what the
 * invoice says; `money.ts` turns them into rupees for anything a person reads.
 */
export const QUALITY_COST: Record<Quality, number> = {
  low: 0.015,
  medium: 0.035,
  high: 0.05,
};

export const QUALITIES = Object.keys(QUALITY_COST) as Quality[];

export function isQuality(q: string): q is Quality {
  return q in QUALITY_COST;
}

/**
 * The per-run ceiling, held in dollars like every other figure here.
 *
 * Set it in whichever currency you think in: `LITE_BUDGET_INR=150` wins if it
 * is there, `LITE_BUDGET_USD` otherwise, and the default is a dollar — about
 * ₹88, or two dozen frames.
 */
export const LITE_BUDGET = process.env.LITE_BUDGET_INR
  ? Number(process.env.LITE_BUDGET_INR) / USD_INR
  : Number(process.env.LITE_BUDGET_USD ?? 1);

/**
 * What each reference image adds to a frame.
 *
 * Any reference at all routes the render through `images.edit` instead of
 * `images.generate`, and every reference is then billed in as image input on
 * every frame of the set: measured at $0.067 against $0.043 for one. So this is
 * priced per reference rather than as a flag — four references across six
 * frames is twenty-four billed inputs, which is worth seeing before it happens
 * rather than after.
 */
export const REFERENCE_COST = 0.024;

/** What one reference adds to the thinking: an image for Claude to read. */
export const REFERENCE_THINKING_COST = 0.005;

export function perImageCost(quality: Quality, references: number): number {
  return (
    (QUALITY_COST[quality] ?? 0.05) + Math.max(0, references) * REFERENCE_COST
  );
}

/**
 * Whether `count` more frames fit in the budget, and the sentence to say if
 * they do not. Returns null when there is room.
 *
 * It returns a message rather than throwing because the two callers want
 * different things from the same arithmetic: the CLI prints it and stops, while
 * a run already past the thinking stage keeps the ideas it has paid for and
 * says why no pixels followed.
 */
export function overBudget(opts: {
  spent: number;
  count: number;
  quality: Quality;
  /** How many reference images every frame carries. */
  references: number;
}): string | null {
  const projected =
    opts.spent + opts.count * perImageCost(opts.quality, opts.references);
  if (projected <= LITE_BUDGET) return null;
  return (
    `${opts.count} renders would put this run near ${inr(projected)}, over the ` +
    `${inr(LITE_BUDGET)} budget. Ask for fewer frames` +
    (opts.references > 0 ? ", drop a reference" : "") +
    ", or raise LITE_BUDGET_INR."
  );
}

/**
 * What one change to a finished frame costs.
 *
 * A change is an edit, not a draw: the same output pixels as a render, plus the
 * frame itself going in as image input. That input is priced exactly like a
 * reference, because on the way in that is what it is.
 */
export function tweakCost(quality: Quality): number {
  return (QUALITY_COST[quality] ?? 0.05) + REFERENCE_COST;
}

/**
 * Whether one more change fits in the budget, and the sentence to say if it
 * does not.
 *
 * Separate from `overBudget` because the arithmetic is the same but the advice
 * is not: there are no frames to drop and no reference to remove. A run that
 * has reached its ceiling mid-revision can only be given more room.
 */
export function overBudgetTweak(opts: {
  spent: number;
  quality: Quality;
}): string | null {
  const projected = opts.spent + tweakCost(opts.quality);
  if (projected <= LITE_BUDGET) return null;
  return (
    `That change would put this run near ${inr(projected)}, over the ` +
    `${inr(LITE_BUDGET)} budget. Raise LITE_BUDGET_INR to keep working on it.`
  );
}

/**
 * What the thinking leg costs, give or take: one Sonnet call carrying the
 * document, the house doctrine and the brief.
 *
 * Measured across runs at $0.015-$0.025. It is here so the UI can price an
 * ideas-only run before it starts one, and it is called an estimate everywhere
 * it is shown — the real number lands in the ledger a minute later.
 */
export const THINKING_ESTIMATE = 0.02;
