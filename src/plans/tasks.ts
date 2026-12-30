import { createHash } from "node:crypto";
import { query } from "../db/client.ts";
import { addDays, addMonths, isMonthKey, monthOf } from "./dates.ts";
import type { Asset, Plan } from "./schema.ts";
import { isClientKey, listPlans, loadPlan } from "./store.ts";

/**
 * The to-do list: every monthly plan turned into dated tasks, for the whole
 * team in one place.
 *
 * Nothing here is written by Claude. The plan says what goes out and when;
 * the steps to get it out are fixed per kind of piece, so every image post
 * has the same steps in every client's month, whatever the plan's own
 * checklist happens to say:
 *
 *   image post, carousel     design → (week's batch) → publish → log result
 *   reel, video              edit with subtitles → (batch) → publish → log result
 *   LinkedIn post            write → (batch) → publish → log result
 *   Google Business post     write and pick the photo → (batch) → publish
 *   article                  outline → draft → (batch) → publish → check indexed
 *   website page             make the change → (batch) → live and checked
 *   YouTube Short            cut from the episode → (batch) → publish → log result
 *   podcast episode          topic and guest → questions sent → (recording) → edit
 *                            → client approval → upload → log result
 *   audit                    done
 *
 * **The client approves a week at once.** Each week of the plan gets one
 * batch: everything going out that week is made three days before the week's
 * first piece, sent to the client two days before, and approved the day
 * before. A reel or Short whose shoot falls after the batch is made cannot be
 * in it; it is edited after the shoot and approved on its own the day before
 * it goes out, which is what the plans themselves do. Podcast episodes are
 * always approved on their own: an episode is not a post.
 *
 * Also on the list, as the plan has them: the shoots and recording sessions
 * from its checklists, every step of special work (a channel that is not one
 * of the regular ones: a landing page, a launch, an event), and everything
 * needed from the client.
 *
 * What the team has ticked off or moved sits beside the plan, in
 * plan_tasks (was plans/<client>/<month>.tasks.json). A task's id carries a hash of what it
 * is about, so a rewritten plan keeps the ticks on pieces it kept and starts
 * fresh on the ones it changed.
 */

export type TaskKind =
  | "make" // design, edit, write, cut, draft
  | "publish"
  | "log" // the result logged after it goes out
  | "check" // live, indexed, done
  | "session" // a shoot or recording
  | "batch-send" // the week's batch sent to the client
  | "approval" // the client approves (a batch, or one piece)
  | "client" // something the client owes
  | "step"; // a step of special work, as the plan wrote it

/** Tasks that wait on the client rather than the team. */
export const CLIENT_KINDS: TaskKind[] = ["approval", "client"];

export type Task = {
  id: string;
  client: string;
  /** The plan's month, YYYY-MM. */
  month: string;
  /** When it is due as the plan has it, YYYY-MM-DD. */
  planned: string;
  /** When it is due now: the planned date, or where the team moved it. */
  due: string;
  time: string | null;
  kind: TaskKind;
  /** Which channel it belongs to, for the filter: "Instagram & Facebook", "Website". */
  channel: string;
  /** What to do, in a few words: "Design", "Publish", "Week 2 batch approved by the client". */
  step: string;
  /** The piece it is for, when there is one. */
  piece: { code: string; title: string; doneWhen: string; metric: string } | null;
  done: string | null;
};

type TaskState = Record<string, { done?: string; due?: string }>;

/** What has happened to this month's tasks: a row in plan_tasks once one is ticked or moved. */
async function readState(client: string, month: string): Promise<TaskState> {
  if (!isMonthKey(month)) throw new Error(`"${month}" is not a month.`);
  const r = await query<{ task_id: string; done_at: Date | null; due: string | null }>(
    `SELECT task_id, done_at, to_char(due, 'YYYY-MM-DD') AS due
       FROM plan_tasks WHERE client = $1 AND month = $2`,
    [client, month],
  );
  const out: TaskState = {};
  for (const row of r.rows) {
    const e: { done?: string; due?: string } = {};
    if (row.done_at) e.done = new Date(row.done_at).toISOString();
    if (row.due) e.due = row.due;
    out[row.task_id] = e;
  }
  return out;
}

function hash(text: string): string {
  return createHash("sha1").update(text).digest("hex").slice(0, 8);
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Tick a task off, untick it, or move it to another day. Returns the saved state of that task. */
export async function updateTask(
  client: string,
  month: string,
  id: string,
  patch: { done?: boolean; due?: string | null },
): Promise<{ done: string | null; due: string | null }> {
  if (!isClientKey(client)) throw new Error(`"${client}" is not a client.`);
  if (!(await listPlans(client)).includes(month)) throw new Error(`${client} has no plan for ${month}.`);
  const known = tasksForPlan(client, month, await loadPlan(client, month), {});
  if (!known.some((t) => t.id === id)) throw new Error("That task is no longer in the plan. Reload the page.");
  if (patch.due != null && !ISO.test(patch.due)) throw new Error("A date is YYYY-MM-DD.");

  const state = await readState(client, month);
  const entry = { ...state[id] };
  if (patch.done === true) entry.done = new Date().toISOString();
  if (patch.done === false) delete entry.done;
  if (patch.due !== undefined) {
    if (patch.due === null) delete entry.due;
    else entry.due = patch.due;
  }
  if (Object.keys(entry).length) {
    await query(
      `INSERT INTO plan_tasks (client, month, task_id, done_at, due, updated_at)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (client, month, task_id)
       DO UPDATE SET done_at = EXCLUDED.done_at, due = EXCLUDED.due, updated_at = now()`,
      [client, month, id, entry.done ?? null, entry.due ?? null],
    );
  } else {
    await query(`DELETE FROM plan_tasks WHERE client = $1 AND month = $2 AND task_id = $3`, [client, month, id]);
  }
  return { done: entry.done ?? null, due: entry.due ?? null };
}

/**
 * What kind of piece an asset is, from its code: M1 → "M". Plans written
 * before articles had their own code filed them under W, so a W labelled
 * "Blog" or "Article" is an article, and an M labelled "Carousel" a carousel.
 */
function kindOf(a: Asset): string {
  const k = (/^[A-Z]+/.exec(a.code.trim().toUpperCase())?.[0] ?? "").slice(0, 1);
  if (k === "W" && /blog|article/i.test(a.label)) return "B";
  if (k === "M" && /carousel/i.test(a.label)) return "C";
  return k;
}

const CHANNEL: Record<string, string> = {
  M: "Instagram & Facebook",
  C: "Instagram & Facebook",
  R: "Reels & video",
  V: "Reels & video",
  L: "LinkedIn",
  G: "Google Business",
  B: "Website",
  W: "Website",
  E: "Podcast",
  S: "YouTube Shorts",
  A: "Audit",
};

/** The make step of each kind of piece. */
const MAKE: Record<string, string> = {
  M: "Design",
  C: "Design the carousel",
  R: "Edit with subtitles",
  V: "Edit the video",
  L: "Write the post",
  G: "Write the post and pick the photo",
  B: "Draft the article",
  W: "Make the page change",
  S: "Cut the Short from the episode",
};

const PUBLISH: Record<string, string> = {
  M: "Publish",
  C: "Publish",
  R: "Publish",
  V: "Publish",
  L: "Publish on LinkedIn",
  G: "Publish on Google Business Profile",
  B: "Publish with the SEO title and meta description",
  W: "Live and checked",
  S: "Publish the Short",
  E: "Upload to YouTube with title, chapters and thumbnail",
  A: "Audit done",
};

/** Pieces whose result is logged the day after they go out. */
const LOGGED = new Set(["M", "C", "R", "V", "L", "S", "E"]);
/** Pieces made from footage: they wait for a shoot or recording. */
const FILMED = new Set(["R", "V", "S"]);
/** Pieces that go to the client in the week's batch. */
const BATCHED = new Set(["M", "C", "R", "V", "L", "G", "B", "W", "S"]);

/** The regular channels; any other channel in a plan is special work, listed step by step. */
const REGULAR =
  /meta|instagram|facebook|post|image|reel|carousel|video|linkedin|google|gbp|business profile|website|web|seo|article|blog|podcast|youtube|short/i;
/** A checklist step that is a shoot or a recording, not a step of a piece. */
const SESSION = /\b(shoot|recording|record|session|filming)\b/i;
const PIECE_STEP = /design|publish|edit|approv|\bposted?\b|\blive\b|upload|caption/i;

const firstDate = (w: { dates: string[] }) => [...w.dates].sort()[0]!;
const max = (a: string, b: string) => (a > b ? a : b);
const min = (a: string, b: string) => (a < b ? a : b);

/** Every task in one monthly plan, with what the team has ticked or moved. */
export function tasksForPlan(client: string, month: string, plan: Plan, state: TaskState): Task[] {
  if (plan.period.kind !== "month") return [];
  const out: Task[] = [];
  // A month's list starts on the 1st. Prep and asks the plan dates in the
  // last days of the month before (it may, up to ten days early) land on the
  // 1st instead, so January's to-do is January's.
  const opens = plan.period.start;
  const add = (t: Omit<Task, "client" | "month" | "due" | "done">) => {
    const planned = t.planned < opens ? opens : t.planned;
    const s = state[t.id];
    out.push({ ...t, planned, client, month, due: s?.due ?? planned, done: s?.done ?? null });
  };

  // Shoots and recordings, from the checklists: on the list as written, and
  // the dates the filmed pieces wait for.
  const sessions: { date: string; podcast: boolean }[] = [];
  for (const ch of plan.channels) {
    const special = !REGULAR.test(ch.name);
    for (const step of ch.checklist) {
      const isSession = SESSION.test(step.task) && !PIECE_STEP.test(step.task);
      if (!special && !isSession) continue;
      const date = firstDate(step.when);
      if (isSession) sessions.push({ date, podcast: /podcast|youtube|episode/i.test(ch.name + step.task) });
      add({
        id: `${special ? "step" : "session"}:${hash(ch.name + "|" + step.task)}`,
        planned: date,
        time: step.when.time,
        kind: special ? "step" : "session",
        channel: special ? ch.name : isSession ? "Shoot & recording" : ch.name,
        step: step.task,
        piece: null,
      });
    }
  }
  sessions.sort((a, b) => a.date.localeCompare(b.date));
  const lastSessionBefore = (date: string, podcastOnly = false) =>
    sessions.filter((s) => s.date < date && (!podcastOnly || s.podcast)).pop()?.date;

  // The week each piece goes out in, and the week's batch dates.
  const weeks = plan.weeks.length
    ? plan.weeks
    : [{ start: plan.period.start, end: plan.period.end, theme: "" }];
  const weekOf = (date: string) => {
    const i = weeks.findIndex((w) => date >= w.start && date <= w.end);
    return i >= 0 ? i : date < weeks[0]!.start ? 0 : weeks.length - 1;
  };
  const firstOut = weeks.map((_, i) => {
    const dates = plan.assets.filter((a) => weekOf(firstDate(a.when)) === i).map((a) => firstDate(a.when));
    return dates.sort()[0];
  });
  const batch = firstOut.map((d) =>
    d ? { make: addDays(d, -3), send: addDays(d, -2), approved: addDays(d, -1) } : null,
  );
  const inBatch: string[][] = weeks.map(() => []);

  for (const a of plan.assets) {
    const k = kindOf(a);
    const out_ = firstDate(a.when);
    const w = weekOf(out_);
    const b = batch[w]!;
    const piece = { code: a.code, title: a.title, doneWhen: a.doneWhen, metric: a.metric };
    const id = (step: string) => `${a.code}:${step}:${hash(a.code + "|" + a.title)}`;
    const channel = CHANNEL[k] ?? a.platform;

    if (k === "E") {
      const rec = lastSessionBefore(addDays(out_, -2), true) ?? lastSessionBefore(addDays(out_, -2));
      const recording = rec ?? addDays(out_, -10);
      add({ id: id("topic"), planned: addDays(recording, -7), time: null, kind: "make", channel, step: "Fix the topic and the guest", piece });
      add({ id: id("questions"), planned: addDays(recording, -3), time: null, kind: "make", channel, step: "Send the questions to the client and guest", piece });
      if (!rec) {
        add({ id: id("record"), planned: recording, time: null, kind: "session", channel: "Shoot & recording", step: "Record the episode", piece });
      }
      add({ id: id("edit"), planned: max(addDays(recording, 1), addDays(out_, -3)), time: null, kind: "make", channel, step: "Edit the episode", piece });
      add({ id: id("approve"), planned: addDays(out_, -1), time: null, kind: "approval", channel: "Client approval", step: "Client approves the episode", piece });
    } else if (k === "A") {
      // An audit is one task: done by its date.
    } else if (BATCHED.has(k) || !MAKE[k]) {
      const shoot = FILMED.has(k) ? lastSessionBefore(out_) : undefined;
      const late = !b || (shoot !== undefined && shoot >= b.make);
      const make = late ? max(addDays(out_, -2), shoot ? addDays(shoot, 1) : addDays(out_, -2)) : b.make;
      if (k === "B") {
        add({ id: id("outline"), planned: addDays(make, -4), time: null, kind: "make", channel, step: "Outline the article and its FAQs", piece });
      }
      add({ id: id("make"), planned: min(make, addDays(out_, -1)), time: null, kind: "make", channel, step: MAKE[k] ?? "Prepare", piece });
      if (late) {
        add({ id: id("approve"), planned: addDays(out_, -1), time: null, kind: "approval", channel: "Client approval", step: "Client approves it (after the shoot, outside the week's batch)", piece });
      } else {
        inBatch[w]!.push(a.code);
      }
    }

    add({ id: id("publish"), planned: out_, time: a.when.time, kind: k === "A" || k === "W" ? "check" : "publish", channel, step: PUBLISH[k] ?? "Goes out", piece });
    if (LOGGED.has(k)) {
      add({ id: id("log"), planned: addDays(out_, 1), time: null, kind: "log", channel, step: `Log the result: ${a.metric}`, piece });
    }
    if (k === "B") {
      add({ id: id("indexed"), planned: addDays(out_, 3), time: null, kind: "check", channel, step: "Check it is indexed and linked from its service page", piece });
    }
  }

  // One batch a week for the client to approve.
  weeks.forEach((_, i) => {
    const b = batch[i];
    const codes = inBatch[i]!;
    if (!b || codes.length === 0) return;
    const what = codes.join(", ");
    const tag = hash(`${b.send}|${what}`);
    add({ id: `batch:${i + 1}:send:${tag}`, planned: b.send, time: null, kind: "batch-send", channel: "Client approval", step: `Send week ${i + 1}'s batch to the client: ${what}`, piece: null });
    add({ id: `batch:${i + 1}:approved:${tag}`, planned: b.approved, time: null, kind: "approval", channel: "Client approval", step: `Client approves week ${i + 1}'s batch: ${what}`, piece: null });
  });

  for (const n of plan.neededFromClient) {
    add({ id: `need:${hash(n.item)}`, planned: firstDate(n.when), time: n.when.time, kind: "client", channel: "From the client", step: n.item, piece: null });
  }

  return out.sort((a, b) => (a.due + (a.time ?? "99")).localeCompare(b.due + (b.time ?? "99")));
}

/** Every task in a client's monthly plans for these months. */
export async function tasksFor(client: string, months: string[]): Promise<Task[]> {
  const keys = new Set(await listPlans(client));
  const out: Task[] = [];
  for (const m of months) {
    if (!keys.has(m)) continue;
    try {
      const plan = await loadPlan(client, m);
      out.push(...tasksForPlan(client, m, plan, await readState(client, m)));
    } catch {
      // An unreadable plan is reported on the plans page, not here.
    }
  }
  return out;
}

/** The months the list reads: last month (for what is overdue) to two months ahead (for prep). */
export function monthsAround(today: string): string[] {
  const m = monthOf(today);
  return [addMonths(m, -1), m, addMonths(m, 1), addMonths(m, 2)];
}
