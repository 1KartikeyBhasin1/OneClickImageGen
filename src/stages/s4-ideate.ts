import { MODELS } from "../config.ts";
import type { BrandBrief } from "../schemas/brand.ts";
import { CampaignConcept } from "../schemas/campaign.ts";
import { briefBlock } from "../prompts/brand-context.ts";
import { ClaudeStageError, structured } from "../providers/anthropic.ts";
import { record, saveJson } from "../run/store.ts";

/**
 * S4 — the idea.
 *
 * One call, highest effort setting in the system. Everything after this stage
 * is execution: if the idea is a cliché, 36 beautifully rendered assets just
 * make the cliché more expensive. So this is the one place worth paying for
 * extra reasoning.
 *
 * This stage draws false-positive refusals (`reasoning_extraction`, a category
 * about reverse-engineering model outputs) and they are stubborn: eleven in a
 * row on the Jaladhaara brief. What was ruled out by measurement — the prompt's
 * wording, the brand material, the word "AI" in it, the prompt-cache breakpoint
 * (all still refuse), and the schema (the same schema generates happily at a
 * lower setting). What survives: the refusal only appears at `effort: "xhigh"`
 * with a 32k token ceiling. Every call at or below `high` has gone through.
 *
 * So the fallback below steps down to `high` rather than failing the run. It is
 * a real quality concession on the one stage where quality is the product, so
 * it is recorded in the ledger when it happens instead of passing silently.
 *
 * The divergence happens inside the call rather than across several calls.
 * Separate calls can't compare their ideas to each other, which is how you end
 * up picking the blandest of five rather than the best of five — and the
 * schema's `rejected` array preserves the runners-up so a human can overrule.
 */

export const SYSTEM = `You are a creative director at an agency with a reputation for ideas that are both strange and strategically airtight. You are briefed on a brand and asked for its next campaign.

Do this work before you answer:

1. Find the tension. Read the audience insights and objections and locate the one uncomfortable truth the category usually talks around. Campaigns that work press on something real; campaigns that don't describe a product.

2. Generate at least six genuinely different territories. Different *kinds* of idea, not six phrasings of one: a reframe, a ritual, a demonstration, an admission, a piece of world-building, a provocation. If two of your six could share a tagline, one of them isn't a territory.

3. Kill the ones that fail. Test each against: Does it only work for THIS brand, or could a competitor run it unchanged? Does it repeat \`priorCampaign.whatToAvoidRepeating\`? Does it need a fact the brand cannot actually claim? Does it survive being executed as a still image with no voiceover to explain it?

4. Pick the one that is both the most distinctive AND the most executable, and commit to it hard.

What a good answer looks like:
- \`bigIdea\` is one sentence a stranger could repeat correctly after hearing it once. It is not a tagline, and it is not a description of the product.
- \`tagline\` is short, sayable, and in the brand's actual voice — check it against \`voice.lexicon.avoid\` before you commit.
- \`manifesto\` is 60-120 words that sound like the brand wrote them, not like an agency presenting to the brand. No "imagine a world where". No rhetorical questions stacked three deep.
- \`pillars\` are 3 content territories that are each separately productive — a pillar you can only make one post about is a headline, not a pillar. Each must be executable as stills, as a carousel, and as a short video.
- \`noveltyVsPrior\` names the specific mechanic of the old work and the specific mechanic replacing it.
- \`selfScore\` is honest. A real concept has a weak axis. If you score everything 9 you have told the reader nothing, and the reader will stop trusting the scores.
- \`rejected\` holds the 3 strongest territories you dropped, each with the real reason — these are what a human will reach for if they disagree with your pick.

Hard constraints: never invent a product feature, statistic, certification or partnership that is not in the brief. Honour \`mandatories\` and \`visual.doNot\`. The idea must be deliverable as still images, carousels and short vertical video — nothing requiring a film crew, a celebrity, or a physical installation.

Answer only through the provided schema.`;

export async function ideate(opts: {
  runId: string;
  brief: BrandBrief;
  /** Optional steer from the user: a product to lead on, a season, a market. */
  steer?: string;
}): Promise<CampaignConcept> {
  const call = (effort: "xhigh" | "high") =>
    structured({
      schema: CampaignConcept,
      model: MODELS.thinking,
      effort,
      maxTokens: 32_000,
      // cache off: see the note in brand-context.ts. S4 runs once per run, so
      // the breakpoint buys nothing here.
      system: [briefBlock(opts.brief, false), { text: SYSTEM }],
      content: opts.steer
        ? `Develop the next campaign for this brand.\n\nThe client has asked you to work within this: "${opts.steer}"`
        : "Develop the next campaign for this brand.",
    });

  let effort: "xhigh" | "high" = "xhigh";
  let result: Awaited<ReturnType<typeof call>>;
  try {
    result = await call("xhigh");
  } catch (err) {
    if (!(err instanceof ClaudeStageError) || !err.message.includes("declined")) throw err;
    console.warn("  ! xhigh was refused; stepping down to high effort for this run.");
    effort = "high";
    result = await call("high");
  }
  const { data, usage } = result;

  await saveJson(opts.runId, "concept", data);
  await record(opts.runId, {
    stage: "s4-ideate",
    kind: "claude",
    model: MODELS.thinking,
    costUsd: usage.costUsd,
    tokens: {
      in: usage.inputTokens,
      out: usage.outputTokens,
      cacheWrite: usage.cacheWriteTokens,
      cacheRead: usage.cacheReadTokens,
    },
    detail:
      `"${data.bigIdea.slice(0, 80)}" · ${data.pillars.length} pillars · ` +
      `${data.rejected.length} rejected · effort ${effort}` +
      (effort === "high" ? " (STEPPED DOWN after refusal at xhigh)" : ""),
  });

  return data;
}
