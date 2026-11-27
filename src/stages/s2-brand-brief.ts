import { MODELS } from "../config.ts";
import { BrandCraft, BrandIdentity, mergeBrief, type BrandBrief } from "../schemas/brand.ts";
import { record, saveJson } from "../run/store.ts";
import { pdfBlock, structured } from "../providers/anthropic.ts";

/**
 * S2 — brand brief.
 *
 * The highest-leverage stage in the system. Every later stage reads the
 * BrandBrief and nothing else: the PDF is never sent again, because resending
 * a 30MB deck eight times is slow, expensive, and lets each stage re-interpret
 * the brand differently. So this brief has to be *self-sufficient* — if it's
 * vague here, every one of the assets downstream is vague too.
 *
 * The one rule that does the most work is the confidence channel: inference is
 * allowed, but inference disguised as fact is not. A later stage that knows the
 * palette was guessed will treat it as a guess.
 *
 * Why two calls rather than one: the full brief's schema overruns the server's
 * grammar size limit (see schemas/brand.ts). The deck is therefore sent twice,
 * in parallel, and the halves merged. The second copy of the PDF is the entire
 * cost of the split — tens of cents on a normal deck — and it buys a seam that
 * was worth having anyway: one call reads what the brand *says*, the other
 * reads what the deck *looks like*, and neither is distracted by the other.
 */

const SHARED = `You are a brand strategist who reads brand decks for a living, and you are unusually precise about the line between what a document says and what a reader assumes.

You are reading a brand's own deck: what the brand does, what it is building on, and a campaign it has already run or is planning. Your job is to compress it into a structured brief that a creative team will work from WITHOUT ever seeing the original deck.

The honesty rule, which matters more than completeness:
- Extract what the deck says. Where the deck is silent and a creative team would be stuck without an answer, make the most reasonable inference AND add an entry to \`confidence\` naming the dotted field path, what the deck did not say, and what you assumed instead.
- Never present an inference as something you read. Never invent a statistic, a certification, an award, a partnership or a product claim — those become legal problems in a real campaign. If a proof point is implied but not stated, say so in \`confidence\`.
- Empty arrays are honest. A deck with no legal mandatories gets \`mandatories: []\`, not plausible-sounding filler.

Answer only through the provided schema.`;

const IDENTITY_SYSTEM = `${SHARED}

You are reading this deck for what the brand SAYS: who it is, who it is for, what it promises, how it talks, and what it is legally or contractually obliged to put on a creative.

- Quote the voice rather than describing it. \`voice.sampleLines\` must be lines that actually appear in the deck, copied exactly.
- \`audience.insights\` are tensions a campaign can press on, not demographics. "Buys on a builder's timeline, not a farmer's" is an insight; "25-45, urban" is not.
- \`mandatories\` are things that MUST appear or MUST be true in every execution — a disclaimer, a required legal line, a claim the brand is not allowed to make. If the deck frames a prohibition as a rule for all creative ("never promise an outcome"), that is a mandatory, and it belongs here even though it is phrased as a negative.`;

const CRAFT_SYSTEM = `${SHARED}

You are reading this deck for what it LOOKS LIKE and what it has already DONE: the visual system, the products, the campaign in market, and where real artwork sits on the page.

- Read the imagery, layout and typography as evidence, not just the words. A deck's own art direction is usually a better signal of its visual system than its stated guidelines.
- Take colour values verbatim. If a hex code is printed, use it exactly. If a colour is only shown and never named, read it off the page and record in \`confidence\` that you sampled it visually.
- \`visual.doNot\` is the list of things that must never appear in a frame. Pull every prohibition the deck states, in the deck's own terms.
- \`priorCampaign.whatToAvoidRepeating\` must name the specific mechanics of what has already been done — the device, the format, the structural joke, the visual trope, the exact phrasing — because this is the hard constraint on the new campaign's originality. "Don't be generic" is useless. "Don't build on the before/after split-screen or the phrase 'the switch'" is useful. Be exhaustive and concrete here; it is the single field that decides whether the next campaign is new.
- \`assetHints\` is a shopping list for a later stage that extracts real pixels from the deck: the logo lockup, clean product shots, and any photography that defines the house style. Give the 1-indexed page and say where on the page it sits. If the deck has no photography at all, say so in \`confidence\` rather than inventing a page.`;

export async function extractBrandBrief(opts: {
  runId: string;
  pdf: Buffer;
  /** Anything the user typed alongside the upload — a focus, a product, a market. */
  note?: string;
}): Promise<BrandBrief> {
  const note = opts.note ? `\nThe person who uploaded it added: "${opts.note}"` : "";

  const ask = (task: string) => [
    pdfBlock(opts.pdf),
    {
      type: "text" as const,
      text: `${task}${note}\n\nBefore you answer, work out what a creative team would still not know after reading your half of the brief, and fix that.`,
    },
  ];

  // Run together: they share no state, and the deck's upload dominates latency.
  const [identity, craft] = await Promise.all([
    structured({
      schema: BrandIdentity,
      model: MODELS.thinking,
      effort: "high",
      maxTokens: 24_000,
      system: [{ text: IDENTITY_SYSTEM, cache: true }],
      content: ask("Extract the brand's identity, positioning, audience, voice and mandatories from this deck."),
    }),
    structured({
      schema: BrandCraft,
      model: MODELS.thinking,
      effort: "high",
      maxTokens: 24_000,
      system: [{ text: CRAFT_SYSTEM, cache: true }],
      content: ask("Extract the visual system, the products, the campaign already in market, and the asset hints from this deck."),
    }),
  ]);

  const data = mergeBrief(identity.data, craft.data);
  await saveJson(opts.runId, "brand-brief", data);

  const both = [identity.usage, craft.usage];
  const sum = (pick: (u: (typeof both)[number]) => number) => both.reduce((n, u) => n + pick(u), 0);

  await record(opts.runId, {
    stage: "s2-brand-brief",
    kind: "claude",
    model: MODELS.thinking,
    costUsd: sum((u) => u.costUsd),
    tokens: {
      in: sum((u) => u.inputTokens),
      out: sum((u) => u.outputTokens),
      cacheWrite: sum((u) => u.cacheWriteTokens),
      cacheRead: sum((u) => u.cacheReadTokens),
    },
    detail: `${data.brand.name} · ${data.confidence.length} inferences · ${data.assetHints.length} asset hints · 2 calls`,
  });

  return data;
}
