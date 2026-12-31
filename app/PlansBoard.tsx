"use client";

import { withBase } from "@/base-path.ts";
import { authedFetch } from "@/auth/client.ts";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useRef } from "react";
import type { RefObject } from "react";

/**
 * The month's plans, one card per client: write, open, approve or reject,
 * set a month's scope (pieces a week, Google Business, website, special work),
 * see what the writer reads about each client, add a new client, and remove
 * one who has left.
 *
 * Writing and rewriting are Claude calls, the only things here that spend
 * money, and the page says so where they are. A rejection asks why, then
 * rewrites the plan from the reason; every verdict is kept and read by every
 * later plan, so the reasons given here are how the writer learns what the
 * reviewer wants. "Write all" runs clients one after another so a failure
 * costs one client, not the batch.
 */

export type PlanSummary = {
  key: string;
  kind: "month" | "week";
  label: string;
  number: number | null;
  headline: string;
  subline: string;
  campaign: string;
  focus: string;
  objective: string;
  assets: number;
  weeks: { range: string; theme: string; count: number }[];
  channels: { name: string; summary: string }[];
  status: { verdict: "approved" | "rejected"; at: string; reason: string } | null;
  /** How many times this month's plan has been sent back. */
  rejections: number;
  spentUsd: number;
  /** When the plan's file was last written: a scope saved after it is not in it yet. */
  writtenAt: string;
  /** What the plan needs that the client's files and notes do not give: for the team, not the PDF. */
  gaps: { item: string; needs: string }[];
};

export type ClientRow = {
  key: string;
  /** On hold (not paid): nothing is written for them until they are resumed. */
  hold: { since: string; reason: string } | null;
  name: string;
  descriptor: string;
  plans: PlanSummary[];
  /** How many verdicts this client's plans have had, all months. */
  verdicts: number;
  broken: number;
  spentUsd: number;
  /** Linked folders and uploaded files the writer reads. */
  sources: number;
  /** The months with a scope of their own, by month: its one-line summary and when it was saved. */
  scopes: Record<string, { summary: string; saved: string }>;
};

type Work =
  | { kind: "idle" }
  | { kind: "writing"; what: string }
  | { kind: "done"; message: string; problems: string[] }
  | { kind: "failed"; error: string };

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/**
 * The window "Write N plans" opens: every client without a plan this month, ticked if this
 * month's batch writes them. Nothing changes until Write (or Save) is pressed; Cancel leaves
 * the month as it was. An unticked client is skipped for this month only, saved for the team.
 */
function WritePicker({
  label,
  clients,
  skipped,
  onCancel,
  onSave,
  onWrite,
}: {
  label: string;
  clients: ClientRow[];
  skipped: Set<string>;
  onCancel: () => void;
  /** Keep the ticks for this month without writing anything. */
  onSave: (skip: string[]) => void;
  /** Keep the ticks, then write every ticked client. */
  onWrite: (skip: string[]) => void;
}) {
  const dialogRef = useDialogFocus();
  const keys = clients.map((c) => c.key);
  const [skip, setSkip] = useState<Set<string>>(() => new Set(keys.filter((k) => skipped.has(k))));
  const ticked = keys.length - skip.size;
  // Skips for clients who already have this month's plan are kept as they are.
  const full = () => [...[...skipped].filter((k) => !keys.includes(k)), ...skip].sort();
  const changed = keys.some((k) => skip.has(k) !== skipped.has(k));

  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onCancel]);

  const flip = (key: string, on: boolean) =>
    setSkip((s) => {
      const next = new Set(s);
      if (on) next.delete(key);
      else next.add(key);
      return next;
    });

  const low = (ticked * 0.15).toFixed(2);
  const high = (ticked * 0.35).toFixed(2);

  return (
    <div className="pl-modal-back" role="presentation" onClick={onCancel}>
      <div
        className="pl-modal pl-write"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pl-write-title"
        ref={dialogRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="pl-modal-head">
          <div>
            <div className="pl-eyebrow">Write plans</div>
            <h2 id="pl-write-title">Write {label}</h2>
          </div>
          <button type="button" className="pl-arrow" aria-label="Close" onClick={onCancel}>
            ×
          </button>
        </header>
        <p className="pl-modal-lede">
          Tick the clients to write this month. Untick anyone taking {label.split(" ")[0]} off: they are skipped for{" "}
          {label} only and are back next month. Saved for the whole team.
        </p>

        <div className="pl-write-bar">
          <strong>
            {ticked} of {clients.length} selected
          </strong>
          <span>
            <button type="button" className="pl-link" disabled={skip.size === 0} onClick={() => setSkip(new Set())}>
              Select all
            </button>
            <button
              type="button"
              className="pl-link"
              disabled={skip.size === keys.length}
              onClick={() => setSkip(new Set(keys))}
            >
              Clear
            </button>
          </span>
        </div>

        <ul className="pl-write-list">
          {clients.map((c) => {
            const on = !skip.has(c.key);
            return (
              <li key={c.key} className={on ? "" : "is-off"}>
                <label>
                  <input type="checkbox" checked={on} onChange={(e) => flip(c.key, e.target.checked)} />
                  <span className="pl-avatar" aria-hidden="true">
                    {initials(c.name)}
                  </span>
                  <span className="pl-write-who">
                    <b>{c.name}</b>
                    <small>{on ? c.descriptor : `Skipped for ${label}`}</small>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>

        <footer className="pl-modal-foot">
          <span className="pl-hint">
            {ticked === 0
              ? "Tick at least one client to write."
              : `One Claude call each: about ${ticked * 2}–${ticked * 3} minutes and $${low}–${high} in all.`}
          </span>
          <span className="pl-spacer" />
          <button type="button" className="pl-btn pl-btn-ghost" onClick={onCancel}>
            Cancel
          </button>
          {changed ? (
            <button type="button" className="pl-btn pl-btn-secondary" onClick={() => onSave(full())}>
              Save without writing
            </button>
          ) : null}
          <button type="button" className="pl-btn pl-btn-primary" disabled={ticked === 0} onClick={() => onWrite(full())}>
            Write {ticked} plan{ticked === 1 ? "" : "s"}
          </button>
        </footer>
      </div>
    </div>
  );
}

/** Lower case, accents dropped, punctuation and dashes turned into single spaces. */
function fold(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function monthLabel(key: string): string {
  const [y, m] = key.split("-").map(Number) as [number, number];
  return `${MONTHS[m - 1]} ${y}`;
}

function shiftMonth(key: string, n: number): string {
  const [y, m] = key.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function usd(n: number): string {
  return `$${n.toFixed(2)}`;
}

/** "29 Dec 2026" from "2026-12-29". */
function shortDay(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${Number(m[3])} ${names[Number(m[2]) - 1]} ${m[1]}`;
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

/**
 * Keyboard behaviour every dialog here shares: focus moves into the dialog when
 * it opens (unless a field already took it), Tab stays inside it, and focus
 * goes back to the control that opened it when it closes.
 */
function useDialogFocus(): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusables = () =>
      [...dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )].filter((el) => el.offsetParent !== null);
    if (!dialog.contains(document.activeElement)) dialog.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === dialog)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !dialog.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  return ref;
}

/** The channel's own icon(s), from its name as the plan writes it. Decorative: the name is beside it. */
function ChannelIcons({ name }: { name: string }) {
  const n = name.toLowerCase();
  const files =
    /meta|facebook|instagram/.test(n) ? ["instagram", "facebook"]
    : /reel/.test(n) ? ["instagram"]
    : /linkedin/.test(n) ? ["linkedin"]
    : /google|gbp|maps/.test(n) ? ["google-icon"]
    : /youtube|short/.test(n) ? ["youtube"]
    : /podcast/.test(n) ? ["ui-mic"]
    : /web|site|seo|blog|article/.test(n) ? ["ui-globe"]
    : /video|film/.test(n) ? ["ui-film"]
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

export default function PlansBoard({
  clients,
  defaultMonth,
  skipped: savedSkipped,
}: {
  clients: ClientRow[];
  defaultMonth: string;
  /** Clients left out of a month's batch, by month: { "2027-01": ["kreo-health"] }. */
  skipped: Record<string, string[]>;
}) {
  const router = useRouter();
  const [month, setMonth] = useState(defaultMonth);
  const label = useMemo(() => monthLabel(month), [month]);
  const [work, setWork] = useState<Record<string, Work>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [panel, setPanel] = useState<Record<string, "note" | "reject" | "remove" | "hold" | null>>({});
  const [holdReasons, setHoldReasons] = useState<Record<string, string>>({});
  const [holdError, setHoldError] = useState<Record<string, string>>({});
  const [holding, setHolding] = useState<string | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const [moveError, setMoveError] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [batch, setBatch] = useState(false);
  const [sourcesOf, setSourcesOf] = useState<ClientRow | null>(null);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");
  const [skipped, setSkipped] = useState(savedSkipped);
  const [picking, setPicking] = useState(false);
  const [skipError, setSkipError] = useState("");
  useEffect(() => setSkipped(savedSkipped), [savedSkipped]);
  const [scopeOf, setScopeOf] = useState<ClientRow | null>(null);
  // A client just added: their Sources open once the refreshed list has them.
  const [openAfter, setOpenAfter] = useState<string | null>(null);

  useEffect(() => {
    if (!openAfter) return;
    const c = clients.find((x) => x.key === openAfter);
    if (c) {
      setSourcesOf(c);
      setOpenAfter(null);
    }
  }, [openAfter, clients]);

  const planOf = (c: ClientRow) => c.plans.find((p) => p.key === month);
  const written = clients.filter((c) => planOf(c));
  // Clients on hold (not paid) get no plan until they are resumed: out of the top button and the count.
  const heldNow = clients.filter((c) => c.hold && !planOf(c));
  const missing = clients.filter((c) => !planOf(c) && !c.hold);
  // Clients paused for this month: left out of the top button, back by themselves next month.
  const skipSet = new Set(skipped[month] ?? []);
  const skippedNow = missing.filter((c) => skipSet.has(c.key));
  const toWrite = missing.filter((c) => !skipSet.has(c.key));
  const due = clients.length - skippedNow.length - heldNow.length;
  const approved = written.filter((c) => planOf(c)?.status?.verdict === "approved");
  const awaiting = written.length - approved.length;
  const monthSpend = clients.reduce((sum, c) => sum + (planOf(c)?.spentUsd ?? 0), 0);
  const busy = batch || Object.values(work).some((w) => w.kind === "writing");
  // Search: every word typed must appear in the client's name, what they do, their folder
  // name, or this month's headline or campaign. "rightstep" also finds "Right Step".
  const words = fold(query).split(" ").filter(Boolean);
  const shown = words.length
    ? clients.filter((c) => {
        const plan = planOf(c);
        const hay = fold([c.name, c.descriptor, c.key, plan?.headline, plan?.campaign].join(" "));
        const tight = hay.replace(/ /g, "");
        return words.every((w) => hay.includes(w) || tight.includes(w));
      })
    : clients;

  function setFor(c: ClientRow, w: Work): void {
    setWork((s) => ({ ...s, [c.key]: w }));
  }

  async function post(url: string, body: unknown): Promise<Record<string, unknown>> {
    const res = await authedFetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(String(data.error ?? `failed (${res.status})`));
    return data;
  }

  async function write(c: ClientRow, again = false): Promise<void> {
    setFor(c, { kind: "writing", what: again ? "Rewriting the plan" : "Writing the plan" });
    try {
      const d = await post("/api/plans/next", { client: c.key, month, note: notes[c.key] ?? "", again });
      setFor(c, {
        kind: "done",
        message: `Written: “${String(d.headline)}” · ${usd(Number(d.costUsd))}`,
        problems: (d.problems as string[]) ?? [],
      });
      setPanel((p) => ({ ...p, [c.key]: null }));
    } catch (err) {
      setFor(c, { kind: "failed", error: err instanceof Error ? err.message : String(err) });
    }
  }

  async function judge(c: ClientRow, verdict: "approved" | "rejected"): Promise<void> {
    setFor(c, { kind: "writing", what: verdict === "approved" ? "Approving" : "Rewriting from your reason" });
    try {
      const d = await post(`/api/plans/${c.key}/${month}/verdict`, {
        verdict,
        reason: verdict === "rejected" ? (reasons[c.key] ?? "") : "",
      });
      setFor(
        c,
        verdict === "approved"
          ? { kind: "idle" }
          : {
              kind: "done",
              message: `Rewritten: “${String(d.headline)}” · ${usd(Number(d.costUsd))}. Review it again.`,
              problems: (d.problems as string[]) ?? [],
            },
      );
      setPanel((p) => ({ ...p, [c.key]: null }));
      setReasons((r) => ({ ...r, [c.key]: "" }));
    } catch (err) {
      setFor(c, { kind: "failed", error: err instanceof Error ? err.message : String(err) });
    }
    router.refresh();
  }

  /** Save the month's skips from the Write window, then write every client not skipped. */
  async function writeChosen(skip: string[]): Promise<void> {
    setPicking(false);
    const chosen = missing.filter((c) => !skip.includes(c.key));
    setBatch(true);
    await saveSkipped(skip);
    for (const c of chosen) await write(c);
    setBatch(false);
    router.refresh();
  }

  /** Save which clients this month's batch leaves out. Shown at once, put back if the save fails. */
  async function saveSkipped(next: string[]): Promise<void> {
    const before = skipped[month] ?? [];
    setSkipped((s) => ({ ...s, [month]: next }));
    setSkipError("");
    try {
      await post("/api/plans/skipped", { month, clients: next });
    } catch (err) {
      setSkipped((s) => ({ ...s, [month]: before }));
      setSkipError(`Could not save: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Put a client on hold (not paid), or resume them. */
  async function setHold(c: ClientRow, on: boolean): Promise<void> {
    setHolding(c.key);
    setHoldError((e) => ({ ...e, [c.key]: "" }));
    try {
      await post("/api/plans/hold", { client: c.key, hold: on, reason: holdReasons[c.key] ?? "" });
      setPanel((p) => ({ ...p, [c.key]: null }));
      router.refresh();
    } catch (err) {
      setHoldError((e) => ({ ...e, [c.key]: err instanceof Error ? err.message : String(err) }));
    }
    setHolding(null);
  }

  /** Delete a client who has left, for good. */
  async function removeClient(key: string): Promise<void> {
    setMoving(key);
    setMoveError((e) => ({ ...e, [key]: "" }));
    try {
      const res = await authedFetch(`/api/plans/clients?client=${encodeURIComponent(key)}`, { method: "DELETE" });
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(d.error ?? `failed (${res.status})`);
      setPanel((p) => ({ ...p, [key]: null }));
      router.refresh();
    } catch (err) {
      setMoveError((e) => ({ ...e, [key]: err instanceof Error ? err.message : String(err) }));
    }
    setMoving(null);
  }

  const toggle = (c: ClientRow, which: "note" | "reject" | "remove" | "hold") =>
    setPanel((p) => ({ ...p, [c.key]: p[c.key] === which ? null : which }));

  return (
    <>
      <section className="pl-hero">
        <div className="pl-hero-month">
          <div className="pl-eyebrow">Plans for</div>
          <div className="pl-month-nav">
            <button type="button" className="pl-arrow" aria-label="Previous month" onClick={() => setMonth((m) => shiftMonth(m, -1))}>
              ‹
            </button>
            <h1 className="pl-month">{label}</h1>
            <button type="button" className="pl-arrow" aria-label="Next month" onClick={() => setMonth((m) => shiftMonth(m, 1))}>
              ›
            </button>
            <input
              type="month"
              className="pl-month-pick"
              aria-label="Pick a month"
              value={month}
              onChange={(e) => /^\d{4}-\d{2}$/.test(e.target.value) && setMonth(e.target.value)}
            />
          </div>
        </div>
        <div className="pl-hero-action">
          {clients.length === 0 ? (
            <>
              <button type="button" className="pl-btn pl-btn-primary" onClick={() => setAdding(true)}>
                Add your first client
              </button>
              <p className="pl-hint">Give their name and link their files; the first plan is written from those.</p>
            </>
          ) : toWrite.length === 0 && !batch ? (
            // Nothing left to write: a status, not a button that cannot be pressed.
            <>
              <div className="pl-done">
                <span className="pl-done-tick" aria-hidden="true">✓</span>
                {skippedNow.length || heldNow.length
                  ? `All ${written.length} due plans written for ${label}`
                  : `All ${clients.length} plans written for ${label}`}
              </div>
              <p className="pl-hint">
                {skippedNow.length
                  ? `Skipped this month: ${skippedNow.map((c) => c.name).join(", ")}. `
                  : ""}
                {heldNow.length ? `On hold: ${heldNow.map((c) => c.name).join(", ")}. ` : ""}
                Review each plan below: approve it, or reject it with a reason to have it rewritten.
              </p>
              {skippedNow.length ? (
                <button
                  type="button"
                  className="pl-link pl-pick-link"
                  aria-haspopup="dialog"
                  onClick={() => setPicking(true)}
                >
                  Choose clients for {label.split(" ")[0]}
                </button>
              ) : null}
            </>
          ) : (
            <>
              <button
                type="button"
                className="pl-btn pl-btn-primary pl-write-open"
                disabled={busy}
                aria-haspopup="dialog"
                onClick={() => setPicking(true)}
              >
                {batch ? "Writing…" : `Write ${toWrite.length} plan${toWrite.length === 1 ? "" : "s"}…`}
              </button>
              <p className="pl-hint">
                Writes {label} for{" "}
                {skippedNow.length
                  ? `${toWrite.length} of the ${missing.length} clients without one; ${skippedNow.length} skipped this month.`
                  : "every client without one."}{" "}
                {heldNow.length ? `${heldNow.length} on hold, not included. ` : ""}
                One Claude call each, about 2–3 minutes and $0.15–0.35.
              </p>
            </>
          )}
          {skipError ? (
            <p className="pl-bad" role="alert">
              {skipError}
            </p>
          ) : null}
        </div>
      </section>

      {picking && missing.length > 0 ? (
        <WritePicker
          label={label}
          clients={missing}
          skipped={skipSet}
          onCancel={() => setPicking(false)}
          onSave={(skip) => {
            setPicking(false);
            void saveSkipped(skip);
          }}
          onWrite={(skip) => void writeChosen(skip)}
        />
      ) : null}

      <section className="pl-stats" aria-label="This month">
        <div className="pl-stat">
          <span className="pl-stat-n">
            {written.length}
            <small>/{due}</small>
          </span>
          <span className="pl-stat-k">
            Written{skippedNow.length ? ` · ${skippedNow.length} skipped` : ""}
            {heldNow.length ? ` · ${heldNow.length} on hold` : ""}
          </span>
        </div>
        <div className="pl-stat">
          <span className="pl-stat-n">{awaiting}</span>
          <span className="pl-stat-k">Awaiting review</span>
        </div>
        <div className="pl-stat">
          <span className="pl-stat-n pl-ok">{approved.length}</span>
          <span className="pl-stat-k">Approved</span>
        </div>
        <div className="pl-stat">
          <span className="pl-stat-n">{usd(monthSpend)}</span>
          <span className="pl-stat-k">Spent this month</span>
        </div>
        <div className="pl-progress" aria-hidden="true">
          <span style={{ width: `${due ? Math.min(100, (approved.length / due) * 100) : 0}%` }} className="pl-progress-ok" />
          <span style={{ width: `${due ? Math.min(100, (awaiting / due) * 100) : 0}%` }} className="pl-progress-wait" />
        </div>
      </section>

      <div className="pl-grid-head">
        <h2>
          Clients{" "}
          <span>{shown.length === clients.length ? clients.length : `${shown.length} of ${clients.length}`}</span>
        </h2>
        <div className="pl-grid-tools">
          <div className="pl-search">
            <svg className="pl-search-icon" viewBox="0 0 20 20" aria-hidden="true">
              <circle cx="8.5" cy="8.5" r="5.5" />
              <path d="M12.6 12.6 17 17" />
            </svg>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.preventDefault();
                  setQuery("");
                }
              }}
              placeholder="Search clients"
              aria-label="Search clients by name, business or this month's headline"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <button type="button" className="pl-btn pl-btn-secondary" onClick={() => setAdding(true)}>
            + Add client
          </button>
        </div>
      </div>

      {shown.length === 0 && clients.length > 0 ? (
        <div className="pl-search-empty" role="status">
          <p>
            No client matches <strong>“{query.trim()}”</strong>.
          </p>
          <button type="button" className="pl-btn pl-btn-secondary" onClick={() => setQuery("")}>
            Clear search
          </button>
        </div>
      ) : null}

      <section className="pl-grid">
        {shown.map((c) => {
          const plan = planOf(c);
          const w = work[c.key] ?? { kind: "idle" };
          const isMonthPlan = plan?.kind === "month";
          const approvedNow = plan?.status?.verdict === "approved";
          const history = c.plans.filter((p) => p.key !== month).reverse();
          const held = c.hold;
          const state =
            w.kind === "writing"
              ? "working"
              : held
                ? "hold"
              : !plan
                ? skipSet.has(c.key)
                  ? "skipped"
                  : "none"
                : approvedNow
                  ? "approved"
                  : "review";

          return (
            <article key={c.key} className={`pl-card is-${state}`}>
              <header className="pl-card-head">
                <div className="pl-avatar" aria-hidden="true">
                  {initials(c.name)}
                </div>
                <div className="pl-card-who">
                  <h2>{c.name}</h2>
                  <p>{c.descriptor}</p>
                </div>
                <span className={`pl-pill is-${state}`}>
                  {state === "working"
                    ? "Working"
                    : state === "hold"
                      ? "On hold"
                    : state === "none"
                      ? "Not written"
                      : state === "skipped"
                        ? "Skipped this month"
                      : state === "approved"
                        ? "Approved"
                        : plan!.rejections > 0
                          ? `Rewrite ${plan!.rejections} · review`
                          : "Awaiting review"}
                </span>
              </header>

              {held ? (
                <div className="pl-hold" role="note">
                  <div>
                    <strong>On hold since {shortDay(held.since)}</strong>
                    <span>
                      {held.reason}. No plans are written for {c.name} until you resume them
                      {plan ? "; this month's plan stays as it is" : ""}.
                    </span>
                  </div>
                  <button
                    type="button"
                    className="pl-btn pl-btn-secondary"
                    disabled={holding !== null}
                    onClick={() => void setHold(c, false)}
                  >
                    {holding === c.key ? "Resuming…" : "Resume"}
                  </button>
                </div>
              ) : null}
              {holdError[c.key] && held ? <p className="pl-bad">{holdError[c.key]}</p> : null}

              {w.kind === "writing" ? (
                <div className="pl-working">
                  <span className="pl-spinner" aria-hidden="true" />
                  <div>
                    <strong>{w.what}…</strong>
                    <span>Usually 2–3 minutes; up to 15 for a month with a big scope. You can keep working on other clients.</span>
                  </div>
                </div>
              ) : plan ? (
                <div className="pl-card-body">
                  <blockquote className="pl-headline">
                    “{plan.headline.replace(/^["“]|["”]$/g, "")}”
                    {plan.subline ? <span>{plan.subline}</span> : null}
                  </blockquote>
                  {/* A standing line that is also the month's headline is said once. */}
                  {plan.campaign.replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase() !==
                  plan.headline.replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase() ? (
                    <div className="pl-campaign">
                      <span className="pl-label">Campaign</span>
                      {plan.campaign}
                    </div>
                  ) : null}
                  {plan.weeks.length > 0 ? (
                    <ol className="pl-weeks">
                      {plan.weeks.map((wk, i) => (
                        <li key={wk.range}>
                          <span className="pl-week-n">W{i + 1}</span>
                          <span className="pl-week-theme" title={wk.theme}>
                            {wk.theme || wk.range}
                          </span>
                          <span className="pl-week-count">{wk.count}</span>
                        </li>
                      ))}
                    </ol>
                  ) : null}
                  {plan.gaps.length > 0 ? (
                    <div className="pl-gaps" role="note">
                      <p className="pl-gaps-head">
                        Missing before this plan can work <span>· for the team, not in the PDF</span>
                      </p>
                      <ul>
                        {plan.gaps.map((g) => (
                          <li key={g.item}>
                            {g.item}
                            {g.needs ? <em> — needed for {g.needs}</em> : null}
                          </li>
                        ))}
                      </ul>
                      <p className="pl-gaps-foot">
                        Add it under Sources or in the Note, then Write again, or approve if the plan works without it.
                      </p>
                    </div>
                  ) : null}
                  <div className="pl-chips">
                    {plan.channels.map((ch) => (
                      <span key={ch.name} className="pl-chip">
                        <ChannelIcons name={ch.name} />
                        {ch.name} <em>{ch.summary}</em>
                      </span>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="pl-card-empty">
                  {c.plans.length === 0 ? (
                    <>
                      <p>New client: no plans yet.</p>
                      <span>
                        Their first plan is written from their files
                        {c.sources === 0 ? " — open Sources and link their folder or upload their brief first" : ""}.
                        It sets up the channels, the weekly rhythm and the rules every later month continues.
                      </span>
                    </>
                  ) : (
                    <>
                      <p>No plan for {label} yet.</p>
                      <span>
                        It will continue from {history[0] ? `the ${history[0].label} plan` : "their earlier plans"}.
                      </span>
                    </>
                  )}
                </div>
              )}

              {c.scopes[month] ? (
                <div className={`pl-scope-strip${plan && c.scopes[month]!.saved > plan.writtenAt ? " is-stale" : ""}`}>
                  <span className="pl-label">Scope</span>
                  <span>{c.scopes[month]!.summary}</span>
                  {plan && c.scopes[month]!.saved > plan.writtenAt ? (
                    <em>Changed after this plan was written: Write again to apply it.</em>
                  ) : null}
                </div>
              ) : null}

              {w.kind === "done" ? (
                <div className="pl-notice">
                  {w.message}
                  {w.problems.length > 0 ? (
                    <ul>
                      {w.problems.map((p) => (
                        <li key={p}>{p}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : w.kind === "failed" ? (
                <div className="pl-notice is-bad">{w.error}</div>
              ) : approvedNow && plan?.status ? (
                <div className="pl-notice is-ok">Approved — later plans will keep to it.</div>
              ) : null}

              {panel[c.key] === "reject" && plan ? (
                <div className="pl-panel is-reject">
                  <label htmlFor={`reason-${c.key}`}>What should change?</label>
                  <textarea
                    id={`reason-${c.key}`}
                    autoFocus
                    placeholder="Be specific: the rewrite works from this, and so does every plan after it. e.g. “Too many asks of the doctor in week 1”, “Captions are too long”, “Week 3 repeats week 2”."
                    value={reasons[c.key] ?? ""}
                    onChange={(e) => setReasons((r) => ({ ...r, [c.key]: e.target.value }))}
                  />
                  <div className="pl-panel-go">
                    <button type="button" className="pl-btn pl-btn-ghost" onClick={() => toggle(c, "reject")}>
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="pl-btn pl-btn-danger"
                      disabled={busy || !(reasons[c.key] ?? "").trim()}
                      onClick={() => void judge(c, "rejected")}
                    >
                      Reject and rewrite
                    </button>
                  </div>
                </div>
              ) : null}

              {panel[c.key] === "hold" && !held ? (
                <div className="pl-panel">
                  <label htmlFor={`hold-${c.key}`}>Put {c.name} on hold?</label>
                  <p className="pl-hint">
                    For a client who has not paid. Until you resume them, no plan is written or rewritten for them,
                    they are left out of Write plans, and their tasks leave the to-do. Their plans and files are kept.
                  </p>
                  <input
                    id={`hold-${c.key}`}
                    className="pl-input"
                    autoFocus
                    placeholder={`Why, e.g. "${label.split(" ")[0]} payment pending"`}
                    value={holdReasons[c.key] ?? ""}
                    onChange={(e) => setHoldReasons((r) => ({ ...r, [c.key]: e.target.value }))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void setHold(c, true);
                      if (e.key === "Escape") toggle(c, "hold");
                    }}
                  />
                  {holdError[c.key] ? <p className="pl-bad">{holdError[c.key]}</p> : null}
                  <div className="pl-panel-go">
                    <button type="button" className="pl-btn pl-btn-ghost" onClick={() => toggle(c, "hold")}>
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="pl-btn pl-btn-primary"
                      disabled={holding !== null}
                      onClick={() => void setHold(c, true)}
                    >
                      {holding === c.key ? "Saving…" : "Put on hold"}
                    </button>
                  </div>
                </div>
              ) : null}

              {panel[c.key] === "remove" ? (
                <div className="pl-panel is-reject">
                  <label>Remove {c.name} for good?</label>
                  <p className="pl-hint">
                    For a client who has left. This deletes everything of theirs: their{" "}
                    {c.plans.length} plan{c.plans.length === 1 ? "" : "s"} and PDFs, your verdicts, their scopes,
                    links and uploads. It cannot be undone here. Their folder in the reels repo and the studio's files
                    are not touched.
                  </p>
                  {moveError[c.key] ? <p className="pl-bad">{moveError[c.key]}</p> : null}
                  <div className="pl-panel-go">
                    <button type="button" className="pl-btn pl-btn-ghost" onClick={() => toggle(c, "remove")}>
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="pl-btn pl-btn-danger"
                      disabled={moving !== null}
                      onClick={() => void removeClient(c.key)}
                    >
                      {moving === c.key ? "Deleting…" : "Delete client"}
                    </button>
                  </div>
                </div>
              ) : null}

              {panel[c.key] === "note" ? (
                <div className="pl-panel">
                  <label htmlFor={`note-${c.key}`}>Note for {label}</label>
                  <textarea
                    id={`note-${c.key}`}
                    autoFocus
                    placeholder="For this month only: what arrived from the client, what to skip, what to lead on, which week is busy."
                    value={notes[c.key] ?? ""}
                    onChange={(e) => setNotes((n) => ({ ...n, [c.key]: e.target.value }))}
                  />
                  <div className="pl-panel-go">
                    <span className="pl-hint">Used the next time this month is written.</span>
                  </div>
                </div>
              ) : null}

              <div className="pl-actions">
                {plan ? (
                  <>
                    <a className="pl-btn pl-btn-secondary" href={withBase(`/api/plans/${c.key}/${month}`)} target="_blank" rel="noreferrer">
                      Open {label.split(" ")[0]} PDF
                    </a>
                    <a className="pl-btn pl-btn-ghost" href={withBase(`/api/plans/${c.key}/${month}?download=1`)}>
                      Download
                    </a>
                    {isMonthPlan ? (
                      <Link className="pl-btn pl-btn-ghost" href={`/plans/${c.key}/${month}/images`}>
                        Generate images
                      </Link>
                    ) : null}
                    <span className="pl-spacer" />
                    {isMonthPlan && !approvedNow ? (
                      <>
                        <button
                          type="button"
                          className={`pl-btn pl-btn-ghost pl-btn-reject${panel[c.key] === "reject" ? " is-on" : ""}`}
                          disabled={busy || !!held}
                          title={held ? "On hold: a rejection rewrites the plan, which waits until they are resumed." : undefined}
                          onClick={() => toggle(c, "reject")}
                        >
                          Reject
                        </button>
                        <button
                          type="button"
                          className="pl-btn pl-btn-approve"
                          disabled={busy}
                          onClick={() => void judge(c, "approved")}
                        >
                          Approve
                        </button>
                      </>
                    ) : null}
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="pl-btn pl-btn-secondary"
                      disabled={busy || !!held}
                      title={held ? "On hold: resume them to write their plan." : undefined}
                      onClick={() => void write(c).then(() => router.refresh())}
                    >
                      Write {label.split(" ")[0]}
                    </button>
                    <span className="pl-spacer" />
                  </>
                )}
              </div>

              <footer className="pl-card-foot">
                <div className="pl-foot-links">
                  <button type="button" className={`pl-link${c.sources === 0 ? " is-warn" : ""}`} onClick={() => setSourcesOf(c)}>
                    Sources{c.sources ? ` (${c.sources})` : ""}
                  </button>
                  <button type="button" className="pl-link" onClick={() => setScopeOf(c)}>
                    Scope{c.scopes[month] ? " •" : ""}
                  </button>
                  <Link className="pl-link" href={`/plans/${c.key}/brief`}>
                    Brief
                  </Link>
                  <button type="button" className={`pl-link${panel[c.key] === "note" ? " is-on" : ""}`} onClick={() => toggle(c, "note")}>
                    Note{notes[c.key]?.trim() ? " •" : ""}
                  </button>
                  {plan && !held ? (
                    <button type="button" className="pl-link" disabled={busy} onClick={() => void write(c, true).then(() => router.refresh())}>
                      Write again
                    </button>
                  ) : null}
                  {held ? null : (
                    <button
                      type="button"
                      className={`pl-link${panel[c.key] === "hold" ? " is-on" : ""}`}
                      disabled={w.kind === "writing"}
                      onClick={() => toggle(c, "hold")}
                    >
                      On hold
                    </button>
                  )}
                  <button
                    type="button"
                    className={`pl-link pl-link-quiet${panel[c.key] === "remove" ? " is-on" : ""}`}
                    disabled={w.kind === "writing"}
                    onClick={() => toggle(c, "remove")}
                  >
                    Remove
                  </button>
                </div>
                <div className="pl-foot-meta">
                  {history.length > 0 ? (
                    <span className="pl-earlier">
                      Earlier:{" "}
                      {/* The comma sits after each link: each is its own flex item, and a
                          leading ", " would lose its space and print "2027 ,December". */}
                      {history.slice(0, 3).map((p, i, shown3) => (
                        <span key={p.key}>
                          <a href={withBase(`/api/plans/${c.key}/${p.key}`)} target="_blank" rel="noreferrer" title={`Open the ${p.label} plan: ${p.headline}`}>
                            {p.label}
                            {p.status ? (p.status.verdict === "approved" ? " ✓" : "") : ""}
                          </a>
                          {i < shown3.length - 1 ? "," : ""}
                        </span>
                      ))}
                    </span>
                  ) : null}
                  <span>{usd(c.spentUsd)} spent</span>
                  {c.verdicts > 0 ? <span>{c.verdicts} verdict{c.verdicts === 1 ? "" : "s"}</span> : null}
                  {c.broken > 0 ? <span className="pl-bad">{c.broken} unreadable</span> : null}
                </div>
              </footer>
            </article>
          );
        })}
      </section>

      {scopeOf ? (
        <ScopeEditor
          client={scopeOf}
          month={month}
          label={label}
          onClose={(changed) => {
            setScopeOf(null);
            if (changed) router.refresh();
          }}
        />
      ) : null}

      {adding ? (
        <AddClient
          onClose={(key) => {
            setAdding(false);
            if (key) {
              setOpenAfter(key);
              router.refresh();
            }
          }}
        />
      ) : null}

      {sourcesOf ? (
        <SourcesEditor
          client={sourcesOf}
          onClose={(changed) => {
            setSourcesOf(null);
            if (changed) router.refresh();
          }}
        />
      ) : null}
    </>
  );
}

type Mode = "usual" | "on" | "off";

/** The local SEO work a month can take on, as src/plans/scope.ts names it. */
const SEO_TASKS: [string, string][] = [
  ["pages", "Service and area pages"],
  ["onpage", "On-page SEO: titles, meta, headings"],
  ["nap", "Match the Google Business Profile: name, address, phone, map, reviews"],
  ["schema", "Schema markup"],
  ["speed", "Speed and mobile"],
  ["citations", "Local listings: Justdial, Practo, Sulekha…"],
  ["tracking", "Search Console and tracking"],
];

type ScopeForm = {
  posts: string;
  reels: string;
  carousels: string;
  liMode: Mode;
  liPosts: string;
  gbpMode: Mode;
  gbpPosts: string;
  webMode: Mode;
  seo: string[];
  targets: string;
  pages: string;
  articles: string;
  webNotes: string;
  podMode: Mode;
  episodes: string;
  shorts: string;
  podNotes: string;
  extra: string;
};

type ScopeData = {
  posts: number | null;
  reels: number | null;
  carousels: number | null;
  linkedin: { mode: Mode; postsPerWeek: number | null };
  gbp: { mode: Mode; postsPerWeek: number | null };
  website: {
    mode: Mode;
    tasks?: string[];
    targets?: string;
    pagesPerWeek?: number | null;
    articlesPerWeek: number | null;
    notes: string;
  };
  podcast?: { mode: Mode; episodes: number | null; shortsPerWeek: number | null; notes: string };
  extra: string;
  saved: string;
};

const BLANK_SCOPE: ScopeForm = {
  posts: "",
  reels: "",
  carousels: "",
  liMode: "usual",
  liPosts: "",
  gbpMode: "usual",
  gbpPosts: "",
  webMode: "usual",
  seo: [],
  targets: "",
  pages: "",
  articles: "",
  webNotes: "",
  podMode: "usual",
  episodes: "",
  shorts: "",
  podNotes: "",
  extra: "",
};

function toForm(s: ScopeData): ScopeForm {
  const n = (v: number | null | undefined) => (v === null || v === undefined ? "" : String(v));
  return {
    posts: n(s.posts),
    reels: n(s.reels),
    carousels: n(s.carousels),
    liMode: s.linkedin?.mode ?? "usual",
    liPosts: n(s.linkedin?.postsPerWeek),
    gbpMode: s.gbp?.mode ?? "usual",
    gbpPosts: n(s.gbp?.postsPerWeek),
    webMode: s.website?.mode ?? "usual",
    seo: s.website?.tasks ?? [],
    targets: s.website?.targets ?? "",
    pages: n(s.website?.pagesPerWeek),
    articles: n(s.website?.articlesPerWeek),
    webNotes: s.website?.notes ?? "",
    podMode: s.podcast?.mode ?? "usual",
    episodes: n(s.podcast?.episodes),
    shorts: n(s.podcast?.shortsPerWeek),
    podNotes: s.podcast?.notes ?? "",
    extra: s.extra,
  };
}

/**
 * A month's scope for one client. Blank counts mean "as usual": the writer
 * keeps the earlier plans' rhythm. Free; used the next time the month is
 * written or rewritten.
 */
function ScopeEditor({
  client,
  month,
  label,
  onClose,
}: {
  client: ClientRow;
  month: string;
  label: string;
  onClose: (changed: boolean) => void;
}) {
  const [form, setForm] = useState<ScopeForm | null>(null);
  const [from, setFrom] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "saving">("idle");
  const [error, setError] = useState("");
  const written = client.plans.some((p) => p.key === month);

  useEffect(() => {
    let live = true;
    authedFetch(`/api/plans/${client.key}/scope?month=${month}`)
      .then((r) => r.json())
      .then((d: { scope: ScopeData | null; earlier: { month: string; scope: ScopeData } | null }) => {
        if (!live) return;
        if (d.scope) setForm(toForm(d.scope));
        else if (d.earlier) {
          setForm(toForm(d.earlier.scope));
          setFrom(d.earlier.month);
        } else setForm(BLANK_SCOPE);
      })
      .catch(() => live && setForm(BLANK_SCOPE));
    return () => {
      live = false;
    };
  }, [client.key, month]);

  const dialogRef = useDialogFocus();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const set = (patch: Partial<ScopeForm>) => setForm((f) => (f ? { ...f, ...patch } : f));

  async function save(f: ScopeForm): Promise<void> {
    setState("saving");
    setError("");
    try {
      const res = await authedFetch(`/api/plans/${client.key}/scope`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          month,
          scope: {
            posts: f.posts,
            reels: f.reels,
            carousels: f.carousels,
            linkedin: { mode: f.liMode, postsPerWeek: f.liPosts },
            gbp: { mode: f.gbpMode, postsPerWeek: f.gbpPosts },
            website: {
              mode: f.webMode,
              tasks: f.seo,
              targets: f.targets,
              pagesPerWeek: f.pages,
              articlesPerWeek: f.articles,
              notes: f.webNotes,
            },
            podcast: { mode: f.podMode, episodes: f.episodes, shortsPerWeek: f.shorts, notes: f.podNotes },
            extra: f.extra,
          },
        }),
      });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Could not save.");
      onClose(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setState("idle");
    }
  }

  const fromLabel = from ? monthLabel(from) : "";

  type CountKey = "posts" | "reels" | "carousels" | "liPosts" | "gbpPosts" | "pages" | "articles" | "episodes" | "shorts";
  const countField = (key: CountKey, name: string, placeholder = "usual", per = "a week") => (
    <label className="pl-count">
      <span>{name}</span>
      <input
        type="number"
        min={0}
        max={21}
        inputMode="numeric"
        className="pl-src-input"
        placeholder={placeholder}
        value={form?.[key] ?? ""}
        onChange={(e) => set({ [key]: e.target.value } as Partial<ScopeForm>)}
      />
      <em>{per}</em>
    </label>
  );

  const modeField = (key: "liMode" | "gbpMode" | "webMode" | "podMode", name: string) => (
    <div className="pl-seg" role="radiogroup" aria-label={name}>
      {(
        [
          ["usual", "As usual"],
          ["on", "On"],
          ["off", "Off"],
        ] as const
      ).map(([v, t]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={form?.[key] === v}
          className={form?.[key] === v ? "is-on" : ""}
          onClick={() => set({ [key]: v } as Partial<ScopeForm>)}
        >
          {t}
        </button>
      ))}
    </div>
  );

  return (
    <div className="pl-modal-back" role="presentation" onClick={() => onClose(false)}>
      <div className="pl-modal" role="dialog" aria-modal="true" aria-label={`${client.name} scope`} ref={dialogRef} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <header className="pl-modal-head">
          <div>
            <div className="pl-eyebrow">Scope for {label}</div>
            <h2>{client.name}</h2>
          </div>
          <button type="button" className="pl-arrow" aria-label="Close" onClick={() => onClose(false)}>
            ×
          </button>
        </header>
        <p className="pl-modal-lede">
          What you have agreed with {client.name} for {label}. The plan must meet it, and the counts are checked once it
          is written. Leave a count blank to keep their usual rhythm.
          {from ? ` Started from ${fromLabel}'s scope: save to use it for ${label} too, or change it.` : ""}
        </p>

        {!form ? (
          <div className="pl-working">
            <span className="pl-spinner" aria-hidden="true" />
            <div>
              <strong>Loading…</strong>
            </div>
          </div>
        ) : (
          <div className="pl-add">
            <div className="pl-channel">
              <div className="pl-channel-head">
                <strong>Instagram &amp; Facebook</strong>
                <em>Blank keeps their usual rhythm; 0 for none.</em>
              </div>
              <div className="pl-counts">
                {countField("posts", "Image posts")}
                {countField("reels", "Reels")}
                {countField("carousels", "Carousels")}
              </div>
            </div>

            <div className="pl-channel">
              <div className="pl-channel-head">
                <strong>LinkedIn</strong>
                {modeField("liMode", "LinkedIn")}
              </div>
              {form.liMode === "on" ? <div className="pl-counts">{countField("liPosts", "LinkedIn posts", "any")}</div> : null}
            </div>

            <div className="pl-channel">
              <div className="pl-channel-head">
                <strong>Google Business Profile</strong>
                {modeField("gbpMode", "Google Business Profile")}
              </div>
              {form.gbpMode === "on" ? <div className="pl-counts">{countField("gbpPosts", "GBP posts", "any")}</div> : null}
            </div>

            <div className="pl-channel">
              <div className="pl-channel-head">
                <strong>Website &amp; local SEO</strong>
                {modeField("webMode", "Website")}
              </div>
              {form.webMode === "on" ? (
                <>
                  <div className="pl-sub">Local SEO work this month</div>
                  <div className="pl-checks">
                    {SEO_TASKS.map(([id, name]) => (
                      <label key={id} className={form.seo.includes(id) ? "is-on" : ""}>
                        <input
                          type="checkbox"
                          checked={form.seo.includes(id)}
                          onChange={() =>
                            set({ seo: form.seo.includes(id) ? form.seo.filter((t) => t !== id) : [...form.seo, id] })
                          }
                        />
                        {name}
                      </label>
                    ))}
                  </div>
                  <input
                    className="pl-src-input"
                    placeholder="Areas and services to rank for. e.g. Gurugram Sector 38, Dwarka, South Delhi; prostate surgery, kidney stones"
                    value={form.targets}
                    onChange={(e) => set({ targets: e.target.value })}
                  />
                  <div className="pl-counts">
                    {countField("pages", "Pages worked", "any")}
                    {countField("articles", "Articles / blogs", "any")}
                  </div>
                  <textarea
                    className="pl-src-input"
                    rows={2}
                    placeholder="Optional: anything else. e.g. The footer still has the old Dwarka phone; the booking form breaks on mobile."
                    value={form.webNotes}
                    onChange={(e) => set({ webNotes: e.target.value })}
                  />
                </>
              ) : null}
            </div>

            <div className="pl-channel">
              <div className="pl-channel-head">
                <strong>Podcast &amp; YouTube</strong>
                {modeField("podMode", "Podcast and YouTube")}
              </div>
              {form.podMode === "on" ? (
                <>
                  <div className="pl-counts">
                    {countField("episodes", "Episodes", "any", "this month")}
                    {countField("shorts", "YouTube Shorts", "any")}
                  </div>
                  <textarea
                    className="pl-src-input"
                    rows={2}
                    placeholder="Optional: topics, guests, format. e.g. Two 20-minute episodes with Dr Pradhan answering patients' questions; one recording day."
                    value={form.podNotes}
                    onChange={(e) => set({ podNotes: e.target.value })}
                  />
                </>
              ) : null}
            </div>

            <div className="pl-field">
              <span>Special work this month (optional)</span>
              <textarea
                className="pl-src-input"
                rows={3}
                placeholder="Anything beyond the regular content, in your words. e.g. New landing page for the Gurugram clinic: 3 sections and a booking form, live by 20 Jan. It gets its own section in the plan, with steps, dates and what the client must send."
                value={form.extra}
                onChange={(e) => set({ extra: e.target.value })}
              />
            </div>
          </div>
        )}

        <footer className="pl-modal-foot">
          {error ? (
            <span className="pl-bad">{error}</span>
          ) : (
            <span className="pl-hint">
              Free. Used the next time {label} is written{written ? ": press Write again to apply it to this plan" : ""}.
            </span>
          )}
          <span className="pl-spacer" />
          <button
            type="button"
            className="pl-btn pl-btn-ghost"
            disabled={!form || state === "saving"}
            onClick={() => void save(BLANK_SCOPE)}
            title="Back to their usual rhythm, no GBP change, no special work"
          >
            Clear
          </button>
          <button type="button" className="pl-btn pl-btn-primary" disabled={!form || state === "saving"} onClick={() => form && void save(form)}>
            {state === "saving" ? "Saving…" : "Save scope"}
          </button>
        </footer>
      </div>
    </div>
  );
}

/** Letters and digits only, lower case: "Jaladhaara" and "Jaladhara" meet at their start. */
function squash(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Whether a folder or studio name looks like the client being typed. */
function looksLike(name: string, candidate: string): boolean {
  const a = squash(name);
  const b = squash(candidate.split("/").pop() ?? candidate);
  if (a.length < 3 || b.length < 3) return false;
  return a.includes(b) || b.includes(a) || a.slice(0, 5) === b.slice(0, 5);
}

/**
 * A new client: their name, what they do, and the files the writer should
 * know them from. Free; nothing is written until their first plan is asked for.
 */
function AddClient({ onClose }: { onClose: (key: string | null) => void }) {
  const [name, setName] = useState("");
  const [descriptor, setDescriptor] = useState("");
  const [options, setOptions] = useState<{ folders: string[]; studio: string[] } | null>(null);
  const [folders, setFolders] = useState<Set<string>>(new Set());
  const [studio, setStudio] = useState<Set<string>>(new Set());
  const [other, setOther] = useState("");
  const [touched, setTouched] = useState(false);
  const [state, setState] = useState<"idle" | "saving">("idle");
  const [error, setError] = useState("");

  useEffect(() => {
    authedFetch("/api/plans/clients")
      .then((r) => r.json())
      .then((d: { folders: string[]; studio: string[] }) => setOptions(d))
      .catch(() => setOptions({ folders: [], studio: [] }));
  }, []);

  const dialogRef = useDialogFocus();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Until a box is ticked by hand, tick what matches the name as it is typed.
  useEffect(() => {
    if (touched || !options) return;
    setFolders(new Set(options.folders.filter((f) => looksLike(name, f))));
    setStudio(new Set(options.studio.filter((s) => looksLike(name, s))));
  }, [name, options, touched]);

  function flip(set: Set<string>, value: string, apply: (s: Set<string>) => void): void {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    setTouched(true);
    apply(next);
  }

  async function create(): Promise<void> {
    setState("saving");
    setError("");
    try {
      const res = await authedFetch("/api/plans/clients", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name,
          descriptor,
          folders: [...folders, ...other.split("\n").map((f) => f.trim()).filter(Boolean)],
          studio: [...studio],
        }),
      });
      const d = (await res.json().catch(() => ({}))) as { key?: string; error?: string };
      if (!res.ok || !d.key) throw new Error(d.error ?? "Could not add the client.");
      onClose(d.key);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setState("idle");
    }
  }

  const label = (f: string) => f.split("/").pop() ?? f;

  return (
    <div className="pl-modal-back" role="presentation" onClick={() => onClose(null)}>
      <div className="pl-modal" role="dialog" aria-modal="true" aria-label="Add a client" ref={dialogRef} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <header className="pl-modal-head">
          <div>
            <div className="pl-eyebrow">New client</div>
            <h2>Add a client</h2>
          </div>
          <button type="button" className="pl-arrow" aria-label="Close" onClick={() => onClose(null)}>
            ×
          </button>
        </header>
        <p className="pl-modal-lede">
          Their first plan is written from the files you link here: it sets up their channels, weekly rhythm and
          rules, and every month after continues from it. You can upload a brief or old plans next.
        </p>

        <div className="pl-add">
          <label className="pl-field">
            <span>Name</span>
            <input
              className="pl-src-input"
              autoFocus
              placeholder="As it goes on the plan: Jaladhaara, Dr Mehta's Clinic"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="pl-field">
            <span>What they do</span>
            <input
              className="pl-src-input"
              placeholder="One line, under their name on the plan: Rainwater harvesting for housing societies, Pune"
              value={descriptor}
              onChange={(e) => setDescriptor(e.target.value)}
            />
          </label>

          <div className="pl-field">
            <span>Their folder in the reels repo</span>
            {!options ? (
              <em className="pl-hint">Looking…</em>
            ) : options.folders.length === 0 ? (
              <em className="pl-hint">Every folder there is already linked to a client.</em>
            ) : (
              <div className="pl-checks">
                {options.folders.map((f) => (
                  <label key={f} className={folders.has(f) ? "is-on" : ""} title={f}>
                    <input type="checkbox" checked={folders.has(f)} onChange={() => flip(folders, f, setFolders)} />
                    {label(f)}
                  </label>
                ))}
              </div>
            )}
            <textarea
              className="pl-src-input"
              rows={1}
              placeholder="Or another folder, one per line: ../prometrix-reels/clients/NewClient"
              value={other}
              onChange={(e) => setOther(e.target.value)}
            />
          </div>

          <div className="pl-field">
            <span>Their documents in the image studio</span>
            {!options ? (
              <em className="pl-hint">Looking…</em>
            ) : options.studio.length === 0 ? (
              <em className="pl-hint">The studio has no document that is not already linked.</em>
            ) : (
              <div className="pl-checks">
                {options.studio.map((s) => (
                  <label key={s} className={studio.has(s) ? "is-on" : ""}>
                    <input type="checkbox" checked={studio.has(s)} onChange={() => flip(studio, s, setStudio)} />
                    {s}
                  </label>
                ))}
              </div>
            )}
          </div>
        </div>

        <footer className="pl-modal-foot">
          {error ? (
            <span className="pl-bad">{error}</span>
          ) : (
            <span className="pl-hint">Free: no model call. Their Sources open next, to upload a brief or old plans.</span>
          )}
          <span className="pl-spacer" />
          <button type="button" className="pl-btn pl-btn-ghost" onClick={() => onClose(null)}>
            Cancel
          </button>
          <button
            type="button"
            className="pl-btn pl-btn-primary"
            disabled={!name.trim() || state === "saving"}
            onClick={() => void create()}
          >
            {state === "saving" ? "Adding…" : "Add client"}
          </button>
        </footer>
      </div>
    </div>
  );
}

type SourcesInfo = {
  folders: string[];
  studio: string[];
  uploaded: string[];
  files: { label: string; kind: string; chars: number }[];
  chars: number;
  skipped: string[];
  made: string[];
  studioMade: string[];
};

const KIND_LABEL: Record<string, string> = {
  notes: "About the client",
  plan: "Earlier plans",
  "past-work": "Work already made",
  document: "Documents",
  report: "Reports",
};

/**
 * What the writer reads about a client besides its earlier plans: linked folders,
 * uploaded old plans and documents, the image studio's material — and what
 * reading them yields, including everything it will be told not to repeat.
 */
function SourcesEditor({ client, onClose }: { client: ClientRow; onClose: (changed: boolean) => void }) {
  const [info, setInfo] = useState<SourcesInfo | null>(null);
  const [folders, setFolders] = useState("");
  const [studio, setStudio] = useState("");
  const [changed, setChanged] = useState(false);
  const [state, setState] = useState<"idle" | "busy">("idle");
  const [error, setError] = useState("");

  async function load(): Promise<void> {
    const d = (await (await authedFetch(`/api/plans/${client.key}/sources`)).json()) as SourcesInfo;
    setInfo(d);
    setFolders(d.folders.join("\n"));
    setStudio(d.studio.join(", "));
  }

  useEffect(() => {
    void load().catch(() => setError("Could not read the sources."));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client.key]);

  const dialogRef = useDialogFocus();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose(changed);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, changed]);

  async function run(fn: () => Promise<Response>): Promise<void> {
    setState("busy");
    setError("");
    try {
      const res = await fn();
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Failed.");
      setChanged(true);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setState("idle");
  }

  const saveLinks = () =>
    run(() =>
      authedFetch(`/api/plans/${client.key}/sources`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          folders: folders.split("\n").map((f) => f.trim()).filter(Boolean),
          studio: studio.split(",").map((f) => f.trim()).filter(Boolean),
        }),
      }),
    );

  const upload = (files: FileList | null) => {
    if (!files?.length) return;
    void run(async () => {
      let last: Response = new Response(null, { status: 200 });
      for (const f of Array.from(files)) {
        const form = new FormData();
        form.append("file", f);
        last = await authedFetch(`/api/plans/${client.key}/sources`, { method: "POST", body: form });
        if (!last.ok) return last;
      }
      return last;
    });
  };

  const fileUrl = (label: string) => withBase(`/api/plans/${client.key}/sources/file?label=${encodeURIComponent(label)}`);

  const remove = (name: string) =>
    run(() => authedFetch(`/api/plans/${client.key}/sources?name=${encodeURIComponent(name)}`, { method: "DELETE" }));

  const groups = info
    ? Object.keys(KIND_LABEL)
        .map((k) => ({ kind: k, files: info.files.filter((f) => f.kind === k) }))
        .filter((g) => g.files.length)
    : [];
  const made = info ? [...info.made, ...info.studioMade] : [];

  return (
    <div className="pl-modal-back" role="presentation" onClick={() => onClose(changed)}>
      <div className="pl-modal is-wide" role="dialog" aria-modal="true" aria-label={`${client.name} sources`} ref={dialogRef} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <header className="pl-modal-head">
          <div>
            <div className="pl-eyebrow">What the writer reads</div>
            <h2>{client.name}</h2>
          </div>
          <button type="button" className="pl-arrow" aria-label="Close" onClick={() => onClose(changed)}>
            ×
          </button>
        </header>
        <p className="pl-modal-lede">
          Every plan for {client.name} is written from their earlier plans and everything here: read
          fresh each time, so new notes in the folders count at once. Anything already made is listed for the writer
          as off limits.
        </p>

        {!info ? (
          <div className="pl-working">
            <span className="pl-spinner" aria-hidden="true" />
            <div>
              <strong>Reading the sources…</strong>
            </div>
          </div>
        ) : (
          <div className="pl-sources">
            <section className="pl-src-col">
              <h3>Linked folders</h3>
              <p className="pl-hint">One per line, relative to this project or a full path. Notes, .txt and PDFs inside are read.</p>
              <textarea className="pl-src-input" rows={3} value={folders} onChange={(e) => setFolders(e.target.value)} />
              <h3>Image studio names</h3>
              <p className="pl-hint">The studio&apos;s document and run names for this client, comma separated.</p>
              <input className="pl-src-input" value={studio} onChange={(e) => setStudio(e.target.value)} />
              <div className="pl-panel-go">
                <button type="button" className="pl-btn pl-btn-secondary" disabled={state === "busy"} onClick={() => void saveLinks()}>
                  Save links
                </button>
              </div>

              <h3>Uploaded</h3>
              <p className="pl-hint">Old plan PDFs, briefs, notes (.pdf, .md, .txt). Kept with the client in cloud storage.</p>
              {info.uploaded.length ? (
                <ul className="pl-src-files">
                  {info.uploaded.map((n) => (
                    <li key={n}>
                      <a href={fileUrl(`uploaded/${n}`)} target="_blank" rel="noreferrer" title={`Open ${n}`}>
                        {n}
                      </a>
                      <button type="button" className="pl-link" disabled={state === "busy"} onClick={() => void remove(n)}>
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              <label className="pl-btn pl-btn-secondary pl-upload">
                Add old plans or documents
                <input type="file" multiple accept=".pdf,.md,.txt" onChange={(e) => upload(e.target.files)} disabled={state === "busy"} />
              </label>
            </section>

            <section className="pl-src-col">
              <div className="pl-src-total">
                <strong>{info.files.length} files</strong> · {Math.round(info.chars / 1000)}k characters · about{" "}
                {Math.round(info.chars / 4000)}k tokens, ≈ ${((info.chars / 4) * 3e-6).toFixed(2)} a plan
              </div>
              {groups.map((g) => (
                <div key={g.kind} className="pl-src-group">
                  <span className="pl-label">
                    {KIND_LABEL[g.kind]} · {g.files.length}
                  </span>
                  <ul>
                    {g.files.map((f) => (
                      <li key={f.label}>
                        <a href={fileUrl(f.label)} target="_blank" rel="noreferrer" title={`Open ${f.label}`}>
                          {f.label.split("/").slice(-1)[0]}
                        </a>
                        <em>{Math.max(1, Math.round(f.chars / 1000))}k</em>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              {made.length ? (
                <div className="pl-src-group">
                  <span className="pl-label">Off limits: already made · {made.length}</span>
                  <ul>
                    {made.map((m) => (
                      <li key={m}>{m.split("/").slice(-1)[0]}</li>
                    ))}
                  </ul>
                  <p className="pl-hint">Plus every headline, week theme and asset from the earlier plans.</p>
                </div>
              ) : null}
              {info.skipped.length ? (
                <div className="pl-src-group">
                  <span className="pl-label">Left out · {info.skipped.length}</span>
                  <ul>
                    {info.skipped.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {info.files.length === 0 ? (
                <p className="pl-hint">Nothing linked yet: the writer knows this client only from their earlier plans.</p>
              ) : null}
            </section>
          </div>
        )}

        <footer className="pl-modal-foot">
          {error ? <span className="pl-bad">{error}</span> : <span className="pl-hint">Free: no model call.</span>}
          <span className="pl-spacer" />
          <button type="button" className="pl-btn pl-btn-primary" onClick={() => onClose(changed)}>
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}
