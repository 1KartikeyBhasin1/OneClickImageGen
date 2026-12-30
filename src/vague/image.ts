import OpenAI, { toFile } from "openai";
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
 * One thing may ride along: reference pictures. That is not art direction
 * sneaking back in — it is identity. When the frame has to contain a
 * particular person or object, no amount of describing them in words will get
 * their face right, and describing them is exactly the specifying this
 * pipeline avoids. So the pictures go in and the prompt stays vague. The call
 * becomes `images.edit`; the prompt still crosses verbatim.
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
  /** "generate" with no references, "edit" with them. */
  path: "generate" | "edit";
};

/** A picture the frame has to contain, rather than a description of one. */
export type DrawRef = { name: string; data: Buffer };

export async function drawVague(opts: {
  /** Sent verbatim. Nothing is prepended, appended or rewritten. */
  prompt: string;
  model?: string;
  size?: "1024x1024" | "1024x1536" | "1536x1024";
  quality?: "low" | "medium" | "high";
  /** Pictures that must appear in the frame. Switches the call to images.edit. */
  refs?: DrawRef[];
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

  const refs = opts.refs ?? [];
  const path = refs.length > 0 ? "edit" : "generate";

  // No `input_fidelity` on either branch: the hero model rejects it outright
  // (400 invalid_input_fidelity_model), as src/providers/openai-image.ts
  // records, and the docs say to omit it for gpt-image-2 regardless.
  const response =
    path === "edit"
      ? await openai.images.edit({
          model,
          image: await Promise.all(
            refs.map((r) => toFile(r.data, r.name, { type: "image/png" })),
          ),
          prompt: opts.prompt,
          size,
          quality,
        })
      : await openai.images.generate({ model, prompt: opts.prompt, size, quality });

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
    path,
  };
}
