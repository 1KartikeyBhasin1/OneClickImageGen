import type { Period, When } from "./schema.ts";

/**
 * Every date a person reads in a plan is written here, from an ISO date.
 *
 * Nothing else in the plans code formats a date, so the cover, the checklist
 * and the briefs cannot disagree with each other or with the calendar.
 */

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** Noon UTC, so no timezone can move it to the neighbouring day. */
export function parseIso(iso: string): Date {
  const d = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) throw new Error(`"${iso}" is not a date.`);
  return d;
}

export function toIso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(iso: string, n: number): string {
  const d = parseIso(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return toIso(d);
}

/** The Monday of the week `iso` falls in. */
export function mondayOf(iso: string): string {
  const d = parseIso(iso);
  const back = (d.getUTCDay() + 6) % 7;
  return addDays(iso, -back);
}

/** "Tue 15" */
export function day(iso: string): string {
  const d = parseIso(iso);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()}`;
}

/** "Mon 14 December 2026" */
export function longDate(iso: string): string {
  const d = parseIso(iso);
  return `${day(iso)} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "Tue 15", or "Wed 30 Dec" when the date falls outside the month `inMonth` ("2027-01"). */
export function dayIn(iso: string, inMonth?: string): string {
  if (!inMonth || iso.startsWith(inMonth)) return day(iso);
  return `${day(iso)} ${MONTHS[parseIso(iso).getUTCMonth()]!.slice(0, 3)}`;
}

/**
 * "Tue 15 · 20:00", "Mon 14 – Sat 19", "Mon 14 / Thu 17". In a monthly plan
 * pass the month, so a date from the month before reads "Wed 30 Dec" rather
 * than a "Wed 30" that looks like the end of this one.
 */
export function formatWhen(w: When, inMonth?: string): string {
  const days = w.dates.map((d) => dayIn(d, inMonth));
  let joined =
    w.range && days.length >= 2
      ? `${days[0]} – ${days[days.length - 1]}`
      : days.join(" / ");
  // A month's recurring step — every Monday's approval — reads as
  // "Mon 4, 11, 18, 25", not four weekdays wrapping down the margin.
  if (!w.range && w.dates.length >= 3) {
    const sorted = [...w.dates].sort();
    const weekday = new Set(sorted.map((d) => parseIso(d).getUTCDay()));
    const month = new Set(sorted.map((d) => d.slice(0, 7)));
    if (weekday.size === 1 && month.size === 1) {
      const first = dayIn(sorted[0]!, inMonth);
      joined = [first, ...sorted.slice(1).map((d) => String(parseIso(d).getUTCDate()))].join(", ");
    } else if (sorted.length >= 5) {
      // A step on many scattered days — sign-off on each design as it comes
      // — is a count and a span; the days themselves are in the briefs.
      joined = `${sorted.length} dates · ${dayIn(sorted[0]!, inMonth)} – ${dayIn(sorted[sorted.length - 1]!, inMonth)}`;
    }
  }
  return w.time ? `${joined} · ${w.time}` : joined;
}

/** For ordering: first date, then time, so "Wed 16 · 12:00" precedes "Wed 16 · 17:00". */
export function whenKey(w: When): string {
  return `${[...w.dates].sort()[0]} ${w.time ?? "99:99"}`;
}

/** Cover: "Mon 14 – Sun 20 December 2026", widening as the span crosses a month or a year. */
export function weekSpanLong(start: string, end: string): string {
  const a = parseIso(start);
  const b = parseIso(end);
  const month = (d: Date) => MONTHS[d.getUTCMonth()];
  if (a.getUTCFullYear() !== b.getUTCFullYear()) {
    return `${longDate(start)} – ${longDate(end)}`;
  }
  if (a.getUTCMonth() !== b.getUTCMonth()) {
    return `${day(start)} ${month(a)} – ${day(end)} ${month(b)} ${b.getUTCFullYear()}`;
  }
  return `${day(start)} – ${day(end)} ${month(b)} ${b.getUTCFullYear()}`;
}

/** Running header: "14–20 DEC 2026" */
export function weekSpanShort(start: string, end: string): string {
  const a = parseIso(start);
  const b = parseIso(end);
  const mon = (d: Date) => MONTHS[d.getUTCMonth()]!.slice(0, 3).toUpperCase();
  if (a.getUTCFullYear() !== b.getUTCFullYear()) {
    return `${a.getUTCDate()} ${mon(a)} ${a.getUTCFullYear()} – ${b.getUTCDate()} ${mon(b)} ${b.getUTCFullYear()}`;
  }
  if (a.getUTCMonth() !== b.getUTCMonth()) {
    return `${a.getUTCDate()} ${mon(a)} – ${b.getUTCDate()} ${mon(b)} ${b.getUTCFullYear()}`;
  }
  return `${a.getUTCDate()}–${b.getUTCDate()} ${mon(b)} ${b.getUTCFullYear()}`;
}

// ── months ─────────────────────────────────────────────────────────────────

/** "2027-01" */
export function isMonthKey(key: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(key);
}

/** The month a date falls in: "2027-01-19" → "2027-01". */
export function monthOf(iso: string): string {
  return iso.slice(0, 7);
}

export function monthStart(key: string): string {
  return `${key}-01`;
}

export function monthEnd(key: string): string {
  const [y, m] = key.split("-").map(Number) as [number, number];
  return toIso(new Date(Date.UTC(y, m, 0, 12)));
}

export function addMonths(key: string, n: number): string {
  const [y, m] = key.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + n, 1, 12));
  return toIso(d).slice(0, 7);
}

/** "January 2027" */
export function monthName(key: string): string {
  const [y, m] = key.split("-").map(Number) as [number, number];
  return `${MONTHS[m - 1]} ${y}`;
}

/**
 * The weeks a month is planned in: Monday to Sunday, cut at the month's
 * edges. A stub of three days or fewer is folded into the week beside it, so
 * January 2027, which starts on a Friday, runs 1–10, 11–17, 18–24, 25–31
 * rather than opening with a weekend on its own.
 */
export function weeksOfMonth(key: string): { start: string; end: string }[] {
  const first = monthStart(key);
  const last = monthEnd(key);
  const weeks: { start: string; end: string }[] = [];
  for (let start = first; start <= last; ) {
    const sunday = addDays(mondayOf(start), 6);
    const end = sunday < last ? sunday : last;
    weeks.push({ start, end });
    start = addDays(end, 1);
  }
  const length = (w: { start: string; end: string }) =>
    Math.round((parseIso(w.end).getTime() - parseIso(w.start).getTime()) / 86_400_000) + 1;
  if (weeks.length > 1 && length(weeks[0]!) <= 3) {
    const [stub, next] = weeks.splice(0, 2) as [{ start: string; end: string }, { start: string; end: string }];
    weeks.unshift({ start: stub.start, end: next.end });
  }
  if (weeks.length > 1 && length(weeks[weeks.length - 1]!) <= 3) {
    const stub = weeks.pop()!;
    weeks[weeks.length - 1]!.end = stub.end;
  }
  return weeks;
}

// ── periods: a month, or one of the older weeks ────────────────────────────

/** The file name a plan is kept under: "2027-01" for a month, the Monday for a week. */
export function periodKey(p: Pick<Period, "kind" | "start">): string {
  return p.kind === "month" ? monthOf(p.start) : p.start;
}

/** The period a key names. */
export function periodOfKey(key: string): { kind: "month" | "week"; start: string; end: string } {
  if (isMonthKey(key)) return { kind: "month", start: monthStart(key), end: monthEnd(key) };
  const monday = mondayOf(key);
  return { kind: "week", start: monday, end: addDays(monday, 6) };
}

/** Cover: "January 2027", or "Mon 14 – Sun 20 December 2026". */
export function periodLong(p: Period): string {
  return p.kind === "month" ? monthName(monthOf(p.start)) : weekSpanLong(p.start, p.end);
}

/** Header and lists: "JAN 2027", or "14–20 DEC 2026". */
export function periodShort(p: Pick<Period, "kind" | "start" | "end">): string {
  if (p.kind === "month") {
    const name = monthName(monthOf(p.start));
    return `${name.slice(0, 3)} ${name.slice(-4)}`.toUpperCase();
  }
  return weekSpanShort(p.start, p.end);
}

/** "Monthly" or "Weekly", for titles. */
export function cadence(p: Pick<Period, "kind">): string {
  return p.kind === "month" ? "Monthly" : "Weekly";
}
