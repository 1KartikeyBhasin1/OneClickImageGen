"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

/**
 * The month's plans, one card per client: write, open, approve or reject,
 * and keep each client's profile.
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
};

export type ClientRow = {
  key: string;
  name: string;
  descriptor: string;
  plans: PlanSummary[];
  /** How many verdicts this client's plans have had, all months. */
  verdicts: number;
  broken: number;
  spentUsd: number;
  profile: "filled" | "empty" | "missing";
  /** Linked folders and uploaded files the writer reads. */
  sources: number;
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

function initials(name: string): string {
  return name
    .replace(/[^A-Za-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !/^(dr|the|and)$/i.test(w))
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

export default function PlansBoard({ clients, defaultMonth }: { clients: ClientRow[]; defaultMonth: string }) {
  const router = useRouter();
  const [month, setMonth] = useState(defaultMonth);
  const label = useMemo(() => monthLabel(month), [month]);
  const [work, setWork] = useState<Record<string, Work>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [panel, setPanel] = useState<Record<string, "note" | "reject" | null>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [batch, setBatch] = useState(false);
  const [profileOf, setProfileOf] = useState<ClientRow | null>(null);
  const [sourcesOf, setSourcesOf] = useState<ClientRow | null>(null);

  const planOf = (c: ClientRow) => c.plans.find((p) => p.key === month);
  const written = clients.filter((c) => planOf(c));
  const missing = clients.filter((c) => !planOf(c));
  const approved = written.filter((c) => planOf(c)?.status?.verdict === "approved");
  const awaiting = written.length - approved.length;
  const monthSpend = clients.reduce((sum, c) => sum + (planOf(c)?.spentUsd ?? 0), 0);
  const busy = batch || Object.values(work).some((w) => w.kind === "writing");

  function setFor(c: ClientRow, w: Work): void {
    setWork((s) => ({ ...s, [c.key]: w }));
  }

  async function post(url: string, body: unknown): Promise<Record<string, unknown>> {
    const res = await fetch(url, {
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

  async function writeAll(): Promise<void> {
    setBatch(true);
    for (const c of missing) await write(c);
    setBatch(false);
    router.refresh();
  }

  const toggle = (c: ClientRow, which: "note" | "reject") =>
    setPanel((p) => ({ ...p, [c.key]: p[c.key] === which ? null : which }));

  return (
    <>
      <section className="pl-hero">
        <div className="pl-hero-month">
          <div className="pl-eyebrow">Plans for</div>
          <div className="pl-month-nav">
            <button type="button" className="pl-arrow" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}>
              ‹
            </button>
            <h1 className="pl-month">{label}</h1>
            <button type="button" className="pl-arrow" aria-label="Next month" onClick={() => setMonth(shiftMonth(month, 1))}>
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
          {missing.length === 0 && !batch ? (
            // Nothing left to write: a status, not a button that cannot be pressed.
            <>
              <div className="pl-done">
                <span className="pl-done-tick" aria-hidden="true">✓</span>
                All {clients.length} plans written for {label}
              </div>
              <p className="pl-hint">Review each plan below: approve it, or reject it with a reason to have it rewritten.</p>
            </>
          ) : (
            <>
              <button type="button" className="pl-btn pl-btn-primary" disabled={busy} onClick={() => void writeAll()}>
                {batch ? "Writing…" : `Write ${missing.length} missing plan${missing.length === 1 ? "" : "s"}`}
              </button>
              <p className="pl-hint">
                Writes {label} for every client without one. One Claude call each, about 2–3 minutes and
                $0.15–0.35.
              </p>
            </>
          )}
        </div>
      </section>

      <section className="pl-stats" aria-label="This month">
        <div className="pl-stat">
          <span className="pl-stat-n">
            {written.length}
            <small>/{clients.length}</small>
          </span>
          <span className="pl-stat-k">Written</span>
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
          <span style={{ width: `${clients.length ? (approved.length / clients.length) * 100 : 0}%` }} className="pl-progress-ok" />
          <span style={{ width: `${clients.length ? (awaiting / clients.length) * 100 : 0}%` }} className="pl-progress-wait" />
        </div>
      </section>

      <section className="pl-grid">
        {clients.map((c) => {
          const plan = planOf(c);
          const w = work[c.key] ?? { kind: "idle" };
          const isMonthPlan = plan?.kind === "month";
          const approvedNow = plan?.status?.verdict === "approved";
          const history = c.plans.filter((p) => p.key !== month).reverse();
          const state = w.kind === "writing" ? "working" : !plan ? "none" : approvedNow ? "approved" : "review";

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
                    : state === "none"
                      ? "Not written"
                      : state === "approved"
                        ? "Approved"
                        : plan!.rejections > 0
                          ? `Rewrite ${plan!.rejections} · review`
                          : "Awaiting review"}
                </span>
              </header>

              {w.kind === "writing" ? (
                <div className="pl-working">
                  <span className="pl-spinner" aria-hidden="true" />
                  <div>
                    <strong>{w.what}…</strong>
                    <span>Usually 2–3 minutes. You can keep working on other clients.</span>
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
                  <div className="pl-chips">
                    {plan.channels.map((ch) => (
                      <span key={ch.name} className="pl-chip">
                        {ch.name} <em>{ch.summary}</em>
                      </span>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="pl-card-empty">
                  <p>No plan for {label} yet.</p>
                  <span>
                    It will continue from {history[0] ? `the ${history[0].label} plan` : "their earlier plans"}
                    {c.profile === "filled" ? " and their profile" : ""}.
                  </span>
                </div>
              )}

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
                    <a className="pl-btn pl-btn-secondary" href={`/api/plans/${c.key}/${month}`} target="_blank" rel="noreferrer">
                      Open PDF
                    </a>
                    <a className="pl-btn pl-btn-ghost" href={`/api/plans/${c.key}/${month}?download=1`}>
                      Download
                    </a>
                    <span className="pl-spacer" />
                    {isMonthPlan && !approvedNow ? (
                      <>
                        <button
                          type="button"
                          className={`pl-btn pl-btn-ghost pl-btn-reject${panel[c.key] === "reject" ? " is-on" : ""}`}
                          disabled={busy}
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
                    <button type="button" className="pl-btn pl-btn-secondary" disabled={busy} onClick={() => void write(c).then(() => router.refresh())}>
                      Write {label.split(" ")[0]}
                    </button>
                    <span className="pl-spacer" />
                  </>
                )}
              </div>

              <footer className="pl-card-foot">
                <div className="pl-foot-links">
                  <button type="button" className={`pl-link${c.profile !== "filled" ? " is-warn" : ""}`} onClick={() => setProfileOf(c)}>
                    {c.profile === "filled" ? "Profile" : "Add profile"}
                  </button>
                  <button type="button" className={`pl-link${c.sources === 0 ? " is-warn" : ""}`} onClick={() => setSourcesOf(c)}>
                    Sources{c.sources ? ` (${c.sources})` : ""}
                  </button>
                  <button type="button" className={`pl-link${panel[c.key] === "note" ? " is-on" : ""}`} onClick={() => toggle(c, "note")}>
                    Note{notes[c.key]?.trim() ? " •" : ""}
                  </button>
                  {plan ? (
                    <button type="button" className="pl-link" disabled={busy} onClick={() => void write(c, true).then(() => router.refresh())}>
                      Write again
                    </button>
                  ) : null}
                </div>
                <div className="pl-foot-meta">
                  {history.slice(0, 3).map((p) => (
                    <a key={p.key} href={`/api/plans/${c.key}/${p.key}`} target="_blank" rel="noreferrer" title={p.headline}>
                      {p.kind === "week" ? `Wk ${p.label.replace(/ \d{4}$/, "")}` : p.label}
                      {p.status ? (p.status.verdict === "approved" ? " ✓" : "") : ""}
                    </a>
                  ))}
                  <span>{usd(c.spentUsd)}</span>
                  {c.verdicts > 0 ? <span>{c.verdicts} verdict{c.verdicts === 1 ? "" : "s"}</span> : null}
                  {c.broken > 0 ? <span className="pl-bad">{c.broken} unreadable</span> : null}
                </div>
              </footer>
            </article>
          );
        })}
      </section>

      {sourcesOf ? (
        <SourcesEditor
          client={sourcesOf}
          onClose={(changed) => {
            setSourcesOf(null);
            if (changed) router.refresh();
          }}
        />
      ) : null}

      {profileOf ? (
        <ProfileEditor
          client={profileOf}
          onClose={(changed) => {
            setProfileOf(null);
            if (changed) router.refresh();
          }}
        />
      ) : null}
    </>
  );
}

/**
 * Who the client is, edited in place. Opens on the saved profile, or on a
 * starting one filled from their latest plan; nothing is written until Save.
 */
function ProfileEditor({ client, onClose }: { client: ClientRow; onClose: (changed: boolean) => void }) {
  const [text, setText] = useState<string | null>(null);
  const [saved, setSaved] = useState(true);
  const [state, setState] = useState<"idle" | "saving" | "error">("idle");
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    fetch(`/api/plans/${client.key}/profile`)
      .then((r) => r.json())
      .then((d: { text: string; saved: boolean }) => {
        if (!live) return;
        setText(d.text);
        setSaved(d.saved);
      })
      .catch(() => live && setText(""));
    return () => {
      live = false;
    };
  }, [client.key]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function save(): Promise<void> {
    setState("saving");
    try {
      const res = await fetch(`/api/plans/${client.key}/profile`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Could not save.");
      onClose(true);
    } catch (err) {
      setState("error");
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="pl-modal-back" role="presentation" onClick={() => onClose(false)}>
      <div className="pl-modal" role="dialog" aria-modal="true" aria-label={`${client.name} profile`} onClick={(e) => e.stopPropagation()}>
        <header className="pl-modal-head">
          <div>
            <div className="pl-eyebrow">Client profile</div>
            <h2>{client.name}</h2>
          </div>
          <button type="button" className="pl-arrow" aria-label="Close" onClick={() => onClose(false)}>
            ×
          </button>
        </header>
        <p className="pl-modal-lede">
          What the plan writer knows about this client beyond their earlier plans: what they sell, to whom, where,
          and the facts they have confirmed. Everything here is treated as true and may be used in a plan.
          {saved ? "" : " This is a starting draft filled from their latest plan — it is not saved yet."} Lines
          inside <code>&lt;!-- --&gt;</code> are hints and are never sent.
        </p>
        {text === null ? (
          <div className="pl-working">
            <span className="pl-spinner" aria-hidden="true" />
            <div>
              <strong>Loading…</strong>
            </div>
          </div>
        ) : (
          <textarea className="pl-profile" spellCheck value={text} onChange={(e) => setText(e.target.value)} />
        )}
        <footer className="pl-modal-foot">
          {state === "error" ? (
            <span className="pl-bad">{error}</span>
          ) : (
            <span className="pl-hint">Free: no model call. Read by every plan written for {client.name}.</span>
          )}
          <span className="pl-spacer" />
          <button type="button" className="pl-btn pl-btn-ghost" onClick={() => onClose(false)}>
            Cancel
          </button>
          <button type="button" className="pl-btn pl-btn-primary" disabled={text === null || state === "saving"} onClick={() => void save()}>
            {state === "saving" ? "Saving…" : "Save profile"}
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
 * What the writer reads about a client besides the profile: linked folders,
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
    const d = (await (await fetch(`/api/plans/${client.key}/sources`)).json()) as SourcesInfo;
    setInfo(d);
    setFolders(d.folders.join("\n"));
    setStudio(d.studio.join(", "));
  }

  useEffect(() => {
    void load().catch(() => setError("Could not read the sources."));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client.key]);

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
      fetch(`/api/plans/${client.key}/sources`, {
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
        last = await fetch(`/api/plans/${client.key}/sources`, { method: "POST", body: form });
        if (!last.ok) return last;
      }
      return last;
    });
  };

  const fileUrl = (label: string) => `/api/plans/${client.key}/sources/file?label=${encodeURIComponent(label)}`;

  const remove = (name: string) =>
    run(() => fetch(`/api/plans/${client.key}/sources?name=${encodeURIComponent(name)}`, { method: "DELETE" }));

  const groups = info
    ? Object.keys(KIND_LABEL)
        .map((k) => ({ kind: k, files: info.files.filter((f) => f.kind === k) }))
        .filter((g) => g.files.length)
    : [];
  const made = info ? [...info.made, ...info.studioMade] : [];

  return (
    <div className="pl-modal-back" role="presentation" onClick={() => onClose(changed)}>
      <div className="pl-modal is-wide" role="dialog" aria-modal="true" aria-label={`${client.name} sources`} onClick={(e) => e.stopPropagation()}>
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
          Every plan for {client.name} is written from their profile, their earlier plans, and everything here: read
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
              <p className="pl-hint">Old plan PDFs, briefs, notes (.pdf, .md, .txt). Kept in plans/{client.key}/library.</p>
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
                <p className="pl-hint">Nothing linked yet: the writer knows this client only from the profile and the earlier plans.</p>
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
