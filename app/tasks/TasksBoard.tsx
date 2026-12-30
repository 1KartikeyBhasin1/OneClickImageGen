"use client";

import { useMemo, useState } from "react";
import { addDays, day, longDate, mondayOf, monthName, parseIso } from "@/plans/dates.ts";
import type { Task, TaskKind } from "@/plans/tasks.ts";
import { withBase } from "@/base-path.ts";

export type BoardTask = Task & { clientName: string; planApproved: boolean };

/** Every client, held ones too: the boxes the to-do opens on. */
export type BoardClient = {
  key: string;
  name: string;
  descriptor: string;
  hold: { since: string; reason: string } | null;
};

type View = "today" | "week" | "next" | "month" | "overdue";

/** Kinds that wait on the client, not the team (kept here so the page needs nothing from the server module). */
const WAITING: TaskKind[] = ["approval", "client"];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Tue 29 Dec" */
function shortDate(iso: string): string {
  return `${day(iso)} ${MONTHS[parseIso(iso).getUTCMonth()]}`;
}

function fold(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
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

/** The channel's icon. Decorative: the channel's name is beside it. */
function ChannelIcon({ channel }: { channel: string }) {
  const n = channel.toLowerCase();
  const files =
    /instagram|facebook|meta/.test(n) ? ["instagram", "facebook"]
    : /reel/.test(n) ? ["instagram"]
    : /linkedin/.test(n) ? ["linkedin"]
    : /google/.test(n) ? ["google-icon"]
    : /youtube|short/.test(n) ? ["youtube"]
    : /podcast/.test(n) ? ["ui-mic"]
    : /web|site|seo|blog|article/.test(n) ? ["ui-globe"]
    : /shoot|record|video|film/.test(n) ? ["ui-film"]
    : ["ui-sparkles"];
  return (
    <span className="pl-chip-icons" aria-hidden="true">
      {files.map((f) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img key={f} className="pl-chip-icon" src={withBase(`/plan-icons/${f}.svg`)} alt="" width={16} height={16} />
      ))}
    </span>
  );
}

export default function TasksBoard({
  tasks: initial,
  clients: everyone,
  today,
  unapprovedPlans,
  initialClient,
}: {
  tasks: BoardTask[];
  clients: BoardClient[];
  today: string;
  unapprovedPlans: number;
  /** A client to open on, from /tasks?client=… */
  initialClient: string;
}) {
  const [tasks, setTasks] = useState(initial);
  const [view, setView] = useState<View>("week");
  const months = useMemo(() => [...new Set(initial.map((t) => t.month))].sort(), [initial]);
  const [month, setMonth] = useState(() => months.find((m) => m >= today.slice(0, 7)) ?? months[0] ?? today.slice(0, 7));
  const [client, setClient] = useState(initialClient);
  // The to-do opens on one box per client, as the plans page does; a box opens that client's tasks.
  // "All tasks" is every client's tasks in one list.
  const [mode, setMode] = useState<"clients" | "list">(initialClient ? "list" : "clients");
  const [channel, setChannel] = useState("");
  const [waitingOnly, setWaitingOnly] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [query, setQuery] = useState("");
  const [moving, setMoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const weekStart = mondayOf(today);
  const weekEnd = addDays(weekStart, 6);
  const nextStart = addDays(weekStart, 7);
  const nextEnd = addDays(weekStart, 13);

  const keyOf = (t: BoardTask) => `${t.client}/${t.month}/${t.id}`;
  const isOverdue = (t: BoardTask) => !t.done && t.due < today;
  const isWaiting = (t: BoardTask) => WAITING.includes(t.kind);

  const clients = useMemo(
    () =>
      [...new Map(initial.map((t) => [t.client, t.clientName])).entries()].sort((a, b) => a[1].localeCompare(b[1])),
    [initial],
  );

  const channels = useMemo(() => [...new Set(initial.map((t) => t.channel))].sort(), [initial]);

  // The filters, before the view: what the counts on the tabs are counted over.
  const words = fold(query).split(" ").filter(Boolean);
  const filtered = tasks.filter((t) => {
    if (client && t.client !== client) return false;
    if (channel && t.channel !== channel) return false;
    if (waitingOnly && !isWaiting(t)) return false;
    if (words.length) {
      const hay = fold(`${t.clientName} ${t.step} ${t.channel} ${t.piece?.code ?? ""} ${t.piece?.title ?? ""}`);
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  });

  const inView = (t: BoardTask, v: View) =>
    v === "overdue" ? isOverdue(t)
    : v === "today" ? t.due === today
    : v === "week" ? t.due >= weekStart && t.due <= weekEnd
    : v === "next" ? t.due >= nextStart && t.due <= nextEnd
    : t.month === month;
  const open = (v: View) => filtered.filter((t) => !t.done && inView(t, v)).length;

  const overdue = filtered.filter(isOverdue);
  // Today and this week carry what is overdue at the top, so nothing late drops out of sight.
  const carriesOverdue = view === "today" || view === "week";
  const shown = filtered.filter(
    (t) => inView(t, view) && (showDone || !t.done) && !(carriesOverdue && isOverdue(t)),
  );
  const groups = new Map<string, BoardTask[]>();
  for (const t of shown) {
    const list = groups.get(t.due) ?? [];
    list.push(t);
    groups.set(t.due, list);
  }
  const days = [...groups.keys()].sort();

  // The numbers at the top count what is on screen: one client's tasks when one is open.
  const all = client ? tasks.filter((t) => t.client === client) : tasks;
  const stat = {
    overdue: all.filter(isOverdue).length,
    today: all.filter((t) => !t.done && t.due === today).length,
    week: all.filter((t) => !t.done && t.due >= weekStart && t.due <= weekEnd).length,
    weekDone: all.filter((t) => t.done && t.due >= weekStart && t.due <= weekEnd).length,
    waiting: all.filter((t) => !t.done && isWaiting(t) && t.due <= weekEnd).length,
  };

  const sorted = [...everyone].sort((a, b) => a.name.localeCompare(b.name));
  const held = sorted.filter((c) => c.hold);
  const openClient = sorted.find((c) => c.key === client) ?? null;

  /** Open one client's tasks: this week's if they have any, else the month's. */
  function showClient(key: string) {
    const theirs = tasks.filter((t) => t.client === key && !t.done);
    const busyNow = theirs.some((t) => t.due < today || (t.due >= weekStart && t.due <= weekEnd));
    setClient(key);
    setMode("list");
    setView(busyNow ? "week" : "month");
    setChannel("");
    setQuery("");
    window.history.replaceState(null, "", withBase(`/tasks?client=${encodeURIComponent(key)}`));
    window.scrollTo({ top: 0 });
  }

  function showClients() {
    setClient("");
    setMode("clients");
    window.history.replaceState(null, "", withBase("/tasks"));
  }

  /** What a client's box shows: how they stand, and what is next. */
  function summary(key: string) {
    const theirs = tasks.filter((t) => t.client === key);
    const open = theirs.filter((t) => !t.done).sort((a, b) => (a.due + (a.time ?? "99")).localeCompare(b.due + (b.time ?? "99")));
    const inMonth = theirs.filter((t) => t.month === month);
    return {
      any: theirs.length > 0,
      overdue: open.filter((t) => t.due < today).length,
      today: open.filter((t) => t.due === today).length,
      week: open.filter((t) => t.due >= weekStart && t.due <= weekEnd).length,
      waiting: open.filter((t) => isWaiting(t) && t.due <= weekEnd).length,
      next: open.find((t) => t.due >= today) ?? open[0] ?? null,
      done: inMonth.filter((t) => t.done).length,
      total: inMonth.length,
      approved: theirs.every((t) => t.planApproved),
    };
  }

  async function save(t: BoardTask, patch: { done?: boolean; due?: string | null }) {
    const key = keyOf(t);
    const before = t;
    const optimistic: BoardTask = {
      ...t,
      ...(patch.done !== undefined ? { done: patch.done ? new Date().toISOString() : null } : {}),
      ...(patch.due !== undefined ? { due: patch.due ?? t.planned } : {}),
    };
    setTasks((ts) => ts.map((x) => (keyOf(x) === key ? optimistic : x)));
    setError(null);
    try {
      const res = await fetch(withBase("/api/tasks"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client: t.client, month: t.month, id: t.id, ...patch }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; done?: string | null; due?: string | null };
      if (!res.ok) throw new Error(body.error ?? `Saving failed (${res.status}).`);
      setTasks((ts) =>
        ts.map((x) => (keyOf(x) === key ? { ...x, done: body.done ?? null, due: body.due ?? x.planned } : x)),
      );
    } catch (err) {
      setTasks((ts) => ts.map((x) => (keyOf(x) === key ? before : x)));
      setError(`${t.clientName}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const dayLabel = (iso: string) =>
    iso === today ? "Today" : iso === addDays(today, 1) ? "Tomorrow" : iso === addDays(today, -1) ? "Yesterday" : null;

  const row = (t: BoardTask, showDate: boolean) => {
    const key = keyOf(t);
    const late = isOverdue(t);
    const moved = t.due !== t.planned;
    return (
      <li key={key} className={`td-row${t.done ? " is-done" : ""}${late ? " is-late" : ""}`}>
        <label className="td-check">
          <input
            type="checkbox"
            checked={!!t.done}
            onChange={(e) => save(t, { done: e.target.checked })}
            aria-label={`${t.done ? "Done" : "Mark done"}: ${t.step}${t.piece ? `, ${t.piece.code}` : ""}, ${t.clientName}`}
          />
        </label>
        <div className="td-when">
          {showDate ? <span className={late ? "td-late" : undefined}>{shortDate(t.due)}</span> : null}
          {t.time ? <span>{t.time}</span> : !showDate ? <span className="td-dim">—</span> : null}
        </div>
        <div className="td-what">
          <p className="td-step">{t.step}</p>
          {t.piece ? (
            <p className="td-piece">
              <b>{t.piece.code}</b> {t.piece.title}
            </p>
          ) : null}
          {t.piece && (t.kind === "publish" || t.kind === "check") ? (
            <p className="td-done-when">Done when: {t.piece.doneWhen}</p>
          ) : null}
          <div className="td-tags">
            <span className="td-client">
              <span className="td-avatar" aria-hidden="true">
                {initials(t.clientName)}
              </span>
              {t.clientName}
            </span>
            <span className="pl-chip td-channel">
              <ChannelIcon channel={t.channel} />
              {t.channel}
            </span>
            {isWaiting(t) ? <span className="td-pill is-client">Waiting on client</span> : null}
            {late ? <span className="td-pill is-late">Overdue since {shortDate(t.due)}</span> : null}
            {moved ? <span className="td-pill">Moved from {shortDate(t.planned)}</span> : null}
            {!t.planApproved ? <span className="td-pill is-draft">Plan not approved</span> : null}
          </div>
        </div>
        <div className="td-actions">
          {moving === key ? (
            <span className="td-move">
              <input
                type="date"
                defaultValue={t.due}
                aria-label={`New date for ${t.step}`}
                autoFocus
                onChange={(e) => {
                  if (e.target.value) save(t, { due: e.target.value });
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape" || e.key === "Enter") setMoving(null);
                }}
              />
              {moved ? (
                <button type="button" className="pl-link" onClick={() => { save(t, { due: null }); setMoving(null); }}>
                  Back to {shortDate(t.planned)}
                </button>
              ) : null}
              <button type="button" className="pl-link" onClick={() => setMoving(null)}>
                Done
              </button>
            </span>
          ) : (
            <button type="button" className="pl-link" onClick={() => setMoving(key)} disabled={!!t.done}>
              Move
            </button>
          )}
          <a className="pl-link" href={withBase(`/api/plans/${t.client}/${t.month}`)} target="_blank" rel="noreferrer">
            Plan PDF
          </a>
        </div>
      </li>
    );
  };

  const tabs: { v: View; name: string }[] = [
    { v: "today", name: "Today" },
    { v: "week", name: "This week" },
    { v: "next", name: "Next week" },
    { v: "month", name: monthName(month) },
    { v: "overdue", name: "Overdue" },
  ];

  return (
    <div className="td">
      <section className="pl-hero td-hero">
        {openClient ? (
          <div>
            <button type="button" className="pl-link td-back" onClick={showClients}>
              <span aria-hidden="true">←</span> All clients
            </button>
            <p className="pl-eyebrow">To-do · {longDate(today)}</p>
            <h1 className="pl-month td-title">{openClient.name}</h1>
            {openClient.descriptor ? <p className="pl-hint td-lede">{openClient.descriptor}</p> : null}
          </div>
        ) : (
          <div>
            <p className="pl-eyebrow">To-do · {longDate(today)}</p>
            <h1 className="pl-month td-title">Every task, every client</h1>
            <p className="pl-hint td-lede">
              Worked out from each client&apos;s monthly plan: every piece&apos;s steps, the week&apos;s batch for the client
              to approve, shoots and recordings. Open a client to see their tasks; tick one when it&apos;s done, or move it.
            </p>
          </div>
        )}
      </section>

      <section className="pl-stats td-stats" aria-label="This week">
        <div className={`pl-stat${stat.overdue ? " td-stat-late" : ""}`}>
          <span className="pl-stat-n">{stat.overdue}</span>
          <span className="pl-stat-k">Overdue</span>
        </div>
        <div className="pl-stat">
          <span className="pl-stat-n">{stat.today}</span>
          <span className="pl-stat-k">Due today</span>
        </div>
        <div className="pl-stat">
          <span className="pl-stat-n">
            {stat.week}
            <small> left</small>
          </span>
          <span className="pl-stat-k">This week · {stat.weekDone} done</span>
        </div>
        <div className="pl-stat">
          <span className="pl-stat-n">{stat.waiting}</span>
          <span className="pl-stat-k">{openClient ? "Waiting on the client" : "Waiting on clients"}</span>
        </div>
      </section>

      {!openClient && held.length > 0 ? (
        <p className="td-note">
          On hold, so their tasks are not listed: <b>{held.map((c) => c.name).join(", ")}</b>. Resume them on the plans
          page.
        </p>
      ) : null}
      {!openClient && unapprovedPlans > 0 ? (
        <p className="td-note">
          {unapprovedPlans === 1 ? "One plan isn't" : `${unapprovedPlans} plans aren't`} approved yet. Their tasks are
          marked, and change if the plan is rewritten.
        </p>
      ) : null}

      {!openClient ? (
        <div className="td-modes" role="tablist" aria-label="How to show the tasks">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "clients"}
            className={`td-tab${mode === "clients" ? " is-on" : ""}`}
            onClick={showClients}
          >
            By client <span className="td-count">{sorted.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "list"}
            className={`td-tab${mode === "list" ? " is-on" : ""}`}
            onClick={() => setMode("list")}
          >
            All tasks <span className="td-count">{tasks.filter((t) => !t.done).length}</span>
          </button>
        </div>
      ) : null}

      {mode === "clients" && !openClient ? (
        <section className="pl-grid td-grid" aria-label="Clients">
          {sorted.map((c) => {
            if (c.hold) {
              return (
                <article key={c.key} className="pl-card td-card is-hold">
                  <header className="pl-card-head">
                    <div className="pl-avatar" aria-hidden="true">
                      {initials(c.name)}
                    </div>
                    <div className="pl-card-who">
                      <h2>{c.name}</h2>
                      <p>{c.descriptor}</p>
                    </div>
                    <span className="pl-pill is-hold">On hold</span>
                  </header>
                  <p className="td-card-note">
                    {c.hold.reason}. Their tasks are hidden until you resume them on the{" "}
                    <a href={withBase("/")}>plans page</a>.
                  </p>
                </article>
              );
            }
            const s = summary(c.key);
            const state = !s.any ? "none" : s.overdue ? "late" : s.done === s.total && s.total ? "done" : "ok";
            const pct = s.total ? Math.round((s.done / s.total) * 100) : 0;
            return (
              <a
                key={c.key}
                href={withBase(`/tasks?client=${encodeURIComponent(c.key)}`)}
                className={`pl-card td-card is-${state}`}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                  e.preventDefault();
                  showClient(c.key);
                }}
                aria-label={`${c.name}: ${s.any ? `${s.overdue} overdue, ${s.week} left this week, ${s.done} of ${s.total} done in ${monthName(month)}` : "no plan yet"}. Open their tasks.`}
              >
                <header className="pl-card-head">
                  <div className="pl-avatar" aria-hidden="true">
                    {initials(c.name)}
                  </div>
                  <div className="pl-card-who">
                    <h2>{c.name}</h2>
                    <p>{c.descriptor}</p>
                  </div>
                  <span className={`pl-pill td-pill-${state}`}>
                    {state === "none"
                      ? "No plan yet"
                      : state === "late"
                        ? `${s.overdue} overdue`
                        : state === "done"
                          ? "All done"
                          : "On track"}
                  </span>
                </header>
                {s.any ? (
                  <>
                    <dl className="td-card-nums">
                      <div className={s.overdue ? "is-late" : undefined}>
                        <dt>Overdue</dt>
                        <dd>{s.overdue}</dd>
                      </div>
                      <div>
                        <dt>Today</dt>
                        <dd>{s.today}</dd>
                      </div>
                      <div>
                        <dt>This week</dt>
                        <dd>{s.week}</dd>
                      </div>
                      <div className={s.waiting ? "is-wait" : undefined}>
                        <dt>Waiting on client</dt>
                        <dd>{s.waiting}</dd>
                      </div>
                    </dl>
                    {s.next ? (
                      <p className="td-card-next">
                        <span>Next · {s.next.due === today ? "Today" : shortDate(s.next.due)}</span>
                        {s.next.step}
                        {s.next.piece ? ` · ${s.next.piece.code}` : ""}
                      </p>
                    ) : null}
                    <div className="td-card-foot">
                      <span>
                        {monthName(month)}: {s.done} of {s.total} done
                        {!s.approved ? " · plan not approved" : ""}
                      </span>
                      <span className="td-card-go">
                        View tasks <span aria-hidden="true">→</span>
                      </span>
                    </div>
                    <div className="td-card-bar" aria-hidden="true">
                      <span style={{ width: `${pct}%` }} />
                    </div>
                  </>
                ) : (
                  <p className="td-card-note">No monthly plan to make tasks from yet. Write one on the plans page.</p>
                )}
              </a>
            );
          })}
        </section>
      ) : null}

      {mode === "list" ? (
      <>
      <div className="td-bar">
        <div className="td-tabs" role="tablist" aria-label="Which tasks">
          {tabs.map(({ v, name }) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              className={`td-tab${view === v ? " is-on" : ""}${v === "overdue" && open("overdue") ? " has-late" : ""}`}
              onClick={() => setView(v)}
            >
              {name}
              <span className="td-count">{open(v)}</span>
            </button>
          ))}
        </div>
        {view === "month" && months.length > 1 ? (
          <label className="td-filter">
            <span>Month</span>
            <select value={month} onChange={(e) => setMonth(e.target.value)}>
              {months.map((m) => (
                <option key={m} value={m}>
                  {monthName(m)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>

      <div className="td-filters">
        <label className="pl-search td-search">
          <svg className="pl-search-icon" viewBox="0 0 20 20" aria-hidden="true" width="16" height="16">
            <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <path d="M13 13l4.5 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
          <input
            type="search"
            value={query}
            placeholder="Search tasks"
            aria-label="Search tasks by client, step or piece"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
          />
        </label>
        {openClient ? null : (
        <label className="td-filter">
          <span>Client</span>
          <select value={client} onChange={(e) => setClient(e.target.value)}>
            <option value="">All clients</option>
            {clients.map(([k, name]) => (
              <option key={k} value={k}>
                {name}
              </option>
            ))}
          </select>
        </label>
        )}
        <label className="td-filter">
          <span>Channel</span>
          <select value={channel} onChange={(e) => setChannel(e.target.value)}>
            <option value="">All channels</option>
            {channels.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label className="td-toggle">
          <input type="checkbox" checked={waitingOnly} onChange={(e) => setWaitingOnly(e.target.checked)} />
          Waiting on client only
        </label>
        <label className="td-toggle">
          <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />
          Show done
        </label>
      </div>

      {error ? (
        <p className="pl-bad" role="alert">
          {error}
        </p>
      ) : null}

      {carriesOverdue && overdue.length > 0 ? (
        <section className="td-day is-late" aria-label="Overdue">
          <h2 className="td-day-head">
            Overdue <span>{overdue.length}</span>
          </h2>
          <ul className="td-list">{overdue.map((t) => row(t, true))}</ul>
        </section>
      ) : null}

      {days.map((d) => {
        const list = groups.get(d)!;
        const label = dayLabel(d);
        return (
          <section key={d} className={`td-day${d === today ? " is-today" : ""}`} aria-label={longDate(d)}>
            <h2 className="td-day-head">
              {shortDate(d)}
              {label ? <em>{label}</em> : null}
              <span>
                {list.filter((t) => !t.done).length}
                {showDone ? ` of ${list.length}` : ""}
              </span>
            </h2>
            <ul className="td-list">{list.map((t) => row(t, view === "overdue"))}</ul>
          </section>
        );
      })}

      {days.length === 0 && !(carriesOverdue && overdue.length) ? (
        <div className="pl-search-empty td-empty">
          <p>
            {tasks.length === 0
              ? "No tasks yet: they come from the monthly plans, so write a plan first."
              : filtered.length < tasks.length
                ? "Nothing here with these filters."
                : view === "overdue"
                  ? "Nothing overdue."
                  : "Nothing left to do here."}
          </p>
        </div>
      ) : null}
      </>
      ) : null}
    </div>
  );
}
