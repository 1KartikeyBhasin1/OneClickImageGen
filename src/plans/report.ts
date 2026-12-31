import { parseIso } from "./dates.ts";
import { CLIENT_KINDS, type Task } from "./tasks.ts";

/**
 * The internal monthly report: how each client's month is going, worked out
 * from the to-do (the plan's tasks, and what was ticked and moved).
 *
 * Nothing here is stored. A task is on time when it was ticked on or before
 * the day it was due (its moved date if it was moved), late when ticked after,
 * and overdue when it is still open after its day. Ticks are read as Indian
 * dates: a tick at 00:30 IST is that day, not the day before in UTC.
 */

export type TaskLine = {
  id: string;
  step: string;
  piece: string | null;
  channel: string;
  planned: string;
  due: string;
  doneOn: string | null;
  /** Days late (ticked after due), or days overdue (still open). 0 when neither. */
  days: number;
  /** Days moved from the plan's date: + later, - earlier. 0 when not moved. */
  moved: number;
  client: boolean;
};

export type ChannelRow = { channel: string; total: number; done: number; overdue: number };

export type ClientReport = {
  total: number;
  done: number;
  /** Tasks due on or before today: the ones that should be done by now. */
  dueSoFar: number;
  doneOfDue: number;
  onTime: number;
  late: number;
  /** Average days late across the tasks ticked late. */
  avgLate: number;
  overdue: number;
  moved: number;
  /** Client-side tasks (approvals, sign-offs) late or overdue. */
  clientLate: number;
  published: number;
  toPublish: number;
  status: "not-started" | "on-track" | "slipping" | "behind" | "done";
  channels: ChannelRow[];
  overdueList: TaskLine[];
  lateList: TaskLine[];
  movedList: TaskLine[];
};

const IST = "Asia/Kolkata";

/** The Indian date of a tick, YYYY-MM-DD. */
export function tickDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-CA", { timeZone: IST });
}

function daysBetween(from: string, to: string): number {
  return Math.round((parseIso(to).getTime() - parseIso(from).getTime()) / 86_400_000);
}

function line(t: Task, today: string): TaskLine {
  const doneOn = t.done ? tickDate(t.done) : null;
  const days = doneOn ? Math.max(0, daysBetween(t.due, doneOn)) : t.due < today ? daysBetween(t.due, today) : 0;
  return {
    id: t.id,
    step: t.step,
    piece: t.piece ? `${t.piece.code} · ${t.piece.title}` : null,
    channel: t.channel,
    planned: t.planned,
    due: t.due,
    doneOn,
    days,
    moved: daysBetween(t.planned, t.due),
    client: CLIENT_KINDS.includes(t.kind),
  };
}

/** One client's month, as of today. */
export function reportFor(tasks: Task[], today: string): ClientReport {
  const lines = tasks.map((t) => ({ t, l: line(t, today) }));
  const done = lines.filter(({ t }) => t.done);
  const dueSoFar = lines.filter(({ t }) => t.due <= today);
  const late = done.filter(({ l }) => l.days > 0);
  const overdue = lines.filter(({ t }) => !t.done && t.due < today);
  const moved = lines.filter(({ l }) => l.moved !== 0);
  const publish = lines.filter(({ t }) => t.kind === "publish");

  const byChannel = new Map<string, ChannelRow>();
  for (const { t } of lines) {
    const row = byChannel.get(t.channel) ?? { channel: t.channel, total: 0, done: 0, overdue: 0 };
    row.total++;
    if (t.done) row.done++;
    else if (t.due < today) row.overdue++;
    byChannel.set(t.channel, row);
  }

  const teamOverdue = overdue.filter(({ l }) => !l.client).length;
  const status: ClientReport["status"] =
    lines.length > 0 && done.length === lines.length
      ? "done"
      : dueSoFar.length === 0
        ? "not-started"
        : teamOverdue >= 3
          ? "behind"
          : overdue.length > 0 || late.length > done.length / 10
            ? "slipping"
            : "on-track";

  return {
    total: lines.length,
    done: done.length,
    dueSoFar: dueSoFar.length,
    doneOfDue: dueSoFar.filter(({ t }) => t.done).length,
    onTime: done.length - late.length,
    late: late.length,
    avgLate: late.length ? Math.round((late.reduce((n, { l }) => n + l.days, 0) / late.length) * 10) / 10 : 0,
    overdue: overdue.length,
    moved: moved.length,
    clientLate: [...late, ...overdue].filter(({ l }) => l.client).length,
    published: publish.filter(({ t }) => t.done).length,
    toPublish: publish.length,
    status,
    channels: [...byChannel.values()].sort((a, b) => b.total - a.total),
    overdueList: overdue.map(({ l }) => l).sort((a, b) => b.days - a.days),
    lateList: late.map(({ l }) => l).sort((a, b) => b.days - a.days),
    movedList: moved.map(({ l }) => l).sort((a, b) => Math.abs(b.moved) - Math.abs(a.moved)),
  };
}

/** Behind first, then slipping, then by how much is overdue. */
export function severity(r: ClientReport): number {
  const rank = { behind: 0, slipping: 1, "on-track": 2, "not-started": 3, done: 4 }[r.status];
  return rank * 10_000 - r.overdue * 10 - r.late;
}

