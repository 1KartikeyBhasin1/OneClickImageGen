import OpenAI from "openai";
import { IMAGE_PRICING, IMAGES_PAUSED, ImagesPausedError, MODELS } from "../config.ts";

/**
 * The plain draw: a prompt in, a picture out, and nothing in between.
 *
 * This is the same path as `app/plain` — one `images.generate` call, the
 * prompt crossing exactly as written — rather than
 * `src/providers/openai-image.ts`, which is the house adapter and does the
 * opposite on purpose: a blank brand-tinted canvas underlaid, the reference
 * kit attached, an aspect crop on the way out. Every one of those is a
 * decision taken away from the model, and taking decisions away from the model
 * is the thing this pipeline exists to stop doing.
 *
 * The pause in `src/config.ts` is honoured here, unlike in the `app/plain`
 * spike. That spike was a button a person pressed; this runs off the back of
 * report generation, so without the guard a loop over a client list would draw
 * for every one of them at roughly ₹3 a frame before anyone noticed.
 */

const openai = new OpenAI();

export type Drawn = {
  png: Buffer;
  model: string;
  size: string;
  quality: string;
  costUsd: number;
  seconds: number;
};

export async function drawVague(opts: {
  /** Sent verbatim. Nothing is prepended, appended or rewritten. */
  prompt: string;
  model?: string;
  size?: "1024x1024" | "1024x1536" | "1536x1024";
  quality?: "low" | "medium" | "high";
}): Promise<Drawn> {
  if (IMAGES_PAUSED) throw new ImagesPausedError();
  if (!opts.prompt.trim()) throw new Error("No prompt to draw from.");
  if (!process.env.OPENAI_API_KEY) {
    throw new Error("No OPENAI_API_KEY in .env.local, so there is nothing to call.");
  }

  const model = opts.model ?? MODELS.imageHero;
  const size = opts.size ?? "1024x1536";
  const quality = opts.quality ?? "high";
  const started = Date.now();

  const response = await openai.images.generate({ model, prompt: opts.prompt, size, quality });

  const b64 = response.data?.[0]?.b64_json;
  if (!b64) throw new Error("The image API returned no image data.");

  const usage = response.usage;
  const costUsd =
    ((usage?.input_tokens_details?.text_tokens ?? 0) * IMAGE_PRICING.textIn +
      (usage?.input_tokens_details?.image_tokens ?? 0) * IMAGE_PRICING.imageIn +
      (usage?.output_tokens ?? 0) * IMAGE_PRICING.imageOut) /
    1_000_000;

  return {
    png: Buffer.from(b64, "base64"),
    model,
    size,
    quality,
    costUsd,
    seconds: (Date.now() - started) / 1000,
  };
}
