"use client";

import { withBase } from "@/base-path.ts";
import { useEffect, useState } from "react";
import Link from "next/link";
import { authedFetch } from "@/auth/client.ts";
import type { RunStatus } from "@/lite/run.ts";
import type { LiteCampaign, LiteCreative, Quality } from "@/lite/pipeline.ts";
import type { TweakRecord } from "@/lite/tweak.ts";
import { inrAt, inrWithUsd } from "@/lite/money.ts";

/**
 * The longest thing a frame says, for the places that need one line to stand
 * for it — a lightbox label, an alt attribute. Written out here rather than
 * imported from `pipeline.ts`: this file runs in the browser, and that module
 * reaches sharp, which does not.
 */
function dominantLine(c: LiteCreative): string {
  return (c.words ?? [])
    .map((w) => w.text.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)[0] ?? "";
}

type Cost = { total: number; claude: number; image: number; renders: number };

type Snapshot = {
  status: RunStatus | null;
  campaign: LiteCampaign | null;
  images: string[];
  /** Changes asked for on single frames, oldest first. */
  tweaks: TweakRecord[];
  cost: Cost;
};

const WORKING = ["queued", "extracting", "thinking", "rendering"];

/**
 * The review board.
 *
 * Built around one idea: a creative exists before its picture does. Every frame
 * is drawn here at its true proportion from the moment the thinking lands, with
 * the "cover the words" read inside it — which is the thing worth judging
 * before paying for pixels. When a render arrives it fills the same box, at the
 * same size, in the same place, so approving a set and then looking at it are
 * the same screen rather than two.
 *
 * It polls while the run is working. The run is in another process and may
 * outlive this tab, so the page asks the disk rather than holding a connection
 * open.
 */
export default function RunView(props: {
  runId: string;
  initial: Snapshot;
  qualityCost: Record<Quality, number>;
  budget: number;
  /** What one reference adds to a frame. */
  referenceCost: number;
  /** How many pictures a draw would attach, the standing look included. */
  attached: number;
  /** Rupees to the dollar, read on the server and handed down. */
  rate: number;
  /** How long a change note may be, from the module that enforces it. */
  noteLimit: number;
}) {
  const { runId } = props;
  const [snap, setSnap] = useState<Snapshot>(props.initial);
  const [quality, setQuality] = useState<Quality>(
    props.initial.status?.request.quality ?? "high",
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [offerAgain, setOfferAgain] = useState(false);
  const [said, setSaid] = useState<Record<string, "good" | "bad">>({});
  // Bumped after re-placing the mark, so the browser fetches the new pixels
  // rather than the ones it already has under the same filename.
  const [stamp, setStamp] = useState(0);
  /** The frame open full screen, by id, or null for the board. */
  const [zoom, setZoom] = useState<string | null>(null);

  const status = snap.status;
  const campaign = snap.campaign;
  const working = status ? WORKING.includes(status.phase) : false;

  useEffect(() => {
    if (!working) return;
    let alive = true;
    const tick = async () => {
      const res = await authedFetch(`/api/runs/${runId}`, { cache: "no-store" });
      if (!alive) return;
      if (res.ok) setSnap((await res.json()) as Snapshot);
      if (alive) timer = setTimeout(() => void tick(), 1500);
    };
    let timer = setTimeout(() => void tick(), 1500);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [runId, working]);

  // What this run was handed, read back off its own request so a draw tomorrow
  // is visibly the same set of pictures as the ideas were written with.
  const used = (status?.request.references ?? []).map((handle) => {
    const at = handle.indexOf(":");
    const source = handle.slice(at + 1);
    return {
      handle,
      role: handle.slice(0, at),
      label: source.replace(/^brand\//, "").replace(/^run\/[^/]+\//, ""),
    };
  });

  const creatives = campaign?.creatives ?? [];
  const each =
    (props.qualityCost[quality] ?? 0.05) + props.attached * props.referenceCost;
  const toDraw = creatives.length * each;
  /** Every price on this page goes through here, at the server's rate. */
  const money = (usd: number) => inrAt(usd, props.rate);
  const drawn = new Set(snap.images);
  const nothingDrawn = creatives.length > 0 && drawn.size === 0;
  /** The stamp is part of it, so a re-placed mark is the picture that opens. */
  const srcFor = (id: string) => withBase(`/api/runs/${runId}/images/${id}.png?v=${stamp}`);

  // The frames that have a picture, in board order: what the arrow keys walk
  // inside the lightbox, so stepping never lands on an empty frame.
  const openable = creatives.filter((c) => drawn.has(c.id));
  const at = zoom ? openable.findIndex((c) => c.id === zoom) : -1;
  const shown = at >= 0 ? openable[at] : undefined;

  function step(by: number) {
    if (at < 0 || openable.length === 0) return;
    const next = openable[(at + by + openable.length) % openable.length];
    if (next) setZoom(next.id);
  }

  async function draw(again = false) {
    setBusy("draw");
    setProblem(null);
    const res = await authedFetch(`/api/runs/${runId}/render`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ quality, again }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    setBusy(null);
    if (res.ok) {
      setOfferAgain(false);
      setSnap((s) => ({
        ...s,
        status: s.status
          ? { ...s.status, phase: "rendering", detail: "starting the renders" }
          : s.status,
      }));
      return;
    }
    setProblem(data.error ?? "The renders would not start.");
    setOfferAgain(res.status === 409);
  }

  /**
   * What one change to a drawn frame costs: an edit at the run's quality, plus
   * the frame itself going in as image input, which is priced as a reference.
   */
  const perTweak = (props.qualityCost[quality] ?? 0.05) + props.referenceCost;

  /** Re-read the run after something changed one frame: cost, log and all. */
  async function refresh() {
    const res = await authedFetch(`/api/runs/${runId}`, { cache: "no-store" });
    if (res.ok) setSnap((await res.json()) as Snapshot);
  }

  /**
   * One change to one frame, awaited.
   *
   * The sentence comes back rather than being set here, because the frame that
   * was asked to change is where the answer belongs — a board of six frames
   * with one message at the top does not say which one refused.
   */
  async function tweak(slug: string, note: string): Promise<string | null> {
    const res = await authedFetch(`/api/runs/${runId}/tweak`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug, note, quality }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) return data.error ?? "The change did not go through.";
    await refresh();
    setStamp((n) => n + 1);
    return null;
  }

  async function undo(slug: string): Promise<string | null> {
    const res = await authedFetch(
      `/api/runs/${runId}/tweak?slug=${encodeURIComponent(slug)}`,
      { method: "DELETE" },
    );
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) return data.error ?? "Nothing was put back.";
    await refresh();
    setStamp((n) => n + 1);
    return null;
  }

  async function replace() {
    setBusy("replace");
    setProblem(null);
    const res = await authedFetch(`/api/runs/${runId}/recompose`, { method: "POST" });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    setBusy(null);
    if (res.ok) setStamp((s) => s + 1);
    else setProblem(data.error ?? "Nothing was re-placed.");
  }

  async function say(slug: string, verdict: "good" | "bad") {
    const note = (
      document.getElementById(`note-${slug}`) as HTMLInputElement | null
    )?.value;
    setSaid((s) => ({ ...s, [slug]: verdict }));
    await authedFetch(`/api/runs/${runId}/mark`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug, verdict, note }),
    });
  }

  return (
    <main className="shell shell-narrow">
      <Link href="/studio" className="backlink">
        <span aria-hidden="true">←</span> Back to the studio
      </Link>

      <header className="run-head">
        <h1 className="tagline">
          {campaign?.tagline ?? status?.request.source ?? runId}
        </h1>
        {campaign ? <p className="big-idea">{campaign.bigIdea}</p> : null}
        <div className="facts">
          <span>
            <b>{campaign?.brand.name ?? status?.request.stem}</b>
          </span>
          <span>{status?.request.source}</span>
          <span>{status?.request.mode} register</span>
          <span>
            {creatives.length > 0
              ? `${drawn.size} of ${creatives.length} drawn`
              : "nothing yet"}
          </span>
          <span title="what the providers billed, in dollars">
            {inrWithUsd(snap.cost.total, props.rate)} spent
          </span>
        </div>

        {used.length > 0 ? (
          <ul className="used">
            {used.map((u) => (
              <li key={u.handle} data-role={u.role}>
                {u.role === "frame" ? "in frame" : "look"} · {u.label}
              </li>
            ))}
          </ul>
        ) : null}

        {/* The direction these frames are drawn to, read back off the request.
            Worth showing on a run that has not been drawn yet: it rides on
            every prompt below, and the prompts do not say so themselves. */}
        {status?.request.artNote ? (
          <p className="art-note">
            <span className="art-note-label">Art direction</span>
            {status.request.artNote}
          </p>
        ) : null}
      </header>

      <div
        className={
          status?.phase === "done"
            ? "progress progress-done"
            : status?.phase === "failed"
              ? "progress progress-failed"
              : "progress"
        }
      >
        <span className="pulse" />
        <span>{status?.detail ?? "made before runs kept a status"}</span>
        <span className="spend">
          {snap.cost.renders > 0
            ? `${snap.cost.renders} renders · ${money(snap.cost.image)} of pictures · ${money(snap.cost.claude)} of thinking`
            : `${money(snap.cost.claude)} of thinking`}
        </span>
      </div>

      {status?.error ? (
        <div className="alarm">{status.error}</div>
      ) : null}
      {status?.budgetNote ? (
        <div className="alarm">
          {status.budgetNote} The ideas below are paid for and kept — drawing
          them later is the cheaper half of the decision.
        </div>
      ) : null}
      {problem ? (
        <div className="alarm">
          {problem}
          {offerAgain ? (
            <div>
              <button
                type="button"
                className="quiet"
                disabled={busy !== null}
                onClick={() => void draw(true)}
              >
                Draw them again anyway (~{money(toDraw)})
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      {(status?.notes ?? []).length > 0 ? (
        <ul className="gaps" style={{ marginTop: 18 }}>
          {status?.notes.map((n, i) => (
            <li key={i} style={{ color: "var(--dim)" }}>
              {n}
            </li>
          ))}
        </ul>
      ) : null}

      {campaign && !working ? (
        <div className="bar">
          {nothingDrawn ? (
            <>
              <button
                type="button"
                disabled={busy !== null || toDraw + snap.cost.total > props.budget}
                onClick={() => void draw()}
              >
                {busy === "draw"
                  ? "Starting the renders"
                  : `Draw ${creatives.length === 1 ? "this frame" : `these ${creatives.length} frames`} (~${money(toDraw)})`}
              </button>
              <label className="field">
                <span style={{ marginBottom: 2 }}>Quality</span>
                <select
                  value={quality}
                  onChange={(e) => setQuality(e.currentTarget.value as Quality)}
                >
                  {Object.entries(props.qualityCost).map(([q, price]) => (
                    <option key={q} value={q}>
                      {q} — {money(price)} a frame
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : (
            <button
              type="button"
              className="quiet"
              disabled={busy !== null}
              onClick={() => void replace()}
            >
              {busy === "replace"
                ? "Re-placing"
                : "Re-place the brand mark (free)"}
            </button>
          )}
          <a href={withBase(`/api/runs/${runId}/campaign`)} className="note">
            Download the document
          </a>
        </div>
      ) : null}

      {campaign ? (
        <>
          {campaign.rejected.length > 0 ? (
            <section className="block">
              <h2 className="block-title">Thrown away first</h2>
              <p className="block-note">
                The obvious pictures for this category, named so that none of
                them could come back as a creative.
              </p>
              <ul className="refused">
                {campaign.rejected.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </section>
          ) : null}

          {campaign.gaps.length > 0 ? (
            <section className="block">
              <h2 className="block-title">Not in the document</h2>
              <p className="block-note">
                Answer any of these in the brief and the next set is better for
                it.
              </p>
              <ul className="gaps">
                {campaign.gaps.map((g, i) => (
                  <li key={i}>{g}</li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="block">
            <h2 className="block-title">
              {creatives.length} {creatives.length === 1 ? "frame" : "frames"}
            </h2>
            <p className="block-note">
              Every word in a frame is drawn by the image model, so the copy
              below is both the spec and the thing to check the picture against.
            </p>
            {creatives.map((c) => (
              <Creative
                key={c.id}
                creative={c}
                src={drawn.has(c.id) ? srcFor(c.id) : null}
                said={said[c.id]}
                onSay={say}
                onOpen={() => setZoom(c.id)}
                tweaks={snap.tweaks.filter((t) => t.slug === c.id)}
                price={money(perTweak)}
                noteLimit={props.noteLimit}
                onTweak={tweak}
                onUndo={undo}
              />
            ))}
          </section>
        </>
      ) : (
        <p className="empty" style={{ marginTop: 28 }}>
          {working
            ? "The ideas are being written. They land here together, one Claude call for the set."
            : "This run has no campaign on disk."}
        </p>
      )}

      {shown ? (
        <Lightbox
          creative={shown}
          src={srcFor(shown.id)}
          index={at}
          count={openable.length}
          onClose={() => setZoom(null)}
          onStep={step}
        />
      ) : null}
    </main>
  );
}

function Creative(props: {
  creative: LiteCreative;
  src: string | null;
  said?: "good" | "bad";
  onSay: (slug: string, verdict: "good" | "bad") => Promise<void>;
  /** Open this frame full screen. */
  onOpen: () => void;
  /** The changes already made to this frame, oldest first. */
  tweaks: TweakRecord[];
  /** What one more change costs, in rupees, already formatted. */
  price: string;
  noteLimit: number;
  onTweak: (slug: string, note: string) => Promise<string | null>;
  onUndo: (slug: string) => Promise<string | null>;
}) {
  const c = props.creative;

  // The change box, per frame: open only when asked for, because a textarea
  // under every frame reads as something that needs filling in.
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const [working, setWorking] = useState<"change" | "undo" | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);

  async function send() {
    setWorking("change");
    setWrong(null);
    const failed = await props.onTweak(c.id, note);
    setWorking(null);
    if (failed) {
      setWrong(failed);
      return;
    }
    setNote("");
    setAsking(false);
  }

  async function putBack() {
    setWorking("undo");
    setWrong(null);
    const failed = await props.onUndo(c.id);
    setWorking(null);
    if (failed) setWrong(failed);
  }

  return (
    <article className="creative">
      <div>
        {/* The frame holds its proportion whether or not there is a picture in
            it: shape is part of the idea, and a 9:16 is not a 1:1. */}
        <div
          className={props.src ? "frame" : "frame frame-empty"}
          style={{ aspectRatio: c.aspect.replace(":", " / ") }}
        >
          {props.src ? (
            // The board crops every frame to one width so the set can be
            // compared; the words the model drew are often what the crop cuts.
            // So the picture is a button, and it opens uncropped.
            <button
              type="button"
              className="frame-open"
              onClick={props.onOpen}
              title="See the whole frame, full screen"
              aria-label={`Open ${c.id} full screen`}
            >
              <img src={props.src} alt={`${c.id}: ${dominantLine(c)}`} />
            </button>
          ) : (
            <>
              <span className="frame-subject">{c.subject}</span>
              <p className="frame-read">{c.withoutType}</p>
            </>
          )}
        </div>
        <div className="frame-caption">
          <span>{c.aspect}</span>
          <span>
            {props.src
              ? props.tweaks.length > 0
                ? `v${props.tweaks[props.tweaks.length - 1]?.version ?? 1} · click to open`
                : "drawn · click to open"
              : "not drawn"}
          </span>
        </div>

        {/* Changing one thing about a frame that is otherwise right. The edit
            goes to the bare render and the mark is composited back on, so a
            correction never costs the whole set — and never has the model
            redraw the logo. */}
        {props.src ? (
          <div className="tweak">
            {props.tweaks.length > 0 ? (
              <ol className="tweak-log">
                {props.tweaks.map((t, i) => (
                  <li key={`${t.at}-${i}`}>
                    <span className="tweak-ver">v{t.version}</span> {t.note}
                  </li>
                ))}
              </ol>
            ) : null}

            {asking ? (
              <>
                <textarea
                  className="tweak-note"
                  rows={2}
                  maxLength={props.noteLimit}
                  value={note}
                  disabled={working !== null}
                  placeholder={
                    "One thing to change, named plainly: a word spelled wrong, " +
                    "the light behind the type, an object that should not be there."
                  }
                  onChange={(e) => setNote(e.currentTarget.value)}
                />
                <div className="tweak-foot">
                  <button
                    type="button"
                    className="tiny"
                    disabled={working !== null || note.trim().length === 0}
                    onClick={() => void send()}
                  >
                    {working === "change"
                      ? "Drawing the change"
                      : `Make the change (~${props.price})`}
                  </button>
                  <button
                    type="button"
                    className="tiny quiet"
                    disabled={working !== null}
                    onClick={() => {
                      setAsking(false);
                      setWrong(null);
                    }}
                  >
                    Leave it
                  </button>
                </div>
                <p className="note">
                  Everything you do not mention stays: the crop, the subject, the
                  words and where they sit. The brand mark comes off and goes
                  back on, so it is never redrawn.
                </p>
              </>
            ) : (
              <div className="tweak-foot">
                <button
                  type="button"
                  className="tiny"
                  disabled={working !== null}
                  onClick={() => setAsking(true)}
                >
                  Change something
                </button>
                {props.tweaks.length > 0 ? (
                  <button
                    type="button"
                    className="tiny quiet"
                    disabled={working !== null}
                    onClick={() => void putBack()}
                  >
                    {working === "undo"
                      ? "Putting it back"
                      : "Undo the last change (free)"}
                  </button>
                ) : null}
              </div>
            )}

            {wrong ? <p className="tweak-wrong">{wrong}</p> : null}
          </div>
        ) : null}
      </div>

      <div>
        <div className="creative-head">
          <span className="creative-id">{c.id}</span>
          <span
            className="swatch"
            style={{ background: c.accentHex }}
            title={c.accentHex}
          />
          <span className="choice-meta">{c.accentHex}</span>
        </div>
        <h3 className="treatment">{c.treatment}</h3>
        <p className="concept">{c.concept}</p>

        {/* Whatever type this frame carries, in the order it is read. There
            is no fixed set of lines, so the roles are the director's words. */}
        <div className="copy">
          {(c.words ?? []).length === 0 ? (
            <div className="copy-line">
              <span className="copy-role">type</span>
              <span className="copy-value">none — the picture carries it</span>
            </div>
          ) : (
            (c.words ?? []).map((w, i) => (
              <div className="copy-line" key={`${c.id}-w${i}`}>
                <span className="copy-role">{w.role}</span>
                <span className={i === 0 ? "copy-headline" : "copy-value"}>
                  {w.text}
                </span>
              </div>
            ))
          )}
          <div className="copy-line">
            <span className="copy-role">action · caption</span>
            <span className="copy-value">{c.cta}</span>
          </div>
        </div>

        <details>
          <summary>The caption, ready to paste</summary>
          <pre>{c.caption}</pre>
          <Copy text={c.caption} label="Copy the caption" />
        </details>

        <details>
          <summary>
            {props.src ? "The prompt this was drawn from" : "The prompt it will be drawn from"}
          </summary>
          <pre>{c.imagePrompt}</pre>
          <Copy text={c.imagePrompt} label="Copy the prompt" />
        </details>

        {props.said ? (
          <p
            className={
              props.said === "bad" ? "verdict-said said-bad" : "verdict-said"
            }
          >
            Filed as {props.said}. The next set for this brand reads it.
          </p>
        ) : (
          <div className="verdict">
            <input
              id={`note-${c.id}`}
              type="text"
              placeholder="Why, in a few words — this is what the next run learns from"
            />
            <button type="button" className="tiny" onClick={() => void props.onSay(c.id, "good")}>
              Keep
            </button>
            <button type="button" className="tiny" onClick={() => void props.onSay(c.id, "bad")}>
              Reject
            </button>
          </div>
        )}
      </div>
    </article>
  );
}

/**
 * One frame, as large as the window allows and at its own proportion.
 *
 * The board is for comparing a set; this is for judging one picture, which
 * mostly means reading the type the image model drew — the thing it is worst
 * at and the thing the board's crop hides. Nothing is fetched: it is the same
 * file the thumbnail already has, shown whole.
 *
 * The arrow keys walk the drawn frames, so checking the spelling across a set
 * does not mean going back to the board between every one.
 */
function Lightbox(props: {
  creative: LiteCreative;
  src: string;
  /** Position among the drawn frames, for the counter and the arrows. */
  index: number;
  count: number;
  onClose: () => void;
  onStep: (by: number) => void;
}) {
  const c = props.creative;

  // The keys are bound to the window rather than to the overlay: Escape has to
  // work whether or not anything inside has been focused yet.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") props.onClose();
      else if (e.key === "ArrowRight") props.onStep(1);
      else if (e.key === "ArrowLeft") props.onStep(-1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Held in its own effect with no dependencies, so stepping between frames
  // cannot re-run it and capture "hidden" as the value to put back on close.
  useEffect(() => {
    const prior = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prior;
    };
  }, []);

  return (
    <div
      className="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`${c.id} full screen`}
      onClick={props.onClose}
    >
      {/* The bar and the picture keep their clicks; the ground closes. */}
      <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
        <span className="lightbox-id">{c.id}</span>
        <span className="lightbox-line">{dominantLine(c)}</span>
        <span className="choice-meta">{c.aspect}</span>
        {props.count > 1 ? (
          <span className="lightbox-step">
            <button
              type="button"
              className="tiny"
              onClick={() => props.onStep(-1)}
              aria-label="The frame before"
            >
              ←
            </button>
            <span className="choice-meta">
              {props.index + 1} / {props.count}
            </span>
            <button
              type="button"
              className="tiny"
              onClick={() => props.onStep(1)}
              aria-label="The next frame"
            >
              →
            </button>
          </span>
        ) : null}
        <a href={props.src} target="_blank" rel="noreferrer" className="note">
          Open the file
        </a>
        <button type="button" className="tiny" onClick={props.onClose}>
          Close
        </button>
      </div>

      <div className="lightbox-shot" onClick={(e) => e.stopPropagation()}>
        <img src={props.src} alt={`${c.id}: ${dominantLine(c)}`} />
      </div>

      <p className="lightbox-foot" onClick={(e) => e.stopPropagation()}>
        Escape closes{props.count > 1 ? ", the arrow keys move" : ""}.
      </p>
    </div>
  );
}

function Copy(props: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="tiny"
      style={{ marginTop: 10 }}
      onClick={() => {
        void navigator.clipboard.writeText(props.text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1800);
        });
      }}
    >
      {done ? "Copied" : props.label}
    </button>
  );
}
