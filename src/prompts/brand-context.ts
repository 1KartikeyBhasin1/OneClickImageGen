import type { BrandBrief } from "../schemas/brand.ts";
import type { CampaignConcept } from "../schemas/campaign.ts";
import type { SystemBlock } from "../providers/anthropic.ts";

/**
 * Shared context blocks.
 *
 * Every stage from S4 on gets the brand through *this* function and no other.
 * Two reasons it's centralised:
 *
 *  1. If each stage phrased the brand its own way, each stage would quietly
 *     believe in a slightly different brand. The assets would show it.
 *  2. Prompt caching is a prefix match on byte-identical text, so one shared
 *     rendering is what makes a cache hit possible at all.
 *
 * Measured caveat on that second point, because it shapes what caching can buy
 * here: a structured-output schema is part of the cached prefix, ahead of the
 * system blocks. Verified against the API — the same system text under a
 * different response schema writes a brand-new cache entry rather than reading
 * the existing one. So the cache is segmented *per schema*, and stages never
 * share one with each other however identical their brand text is.
 *
 * What still pays, and it's most of the benefit: any repeat call of the same
 * stage — the guardian's second pass, a repair re-run, a per-deliverable
 * regenerate from the UI — reads the whole brief and concept at a tenth of
 * input price.
 *
 * The brief goes in as JSON rather than prose: lossless, stable byte-for-byte,
 * and it keeps the confidence channel machine-visible instead of flattened
 * into reassuring paragraphs.
 *
 * UNVERIFIED, and the reason `cache` is an argument: on the Jaladhaara run,
 * five consecutive S4 calls carrying this block WITH a cache breakpoint came
 * back `refusal / reasoning_extraction`, while five calls with the same brief
 * and prompt and NO breakpoint completed normally. The decisive A/B was cut
 * short when the account ran out of credit, so the correlation is 5-for-5 but
 * the mechanism is unproven — it may be that a refusal decision is sticky to
 * a cached prefix once written, or it may be coincidence. Turning the
 * breakpoint off for a stage that runs once per run costs nothing either way
 * (see above: single calls never read a cache they just wrote), so S4 opts
 * out. Re-test this before trusting either explanation.
 */

export function briefBlock(brief: BrandBrief, cache = true): SystemBlock {
  return {
    cache,
    text: `## The brand

This is the brand brief, extracted from the brand's own deck. It is the only source of truth about this brand that you have; treat anything not in it as unknown.

\`\`\`json
${JSON.stringify(brief, null, 2)}
\`\`\`

Two things to hold onto while you work:

**\`confidence\` is a list of things nobody actually told us.** Each entry is a field that was inferred rather than read. Where your work leans on one of those fields, you are building on an assumption — so prefer ideas that survive the assumption being wrong, and never state an inferred fact as though the brand had claimed it.

**\`priorCampaign.whatToAvoidRepeating\` is a hard constraint, not a note.** The brand has already run that work. Repeating its device, format or phrasing is the single most common way this job fails.`,
  };
}

export function conceptBlock(concept: CampaignConcept): SystemBlock {
  return {
    cache: true,
    text: `## The campaign

This concept is already approved. Do not reopen it, improve it, or drift from it — your job is to execute it faithfully.

\`\`\`json
${JSON.stringify(concept, null, 2)}
\`\`\`

Every deliverable you write must trace to one of the \`pillars\` by name, and must read as though it came from the same campaign as the others.`,
  };
}
