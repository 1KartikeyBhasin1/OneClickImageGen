import OpenAI, { toFile } from "openai";
import sharp from "sharp";
import {
  ASPECT_PLAN,
  IMAGE_PRICING,
  IMAGES_PAUSED,
  ImagesPausedError,
  MODELS,
  type Aspect,
} from "../config.ts";

/**
 * Image adapter.
 *
 * The important call here is `edits`, not `generations`. Passing the brand
 * reference kit as `image[]` with `input_fidelity: "high"` is what makes 36
 * renders look like one campaign — consistency comes from shared reference
 * pixels, not from repeating adjectives in the prompt.
 */

export const openai = new OpenAI();

export type ImageReference = { id: string; filename: string; data: Buffer };

export type RenderResult = {
  png: Buffer;
  model: string;
  costUsd: number;
  tokens: { input: number; output: number };
};

function accountFor(usage: OpenAI.Images.ImagesResponse.Usage | undefined): {
  costUsd: number;
  tokens: { input: number; output: number };
} {
  if (!usage) return { costUsd: 0, tokens: { input: 0, output: 0 } };

  const textIn = usage.input_tokens_details?.text_tokens ?? 0;
  const imageIn = usage.input_tokens_details?.image_tokens ?? 0;
  const costUsd =
    (textIn * IMAGE_PRICING.textIn +
      imageIn * IMAGE_PRICING.imageIn +
      usage.output_tokens * IMAGE_PRICING.imageOut) /
    1_000_000;

  return { costUsd, tokens: { input: usage.input_tokens, output: usage.output_tokens } };
}

function firstImage(response: OpenAI.Images.ImagesResponse): Buffer {
  const b64 = response.data?.[0]?.b64_json;
  if (!b64) throw new Error("Image API returned no image data.");
  return Buffer.from(b64, "base64");
}

/**
 * Crop the rendered size down to the exact social dimensions. Always a crop,
 * never an upscale: 4:5 and 9:16 both come out of the 1024x1536 portrait render.
 */
async function cropToAspect(png: Buffer, aspect: Aspect): Promise<Buffer> {
  const { crop } = ASPECT_PLAN[aspect];
  return sharp(png)
    .resize({ width: crop.w, height: crop.h, fit: "cover", position: "centre" })
    .png()
    .toBuffer();
}

/**
 * Render one asset.
 *
 * With `references`, this goes to /v1/images/edits: the first image is the one
 * being edited, the rest are references. We send a neutral brand-tinted canvas
 * first so the whole frame is open to composition, then logo / product / style
 * anchor as references behind it.
 */
export async function renderImage(opts: {
  prompt: string;
  aspect: Aspect;
  model?: string;
  complexity?: "low" | "medium" | "high";
  quality?: "low" | "medium" | "high" | "xhigh";
  references?: ImageReference[];
  /** Only for models that accept it; the hero model 400s on it. */
  inputFidelity?: "low" | "high";
  /** Skip the crop when you want the raw render (e.g. the style anchor). */
  raw?: boolean;
}): Promise<RenderResult> {
  if (IMAGES_PAUSED) throw new ImagesPausedError();
  const model = opts.model ?? MODELS.imageHero;
  const size = ASPECT_PLAN[opts.aspect].render;
  const refs = opts.references ?? [];

  let response: OpenAI.Images.ImagesResponse;

  if (refs.length > 0) {
    const canvas = await blankCanvas(size);
    const files = await Promise.all(
      [{ id: "canvas", filename: "canvas.png", data: canvas }, ...refs].map((r) =>
        toFile(r.data, r.filename, { type: "image/png" }),
      ),
    );

    response = await openai.images.edit({
      model,
      image: files,
      prompt: opts.prompt,
      size,
      // `input_fidelity: "high"` is NOT sent here. The current hero model
      // rejects it outright — 400 invalid_input_fidelity_model — which means
      // this reference path had never actually run against it. Pass the flag
      // only via `inputFidelity` below, and only for a model that takes it.
      ...(opts.inputFidelity ? { input_fidelity: opts.inputFidelity } : {}),
      ...(opts.complexity ? { complexity: opts.complexity } : {}),
      ...(opts.quality ? { quality: opts.quality } : {}),
    });
  } else {
    response = await openai.images.generate({
      model,
      prompt: opts.prompt,
      size,
      ...(opts.complexity ? { complexity: opts.complexity } : {}),
      ...(opts.quality ? { quality: opts.quality } : {}),
    });
  }

  const rendered = firstImage(response);
  const png = opts.raw ? rendered : await cropToAspect(rendered, opts.aspect);

  return { png, model, ...accountFor(response.usage) };
}

/**
 * Change a frame that already exists, from an instruction.
 *
 * The same `edits` endpoint as a reference render, with the finished picture
 * first instead of a blank canvas: that is what makes this a change to this
 * picture rather than another draw of the same prompt. No `input_fidelity` —
 * the hero model 400s on it — and no `markup`, which is the surgical path
 * below; here the whole frame is open and the prompt is what keeps it still.
 *
 * References are accepted but not expected. The frame being edited already
 * carries the brand's grade and type, so attaching the kit again mostly bills
 * for pixels the picture is made of.
 */
export async function editImage(opts: {
  image: Buffer;
  prompt: string;
  aspect: Aspect;
  model?: string;
  quality?: "low" | "medium" | "high" | "xhigh";
  references?: ImageReference[];
}): Promise<RenderResult> {
  if (IMAGES_PAUSED) throw new ImagesPausedError();
  const model = opts.model ?? MODELS.imageHero;

  const files = await Promise.all(
    [
      { filename: "frame.png", data: opts.image },
      ...(opts.references ?? []).map((r) => ({
        filename: r.filename,
        data: r.data,
      })),
    ].map((f) => toFile(f.data, f.filename, { type: "image/png" })),
  );

  // No `size`. A render asks for 1024x1536 and trims to 4:5 afterwards, so the
  // frame coming back in is already trimmed — asking for the render size again
  // would make the model stretch or re-stage the picture to fill a taller
  // canvas, which is the one thing a correction must not do. Left out, the
  // edit keeps the proportion it was given.
  const response = await openai.images.edit({
    model,
    image: files,
    prompt: opts.prompt,
    ...(opts.quality ? { quality: opts.quality } : {}),
  });

  // Sized on the way out exactly as a render is, so the changed frame is the
  // same pixel dimensions as the one it replaces. A frame that quietly changed
  // size between versions would break every comparison made against it.
  return {
    png: await cropToAspect(firstImage(response), opts.aspect),
    model,
    ...accountFor(response.usage),
  };
}

/**
 * Surgical revision for a QA failure: annotate the region to change on a
 * transparent PNG the same size as the image, and only that region is reworked.
 * `markup` and `mask` are mutually exclusive — never send both.
 */
export async function reviseImage(opts: {
  image: Buffer;
  annotation: Buffer;
  prompt: string;
  aspect: Aspect;
  model?: string;
  references?: ImageReference[];
}): Promise<RenderResult> {
  if (IMAGES_PAUSED) throw new ImagesPausedError();
  const model = opts.model ?? MODELS.imageHero;

  const files = await Promise.all(
    [
      { filename: "base.png", data: opts.image },
      ...(opts.references ?? []).map((r) => ({ filename: r.filename, data: r.data })),
    ].map((f) => toFile(f.data, f.filename, { type: "image/png" })),
  );

  const response = await openai.images.edit({
    model,
    image: files,
    markup: await toFile(opts.annotation, "markup.png", { type: "image/png" }),
    prompt: opts.prompt,
    input_fidelity: "high",
  });

  return { png: firstImage(response), model, ...accountFor(response.usage) };
}

async function blankCanvas(size: string): Promise<Buffer> {
  const [w, h] = size.split("x").map(Number);
  return sharp({
    create: {
      width: w ?? 1024,
      height: h ?? 1024,
      channels: 3,
      background: { r: 245, g: 245, b: 245 },
    },
  })
    .png()
    .toBuffer();
}
