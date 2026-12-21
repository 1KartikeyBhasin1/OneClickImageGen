import { z } from "zod";
import { MODELS } from "../config.ts";
import { structured, type Usage } from "../providers/anthropic.ts";
import { scopeForPrompt, type Scope } from "./scope.ts";

/**
 * Six ideas for the month, put in order by a reader who did not write them.
 *
 * This file used to score one idea out of five on five axes and send it back
 * if it came in under a bar. The bar was a guess, so it was measured: every
 * plan on disk was scored, against the three the account lead had sent back.
 * The result killed the design.
 *
 *   rejected by the lead   3 plans   average 14.67 / 25
 *   never judged          21 plans   average 14.10 / 25
 *
 * The plans the lead rejected scored *higher* than the ones he kept. No
 * threshold anywhere separated them, the top of the scale was never used once
 * in 120 scores, and the bar as set failed 19 of 21 pieces of shipped work —
 * which is why the first real run burned three drafts and $0.81 without ever
 * clearing it.
 *
 * What the reviewer was good at, in the same run, was saying what was wrong:
 * it caught a headline reused verbatim from December, a week that re-entered
 * January's territory, and a month's premise resting on two facts nobody had
 * confirmed. Sharp reading, worthless grading — which is the known shape of
 * the thing. A model asked "how good is this, out of five" is guessing at a
 * scale it cannot hold steady between calls. A model asked "which of these six
 * is best, and why does it beat the next one" is doing something it can
 * actually do.
 *
 * So nothing here scores. Six ideas are written, the ones that mechanically
 * repeat something are struck out in code, and the rest are put in a strict
 * order with a reason at every step. First place wins and carries the
 * reviewer's list of what to fix while it is written out in full.
 */

/** How many ideas the month is chosen from. Six gives real spread for about 2,500 output tokens. */
export const SKETCHES = 6;

/** One candidate: enough of an idea to judge, far short of a plan. */
export const IdeaSketch = z.object({
  id: z.string().describe("a single capital letter, A onwards, in the order written"),
  line: z.string().describe("the campaign line"),
  headline: z.string().describe("the month's creative line, the words a stranger would see first"),
  objective: z.string().describe("the thing this month is measured on"),
  mechanism: z
    .string()
    .describe(
      "one sentence: how this idea moves that number. Not 'builds awareness' — the actual route from " +
        "seeing the post to the call, the walk-in or the enquiry",
    ),
  weeks: z.array(z.string()).describe("one theme per week of the month, in order"),
  risk: z.string().describe("the most likely reason this idea fails, said plainly by the person proposing it"),
});
export type IdeaSketch = z.output<typeof IdeaSketch>;

export const IdeaSketches = z.object({
  ideas: z.array(IdeaSketch).describe("six genuinely different ideas, not one idea in six wordings"),
});

/**
 * The order, with the comparison that produced it.
 *
 * `because` has to be comparative — why this one beats the one below it. That
 * is the whole point: it is the question the model can answer, where "how good
 * is this out of five" was the question it could not.
 */
export const Ranking = z.object({
  ranked: z
    .array(
      z.object({
        id: z.string().describe("the id of the idea taking this place"),
        because: z
          .string()
          .describe(
            "why this idea beats the one placed immediately below it. Name the thing that separates " +
              "them. For the last place, why it is last",
          ),
      }),
    )
    .describe("every idea given to you, best first, no ties and none left out"),
  mustFix: z
    .array(
      z.object({
        problem: z.string().describe("what is wrong with the winning idea, quoting the words that carry it"),
        fix: z.string().describe("the precise change, naming what to make it instead"),
      }),
    )
    .describe(
      "what to repair in the first-placed idea as it is written out in full. Empty if there is nothing — " +
        "do not invent faults to look diligent",
    ),
  verdictLine: z.string().describe("one line on why the winner won, for a human reading the plan later"),
});
export type Ranking = z.output<typeof Ranking>;

export type Chosen = {
  winner: IdeaSketch;
  ranking: Ranking;
  /** Every sketch in the order the reviewer put them, winner first. */
  order: IdeaSketch[];
  /** Ideas struck out in code before the reviewer saw them, and why. */
  struck: { idea: IdeaSketch; problems: string[] }[];
  mustFix: Ranking["mustFix"];
};

const SYSTEM = `You are the account lead, reading the month's candidate ideas before anyone writes a single brief against one of them. You did not write them, you have no stake in any of them, and your usefulness depends entirely on seeing what the person who wrote them could not.

Put them in order, best first, every one of them, no ties.

You are not scoring. Do not think in marks out of anything. For each place, say what separates that idea from the one immediately below it — the specific thing, in the ideas' own words. That comparison is the work.

What puts one idea above another, in roughly this order of weight:

1. **It does the job.** The month is measured on something real — calls, walk-ins, enquiries, bookings. Prefer the idea with a route you can actually trace from someone seeing a post to someone getting in touch. An idea that would win awards and bring nobody in loses to a plainer one that brings people in. Read the \`mechanism\` field and disbelieve it where it is hand-waving.

2. **It could only be this client.** Swap the name for a competitor's in another city. The idea that still works is the weaker idea. What cannot be swapped: this street, this catchment, these patients' actual worries, the season as it lands here, the way this practice in particular does the thing.

3. **It is not something they have already had.** You are given everything this client has already run or been promised. An idea that re-enters that ground loses, and a reworded headline is the same headline. A running series that genuinely advances is not a repeat. Read an idea's own four weeks against each other the same way: two weeks that ask the reader to do the same thing are one week twice, even when they share no words and each is well written. A month that spends two of its four weeks on the same ask has three weeks of ideas in it, and loses to one that has four.

4. **A stranger would stop.** A category truth stated politely — "oral health matters", "water is life" — is the weakest kind of idea there is, however well written. Prefer the specific, the admitted, the counter-intuitive, the thing the client would be slightly nervous to post.

5. **They can actually make it.** Where you are given the month's scope, read it. A coordinator with a phone and twenty minutes, no crew, no actors, no drone. An idea needing a shoot they will not do loses to one they will actually post, and it is better to say so now than to watch it quietly go unmade.

Where two ideas are close, prefer the one whose stated \`risk\` is the one you would rather carry.

Then, for the winner only, list what to repair as it is written out in full.
- \`fix\` is the edit itself, naming what to make it instead. "Make it more creative" is not a fix; "replace the Week 3 theme with the thing the hygienist actually says to nervous patients on the chair" is.
- Never invent a fact to support a point. If an idea rests on something you cannot verify from what you were given — a price, an interval, a claim, a local detail — say that it rests on an unverified fact, name which one, and make the fix confirming it or dropping it.
- An idea with nothing wrong with it gets an empty list.

Judge the ideas in front of you, not the idea you would have written.

Answer only through the provided schema.`;

const WORDS = /[^a-z0-9]+/g;
const COMMON = new Set([
  "the","a","an","and","or","of","to","in","for","on","with","your","you","our","is","are","it","its",
  "that","this","at","by","from","as","be","we","us","they","their","what","how","why","when","who",
  "week","month","day","days","new","more","most","one","two","all","every","can","do","does","not",
]);

const shingle = (s: string): Set<string> =>
  new Set(s.toLowerCase().split(WORDS).filter((w) => w.length > 2 && !COMMON.has(w)));

/** How much two lines are the same line, 0 to 1, ignoring wording that carries no idea. */
function overlap(a: string, b: string): number {
  const x = shingle(a);
  const y = shingle(b);
  if (x.size === 0 || y.size === 0) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared += 1;
  return shared / Math.min(x.size, y.size);
}

/** Two lines this alike are the same idea wearing different words. */
const SAME = 0.6;

/**
 * What can be decided without asking anyone.
 *
 * This is the half of the old reviewer that worked, and it is kept exactly
 * because it does not involve judgement. Run over the plans already on disk it
 * found that six of eleven clients had two consecutive months under a
 * byte-identical campaign headline — the account lead's "the creative Idea has
 * already been worked upon", shipped six times without anyone noticing. A
 * model asked to spot that will sometimes not. Comparing strings always does.
 */
export function sketchProblems(idea: IdeaSketch, alreadyMade: string[]): string[] {
  const problems: string[] = [];

  idea.weeks.forEach((theme, i) => {
    idea.weeks.slice(i + 1).forEach((other, j) => {
      if (theme && other && overlap(theme, other) >= SAME) {
        problems.push(
          `week ${i + 1} and week ${i + j + 2} are the same theme in different words: ` +
            `"${theme}" / "${other}".`,
        );
      }
    });
  });

  for (const made of alreadyMade) {
    // The entries read "2027-01 headline: …", "2027-01 week 2: …" — the idea is after the colon.
    const line = made.slice(made.indexOf(":") + 1).trim();
    if (line && overlap(idea.headline, line) >= SAME) {
      problems.push(`the headline "${idea.headline}" repeats something already made or planned: "${made}".`);
    }
  }

  return problems;
}

/** The client's constraints and precedent, as both the writer and the reviewer read them. */
function context(opts: { month: string; alreadyMade: string[]; scope?: Scope; feedback?: string }): string {
  return (
    (opts.scope ? `${scopeForPrompt(opts.scope, opts.month)}\n\n` : "") +
    (opts.alreadyMade.length
      ? `<already-made>\nWhat this client has already had or been promised. An idea that re-enters this ` +
        `ground is a repeat, however it is worded.\n\n` +
        opts.alreadyMade.map((m) => `- ${m}`).join("\n") +
        `\n</already-made>\n\n`
      : "") +
    (opts.feedback
      ? `<account-lead-feedback>\nWhat this account lead has approved and sent back before. Their reasons ` +
        `are standing instructions, and a reason about how plans are written applies here too.\n` +
        `${opts.feedback}\n</account-lead-feedback>`
      : "")
  );
}

/**
 * Put the month's candidates in order and pick one.
 *
 * Mechanical repeats are struck out first, in code, so the reviewer never has
 * to argue about them — unless striking them would leave nothing to choose
 * between, in which case they go in flagged and the repeat becomes something
 * to fix on the way out.
 */
export async function choose(opts: {
  ideas: IdeaSketch[];
  month: string;
  alreadyMade: string[];
  scope?: Scope;
  feedback?: string;
  model?: string;
}): Promise<{ chosen: Chosen; usage: Usage }> {
  const checked = opts.ideas.map((idea) => ({ idea, problems: sketchProblems(idea, opts.alreadyMade) }));
  const clean = checked.filter((c) => c.problems.length === 0);
  const enough = clean.length >= 2;
  const pool = enough ? clean : checked;
  const struck = enough ? checked.filter((c) => c.problems.length > 0) : [];

  const sheet = pool
    .map(
      ({ idea, problems }) =>
        `<idea id="${idea.id}">\n` +
        `line: ${idea.line}\n` +
        `headline: ${idea.headline}\n` +
        `objective: ${idea.objective}\n` +
        `mechanism: ${idea.mechanism}\n` +
        idea.weeks.map((w, i) => `week ${i + 1}: ${w}`).join("\n") +
        `\nthe writer's own stated risk: ${idea.risk}\n` +
        (problems.length
          ? `ALREADY FOUND, not in dispute — this idea repeats something and cannot win unless every ` +
            `other idea does too:\n${problems.map((p) => `  - ${p}`).join("\n")}\n`
          : "") +
        `</idea>`,
    )
    .join("\n\n");

  const { data, usage } = await structured({
    schema: Ranking,
    model: opts.model ?? MODELS.thinking,
    effort: "high",
    maxTokens: 16_000,
    system: [{ text: SYSTEM }],
    content:
      `${context(opts)}\n\n<candidates month="${opts.month}">\n${sheet}\n</candidates>\n\n` +
      `Put these ${pool.length} ideas in order, best first, with the comparison at every step, and say ` +
      `what to repair in the winner.`,
  });

  const byId = new Map(pool.map((c) => [c.idea.id, c.idea]));
  const order = data.ranked.map((r) => byId.get(r.id)).filter((i): i is IdeaSketch => Boolean(i));
  // A reviewer that answers with an id nobody offered does not get to pick the
  // month: fall back to the first candidate rather than throwing away the run.
  const winner = order[0] ?? pool[0]!.idea;
  const winnerProblems = pool.find((c) => c.idea.id === winner.id)?.problems ?? [];

  return {
    chosen: {
      winner,
      ranking: data,
      order: order.length ? order : pool.map((c) => c.idea),
      struck,
      // A repeat that survived because everything repeated is still a repeat.
      mustFix: [
        ...winnerProblems.map((p) => ({ problem: p, fix: "Write a different one. This is a repeat, not a judgement call." })),
        ...data.mustFix,
      ],
    },
    usage,
  };
}

/** The winning idea and its repairs, for the call that writes it out in full. */
export function winnerForPrompt(c: Chosen): string {
  const fixes = c.mustFix.length
    ? `\n\nThe reviewer asked for these repairs as you write it out. Make every one of them:\n` +
      c.mustFix.map((f) => `- ${f.problem}\n  Fix: ${f.fix}`).join("\n")
    : `\n\nThe reviewer found nothing to repair in it.`;
  return (
    `<chosen-idea id="${c.winner.id}">\n` +
    `This idea was picked from ${c.order.length + c.struck.length} written for this month. ` +
    `${c.ranking.verdictLine}\n\n` +
    `line: ${c.winner.line}\n` +
    `headline: ${c.winner.headline}\n` +
    `objective: ${c.winner.objective}\n` +
    `mechanism: ${c.winner.mechanism}\n` +
    c.winner.weeks.map((w, i) => `week ${i + 1}: ${w}`).join("\n") +
    `\n</chosen-idea>${fixes}\n\n` +
    `Write this idea out as the month's idea. It is the chosen one: keep its line, its objective and ` +
    `the thought behind each week, and change only what the repairs above reach. Do not pick a ` +
    `different idea and do not merge in another one.`
  );
}
