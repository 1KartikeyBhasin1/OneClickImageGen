import type Anthropic from "@anthropic-ai/sdk";
import { MODELS } from "../config.ts";
import { imageBlock, prose, type Usage } from "../providers/anthropic.ts";
import { forThinking, listReferences, resolveReferences } from "../lite/references.ts";
import { readRunText, stemFromRunId } from "../run/store.ts";

/**
 * The vague prompt: the report goes in, one loose sentence about a picture
 * comes out.
 *
 * This exists because of a finding from the bench, not a preference. The same
 * idea was put to the image model three ways — forty words of intent, a hundred
 * and thirty of refined intent, and three hundred and fifty naming every
 * colour, position and weight — and the forty-word version came back best.
 * Specifying the frame does not add control so much as it crowds out the
 * model's own composition, which is better than ours.
 *
 * So everything here is subtraction, and each cut is deliberate:
 *
 *   - **No system prompt.** Not an empty-ish one: an empty array. No house
 *     style, no brand doctrine, no art direction, no register. `src/lite` sends
 *     all of that and gets tighter, duller frames for it.
 *   - **No composition in the answer.** The ask below forbids text in the
 *     picture and asks for the idea alone. Where the lite path writes exact
 *     words, positions and type weights into its prompts, this one is told not
 *     to.
 *   - **Only two things go in**: the report the account team will read, and the
 *     pictures the brand already had. Nothing is summarised or pre-digested on
 *     the way.
 *
 * The one thing that is not subtraction is ASK. A model handed a document and
 * nothing else writes a summary, so a single line has to say what is wanted.
 * It is one sentence, it is the whole of our instruction, and it is kept here
 * in one named constant so that anyone auditing "no system prompt from our
 * side" can read every word we add in one place.
 */

/**
 * Our entire contribution to the prompt. One sentence, kept visible.
 * Lengthening this is how the finding above gets quietly undone.
 */
export const ASK =
  "Write a really, really vague image prompt for this: just the idea, nothing else. " +
  "No text in the picture.";

/** Enough to see the brand; small enough that reading them is not the bill. */
const MAX_IMAGES = 6;

export type VaguePrompt = {
  /** What goes to the image model, verbatim. */
  prompt: string;
  /** Before trimming, so a mangled answer can be read as it arrived. */
  raw: string;
  /** Which of the brand's pictures were in front of it. */
  sawImages: string[];
  usage: Usage;
};

/**
 * Strip the wrapper, never the words.
 *
 * Models hand back a line in quotes or inside a fence often enough that the
 * stray characters would otherwise reach the image model as part of the
 * prompt. Removing a fence is not rewriting; anything beyond that is, so
 * nothing beyond that happens here.
 */
function unwrap(text: string): string {
  let out = text.trim();
  const fence = out.match(/^```[a-z]*\n([\s\S]*?)\n?```$/i);
  if (fence?.[1]) out = fence[1].trim();
  if (out.length > 1 && /^["“'](.|\n)*["”']$/.test(out)) out = out.slice(1, -1).trim();
  return out;
}

/**
 * Read a run's report and the brand's own pictures, and ask for one vague line.
 *
 * Returns without drawing anything: the prompt is cheap and the picture is not,
 * so the two are separate steps and the prompt can be read before it is paid
 * for.
 */
export async function vaguePrompt(opts: {
  runId: string;
  /** Defaults to the run's own report. */
  report?: string;
  model?: string;
  maxImages?: number;
  /**
   * Pictures to read instead of the brand library. For callers that already
   * hold the bytes, or that run somewhere the blob store is not reachable.
   */
  images?: { label: string; data: Buffer }[];
}): Promise<VaguePrompt> {
  const report = opts.report ?? (await readRunText(opts.runId, "campaign.md"));
  if (!report?.trim()) {
    throw new Error(
      `${opts.runId} has no campaign.md to look at. Run \`npm run concept -- ${opts.runId}\` first.`,
    );
  }

  // The brand's own library only. Frames drawn on earlier runs are left out on
  // purpose: feeding the model back its own output is how a house style
  // narrows one run at a time.
  const cap = opts.maxImages ?? MAX_IMAGES;
  let refs: { label: string; data: Buffer }[];
  if (opts.images) {
    refs = opts.images.slice(0, cap);
  } else {
    const stem = stemFromRunId(opts.runId);
    const cards = (await listReferences(stem).catch(() => null))?.brand ?? [];
    refs = (
      await resolveReferences({
        stem,
        handles: cards.slice(0, cap).map((c) => `look:${c.source}`),
      })
    ).refs;
  }

  const content: Anthropic.ContentBlockParam[] = [];
  for (const ref of refs) content.push(imageBlock(await forThinking(ref.data)));
  content.push({ type: "text", text: report });
  content.push({ type: "text", text: ASK });

  const { text, usage } = await prose({
    // Empty, and meant to stay empty. See the note at the top of this file.
    system: [],
    content,
    model: opts.model ?? MODELS.thinking,
    effort: "medium",
    maxTokens: 8_000,
  });

  return { prompt: unwrap(text), raw: text, sawImages: refs.map((r) => r.label), usage };
}
