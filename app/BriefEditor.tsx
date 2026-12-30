"use client";

import { useEffect, useState } from "react";
import { authedFetch } from "@/auth/client.ts";

/**
 * One client's standing brief, edited in full.
 *
 * The brief is the thing a person is expected to keep rewriting — who the
 * work is for, which problems to lead on, what to ask the reader to do — and
 * every plan and every image prompt is written from it. It had no editor on
 * this branch at all: /api/brief existed, keyed by document name, with
 * nothing on screen pointing at it.
 *
 * It is a plain textarea on purpose. The brief is read by Claude, not
 * rendered, so a rich editor would only add ways for the text to stop being
 * the text. What it does add is the things a long edit needs: the count
 * against the limit, an unsaved marker, Ctrl+S, and a warning before the tab
 * closes on unsaved work.
 *
 * Write with AI sits on top of that textarea and nothing else. It sends links
 * and a note, gets markdown back, and puts it in the draft — unsaved, with
 * Undo beside it. The brief itself is only ever written by the Save button a
 * person presses, which is why composing is a separate route that stores
 * nothing: a brief is direction somebody is accountable for.
 */

type Brief = {
  stem: string;
  text: string;
  updatedAt: string | null;
  updatedBy: string | null;
  feedback: string;
};

/** What came back from one compose: which links were read, and what it cost. */
type Report = {
  mode: "write" | "revise";
  pages: { url: string; ok: boolean; landed?: string; title?: string; chars?: number; error?: string }[];
  costUsd: number;
};

/** Links in one compose. Matches MAX_LINKS in src/plans/brief-writer.ts. */
const MAX_LINKS = 8;

/** Reads like a date to a person, and says nothing when there is nothing. */
function when(iso: string | null): string {
  if (!iso) return "never saved";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? "saved"
    : `saved ${d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`;
}

/** One link per line, blanks and stray commas forgiven. */
function linksOf(pasted: string): string[] {
  return pasted
    .split(/[\s,]+/)
    .map((l) => l.trim())
    .filter(Boolean);
}

export default function BriefEditor({ client, clientName }: { client: string; clientName: string }) {
  const [briefs, setBriefs] = useState<Brief[] | null>(null);
  const [limit, setLimit] = useState(20_000);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string>("");
  const [fault, setFault] = useState("");
  const [said, setSaid] = useState("");

  // Write with AI, per stem.
  const [open, setOpen] = useState("");
  const [pasted, setPasted] = useState<Record<string, string>>({});
  const [note, setNote] = useState<Record<string, string>>({});
  const [working, setWorking] = useState("");
  const [report, setReport] = useState<Record<string, Report>>({});
  const [before, setBefore] = useState<Record<string, string>>({});
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const res = await authedFetch(`/api/plans/${client}/brief`);
        const body = await res.json();
        if (!alive) return;
        if (!res.ok) return setFault(body?.error ?? "Could not read the brief.");
        const got = body.briefs as Brief[];
        setBriefs(got);
        setLimit(body.limit as number);
        setDraft(Object.fromEntries(got.map((b) => [b.stem, b.text])));
        // A client with one folder and nothing in it is being onboarded.
        // Open the panel rather than showing an empty box and a Save button
        // that does nothing.
        if (got.length === 1 && !got[0]!.text.trim()) setOpen(got[0]!.stem);
      } catch {
        if (alive) setFault("Could not reach the server.");
      }
    })();
    return () => {
      alive = false;
    };
  }, [client]);

  const dirty = (b: Brief) => (draft[b.stem] ?? "") !== b.text;
  const anyDirty = (briefs ?? []).some(dirty);

  // A brief is long and slow to write. Losing one to a closed tab is the kind
  // of thing people do not forgive software for.
  useEffect(() => {
    if (!anyDirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [anyDirty]);

  async function save(stem: string) {
    setSaving(stem);
    setFault("");
    setSaid("");
    try {
      const res = await authedFetch(`/api/plans/${client}/brief`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ stem, text: draft[stem] ?? "" }),
      });
      const body = await res.json();
      if (!res.ok) setFault(body?.error ?? "The save failed.");
      else {
        setBriefs((old) =>
          old?.map((b) => (b.stem === stem ? { ...b, text: body.text, updatedAt: body.updatedAt, updatedBy: body.updatedBy } : b)) ?? old,
        );
        setSaid(`Saved ${stem}.`);
      }
    } catch {
      setFault("Could not reach the server.");
    } finally {
      setSaving("");
    }
  }

  /**
   * Give a client with no studio folder one, so a brief can begin.
   *
   * This is the onboarding path: a client comes in with a website and no
   * folder, and the page was a dead end — the warning told you to go and name
   * a folder somewhere else first. The folder is named after the client, the
   * same name a logo upload would make, so onboarding never ends up with two.
   */
  async function start() {
    setStarting(true);
    setFault("");
    try {
      const res = await authedFetch(`/api/plans/${client}/brief`, { method: "POST" });
      const body = await res.json().catch(() => null);
      if (!res.ok) return setFault(body?.error ?? "Could not make a folder for this client.");
      const got = body.briefs as Brief[];
      setBriefs(got);
      setDraft(Object.fromEntries(got.map((b) => [b.stem, b.text])));
      setOpen(body.stem as string);
      setSaid(`Folder ${body.stem} made. Paste the client's pages below.`);
    } catch {
      setFault("Could not reach the server.");
    } finally {
      setStarting(false);
    }
  }

  /**
   * Write the brief, or edit the one on screen.
   *
   * The draft is sent along, not just the saved text, so "edit this" edits
   * what the person is looking at. What comes back replaces the draft and the
   * old draft is kept for Undo — the editor is never the only copy of work
   * somebody waited a minute for.
   */
  async function compose(stem: string, mode: "write" | "revise") {
    const links = linksOf(pasted[stem] ?? "");
    if (links.length > MAX_LINKS) {
      return setFault(`${MAX_LINKS} links at most. Take ${links.length - MAX_LINKS} off.`);
    }
    setWorking(stem);
    setFault("");
    setSaid("");
    try {
      const res = await authedFetch(`/api/plans/${client}/brief/compose`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ stem, mode, links, instruction: note[stem] ?? "", current: draft[stem] ?? "" }),
      });
      const body = await res.json();
      if (!res.ok) return setFault(body?.error ?? "The write failed.");
      setBefore((o) => ({ ...o, [stem]: draft[stem] ?? "" }));
      setDraft((d) => ({ ...d, [stem]: body.markdown as string }));
      setReport((r) => ({ ...r, [stem]: { mode, pages: body.pages ?? [], costUsd: body.costUsd ?? 0 } }));
      setSaid(`Written into ${stem}. Read it, then Save.`);
    } catch {
      setFault("Could not reach the server.");
    } finally {
      setWorking("");
    }
  }

  if (fault && !briefs) return <p className="pl-bad">{fault}</p>;
  if (!briefs) return <p className="pl-hint">Reading the brief&hellip;</p>;

  if (briefs.length === 0) {
    return (
      <div className="pl-start">
        <h2>Start {clientName}</h2>
        <p>
          A brief is kept per studio folder, and this client has none yet. Make one and you can
          paste their website, their service pages and anything written about them, say what the
          work should do, and have the brief written here &mdash; nothing is saved until you read
          it and press Save.
        </p>
        <div className="pl-start-go">
          <button type="button" className="pl-btn pl-btn-primary" disabled={starting} onClick={() => void start()}>
            {starting ? "Making the folder…" : `Start a brief for ${clientName}`}
          </button>
          <small>
            Makes a folder called <b>{client}</b>, which is also where this client&rsquo;s logo and
            reference pictures will live.
          </small>
        </div>
        {fault ? <p className="pl-bad">{fault}</p> : null}
      </div>
    );
  }

  return (
    <div className="pl-brief">
      {briefs.map((b) => {
        const text = draft[b.stem] ?? "";
        const over = text.length > limit;
        const busy = working === b.stem;
        const links = linksOf(pasted[b.stem] ?? "");
        const card = report[b.stem];
        const read = card?.pages.filter((p) => p.ok) ?? [];
        const missed = card?.pages.filter((p) => !p.ok) ?? [];
        return (
          <section key={b.stem} className="pl-brief-one">
            <header className="pl-brief-head">
              <div>
                <b>{b.stem}</b>
                <span className="pl-brief-when">
                  {when(b.updatedAt)}
                  {b.updatedBy ? ` by ${b.updatedBy}` : ""}
                </span>
              </div>
              <div className="pl-brief-acts">
                <button
                  type="button"
                  className={`pl-btn pl-btn-secondary${open === b.stem ? " is-on" : ""}`}
                  onClick={() => setOpen((o) => (o === b.stem ? "" : b.stem))}
                >
                  Write with AI
                </button>
                <span className={`pl-brief-count${over ? " is-over" : ""}`}>
                  {text.length.toLocaleString()} / {limit.toLocaleString()}
                </span>
                {dirty(b) ? <span className="pl-brief-dirty">unsaved</span> : null}
                <button
                  type="button"
                  className="pl-btn pl-btn-primary"
                  disabled={saving === b.stem || !dirty(b) || over}
                  onClick={() => void save(b.stem)}
                >
                  {saving === b.stem ? "Saving…" : "Save"}
                </button>
              </div>
            </header>

            {open === b.stem ? (
              <div className="pl-ai">
                <p className="pl-ai-lede">
                  Paste the client&rsquo;s own pages &mdash; their site, a service page, a news
                  piece, a listing &mdash; and say what the direction should be. The pages are
                  read on the server and the brief comes back as markdown, into the box below,
                  unsaved.
                </p>

                <label className="pl-ai-field">
                  <span>
                    Links, one per line
                    <small>
                      {links.length
                        ? ` · ${links.length} of ${MAX_LINKS}`
                        : ` · up to ${MAX_LINKS}`}
                    </small>
                  </span>
                  <textarea
                    className="pl-ai-links"
                    spellCheck={false}
                    rows={3}
                    value={pasted[b.stem] ?? ""}
                    placeholder={"https://example.com/about\nhttps://example.com/services"}
                    onChange={(e) => setPasted((p) => ({ ...p, [b.stem]: e.target.value }))}
                  />
                </label>

                <label className="pl-ai-field">
                  <span>What the brief should do</span>
                  <textarea
                    className="pl-ai-note"
                    rows={3}
                    value={note[b.stem] ?? ""}
                    placeholder={
                      "Lead on the knee replacement line. The reader is 55+ in Pune, deciding " +
                      "whether surgery is worth it. Keep the frames photographic, no stock smiles."
                    }
                    onChange={(e) => setNote((n) => ({ ...n, [b.stem]: e.target.value }))}
                  />
                </label>

                <div className="pl-ai-go">
                  <button
                    type="button"
                    className="pl-btn pl-btn-primary"
                    disabled={busy || (links.length === 0 && !(note[b.stem] ?? "").trim())}
                    onClick={() => void compose(b.stem, "write")}
                  >
                    {busy ? "Reading and writing…" : text.trim() ? "Write a new brief" : "Write the brief"}
                  </button>
                  <button
                    type="button"
                    className="pl-btn pl-btn-secondary"
                    disabled={busy || !text.trim()}
                    onClick={() => void compose(b.stem, "revise")}
                    title="Rewrites the brief in the box, following the note above"
                  >
                    Edit what&rsquo;s here
                  </button>
                  {before[b.stem] !== undefined && before[b.stem] !== text ? (
                    <button
                      type="button"
                      className="pl-link"
                      onClick={() => setDraft((d) => ({ ...d, [b.stem]: before[b.stem] ?? "" }))}
                    >
                      Undo the AI edit
                    </button>
                  ) : null}
                  <small>Nothing is saved until you press Save.</small>
                </div>

                {card ? (
                  <div className="pl-ai-read">
                    <b>
                      {card.mode === "revise" ? "Edited" : "Written"}
                      {read.length ? ` from ${read.length} page${read.length === 1 ? "" : "s"}` : ""}
                      {card.costUsd ? ` · $${card.costUsd.toFixed(2)}` : ""}
                    </b>
                    <ul>
                      {read.map((p) => (
                        <li key={p.url}>
                          <span className="pl-ai-ok">read</span> {p.title}
                          <small>
                            {" "}
                            {p.url}
                            {p.chars ? ` · ${p.chars.toLocaleString()} characters` : ""}
                          </small>
                        </li>
                      ))}
                      {missed.map((p) => (
                        <li key={p.url}>
                          <span className="pl-ai-no">skipped</span> {p.url}
                          <small> {p.error}</small>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : null}

            <textarea
              className="pl-brief-box"
              spellCheck={false}
              value={text}
              placeholder="Who the work is for, which problems to lead on, what to ask the reader to do."
              onChange={(e) => setDraft((d) => ({ ...d, [b.stem]: e.target.value }))}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                  e.preventDefault();
                  if (dirty(b) && !over) void save(b.stem);
                }
              }}
            />

            {b.feedback.trim() ? (
              <details className="pl-brief-feedback">
                <summary>What the client has sent back</summary>
                <pre>{b.feedback}</pre>
              </details>
            ) : null}
          </section>
        );
      })}

      {fault ? <p className="pl-bad">{fault}</p> : null}
      {said ? <p className="pl-hint">{said}</p> : null}
    </div>
  );
}
