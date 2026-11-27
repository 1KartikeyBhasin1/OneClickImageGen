import { MODELS } from "../config.ts";
import type { BrandBrief } from "../schemas/brand.ts";
import {
  GuardianVerdict,
  type CampaignConcept,
  type DeliverablePlan,
} from "../schemas/campaign.ts";
import { briefBlock, conceptBlock } from "../prompts/brand-context.ts";
import { structured } from "../providers/anthropic.ts";
import { record, saveJson } from "../run/store.ts";
import {
  planCarousels,
  planImages,
  planReels,
  summarise,
} from "./s5-deliverables.ts";

/**
 * S7 — the brand guardian.
 *
 * The last gate before anything costs money. It runs on the cheaper model on
 * purpose: this is checking work against stated rules, which is a different
 * and much easier job than making the work. Paying thinking-model rates to
 * re-read your own output also tends to produce agreement rather than scrutiny.
 *
 * A blocker here is usually one of two things: an invented fact (a statistic
 * or a claim the brand can't actually make) or a format violation that would
 * waste renders. Both are far cheaper to catch now than after 27 images.
 */

const SYSTEM = `You are a brand compliance reviewer. You did not write this work, you have no stake in it, and your usefulness depends entirely on catching what the people who made it could not see.

Review every deliverable against the brand brief and the approved concept, and look specifically for:

1. **Invented facts.** The most serious failure. Any statistic, percentage, certification, award, endorsement, partnership, ingredient claim, timeline or superlative that does not appear in the brief is a blocker — it becomes a legal problem the moment it is published. "Removes 99% of bacteria" is a blocker unless the brief says so. Flag it even where it sounds plausible.

2. **Voice violations.** Words from \`voice.lexicon.avoid\`. Copy that reads like an agency rather than the brand. Tone that contradicts \`voice.tone\`.

3. **Visual violations.** Anything in \`visual.doNot\`. Direction that contradicts \`visual.imageryStyle\` or the palette. Breaches of \`visual.logoRules\`.

4. **Missing mandatories.** Every item in \`mandatories\` must appear somewhere it would actually be seen. A legal line that exists only in a caption nobody expands is not covered.

5. **Repetition of the prior campaign.** Measure against \`priorCampaign.whatToAvoidRepeating\` specifically, not against generic novelty.

6. **Format violations that will waste renders.** These are concrete and worth being pedantic about:
   - A \`visualDirection\` or \`keyFrameSpec\` that asks the image model to render words, a headline, a logo, a label, signage or a price. Copy is typeset in code afterwards; asking for it in pixels produces garbled text and burns a render.
   - A carousel whose slide 1 does not stand alone.
   - A reel whose shot \`durationSec\` values do not sum to \`totalDurationSec\`.
   - A \`videoPrompt\` that is not self-contained — it references another shot, the campaign, or "the product" without describing it. That string will be pasted into a video tool with no other context.
   - A reel that depends on sound to make sense.

Scoring and severity:
- \`blocker\` — would be wrong to publish, or will waste renders. \`major\` — noticeably off-brand or off-brief. \`minor\` — a craft note.
- \`pass\` is true only when there are no blockers and no majors.
- \`fix\` must be the specific edit, naming what to change it to. "Make it more on-brand" is not a fix. "Replace 'eco-warrior' (in voice.lexicon.avoid) with 'refiller'" is.
- Score honestly, and do not invent faults to look diligent. Work that is genuinely clean should pass with an empty \`violations\` array and a one-line summary saying so.

Answer only through the provided schema.`;

function planBlock(plan: DeliverablePlan) {
  return {
    text: `## The work under review

\`\`\`json
${JSON.stringify(plan, null, 2)}
\`\`\``,
  };
}

export async function guard(opts: {
  runId: string;
  brief: BrandBrief;
  concept: CampaignConcept;
  plan: DeliverablePlan;
  /** Suffix for the checkpoint filename, so a repair pass doesn't overwrite the first verdict. */
  label?: string;
}): Promise<GuardianVerdict> {
  const { data, usage } = await structured({
    schema: GuardianVerdict,
    model: MODELS.worker,
    effort: "high",
    maxTokens: 16_000,
    system: [
      briefBlock(opts.brief),
      conceptBlock(opts.concept),
      { text: SYSTEM },
      planBlock(opts.plan),
    ],
    content:
      "Review this campaign's deliverables. Be specific, cite the deliverable id, and give the exact fix for anything you raise.",
  });

  await saveJson(
    opts.runId,
    `guardian${opts.label ? `-${opts.label}` : ""}`,
    data,
  );
  await record(opts.runId, {
    stage: "s7-guardian",
    kind: "claude",
    model: MODELS.worker,
    costUsd: usage.costUsd,
    tokens: {
      in: usage.inputTokens,
      out: usage.outputTokens,
      cacheWrite: usage.cacheWriteTokens,
      cacheRead: usage.cacheReadTokens,
    },
    detail: `${data.pass ? "PASS" : "FAIL"} · ${data.violations.length} violations (${
      data.violations.filter((v) => v.severity === "blocker").length
    } blockers)`,
  });

  return data;
}

type Format = "images" | "carousels" | "reels";

/**
 * Which formats a violation touches.
 *
 * Returns a set, and matches by substring, because the guardian does not
 * reliably put one bare id in `deliverableId`. Observed in a real run:
 * "R1-the-way-there-pin (shot 5), R2-the-way-in-job-card (shot 5)" — three ids
 * and a shot annotation in one field. Exact-equality matching found none of
 * them, so the repair pass silently did nothing on a verdict that contained a
 * blocker — the worst failure available to this stage, because it looks like
 * it ran.
 *
 * Substring matching is right rather than merely lenient: the ids are long and
 * slug-like, so an accidental match is implausible, and a violation naming
 * several deliverables genuinely does need each of their formats rewritten.
 */
function formatsOf(plan: DeliverablePlan, deliverableId: string): Format[] {
  const found = new Set<Format>();
  const hit = (ids: { id: string }[]) =>
    ids.some((d) => deliverableId.includes(d.id));
  if (hit(plan.images)) found.add("images");
  if (hit(plan.carousels)) found.add("carousels");
  if (hit(plan.reels)) found.add("reels");
  return [...found];
}

/**
 * Review, and on a failure re-run only the formats that were flagged, then
 * review once more.
 *
 * One repair pass, deliberately. A loop that keeps going until the guardian is
 * happy either converges on the second try or is arguing about taste, and the
 * second case should land on a human rather than spend another $2 disagreeing
 * with itself.
 */
export async function guardAndRepair(opts: {
  runId: string;
  brief: BrandBrief;
  concept: CampaignConcept;
  plan: DeliverablePlan;
}): Promise<{
  plan: DeliverablePlan;
  verdict: GuardianVerdict;
  repaired: Format[];
}> {
  const first = await guard({ ...opts, label: "pass1" });
  if (first.pass) return { plan: opts.plan, verdict: first, repaired: [] };

  const serious = first.violations.filter((v) => v.severity !== "minor");
  const byFormat = new Map<Format, string[]>();
  const unplaceable: string[] = [];
  for (const v of serious) {
    const formats = formatsOf(opts.plan, v.deliverableId);
    if (formats.length === 0) {
      // Surfaced rather than silently dropped: a blocker nobody can place is
      // precisely the thing a human has to see.
      unplaceable.push(`[${v.severity}] ${v.deliverableId} — ${v.rule}`);
      continue;
    }
    const line = `- [${v.severity}] ${v.deliverableId} — ${v.rule}\n  Fix: ${v.fix}`;
    for (const fmt of formats)
      byFormat.set(fmt, [...(byFormat.get(fmt) ?? []), line]);
  }

  if (unplaceable.length > 0) {
    console.warn(
      `  ! ${unplaceable.length} violation(s) name no deliverable in the plan, so they cannot ` +
        `be repaired automatically:\n      ${unplaceable.join("\n      ")}`,
    );
  }

  if (byFormat.size === 0)
    return { plan: opts.plan, verdict: first, repaired: [] };

  const base = { brief: opts.brief, concept: opts.concept };
  const next: DeliverablePlan = { ...opts.plan };
  let costUsd = 0;

  await Promise.all(
    [...byFormat.entries()].map(async ([fmt, lines]) => {
      const fixes = lines.join("\n");
      if (fmt === "images") {
        const r = await planImages({
          ...base,
          count: opts.plan.images.length,
          fixes,
        });
        next.images = r.data.images;
        costUsd += r.usage.costUsd;
      } else if (fmt === "carousels") {
        const r = await planCarousels({
          ...base,
          count: opts.plan.carousels.length,
          fixes,
        });
        next.carousels = r.data.carousels;
        costUsd += r.usage.costUsd;
      } else {
        const r = await planReels({
          ...base,
          count: opts.plan.reels.length,
          fixes,
        });
        next.reels = r.data.reels;
        costUsd += r.usage.costUsd;
      }
    }),
  );

  const repaired = [...byFormat.keys()];
  await saveJson(opts.runId, "deliverables", next);
  await record(opts.runId, {
    stage: "s5-repair",
    kind: "claude",
    model: MODELS.thinking,
    costUsd,
    detail: `rewrote ${repaired.join(", ")} for ${serious.length} violations · ${summarise(next)}`,
  });

  const second = await guard({ ...opts, plan: next, label: "pass2" });
  return { plan: next, verdict: second, repaired };
}
