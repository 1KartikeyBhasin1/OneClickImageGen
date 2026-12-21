import { appendFile, readFile } from "node:fs/promises";
import path from "node:path";
import type { z } from "zod";
import { MODELS } from "../config.ts";
import { ClaudeStageError, pdfBlock, structured, textBlock, type Usage } from "../providers/anthropic.ts";
import {
  addDays,
  day,
  dayIn,
  isMonthKey,
  monthEnd,
  monthName,
  monthOf,
  monthStart,
  periodKey,
  periodOfKey,
  weeksOfMonth,
} from "./dates.ts";
import { feedbackContext, planStatus } from "./feedback.ts";
import { readScope, scopeForPrompt, scopeProblems } from "./scope.ts";
import { libraryForPrompt, pastPlanIdeas } from "./sources.ts";
import { choose, IdeaSketches, SKETCHES, winnerForPrompt, type Chosen } from "./critic.ts";
import { Plan, PlanBriefs, PlanIdea, type When } from "./schema.ts";
import { clientDir, listPlans, loadPlan, readClientInfo, savePlan } from "./store.ts";

/**
 * Next month's plan for one client, written from the plans before it.
 *
 * The earlier plans are the brief. They hold the campaign, the channels, the
 * posting slots, the visual system, the rules and what is still owed, and a
 * plan written without them would be a fresh pitch every month. So every
 * call carries the client's last few plans in full — the weekly plans the
 * agency sent until December 2026 count, which is how the first month
 * continues from them — plus, optionally, a note for this month only:
 *
 *   --note "..."   "Card 50 intervals arrived",
 *                  "no shoot in week 2, the doctor is travelling"
 *
 * and the client's library (see sources.ts): the team's own folder on the
 * client, anything uploaded, and the image studio's material — read fresh for
 * every plan — with a list of everything already made or planned, which the
 * writer is told not to repeat.
 *
 * It also carries what the account lead thought of earlier plans (see
 * feedback.ts): every approval and every rejection with its reason. A plan
 * that was rejected is rewritten here too, with the reason and the rejected
 * version in front of the writer.
 *
 * How plans are written is in house/planning.md, not here: taste changes, and
 * it should not take a programmer to change it.
 *
 * A plan is written in two calls, not one. The first settles the month's idea
 * — the campaign, the objective, the week themes, the creative direction — and
 * nothing else; the second writes the forty-odd briefs that carry it out. The
 * briefs are nine tenths of what a plan costs and all of them are written
 * against the idea, so an idea that is wrong used to take a month of briefs
 * down with it: the account lead's "the creative idea has already been worked
 * upon" threw away work that was never the problem.
 *
 * Between the two stands the reviewer in critic.ts, which is the reason for
 * the split rather than a bonus from it. It reads the idea, scores it on the
 * five things plans have actually been sent back for, and sends it back for up
 * to three drafts; the strongest draft goes on to the briefs, and if none of
 * them cleared the bar it goes on anyway with the objections attached to the
 * plan's problems, for the human who opens it next.
 *
 * Both calls open with the same brief — the history, the library, the feedback,
 * the month's notes. A redraft of the idea reads it from cache; the briefs call
 * cannot, because a structured call's schema sits above everything cacheable
 * and the two halves ask for different schemas (see the note on `brief`). So a
 * plan nobody sends back costs about a sixth more than one undivided call, and
 * the whole arrangement earns that back the first time the reviewer stops a bad
 * idea before forty briefs are written against it.
 */

const HISTORY = 4;

/**
 * A month is four or five weeks of briefs, so the answer is long. Sonnet
 * writes up to 64k; the thinking at high effort comes out of the same budget.
 */
// Sonnet 5.5's ceiling. A month with a big scope (five channels, 40+ briefs)
// passed 64k with thinking included and came back cut off.
const MAX_TOKENS = 128_000;

/**
 * The idea call writes a page, not a month, so its budget is the thinking
 * rather than the answer: high effort draws on the same allowance.
 */
const IDEA_TOKENS = 32_000;

/** Six short ideas, a few hundred tokens each. */
const SKETCH_TOKENS = 16_000;

/** How far before the month a client input or a prep step may be dated. */
const LEAD_DAYS = 10;
/** A podcast episode early in the month is recorded, and its guests fixed, about two weeks before. */
const PODCAST_LEAD_DAYS = 16;

async function readOptional(file: string): Promise<string | undefined> {
  try {
    const t = (await readFile(file, "utf8")).trim();
    return t || undefined;
  } catch {
    return undefined;
  }
}

async function planningDoctrine(): Promise<string> {
  const file = path.join(process.env.HOUSE_DIR ?? "house", "planning.md");
  const t = await readOptional(file);
  if (!t) throw new Error(`missing ${file}. How plans are written lives there.`);
  return t;
}

/** Every date a plan mentions, with where it was found. */
function allDates(p: Plan): { where: string; when: When; post: boolean }[] {
  return [
    ...p.channels.flatMap((c) =>
      c.checklist.map((i) => ({ where: `${c.name}: ${i.task}`, when: i.when, post: false })),
    ),
    ...p.assets.map((a) => ({ where: `${a.code} ${a.label}`, when: a.when, post: true })),
    ...p.neededFromClient.map((n) => ({ where: `needed: ${n.item}`, when: n.when, post: false })),
  ];
}

/**
 * What is checked in code after the model answers. Reported, not repaired:
 * a date moved by a program is a date nobody decided.
 */
export function checkPlan(p: Plan, month: string, leadDays = LEAD_DAYS): string[] {
  const problems: string[] = [];
  const first = monthStart(month);
  const last = monthEnd(month);
  for (const { where, when, post } of allDates(p)) {
    for (const d of when.dates) {
      // What goes out goes out in the month. Inputs and prep can start a
      // little before it, so the first week is not waiting on them.
      const earliest = post ? first : addDays(first, -leadDays);
      if (d < earliest || d > last) {
        problems.push(`${where} is dated ${dayIn(d, month)} (${d}), outside ${monthName(month)}.`);
      }
    }
  }
  const codes = new Set<string>();
  for (const a of p.assets) {
    if (codes.has(a.code)) problems.push(`two assets share the code ${a.code}.`);
    codes.add(a.code);
  }
  const weeks = weeksOfMonth(month);
  if (p.weeks.length !== weeks.length) {
    problems.push(`gave ${p.weeks.length} week themes for a month of ${weeks.length} weeks.`);
  }
  p.weeks.forEach((w, i) => {
    const n = p.assets.filter((a) => a.when.dates.some((d) => d >= w.start && d <= w.end)).length;
    if (n === 0) problems.push(`week ${i + 1} (${day(w.start)} – ${day(w.end)}) has nothing going out.`);
  });
  return problems;
}

export type Generated = {
  plan: Plan;
  file: string;
  usage: Usage;
  problems: string[];
};

export async function generatePlan(opts: {
  client: string;
  /** The month to plan, "2027-01". */
  month: string;
  note?: string;
  model?: string;
  /** Rewriting a plan the account lead sent back: the version they rejected, and why. */
  rejected?: { plan: Plan; reason: string };
}): Promise<Generated> {
  const month = opts.month;
  if (!isMonthKey(month)) throw new Error(`"${month}" is not a month (YYYY-MM).`);
  const first = monthStart(month);
  const last = monthEnd(month);
  const weeks = weeksOfMonth(month);

  // Everything that started before this month: earlier months, and the
  // weekly plans the months took over from.
  const keys = (await listPlans(opts.client)).filter((k) => k !== month && periodOfKey(k).start < first);
  // A client added from the plans page has no plan yet: their first month is
  // written from their files alone (see "The first plan" in planning.md).
  const isFirst = keys.length === 0;
  const info = await readClientInfo(opts.client);
  if (isFirst && !info) {
    throw new Error(
      `${opts.client} has no plan before ${monthName(month)} to continue from. Add them with Add client ` +
        `on the plans page, or import one of their earlier PDFs: npm run plan -- import <file.pdf> --client ${opts.client}`,
    );
  }
  const history = await Promise.all(
    keys.slice(-HISTORY).map(async (k) => ({
      key: k,
      plan: await loadPlan(opts.client, k),
      status: await planStatus(opts.client, k),
    })),
  );
  const lastPlan = history[history.length - 1]?.plan;
  const lastMonth = history.filter((h) => h.plan.period.kind === "month").pop()?.plan;
  const expectedNumber =
    lastMonth?.period.number && monthOf(lastMonth.period.start) < month
      ? lastMonth.period.number + monthsBetween(monthOf(lastMonth.period.start), month)
      : null;

  const [doctrine, document, feedback, scope, alreadyMade] = await Promise.all([
    planningDoctrine(),
    libraryForPrompt(opts.client, month),
    feedbackContext(opts.client),
    readScope(opts.client, month),
    // The writer gets this inside `document`; the reviewer needs it as a list,
    // to match a headline against line by line rather than by reading prose.
    pastPlanIdeas(opts.client, month),
  ]);
  if (isFirst && !document && !opts.note?.trim() && !scope?.extra) {
    throw new Error(
      `There is nothing yet to write ${info!.name}'s first plan from. Open Sources on their card and link ` +
        `their folder or upload their brief, or add a note saying what they do and what the month is for.`,
    );
  }

  const calendar = weeks
    .map((w, i) => {
      const days: string[] = [];
      for (let d = w.start; d <= w.end; d = addDays(d, 1)) days.push(`${day(d)} = ${d}`);
      return `Week ${i + 1}, ${w.start} to ${w.end}: ${days.join(", ")}`;
    })
    .join("\n");

  const since = !lastPlan
    ? `This is the first plan the agency writes for ${info!.name}` +
      (info!.descriptor ? ` (${info!.descriptor})` : "") +
      `. There are no earlier plans: set the engagement up from the client's library and the notes, ` +
      `as "The first plan" in your instructions says. Number it month 1.`
    : lastPlan.period.kind === "week"
      ? `The last plan was the weekly plan for ${lastPlan.period.start} to ${lastPlan.period.end}` +
        (lastPlan.period.number ? ` (week ${lastPlan.period.number})` : "") +
        `. The agency now plans by the month: this is the first or an early monthly plan, and it ` +
        `continues the story from that week. Do not carry the week's number over as a month number; ` +
        `leave the number null unless the earlier plans number months.`
      : `The last plan was for ${monthName(monthOf(lastPlan.period.start))}.` +
        (expectedNumber
          ? ` It was month ${lastMonth!.period.number}, so this is month ${expectedNumber} unless the campaign has ended.`
          : ` The earlier plans do not number their months; leave the number null.`);

  // Everything the three calls below send, byte for byte: around 35k tokens.
  //
  // None of them caches it, and that is measured rather than assumed. A
  // structured output's schema is rendered above the system prompt, so a call
  // asking for a different schema matches nothing an earlier one wrote —
  // probed on sonnet-5-5: the same schema twice read 4,035 cached tokens,
  // changing only the schema read 0 and wrote 4,057, and changing back read
  // the first entry again, so entries are kept per schema. Confirmed in
  // production: on a real run the briefs call read 0 off a prefix the idea call
  // had written seconds earlier.
  //
  // A breakpoint lived here while the reviewer sent single ideas back for
  // redrafting, because a redraft repeated this prefix under the same schema
  // and read it for a tenth of the price. Ranking replaced redrafting, the
  // three calls below ask for three different schemas, and so there is nothing
  // left that could read an entry — only the 1.25x premium on writing one.
  // It comes back the day any stage repeats itself.
  const brief =
    (isFirst
      ? `<new-client>\nName: ${info!.name}\n` +
        (info!.descriptor ? `What they do, as the account team put it: ${info!.descriptor}\n` : "") +
        `No plan has been written for this client before.\n</new-client>`
      : `Earlier plans for this client, oldest first:\n\n` +
        history
          .map(
            (h) =>
              `<plan ${h.plan.period.kind}="${h.key}"${h.status ? ` verdict="${h.status.verdict}"` : ""}>\n` +
              `${JSON.stringify(h.plan, null, 1)}\n</plan>`,
          )
          .join("\n\n")) +
    (document ? `\n\n${document}` : "") +
    (feedback ? `\n\n<account-lead-feedback>\n${feedback}\n</account-lead-feedback>` : "") +
    (opts.note?.trim()
      ? `\n\n<this-month>\nThe account team's notes for this month, which outrank the earlier plans where they disagree:\n${opts.note.trim()}\n</this-month>`
      : "") +
    (scope ? `\n\n${scopeForPrompt(scope, month)}` : "") +
    `\n\nWrite the plan for ${monthName(month)}: ${first} to ${last}. Its period kind is "month". ` +
    `The month is planned in these ${weeks.length} weeks; give one entry in \`weeks\` for each, ` +
    `in order, with these start and end dates:\n${calendar}\n\n${since}` +
    (opts.rejected
      ? `\n\nThe account lead rejected the plan below for ${monthName(month)} and sent it back with this reason:\n` +
        `<rejection-reason>\n${opts.rejected.reason}\n</rejection-reason>\n\n` +
        `<rejected-plan>\n${JSON.stringify(opts.rejected.plan, null, 1)}\n</rejected-plan>\n\n` +
        `Rewrite the plan so the reason no longer applies. Change everything the reason touches, ` +
        `wherever it appears in the month; keep what it does not touch unless changing it is needed ` +
        `to answer it. Do not mention the rejection in the plan.`
      : "");

  const what = opts.rejected ? "rewrite" : "generate";
  const model = opts.model ?? MODELS.worker;
  const spent: Usage[] = [];

  /**
   * One call against the shared brief, with what it cost recorded either way.
   *
   * The brief goes first and the stage's instruction after it, so the two
   * calls differ only in a short tail and in which half of the plan they ask
   * for. The ledger gets a line per stage, not per plan: which half of a plan
   * the money went on is the thing worth knowing now.
   */
  const stage = async <S extends z.ZodType>(
    label: string,
    schema: S,
    maxTokens: number,
    instruction: string,
    /**
     * Whether to leave a cache entry behind. Nothing sets it today — see the
     * note on `brief` — but the argument stays, because the moment any stage
     * repeats with its own schema it is the one line that has to change.
     */
    cache = false,
  ): Promise<z.output<S>> => {
    try {
      const { data, usage } = await structured({
        schema,
        model,
        effort: "high",
        maxTokens,
        system: [{ text: doctrine, cache: true }],
        content: [textBlock(brief, { cache }), textBlock(instruction)],
      });
      spent.push(usage);
      await logSpend(opts.client, month, `${what} ${label}`, model, usage);
      return data;
    } catch (err) {
      // A failed call is still billed: put it in the ledger so the spend is true.
      if (err instanceof ClaudeStageError && err.usage) {
        spent.push(err.usage);
        await logSpend(opts.client, month, `${what} ${label} (failed)`, model, err.usage);
      }
      throw err;
    }
  };

  const sketches = await stage("ideas", IdeaSketches, SKETCH_TOKENS, sketchTask(weeks.length));

  // The reviewer is not given opts.model on purpose. Its whole worth is being
  // a second opinion, and a model marking its own homework agrees with it.
  const { chosen, usage: ranked } = await choose({
    ideas: sketches.ideas,
    month,
    alreadyMade,
    scope,
    feedback,
  });
  spent.push(ranked);
  await logSpend(opts.client, month, `${what} ranking`, MODELS.thinking, ranked);
  await logReview(opts.client, month, chosen);

  const idea = await stage("idea", PlanIdea, IDEA_TOKENS, `${IDEA_TASK}\n\n${winnerForPrompt(chosen)}`);

  // The month and its weeks are facts the caller gave, not the model's to
  // pick, and the briefs are dated against them — so they are settled here,
  // before anything is written against them, rather than corrected underneath
  // finished briefs.
  const settled: PlanIdea = {
    ...idea,
    // A first plan has no earlier plan to take the client's name from: it is
    // the name the account team gave when they added the client.
    client: isFirst ? { ...idea.client, name: info!.name } : idea.client,
    period: { ...idea.period, kind: "month", start: first, end: last },
    weeks:
      idea.weeks.length === weeks.length
        ? idea.weeks.map((w, i) => ({ ...w, start: weeks[i]!.start, end: weeks[i]!.end }))
        : idea.weeks,
  };

  // No breakpoint here, and this is the measurement rather than the theory:
  // on the first real run this call read 0 cached tokens off a prefix the idea
  // calls had just written, because its schema differs, and wrote a ~37k entry
  // of its own that nothing will ever read. The write premium on that came to
  // about two cents a plan, for nothing.
  const briefs = await stage("briefs", PlanBriefs, MAX_TOKENS, briefsTask(settled));
  const plan: Plan = { ...settled, ...briefs };
  const problems = checkPlan(plan, month, scope?.podcast.mode === "on" ? PODCAST_LEAD_DAYS : LEAD_DAYS);
  if (scope) problems.push(...scopeProblems(plan, scope, weeks.map((w) => ({ ...w, theme: "" }))));
  if (expectedNumber && plan.period.number !== expectedNumber) {
    problems.push(`numbered month ${plan.period.number ?? "none"}, expected ${expectedNumber}.`);
  }
  // A repeat that got through because every candidate repeated is the one
  // thing here the account lead has actually sent a plan back for, so it goes
  // on the page beside the plan rather than only into reviews.jsonl.
  const survivingRepeats = chosen.mustFix.filter((f) => f.fix.startsWith("Write a different one"));
  if (survivingRepeats.length) {
    problems.push(
      `every idea written for this month repeated something, so the least bad one was used:`,
      ...survivingRepeats.map((f) => f.problem),
    );
  }

  const file = await savePlan(opts.client, plan);
  return { plan, file, usage: sumUsage(spent), problems };
}

/** What a plan cost across its calls, for the caller that reports one number. */
function sumUsage(all: Usage[]): Usage {
  return all.reduce(
    (a, u) => ({
      inputTokens: a.inputTokens + u.inputTokens,
      outputTokens: a.outputTokens + u.outputTokens,
      cacheWriteTokens: a.cacheWriteTokens + u.cacheWriteTokens,
      cacheReadTokens: a.cacheReadTokens + u.cacheReadTokens,
      costUsd: a.costUsd + u.costUsd,
    }),
    { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, costUsd: 0 },
  );
}

/**
 * What the first call is asked for: the month, and nothing that carries it out.
 *
 * The temptation is to let it sketch the assets too, "for coherence". That is
 * how the split stops paying for itself — the briefs get written twice, once
 * cheaply here and once properly later, and the second set drifts from the
 * first.
 */
/**
 * What the first call is asked for: the field of candidates, not the month.
 *
 * Six at once rather than one, because the reviewer that reads them next can
 * put ideas in order but cannot say how good one is on its own — measured on
 * every plan on disk, where its marks out of 25 ranked the account lead's
 * rejections *above* the work he kept. A field gives it the only question it
 * can answer. Asking for the risk in each idea's own words is part of that:
 * it is the line that most often separates two ideas that otherwise read alike.
 */
function sketchTask(weekCount: number): string {
  return (
    `Write ${SKETCHES} different ideas for this month. Not one idea in ${SKETCHES} wordings — ` +
    `${SKETCHES} ideas that could not be mistaken for each other: different angles on the client, ` +
    `different reasons someone would stop, different routes to the thing the month is measured on. ` +
    `Let some of them be riskier than you would normally send.\n\n` +
    `Each one is a sketch, not a plan: the campaign line, the headline a stranger sees first, the ` +
    `objective, one sentence on how it actually moves that number, a theme for each of the ` +
    `${weekCount} weeks in order, and the most likely reason it fails, said plainly. Label them A ` +
    `onwards. No asset briefs, no rules tables, no checklists — one of these will be chosen and ` +
    `written out in full afterwards.\n\n` +
    `Do not rank them, do not mark a favourite and do not hedge the weak ones. They are read by ` +
    `someone who will put them in order, and an idea you have pre-apologised for cannot be judged.`
  );
}

const IDEA_TASK =
  `Write the month's idea only: the client line, the period, the week themes, the campaign, ` +
  `the objective, and the creative direction with its rules. Stop there — the channel ` +
  `checklists, the asset briefs and what the client owes are written next, from what you ` +
  `settle here, so settle it. The headline, the insight under it and the themes of the weeks ` +
  `are the month; everything after them only carries it out. Do not list or sketch the assets.`;

/** What the second call is asked for, with the idea it is carrying out in front of it. */
function briefsTask(idea: PlanIdea): string {
  return (
    `The month's idea is settled. It is below, and it is fixed: the campaign line, the week ` +
    `themes, the creative headline and every rule in the rules table stand exactly as written, ` +
    `word for word.\n\n` +
    `<idea>\n${JSON.stringify(idea, null, 1)}\n</idea>\n\n` +
    `Write the rest of the plan from it: the channels with their checklists in date order, one ` +
    `brief per asset in the order they go out across the whole month, and what is needed from ` +
    `the client and by when. Every asset serves the theme of the week its date falls in, and the ` +
    `rules apply to every brief. Do not restate the idea, and do not revise it — if something in ` +
    `it cannot be carried out, carry out what you can and say so in the brief that hits it.`
  );
}

function monthsBetween(a: string, b: string): number {
  const [ay, am] = a.split("-").map(Number) as [number, number];
  const [by, bm] = b.split("-").map(Number) as [number, number];
  return (by - ay) * 12 + (bm - am);
}

/**
 * Read an existing plan PDF into the plan shape, word for word.
 *
 * This is how a client joins: their last plan, made by hand — monthly, or
 * one of the weekly ones — becomes the first entry in their history. Claude
 * reads the PDF natively, layout and all, and is told to transcribe rather
 * than improve.
 */
export async function importPlan(opts: {
  client: string;
  pdf: Buffer;
  model?: string;
}): Promise<{ plan: Plan; file: string; usage: Usage }> {
  const model = opts.model ?? MODELS.worker;
  const { data, usage } = await structured({
    schema: Plan,
    model,
    effort: "medium",
    maxTokens: 32_000,
    system: [
      {
        text:
          "You transcribe an agency's plan PDF into a structured record. Copy every line " +
          "exactly as written: names, campaign lines, briefs, captions, rules, dates and times. " +
          "Do not rewrite, shorten, improve or add anything. The period kind is month for a " +
          "monthly plan and week for a weekly one; a monthly plan's weeks and their themes go " +
          "in weeks, and a weekly plan has none. Dates become YYYY-MM-DD using the month and " +
          "year the document states; a span such as 'Thu 17 – Fri 18' is two dates with range " +
          "true; 'Mon 14 / Thu 17' is two dates with range false. Rule and field labels are " +
          "copied as printed. The cover tile names go in tileName; the checklist section names " +
          "go in name.",
      },
    ],
    content: [pdfBlock(opts.pdf), { type: "text", text: "Transcribe this plan." }],
  });
  const key = periodKey({ kind: data.period.kind, start: data.period.start });
  const period = periodOfKey(data.period.kind === "month" ? monthOf(data.period.start) : key);
  const plan: Plan = { ...data, period: { ...data.period, ...period } };
  const file = await savePlan(opts.client, plan);
  await logSpend(opts.client, periodKey(plan.period), "import", model, usage);
  return { plan, file, usage };
}

/**
 * One line per month, holding every idea that was considered and why it lost.
 *
 * The five ideas that were not chosen are the most interesting thing the
 * pipeline produces and the only part of it nothing else keeps. Written down,
 * they say whether the reviewer is making a real choice or picking the first
 * thing it read, and they are what a human goes to when they disagree with the
 * month: the other five were right there, in order, with reasons.
 */
async function logReview(client: string, key: string, c: Chosen) {
  const line = {
    at: new Date().toISOString(),
    plan: key,
    winner: c.winner.id,
    verdictLine: c.ranking.verdictLine,
    order: c.ranking.ranked.map((r, i) => {
      const idea = c.order.find((o) => o.id === r.id);
      return {
        place: i + 1,
        id: r.id,
        headline: idea?.headline ?? "",
        weeks: idea?.weeks ?? [],
        risk: idea?.risk ?? "",
        because: r.because,
      };
    }),
    struck: c.struck.map((x) => ({ id: x.idea.id, headline: x.idea.headline, problems: x.problems })),
    mustFix: c.mustFix,
  };
  await appendFile(path.join(clientDir(client), "reviews.jsonl"), JSON.stringify(line) + "\n");
}

/** One line per model call, beside the plans it paid for. */
async function logSpend(client: string, key: string, what: string, model: string, usage: Usage) {
  const line = {
    at: new Date().toISOString(),
    plan: key,
    what,
    model,
    costUsd: Number(usage.costUsd.toFixed(5)),
    tokens: { in: usage.inputTokens, out: usage.outputTokens, cacheRead: usage.cacheReadTokens },
  };
  await appendFile(path.join(clientDir(client), "ledger.jsonl"), JSON.stringify(line) + "\n");
}
