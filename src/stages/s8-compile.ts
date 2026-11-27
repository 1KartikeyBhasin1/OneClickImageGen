import type { Aspect } from "../config.ts";
import { MODELS } from "../config.ts";
import type { BrandBrief } from "../schemas/brand.ts";
import type { AssetSpec, DeliverablePlan } from "../schemas/campaign.ts";

/**
 * S8 — compile the plan into render jobs.
 *
 * This stage is deliberately NOT a model call. Every input it needs is already
 * written: `visualDirection` and `keyFrameSpec` came out of S5 phrased for an
 * image model, and what's left is appending the house style, the no-text rule
 * and the reference list. Spending a model call to concatenate strings would
 * add a dollar, a minute, and a new way for the prompt to drift off-brief.
 *
 * It also means the compile step is diffable: the exact prompt that will be
 * billed is visible in assets.json before a single render fires.
 */

/**
 * The style contract appended to every prompt.
 *
 * Reference images carry the grade and the light far better than words do, but
 * they can't carry a prohibition — there is no reference image for "no visible
 * logos". So the words handle the rules and the references handle the look.
 */
function houseStyle(brief: BrandBrief): string {
  const { visual } = brief;
  const palette = visual.palette.map((p) => `${p.hex} (${p.role})`).join(", ");

  return [
    `House style: ${visual.imageryStyle}`,
    palette ? `Palette, strictly: ${palette}.` : "",
    visual.doNot.length > 0 ? `Never: ${visual.doNot.join("; ")}.` : "",
    // Repeated on every single prompt because it is the one failure that costs
    // a whole render: the model will happily invent a wordmark if not told not to.
    "Absolutely no text, words, letters, numerals, logos, wordmarks, labels, packaging copy, signage or price tags anywhere in the frame. A frame containing any lettering is unusable.",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Where the typeset copy will land, so the render leaves it somewhere to live. */
const ROOM_FOR_COPY =
  "Composition note: the bottom third of the frame will have a headline typeset over it. Keep that area visually calm — open space, out-of-focus falloff, plain surface or shadow — with no important detail or faces there.";

/**
 * Should this render carry the product reference?
 *
 * Passing a product photo into `edits` pulls the actual product into the frame,
 * which is right for a product shot and wrong for a frame the art direction
 * deliberately built without one. Decided by whether the direction names a
 * product, rather than applied to everything — a forced product in a landscape
 * shot wastes the render.
 */
function wantsProduct(direction: string, brief: BrandBrief): boolean {
  const words = direction.toLowerCase();
  return brief.products.some((p) => {
    const name = p.name.toLowerCase();
    return (
      words.includes(name) ||
      name
        .split(/\s+/)
        .filter((w) => w.length > 4)
        .some((w) => words.includes(w))
    );
  });
}

function refsFor(direction: string, brief: BrandBrief): string[] {
  return wantsProduct(direction, brief) ? ["product", "anchor"] : ["anchor"];
}

export function compileAssets(opts: { brief: BrandBrief; plan: DeliverablePlan }): AssetSpec[] {
  const house = houseStyle(opts.brief);
  const specs: AssetSpec[] = [];

  const prompt = (direction: string, withCopy: boolean): string =>
    [direction, house, withCopy ? ROOM_FOR_COPY : ""].filter(Boolean).join("\n\n");

  for (const img of opts.plan.images) {
    specs.push({
      id: img.id,
      deliverableId: img.id,
      type: "still",
      model: MODELS.imageHero,
      prompt: prompt(img.visualDirection, true),
      referenceAssetIds: refsFor(img.visualDirection, opts.brief),
      aspect: img.aspect,
      // Stills are the hero assets and the ones most likely to run as paid
      // media, so they get the expensive model at full complexity.
      complexity: "high",
      overlay: {
        headline: img.copy.headline,
        subhead: img.copy.subhead,
        cta: img.copy.cta,
      },
    });
  }

  for (const car of opts.plan.carousels) {
    car.slides.forEach((slide, i) => {
      const n = String(i + 1).padStart(2, "0");
      specs.push({
        id: `${car.id}-s${n}`,
        deliverableId: car.id,
        type: "slide",
        // Slides are the volume: a 2x6 carousel is 12 renders on its own.
        // The cheaper model at medium complexity is the difference between a
        // $9 campaign and a $20 one, and a slide is mostly a backdrop for type.
        model: MODELS.imageVolume,
        prompt: prompt(slide.visualDirection, true),
        referenceAssetIds: refsFor(slide.visualDirection, opts.brief),
        aspect: car.aspect satisfies Aspect,
        complexity: "medium",
        overlay: { headline: slide.headline, subhead: slide.body, cta: null },
      });
    });
  }

  for (const reel of opts.plan.reels) {
    for (const shot of reel.shots) {
      const n = String(shot.n).padStart(2, "0");
      specs.push({
        id: `${reel.id}-k${n}`,
        deliverableId: reel.id,
        type: "keyframe",
        model: MODELS.imageHero,
        // No ROOM_FOR_COPY: a key frame is the first frame of a moving shot,
        // and `onScreenText` is animated in the edit, not baked in here.
        prompt: prompt(shot.keyFrameSpec, false),
        referenceAssetIds: refsFor(shot.keyFrameSpec, opts.brief),
        aspect: reel.aspect,
        complexity: "high",
        // Nothing is composited onto a key frame: whatever is drawn over it
        // would then be driven into motion by the video tool as part of the
        // image, which is not what on-screen text is supposed to do.
        overlay: null,
      });
    }
  }

  return specs;
}

/** Where a rendered asset lands inside the run folder. */
export function assetPath(spec: AssetSpec): string {
  if (spec.type === "slide") return `assets/${spec.deliverableId}/${spec.id}.png`;
  if (spec.type === "keyframe") return `reels/${spec.deliverableId}/${spec.id}.png`;
  return `assets/${spec.id}.png`;
}

/**
 * Where the un-composited render is kept.
 *
 * Keeping the raw frame is what makes a copy change free: re-typesetting a
 * headline reads this file and redraws, instead of paying for the pixels again.
 */
export function rawPath(spec: AssetSpec): string {
  return `assets/.raw/${spec.id}.png`;
}
