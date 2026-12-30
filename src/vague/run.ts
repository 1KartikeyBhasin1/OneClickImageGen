import { IMAGES_PAUSED, MODELS } from "../config.ts";
import { record, saveBinary, saveText } from "../run/store.ts";
import { drawVague } from "./image.ts";
import { vaguePrompt } from "./prompt.ts";

/**
 * Report in, cover picture out.
 *
 * Two steps and one gate between them. The prompt is written first and saved
 * whether or not a picture follows it, because it costs cents and is the part
 * worth reading: if the frame is wrong, the line that asked for it is where
 * the wrongness will be, and it is the only thing here a person can edit.
 *
 * The run's own folder holds both, so a cover is reproducible from the files
 * beside it rather than from the terminal scrollback that drew it.
 */

/** Where the cover lands. A slug, so the reference picker can list it later. */
const COVER = "images/vague-cover.png";
const PROMPT_FILE = "vague-prompt.txt";

export type VagueCover = {
  prompt: string;
  /** The brand pictures that were in front of the writer. */
  sawImages: string[];
  promptCostUsd: number;
  /** Null when the picture was not drawn; `skipped` says why. */
  image: { file: string; model: string; costUsd: number; seconds: number } | null;
  skipped: string | null;
};

export async function vagueCover(opts: {
  runId: string;
  /** Defaults to the run's campaign.md. */
  report?: string;
  /** The model that writes the prompt. */
  model?: string;
  /** The model that draws it. */
  imageModel?: string;
  size?: "1024x1024" | "1024x1536" | "1536x1024";
  quality?: "low" | "medium" | "high";
  /** False writes the prompt and stops, for reading it before paying. */
  draw?: boolean;
}): Promise<VagueCover> {
  const written = await vaguePrompt({
    runId: opts.runId,
    report: opts.report,
    model: opts.model,
  });

  await saveText(opts.runId, PROMPT_FILE, `${written.prompt}\n`);
  await record(opts.runId, {
    stage: "vague-prompt",
    kind: "claude",
    model: opts.model ?? MODELS.thinking,
    costUsd: written.usage.costUsd,
    detail: `${written.sawImages.length} brand pictures read, no system prompt`,
    tokens: {
      in: written.usage.inputTokens,
      out: written.usage.outputTokens,
      cacheWrite: written.usage.cacheWriteTokens,
      cacheRead: written.usage.cacheReadTokens,
    },
  });

  const base = {
    prompt: written.prompt,
    sawImages: written.sawImages,
    promptCostUsd: written.usage.costUsd,
  };

  if (opts.draw === false) {
    return { ...base, image: null, skipped: "asked for the prompt only" };
  }
  if (IMAGES_PAUSED) {
    // Not an error here: the prompt is written and saved, and a report run
    // should not fail because the branch is not drawing today.
    await record(opts.runId, {
      stage: "vague-cover",
      kind: "note",
      model: "",
      costUsd: 0,
      detail: "image generation paused (IMAGE_GENERATION is not on)",
    });
    return {
      ...base,
      image: null,
      skipped: "image generation is paused — set IMAGE_GENERATION=on in .env.local to draw it",
    };
  }

  const drawn = await drawVague({
    prompt: written.prompt,
    model: opts.imageModel,
    size: opts.size,
    quality: opts.quality,
  });
  const file = await saveBinary(opts.runId, COVER, drawn.png);
  await record(opts.runId, {
    stage: "vague-cover",
    kind: "image",
    model: drawn.model,
    costUsd: drawn.costUsd,
    detail: `${drawn.size} ${drawn.quality}, drawn from the vague prompt`,
  });

  return {
    ...base,
    image: { file, model: drawn.model, costUsd: drawn.costUsd, seconds: drawn.seconds },
    skipped: null,
  };
}
