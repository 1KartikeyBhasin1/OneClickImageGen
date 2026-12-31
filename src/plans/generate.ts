import { readFile } from "node:fs/promises";
import path from "node:path";
import { MODELS } from "../config.ts";
import { ClaudeStageError, pdfBlock, structured, type Usage } from "../providers/anthropic.ts";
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
import { libraryForPrompt } from "./sources.ts";
import { Plan, PlanDraft, type When } from "./schema.ts";
import { query } from "../db/client.ts";
import { holdOf, listPlans, loadPlan, readClientInfo, savePlan } from "./store.ts";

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
 * How far before the month a step may be dated. None: the client's inputs are
 * gathered before the plan is written, so a month's work starts on its 1st.
 * (Until 29 Dec 2026 prep and asks could fall ten days early.)
 */
const LEAD_DAYS = 0;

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
      // Everything is in the month. leadDays is kept for checking older plans
      // written when prep could start before it.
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
    // A VISUAL field means this asset has a picture of its own, so something
    // has to tell the image model what to draw. An asset that reuses another's
    // image labels it IMAGE and is right to leave the prompt null.
    const ownPicture = a.fields.some((f) => /^visual$/i.test(f.label.trim()));
    if (ownPicture && !a.imagePrompt?.trim()) {
      problems.push(`${a.code} ${a.label} has a VISUAL but no imagePrompt, so nothing can draw it.`);
    }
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
  // Each plan is a paid Claude call: none for a client who has not paid.
  const hold = await holdOf(opts.client);
  if (hold) {
    throw new Error(
      `${opts.client} is on hold since ${hold.since} (${hold.reason}). Resume them on the plans page ` +
        `(or: npm run plan -- resume ${opts.client}) before writing their plans.`,
    );
  }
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

  const [doctrine, document, feedback, scope] = await Promise.all([
    planningDoctrine(),
    libraryForPrompt(opts.client, month, !!opts.rejected),
    feedbackContext(opts.client),
    readScope(opts.client, month),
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

  const content =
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
  let data: Plan, usage: Usage;
  try {
    ({ data, usage } = await structured({
      schema: PlanDraft,
      model: opts.model ?? MODELS.worker,
      effort: "high",
      maxTokens: MAX_TOKENS,
      system: [{ text: doctrine, cache: true }],
      content,
    }));
  } catch (err) {
    // A failed call is still billed: put it in the ledger so the spend is true.
    if (err instanceof ClaudeStageError && err.usage) {
      await logSpend(opts.client, month, `${what} (failed)`, opts.model ?? MODELS.worker, err.usage);
    }
    throw err;
  }

  // The month and its weeks are facts the caller gave, not the model's to pick.
  const plan: Plan = {
    ...data,
    // A first plan has no earlier plan to take the client's name from: it is
    // the name the account team gave when they added the client.
    client: isFirst ? { ...data.client, name: info!.name } : data.client,
    period: { ...data.period, kind: "month", start: first, end: last },
    weeks:
      data.weeks.length === weeks.length
        ? data.weeks.map((w, i) => ({ ...w, start: weeks[i]!.start, end: weeks[i]!.end }))
        : data.weeks,
  };
  const problems = checkPlan(plan, month, LEAD_DAYS);
  if (scope) problems.push(...scopeProblems(plan, scope, weeks.map((w) => ({ ...w, theme: "" }))));
  if (expectedNumber && plan.period.number !== expectedNumber) {
    problems.push(`numbered month ${plan.period.number ?? "none"}, expected ${expectedNumber}.`);
  }

  const file = await savePlan(opts.client, plan);
  await logSpend(opts.client, month, what, opts.model ?? MODELS.worker, usage);
  return { plan, file, usage, problems };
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
    schema: PlanDraft,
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

/** One row per model call, against the plan it paid for. */
export async function logSpend(client: string, key: string, what: string, model: string, usage: Usage) {
  await query(
    `INSERT INTO plan_ledger (client, plan, what, model, cost_usd, tokens) VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      client,
      key,
      what,
      model,
      Number(usage.costUsd.toFixed(5)),
      JSON.stringify({ in: usage.inputTokens, out: usage.outputTokens, cacheRead: usage.cacheReadTokens }),
    ],
  );
}
