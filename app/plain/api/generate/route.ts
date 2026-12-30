import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import OpenAI, { toFile } from "openai";

/**
 * The plain path: one prompt in, one picture out.
 *
 * Deliberately NOT wired to src/providers/openai-image.ts. That adapter builds
 * a brand composition — blank canvas underlay, reference kit, aspect crop — and
 * it is held shut by the branch-wide IMAGE_GENERATION pause. Here the prompt is
 * the whole request and the bytes the model returns are the whole answer.
 *
 * Three routes through, and which one runs is visible to the person:
 *
 *   1. prompt only          -> images.generate. The prompt crosses verbatim.
 *   2. prompt + images      -> images.edit. Still verbatim; the pictures ride along.
 *   3. web search enabled   -> responses.create with the web_search and
 *                              image_generation tools. A text model reads the
 *                              prompt, searches, and writes its OWN prompt for
 *                              the image model. Verbatim is over on this path,
 *                              which is why it is off unless asked for, and why
 *                              the prompt it actually used comes back out.
 *
 * It costs real money per click. One image per press is the only guard.
 */

/** Only these reach a paid API. An unknown model string is a 400, not a charge. */
const MODELS = ["gpt-image-2.6-sunburst", "gpt-image-2.6-flare"] as const;
/** The three the image API renders as standard. */
const SIZES = ["1024x1024", "1024x1536", "1536x1024"] as const;
const QUALITIES = ["low", "medium", "high", "xhigh"] as const;

/**
 * Reference images are billed as input pixels, so the door is only so wide.
 * Kept in step with src/plans/brand-slots.ts by hand: this route imports
 * nothing from src/, which is the whole point of it.
 */
const MAX_REFS = 8;
const MAX_REF_BYTES = 10 * 1024 * 1024;

/** The model that drives the web path. It orchestrates; it does not draw. */
const ORCHESTRATOR = process.env.PLAIN_WEB_MODEL ?? "gpt-5.4-mini";

/** $ per 1M tokens, gpt-image-2.6. Image output is the term that matters. */
const PRICING = { textIn: 5, imageIn: 8, imageOut: 30 } as const;
const USD_INR = Number(process.env.USD_INR_RATE ?? 88);

/** Outside public/, so a render is never served by accident — only by the GET below. */
const OUT_DIR = resolve(process.cwd(), "plain-out");

const openai = new OpenAI();

function isOneOf<T extends readonly string[]>(list: T, v: unknown): v is T[number] {
  return typeof v === "string" && (list as readonly string[]).includes(v);
}

type Incoming = {
  prompt: string;
  model: unknown;
  size: unknown;
  quality: unknown;
  web: boolean;
  files: File[];
};

/**
 * The browser sends multipart because it may carry pictures; curl and the
 * scripts send JSON because typing a multipart body by hand is miserable.
 */
async function readRequest(request: Request): Promise<Incoming> {
  const type = request.headers.get("content-type") ?? "";

  if (type.includes("multipart/form-data")) {
    const form = await request.formData();
    const files = form.getAll("image").filter((v): v is File => v instanceof File);
    return {
      prompt: String(form.get("prompt") ?? "").trim(),
      model: form.get("model"),
      size: form.get("size"),
      quality: form.get("quality"),
      web: form.get("web") === "on",
      files,
    };
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  return {
    prompt: typeof body?.prompt === "string" ? body.prompt.trim() : "",
    model: body?.model,
    size: body?.size,
    quality: body?.quality,
    web: body?.web === true || body?.web === "on",
    files: [],
  };
}

function accountFor(usage: OpenAI.Images.ImagesResponse.Usage | undefined) {
  if (!usage) return { costUsd: 0, tokens: { input: 0, output: 0 } };
  const textIn = usage.input_tokens_details?.text_tokens ?? 0;
  const imageIn = usage.input_tokens_details?.image_tokens ?? 0;
  const costUsd =
    (textIn * PRICING.textIn + imageIn * PRICING.imageIn + usage.output_tokens * PRICING.imageOut) /
    1_000_000;
  return { costUsd, tokens: { input: usage.input_tokens, output: usage.output_tokens } };
}

export async function POST(request: Request) {
  const incoming = await readRequest(request).catch(() => null);
  if (!incoming) {
    return Response.json({ error: "Could not read that request." }, { status: 400 });
  }

  const { prompt, web, files } = incoming;
  if (!prompt) {
    return Response.json({ error: "Write a prompt first." }, { status: 400 });
  }
  if (!isOneOf(MODELS, incoming.model)) {
    return Response.json({ error: "Pick a model this route knows." }, { status: 400 });
  }
  if (!isOneOf(SIZES, incoming.size)) {
    return Response.json({ error: "Pick a size the image API renders." }, { status: 400 });
  }
  if (!isOneOf(QUALITIES, incoming.quality)) {
    return Response.json({ error: "Pick a quality the image API accepts." }, { status: 400 });
  }
  if (files.length > MAX_REFS) {
    return Response.json(
      { error: `${files.length} pictures attached; ${MAX_REFS} is the limit.` },
      { status: 400 },
    );
  }
  for (const file of files) {
    if (!file.type.startsWith("image/")) {
      return Response.json({ error: `${file.name} is not an image.` }, { status: 400 });
    }
    if (file.size > MAX_REF_BYTES) {
      return Response.json(
        { error: `${file.name} is ${(file.size / 1e6).toFixed(1)}MB; 10MB is the limit.` },
        { status: 400 },
      );
    }
  }
  if (!process.env.OPENAI_API_KEY) {
    return Response.json(
      { error: "No OPENAI_API_KEY in .env.local, so there is nothing to call." },
      { status: 500 },
    );
  }

  const model = incoming.model;
  const size = incoming.size;
  const quality = incoming.quality;
  const started = Date.now();

  const loaded = await Promise.all(
    files.map(async (file) => ({
      name: file.name || "reference.png",
      type: file.type || "image/png",
      bytes: Buffer.from(await file.arrayBuffer()),
    })),
  );

  try {
    let png: Buffer;
    let costUsd = 0;
    let costApprox = false;
    let revisedPrompt: string | null = null;
    let searches: string[] = [];
    let path: "generate" | "edit" | "web";

    if (web) {
      path = "web";
      const content: OpenAI.Responses.ResponseInputContent[] = [
        { type: "input_text", text: prompt },
        ...loaded.map((r) => ({
          type: "input_image" as const,
          detail: "auto" as const,
          image_url: `data:${r.type};base64,${r.bytes.toString("base64")}`,
        })),
      ];

      const response = await openai.responses.create({
        model: ORCHESTRATOR,
        input: [{ role: "user", content }],
        tools: [
          { type: "web_search" },
          { type: "image_generation", model, size, quality },
        ],
      });

      // What the web actually got asked, so the person can see the detour.
      for (const item of response.output) {
        if (item.type === "web_search_call" && item.action?.type === "search") {
          searches.push(item.action.query ?? "");
        }
      }

      const drawn = response.output
        .filter((item) => item.type === "image_generation_call")
        .filter((item) => item.result);
      const last = drawn.at(-1);
      if (!last?.result) {
        const said = response.output_text?.trim();
        throw new Error(
          said
            ? `No picture came back. The model said: ${said}`
            : "No picture came back from the web path.",
        );
      }
      png = Buffer.from(last.result, "base64");
      revisedPrompt = last.revised_prompt ?? null;

      // The orchestrator's text tokens and the image tokens are billed at
      // different rates and the Responses usage does not split them, so this
      // is an estimate and is labelled as one rather than quietly rounded.
      const usage = response.usage;
      costUsd =
        ((usage?.input_tokens ?? 0) * PRICING.textIn +
          (usage?.output_tokens ?? 0) * PRICING.imageOut) /
        1_000_000;
      costApprox = true;
    } else if (loaded.length > 0) {
      path = "edit";
      const attached = await Promise.all(
        loaded.map((r) => toFile(r.bytes, r.name, { type: r.type })),
      );
      // No `input_fidelity`: the hero model rejects it outright (400
      // invalid_input_fidelity_model), as src/providers/openai-image.ts records.
      const response = await openai.images.edit({
        model,
        image: attached,
        prompt,
        size,
        quality,
      });
      const b64 = response.data?.[0]?.b64_json;
      if (!b64) throw new Error("The image API returned no image data.");
      png = Buffer.from(b64, "base64");
      costUsd = accountFor(response.usage).costUsd;
    } else {
      path = "generate";
      const response = await openai.images.generate({ model, prompt, size, quality });
      const b64 = response.data?.[0]?.b64_json;
      if (!b64) throw new Error("The image API returned no image data.");
      png = Buffer.from(b64, "base64");
      costUsd = accountFor(response.usage).costUsd;
    }

    const file = `${new Date().toISOString().replace(/[:.]/g, "-")}-${model.split("-").pop()}.png`;
    await mkdir(OUT_DIR, { recursive: true });
    await writeFile(join(OUT_DIR, file), png);

    return Response.json({
      file,
      model,
      size,
      quality,
      prompt,
      path,
      references: loaded.length,
      searches,
      revisedPrompt,
      costUsd,
      costInr: costUsd * USD_INR,
      costApprox,
      seconds: (Date.now() - started) / 1000,
    });
  } catch (error) {
    // The provider's own words: a refused prompt and a dead key look identical
    // once they are flattened into something generic.
    const message = error instanceof Error ? error.message : String(error);
    return Response.json({ error: message }, { status: 502 });
  }
}

/** Serve one finished render back. Name only — no paths, so nothing escapes plain-out/. */
export async function GET(request: Request) {
  const file = new URL(request.url).searchParams.get("file") ?? "";
  if (!/^[A-Za-z0-9._-]+\.png$/.test(file) || file.includes("..")) {
    return new Response("No such image.", { status: 400 });
  }

  const png = await readFile(join(OUT_DIR, file)).catch(() => null);
  if (!png) return new Response("No such image.", { status: 404 });

  return new Response(new Uint8Array(png), {
    headers: {
      "content-type": "image/png",
      "cache-control": "private, max-age=31536000, immutable",
    },
  });
}
