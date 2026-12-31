import { planStatus } from "./feedback.ts";
import { isMonthKey, monthOf } from "./dates.ts";
import { reportFor, severity, type ClientReport } from "./report.ts";
import { listClients, listPlans, loadPlan, readClientInfo, readHolds } from "./store.ts";
import { tasksFor } from "./tasks.ts";

/**
 * Everything the internal report shows for one month, read once: used by the
 * Reports page and by its PDF, so the two always agree. Nothing is stored and
 * nothing calls a model.
 */

export type ReportRow = {
  key: string;
  name: string;
  descriptor: string;
  hold: { since: string; reason: string } | null;
  approved: boolean;
  /** Null when the client has no plan for this month. */
  report: ClientReport | null;
};

export type ReportData = {
  month: string;
  /** Every month anyone has a monthly plan for, oldest first. */
  months: string[];
  /** The Indian date the numbers are as of, YYYY-MM-DD. */
  today: string;
  rows: ReportRow[];
};

/** The local day, not UTC: before 05:30 in India the UTC date is still yesterday. */
export function todayIst(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

/**
 * `asked` is the month in the address, if any. Without one: this month if it
 * has plans, else the next month that has, else the last.
 */
export async function buildReport(asked: string | null | undefined, today = todayIst()): Promise<ReportData> {
  const clients = await listClients();
  const holds = await readHolds();

  // The months anyone has a monthly plan for. The weekly plans before them have no tasks.
  const planned = new Map<string, string[]>();
  for (const c of clients) planned.set(c, (await listPlans(c)).filter(isMonthKey));
  const months = [...new Set([...planned.values()].flat())].sort();

  const thisMonth = monthOf(today);
  const month =
    asked && isMonthKey(asked)
      ? asked
      : months.includes(thisMonth)
        ? thisMonth
        : (months.find((m) => m > thisMonth) ?? months[months.length - 1] ?? thisMonth);

  const rows: ReportRow[] = [];
  for (const c of clients) {
    const keys = planned.get(c) ?? [];
    const plan = keys.includes(month) ? await loadPlan(c, month).catch(() => null) : null;
    const last = keys[keys.length - 1];
    const latest = plan ?? (last ? await loadPlan(c, last).catch(() => null) : null);
    const info = await readClientInfo(c);
    const name = latest?.client.name ?? info?.name ?? c;
    const descriptor = latest?.client.descriptor ?? info?.descriptor ?? "";
    const hold = holds[c] ?? null;
    if (!plan) {
      rows.push({ key: c, name, descriptor, hold, approved: false, report: null });
      continue;
    }
    const tasks = await tasksFor(c, [month]);
    rows.push({
      key: c,
      name,
      descriptor,
      hold,
      approved: (await planStatus(c, month))?.verdict === "approved",
      report: reportFor(tasks, today),
    });
  }
  rows.sort((a, b) => {
    // Reported clients first, worst first; then those without a plan; held clients last.
    const ra = a.hold ? 3 : a.report ? 1 : 2;
    const rb = b.hold ? 3 : b.report ? 1 : 2;
    if (ra !== rb) return ra - rb;
    if (a.report && b.report) return severity(a.report) - severity(b.report) || a.name.localeCompare(b.name);
    return a.name.localeCompare(b.name);
  });

  return { month, months, today, rows };
}
