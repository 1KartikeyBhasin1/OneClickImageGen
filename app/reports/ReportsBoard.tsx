"use client";

import { useState } from "react";
import { day, longDate, monthName, parseIso } from "@/plans/dates.ts";
import type { ClientReport, TaskLine } from "@/plans/report.ts";
import type { ReportRow } from "@/plans/report-data.ts";
import { withBase } from "@/base-path.ts";

export type { ReportRow };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function shortDate(iso: string): string {
  return `${day(iso)} ${MONTHS[parseIso(iso).getUTCMonth()]}`;
}

function initials(name: string): string {
  return name
    .replace(/[^A-Za-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !/^(dr|the|and)$/i.test(w))
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

function pct(n: number, of: number): string {
  return of ? `${Math.round((n / of) * 100)}%` : "–";
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

const STATUS: Record<ClientReport["status"], string> = {
  behind: "Behind",
  slipping: "Slipping",
  "on-track": "On track",
  "not-started": "Not started",
  done: "Done",
};

/** Every client's numbers in one sheet, for a spreadsheet. */
function toCsv(rows: ReportRow[], month: string): string {
  const head = [
    "Client",
    "Status",
    "Plan approved",
    "Tasks",
    "Done",
    "Due so far",
    "Done of due",
    "On time",
    "Late",
    "Avg days late",
    "Overdue now",
    "Moved",
    "Client late or overdue",
    "Published",
    "To publish",
  ];
  const cell = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const lines = rows.map((r) => {
    const x = r.report;
    if (r.hold) return [r.name, `On hold: ${r.hold.reason}`].map(cell).join(",");
    if (!x) return [r.name, `No plan for ${monthName(month)}`].map(cell).join(",");
    return [
      r.name,
      STATUS[x.status],
      r.approved ? "yes" : "no",
      x.total,
      x.done,
      x.dueSoFar,
      x.doneOfDue,
      x.onTime,
      x.late,
      x.avgLate,
      x.overdue,
      x.moved,
      x.clientLate,
      x.published,
      x.toPublish,
    ]
      .map(cell)
      .join(",");
  });
  return [head.join(","), ...lines].join("\n") + "\n";
}

function TaskList({ title, empty, items, kind }: { title: string; empty: string; items: TaskLine[]; kind: "overdue" | "late" | "moved" }) {
  return (
    <div className="rp-list">
      <h4>
        {title} <span className="td-count">{items.length}</span>
      </h4>
      {items.length === 0 ? (
        <p className="rp-empty">{empty}</p>
      ) : (
        <ul>
          {items.slice(0, 12).map((t) => (
            <li key={t.id}>
              <span className={`rp-days is-${kind}`}>
                {kind === "moved" ? `${t.moved > 0 ? "+" : ""}${t.moved}d` : `${t.days}d`}
              </span>
              <span className="rp-what">
                <b>{t.step}</b>
                {t.piece ? <span>{t.piece}</span> : null}
                <span className="rp-meta">
                  {t.channel}
                  {t.client ? " · client" : ""} ·{" "}
                  {kind === "moved"
                    ? `${shortDate(t.planned)} → ${shortDate(t.due)}`
                    : kind === "late"
                      ? `due ${shortDate(t.due)}, done ${t.doneOn ? shortDate(t.doneOn) : ""}`
                      : `due ${shortDate(t.due)}`}
                </span>
              </span>
            </li>
          ))}
          {items.length > 12 ? <li className="rp-more">and {items.length - 12} more on the to-do</li> : null}
        </ul>
      )}
    </div>
  );
}

export default function ReportsBoard({
  rows,
  month,
  prev,
  next,
  months,
  today,
}: {
  rows: ReportRow[];
  month: string;
  prev: string;
  next: string;
  months: string[];
  today: string;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const live = rows.filter((r) => r.report && !r.hold);
  const sum = (f: (x: ClientReport) => number) => live.reduce((n, r) => n + f(r.report!), 0);
  const total = sum((x) => x.total);
  const done = sum((x) => x.done);
  const dueSoFar = sum((x) => x.dueSoFar);
  const doneOfDue = sum((x) => x.doneOfDue);
  const late = sum((x) => x.late);
  const onTime = sum((x) => x.onTime);
  const overdue = sum((x) => x.overdue);
  const published = sum((x) => x.published);
  const toPublish = sum((x) => x.toPublish);
  const behind = live.filter((r) => r.report!.status === "behind" || r.report!.status === "slipping").length;
  const isPast = month < today.slice(0, 7);
  const isFuture = month > today.slice(0, 7);

  function download() {
    const blob = new Blob([toCsv(rows, month)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `report-${month}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <div className="td rp">
      <section className="pl-hero">
        <div className="pl-hero-month">
          <div className="pl-eyebrow">Report · as of {longDate(today)}</div>
          <div className="pl-month-nav">
            <a className="pl-arrow" aria-label="Previous month" href={withBase(`/reports?month=${prev}`)}>
              ‹
            </a>
            <h1 className="pl-month">{monthName(month)}</h1>
            <a className="pl-arrow" aria-label="Next month" href={withBase(`/reports?month=${next}`)}>
              ›
            </a>
          </div>
          <p className="pl-hint td-lede">
            How each client&apos;s month is going, from the to-do: what was done on time, what was late, what is still open
            and what was moved. For the team only.
          </p>
        </div>
        <div className="pl-hero-action rp-hero-action">
          <a className="pl-btn pl-btn-primary" href={withBase(`/api/reports/${month}`)} target="_blank" rel="noreferrer">
            Open report PDF
          </a>
          <a className="pl-btn pl-btn-secondary" href={withBase(`/api/reports/${month}?download=1`)}>
            Download PDF
          </a>
          <button type="button" className="pl-btn pl-btn-secondary" onClick={download} disabled={rows.length === 0}>
            Spreadsheet (CSV)
          </button>
        </div>
      </section>

      {live.length === 0 ? (
        <p className="td-note">
          No client has a plan for {monthName(month)} yet.
          {months.length ? ` Plans exist for ${months.map(monthName).join(", ")}.` : ""}
        </p>
      ) : (
        <>
          <section className="pl-stats rp-stats" aria-label={`${monthName(month)} in numbers`}>
            <div className="pl-stat">
              <span className="pl-stat-n">
                {done}
                <small>/{total}</small>
              </span>
              <span className="pl-stat-k">Tasks done · {pct(done, total)}</span>
            </div>
            <div className="pl-stat">
              <span className="pl-stat-n">{pct(doneOfDue, dueSoFar)}</span>
              <span className="pl-stat-k">
                Of what&apos;s due so far ({doneOfDue}/{dueSoFar})
              </span>
            </div>
            <div className="pl-stat">
              <span className="pl-stat-n">{pct(onTime, done)}</span>
              <span className="pl-stat-k">On time · {plural(late, "late task")}</span>
            </div>
            <div className={`pl-stat${overdue ? " td-stat-late" : ""}`}>
              <span className="pl-stat-n">{overdue}</span>
              <span className="pl-stat-k">Overdue now</span>
            </div>
            <div className="pl-stat">
              <span className="pl-stat-n">
                {published}
                <small>/{toPublish}</small>
              </span>
              <span className="pl-stat-k">Pieces published</span>
            </div>
          </section>
          <p className="td-note">
            {isFuture
              ? `${monthName(month)} hasn't started: nothing is due yet, so the numbers fill in from the 1st.`
              : behind
                ? `${plural(behind, "client")} behind or slipping, listed first.`
                : isPast
                  ? `${monthName(month)} is over.`
                  : "Every client is on track."}
          </p>
        </>
      )}

      <section className="rp-table" aria-label="By client">
        <div className="rp-row rp-headrow" aria-hidden="true">
          <span>Client</span>
          <span>Done</span>
          <span>Due so far</span>
          <span>On time</span>
          <span>Overdue</span>
          <span>Moved</span>
          <span>Client late</span>
          <span />
        </div>
        {rows.map((r) => {
          const x = r.report;
          const isOpen = open === r.key;
          const who = (
            <span className="rp-who">
              <span className="pl-avatar" aria-hidden="true">
                {initials(r.name)}
              </span>
              <span>
                <b>{r.name}</b>
                <small>{r.descriptor}</small>
              </span>
            </span>
          );
          if (r.hold || !x) {
            return (
              <div key={r.key} className="rp-row is-quiet">
                {who}
                <span className="rp-span">
                  {r.hold ? (
                    <>
                      <span className="pl-pill is-hold">On hold</span> {r.hold.reason}, since {shortDate(r.hold.since)}
                    </>
                  ) : (
                    `No plan for ${monthName(month)}`
                  )}
                </span>
              </div>
            );
          }
          return (
            <div key={r.key} className={`rp-client${isOpen ? " is-open" : ""}`}>
              <button
                type="button"
                className={`rp-row is-${x.status}`}
                aria-expanded={isOpen}
                aria-controls={`rp-${r.key}`}
                onClick={() => setOpen(isOpen ? null : r.key)}
              >
                {who}
                <span className="rp-cell" data-k="Done">
                  <span className="rp-bar" aria-hidden="true">
                    <i style={{ width: pct(x.done, x.total) === "–" ? "0" : pct(x.done, x.total) }} />
                  </span>
                  {x.done}/{x.total}
                </span>
                <span className="rp-cell" data-k="Due so far">
                  {x.doneOfDue}/{x.dueSoFar}
                </span>
                <span className="rp-cell" data-k="On time">
                  {pct(x.onTime, x.done)}
                  {x.late ? <small> · {x.late} late, {x.avgLate}d avg</small> : null}
                </span>
                <span className={`rp-cell${x.overdue ? " is-late" : ""}`} data-k="Overdue">
                  {x.overdue}
                </span>
                <span className="rp-cell" data-k="Moved">
                  {x.moved}
                </span>
                <span className={`rp-cell${x.clientLate ? " is-wait" : ""}`} data-k="Client late">
                  {x.clientLate}
                </span>
                <span className="rp-cell rp-state">
                  <span className={`pl-pill rp-pill-${x.status}`}>{STATUS[x.status]}</span>
                  <span className="rp-chev" aria-hidden="true">
                    {isOpen ? "▴" : "▾"}
                  </span>
                </span>
              </button>
              {isOpen ? (
                <div className="rp-detail" id={`rp-${r.key}`}>
                  <p className="rp-detail-note">
                    {r.approved ? "Plan approved." : "Plan not approved yet: its tasks change if it is rewritten."}{" "}
                    {x.published} of {x.toPublish} pieces published.{" "}
                    <a href={withBase(`/tasks?client=${encodeURIComponent(r.key)}`)}>Open their to-do →</a>
                  </p>
                  <div className="rp-channels">
                    <h4>By channel</h4>
                    {x.channels.map((c) => (
                      <div key={c.channel} className="rp-chan">
                        <span>{c.channel}</span>
                        <span className="rp-bar" aria-hidden="true">
                          <i style={{ width: `${c.total ? Math.round((c.done / c.total) * 100) : 0}%` }} />
                        </span>
                        <span>
                          {c.done}/{c.total}
                          {c.overdue ? <b className="rp-late"> · {c.overdue} overdue</b> : null}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="rp-lists">
                    <TaskList title="Overdue" empty="Nothing overdue." items={x.overdueList} kind="overdue" />
                    <TaskList title="Done late" empty="Nothing was done late." items={x.lateList} kind="late" />
                    <TaskList title="Moved" empty="Nothing was moved." items={x.movedList} kind="moved" />
                  </div>
                </div>
              ) : null}
            </div>
          );
        })}
      </section>
    </div>
  );
}
