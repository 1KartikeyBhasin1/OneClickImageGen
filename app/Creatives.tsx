"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useBrandPlate } from "./brand-plate.ts";
import { withBase } from "@/base-path.ts";
import { authedFetch } from "@/auth/client.ts";
import { BRAND_SLOTS, MAX_REFS } from "@/plans/brand-slots.ts";

/**
 * A month's pictures, drawn from the plan's own four-line prompts.
 *
 * Two clicks, deliberately apart. "Write the prompts" is one Claude call that
 * reads the whole month and gives each asset three or four lines. "Draw" sends
 * one of those lines, character for character, to /plain — the bare route that
 * hands a prompt to the image model with nothing in between. Nothing here
 * rewrites a prompt on its way out; the textarea is there because judging a
 * prompt means changing a word and drawing again, not because anything
 * automatic edits it.
 *
 * The prompts stay short on purpose. The bench finding this branch rests on is
 * that four lines beat forty: the image model writes its own headline and lays
 * out the frame, and does both better when it is not told how. So the prompt
 * box is small and there is no "add detail" button.
 *
 * A reference picture is set once and rides along with every draw. The brand
 * plate is what turns four lines into something postable, and attaching it per
 * asset would be the only tedious part of a twelve-asset month.
 */

const MODELS = [
  { id: "gpt-image-2.6-sunburst", name: "Sunburst — the good one" },
  { id: "gpt-image-2.6-flare", name: "Flare — cheaper, for volume" },
] as const;

const SIZES = [
  { id: "1024x1536", name: "Portrait 1024×1536" },
  { id: "1024x1024", name: "Square 1024×1024" },
  { id: "1536x1024", name: "Landscape 1536×1024" },
] as const;

const QUALITIES = ["low", "medium", "high", "xhigh"] as const;


/** What one draw costs, near enough to warn with before spending twelve of them. */
const RUPEES_EACH = 4;

type Creative = {
  code: string;
  label: string;
  title: string;
  platform: string;
  visual: string;
  prompt: string | null;
  kept: boolean;
};

/** One draw, as it came back from /plain. */
type Shot = {
  url: string;
  file: string;
  seconds: number;
  costInr: number;
  quality: string;
  size: string;
  /** The instruction that produced it, when it came from Edit rather than Draw. */
  edit: string;
};

type Row = {
  busy: boolean;
  error: string;
  /** Newest first: a redraw keeps the one before it, for comparison. */
  shots: Shot[];
  keeping: boolean;
  /** The Edit box is open on this asset. */
  editing: boolean;
  instruction: string;
};

type Ref = {
  name: string;
  file: File;
  url: string;
  /** From the client's own brand folder, rather than dropped in here. */
  brand: boolean;
};

const EMPTY: Row = { busy: false, error: "", shots: [], keeping: false, editing: false, instruction: "" };

/**
 * Size a box to its own text, so no prompt is ever read half-hidden.
 *
 * scrollHeight leaves the borders out and these boxes are border-box, so the
 * borders go back on by hand or every prompt sits two pixels short.
 */
function fit(el: HTMLTextAreaElement): void {
  el.style.height = "auto";
  const border = el.offsetHeight - el.clientHeight;
  el.style.height = `${el.scrollHeight + border}px`;
}

export default function Creatives({
  client,
  clientName,
  month,
  label,
}: {
  client: string;
  clientName: string;
  month: string;
  label: string;
}) {
  const [list, setList] = useState<Creative[] | null>(null);
  const [prompts, setPrompts] = useState<Record<string, string>>({});
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [refs, setRefs] = useState<Ref[]>([]);
  const [model, setModel] = useState<string>(MODELS[0].id);
  const [size, setSize] = useState<string>(SIZES[0].id);
  const [quality, setQuality] = useState<string>("high");
  const [writing, setWriting] = useState(false);
  const [fault, setFault] = useState("");
  const [sweeping, setSweeping] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);
  const [picking, setPicking] = useState(false);
  const [adding, setAdding] = useState("");
  const stop = useRef(false);

  const api = `/api/plans/${client}/${month}/creatives`;

  const drawable = (list ?? []).filter((c) => c.prompt !== null);
  const quiet = (list ?? []).filter((c) => c.prompt === null);
  const undrawn = drawable.filter((c) => !rows[c.code]?.shots.length).length;
  /** Draws already kept against this month, reusable as a reference. */
  const keptHere = (list ?? []).filter((c) => c.kept);

  const row = (code: string): Row => rows[code] ?? EMPTY;
  const setRow = (code: string, patch: Partial<Row>) =>
    setRows((r) => ({ ...r, [code]: { ...(r[code] ?? EMPTY), ...patch } }));

  const take = useCallback((next: Creative[]) => {
    setList(next);
    // Seed the boxes once. A prompt the reviewer has edited is not overwritten
    // by a reread, only by Rewrite the prompts.
    setPrompts((p) => {
      const seeded = { ...p };
      for (const c of next) if (c.prompt && seeded[c.code] === undefined) seeded[c.code] = c.prompt;
      return seeded;
    });
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const res = await authedFetch(api);
        const body = await res.json();
        if (!alive) return;
        if (!res.ok) setFault(body?.error ?? "Could not read the plan.");
        else take(body.creatives as Creative[]);
      } catch {
        if (alive) setFault("Could not reach the server.");
      }
    })();
    return () => {
      alive = false;
    };
  }, [api, take]);

  // The half of the bargain the prompts depend on: see app/brand-plate.ts.
  // The hook owns the fetching and the object URLs; this only files what it
  // brings back in front of anything dropped by hand, because the brand's own
  // pictures are the ones that must survive /plain's reference cap.
  const studio = useBrandPlate(client, authedFetch, BRAND_SLOTS);
  useEffect(() => {
    if (studio.plate.length === 0) return;
    const brand: Ref[] = studio.plate.map((b) => ({ ...b, brand: true }));
    setRefs((r) => [...brand, ...r.filter((x) => !x.brand)].slice(0, MAX_REFS));
    return () => setRefs((r) => r.filter((x) => !x.brand));
  }, [studio.plate]);

  // Grow every prompt box to its text. Four lines is the shape, but a line
  // wraps differently at every width, and a prompt cut off mid-sentence is
  // the one thing this panel cannot afford to do.
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    for (const el of listRef.current?.querySelectorAll("textarea") ?? []) fit(el as HTMLTextAreaElement);
  }, [prompts, list]);

  // Revoke the thumbnails dropped in by hand. The brand plate's URLs belong
  // to useBrandPlate, which revokes its own.
  const live = useRef<Ref[]>([]);
  live.current = refs;
  useEffect(() => () => live.current.filter((r) => !r.brand).forEach((r) => URL.revokeObjectURL(r.url)), []);

  async function writeThePrompts() {
    setWriting(true);
    setFault("");
    try {
      const res = await authedFetch(api, { method: "POST" });
      const body = await res.json();
      if (!res.ok) setFault(body?.error ?? "The prompts could not be written.");
      else {
        // A rewrite replaces every box, including ones edited by hand.
        setPrompts({});
        take(body.creatives as Creative[]);
      }
    } catch {
      setFault("Could not reach the server.");
    } finally {
      setWriting(false);
    }
  }

  /**
   * Send one prompt to /plain exactly as it stands.
   *
   * `attach` carries the picture being edited, so Edit and Draw are the same
   * call with one more reference. Returns false on failure, which is what
   * stops a sweep.
   */
  async function send(code: string, prompt: string, attach?: Blob, note = ""): Promise<boolean> {
    if (!prompt.trim()) return false;
    setRow(code, { busy: true, error: "" });

    const form = new FormData();
    form.set("prompt", prompt.trim());
    form.set("model", model);
    form.set("size", size);
    form.set("quality", quality);
    form.set("web", "off");
    // The picture being edited goes first: it is the one the model should read
    // as the thing to change, and the brand plate fills the places left.
    if (attach) form.append("image", attach, `${code}.png`);
    for (const r of refs.slice(0, MAX_REFS - (attach ? 1 : 0))) form.append("image", r.file, r.name);

    try {
      // Straight to /plain, not through this app's API: no auth in the way, no
      // rewriting, nothing between the four lines and the image model.
      const res = await fetch(withBase("/plain/api/generate"), { method: "POST", body: form });
      const body = await res.json();
      if (!res.ok) {
        setRow(code, { busy: false, error: body?.error ?? "The image model refused that." });
        return false;
      }
      const shot: Shot = {
        url: withBase(`/plain/api/generate?file=${encodeURIComponent(body.file)}`),
        file: body.file,
        seconds: body.seconds,
        costInr: body.costInr,
        quality: body.quality,
        size: body.size,
        edit: note,
      };
      setRows((r) => {
        const was = r[code] ?? EMPTY;
        return { ...r, [code]: { ...was, busy: false, error: "", editing: false, instruction: "", shots: [shot, ...was.shots] } };
      });
      return true;
    } catch {
      setRow(code, { busy: false, error: "Could not reach /plain." });
      return false;
    }
  }

  const draw = (code: string) => send(code, prompts[code] ?? "");

  /**
   * Edit: the picture on screen goes back in as a reference, with what to
   * change and nothing else. A kept picture can be edited as readily as a
   * fresh draw — after a reload the kept one is the only one there.
   */
  async function edit(code: string) {
    const r = row(code);
    if (!r.instruction.trim()) return;
    const fresh = r.shots[0];
    const png = await (fresh ? fetch(fresh.url) : authedFetch(`${api}/${code}`))
      .then((x) => (x.ok ? x.blob() : null))
      .catch(() => null);
    if (!png) return setRow(code, { error: "Could not read that picture back." });
    await send(code, r.instruction, png, r.instruction.trim());
  }

  /** Keep the newest draw against this asset: it goes to the plan's own store. */
  async function keep(code: string) {
    const shot = row(code).shots[0];
    if (!shot) return;
    setRow(code, { keeping: true, error: "" });
    try {
      const png = await (await fetch(shot.url)).blob();
      const res = await authedFetch(`${api}/${code}`, {
        method: "PUT",
        headers: { "content-type": "image/png" },
        body: png,
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setRow(code, { keeping: false, error: body?.error ?? "Could not keep it." });
        return;
      }
      setList((l) => l?.map((c) => (c.code === code ? { ...c, kept: true } : c)) ?? l);
      setRow(code, { keeping: false });
    } catch {
      setRow(code, { keeping: false, error: "Could not keep it." });
    }
  }

  /** Throw this asset's pictures away: the draws on screen, and the kept one. */
  async function discard(code: string, wasKept: boolean) {
    if (wasKept) {
      await authedFetch(`${api}/${code}`, { method: "DELETE" }).catch(() => null);
      setList((l) => l?.map((c) => (c.code === code ? { ...c, kept: false } : c)) ?? l);
    }
    setRows((r) => ({ ...r, [code]: EMPTY }));
  }

  /**
   * Draw the whole month, one asset at a time. Sequential on purpose: a
   * failure then costs one picture rather than twelve, and the spend is
   * visible as it climbs.
   */
  async function drawAll() {
    setConfirmAll(false);
    setSweeping(true);
    stop.current = false;
    for (const c of drawable) {
      if (stop.current) break;
      if (!(prompts[c.code] ?? "").trim()) continue;
      if (rows[c.code]?.shots.length) continue;
      if (!(await draw(c.code))) break;
    }
    setSweeping(false);
  }

  /**
   * Attach something the app already has: a stored brand picture, or a draw
   * kept earlier this month.
   *
   * Worth its own path rather than asking people to find the file again. Both
   * live behind the signed API and not on anybody's disk — a logo uploaded on
   * the brief page was, until this, reachable only by downloading it first,
   * which is exactly the step the upload was meant to remove.
   */
  async function attach(name: string, path: string) {
    if (refs.length >= MAX_REFS) {
      return setFault(`${MAX_REFS} pictures ride along at most. Take one off first.`);
    }
    setFault("");
    setAdding(name);
    try {
      const res = await authedFetch(path);
      if (!res.ok) throw new Error(String(res.status));
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      setRefs((r) =>
        r.some((x) => x.name === name)
          ? r
          : [
              ...r,
              {
                name,
                file: new File([blob], `${name.replace(/[^\w.-]+/g, "-")}.png`, { type: blob.type }),
                url,
                brand: false,
              },
            ].slice(0, MAX_REFS),
      );
    } catch {
      setFault(`${name} could not be attached.`);
    } finally {
      setAdding("");
    }
  }

  function addRefs(files: File[]) {
    const pictures = files.filter((f) => f.type.startsWith("image/"));
    if (pictures.length === 0) return;
    setRefs((r) =>
      [...r, ...pictures.map((f) => ({ name: f.name, file: f, url: URL.createObjectURL(f), brand: false }))].slice(0, MAX_REFS),
    );
  }

  // Said once, shown in both states. It belongs on the write-the-prompts
  // screen as much as on the draw screen: with nothing in the studio the
  // writer is told so and writes differently, and whoever is about to pay for
  // a month of prompts should know that is what they are getting.
  const brandNote = studio.missing ? (
    <p className="pl-cr-warn">
      <strong>Nothing of this client’s brand is attached.</strong> {studio.said}
    </p>
  ) : studio.said ? (
    <p className="pl-hint pl-cr-said">{studio.said}</p>
  ) : null;

  if (fault && !list) return <p className="pl-bad">{fault}</p>;
  if (!list) return <p className="pl-hint">Reading the plan…</p>;

  if (drawable.length === 0) {
    return (
      <div className="pl-cr">
        <p className="pl-hint">
          This plan has no image prompts yet. Writing them is one Claude call that reads the whole
          month and gives each picture three or four lines — about seven cents for {clientName}.
          They are saved into the plan, so this is a one-off.
        </p>
        {brandNote}
        <div className="pl-panel-go">
          <button
            type="button"
            className="pl-btn pl-btn-primary"
            disabled={writing || studio.loading}
            onClick={() => void writeThePrompts()}
          >
            {writing
              ? "Writing the prompts…"
              : studio.loading
                ? "Checking the brand…"
                : `Write the prompts for ${label}`}
          </button>
        </div>
        {fault ? <p className="pl-bad">{fault}</p> : null}
      </div>
    );
  }

  return (
    <div className="pl-cr">
      <div className="pl-cr-bar">
        <div className="pl-cr-sets">
          <label>
            <span>Model</span>
            <select value={model} onChange={(e) => setModel(e.target.value)}>
              {MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Size</span>
            <select value={size} onChange={(e) => setSize(e.target.value)}>
              {SIZES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Quality</span>
            <select value={quality} onChange={(e) => setQuality(e.target.value)}>
              {QUALITIES.map((q) => (
                <option key={q} value={q}>
                  {q}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="pl-cr-plate">
          <span>
            Riding along · {refs.length} of {MAX_REFS}
          </span>
          <div
            className="pl-cr-refs"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              addRefs([...e.dataTransfer.files]);
            }}
          >
            {refs.map((r, i) => (
              <span key={r.url} className={`pl-cr-ref${r.brand ? " is-brand" : ""}`} title={r.name}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={r.url} alt="" />
                <button
                  type="button"
                  onClick={() => setRefs((x) => x.filter((_, j) => j !== i))}
                  aria-label={`Remove ${r.name}`}
                >
                  ×
                </button>
                <small>{r.name}</small>
              </span>
            ))}
            {refs.length < MAX_REFS ? (
              <button
                type="button"
                className={`pl-cr-add${picking ? " is-open" : ""}`}
                onClick={() => setPicking((p) => !p)}
              >
                {refs.length ? "+" : "Add a reference"}
              </button>
            ) : null}
          </div>
        </div>

        <div className="pl-cr-bar-go">
          <button type="button" className="pl-link" disabled={writing || sweeping} onClick={() => void writeThePrompts()}>
            {writing ? "Rewriting…" : "Rewrite the prompts"}
          </button>
          {sweeping ? (
            <button type="button" className="pl-btn pl-btn-ghost" onClick={() => (stop.current = true)}>
              Stop
            </button>
          ) : (
            <button
              type="button"
              className="pl-btn pl-btn-secondary"
              disabled={undrawn === 0 || studio.loading}
              onClick={() => setConfirmAll(true)}
            >
              {studio.loading ? "Fetching the brand…" : `Draw all${undrawn > 0 ? ` (${undrawn})` : ""}`}
            </button>
          )}
        </div>
      </div>

      {picking ? (
        <div className="pl-cr-pick">
          <div className="pl-cr-pick-head">
            <b>Add a reference</b>
            <span className="pl-cr-pick-room">
              {MAX_REFS - refs.length} slot{MAX_REFS - refs.length === 1 ? "" : "s"} left
            </span>
            <label className="pl-link">
              From my computer
              <input
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  addRefs([...(e.target.files ?? [])]);
                  e.target.value = "";
                  setPicking(false);
                }}
              />
            </label>
            <button type="button" className="pl-link" onClick={() => setPicking(false)}>
              Close
            </button>
          </div>

          <h4>{clientName}&rsquo;s brand pictures</h4>
          {studio.pictures.length === 0 ? (
            <p className="pl-hint">
              None stored. Add one on the <a href={withBase(`/plans/${client}/brief`)}>brief page</a>{" "}
              and it will be attached to every draw from then on.
            </p>
          ) : (
            <div className="pl-cr-pick-row">
              {studio.pictures.map((p) => (
                <button
                  key={p.name}
                  type="button"
                  className="pl-cr-pick-one"
                  disabled={Boolean(adding) || refs.some((r) => r.name === p.label)}
                  onClick={() =>
                    void attach(
                      p.label,
                      `/api/plans/${client}/brand?file=${encodeURIComponent(p.name)}`,
                    )
                  }
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={withBase(`/api/plans/${client}/brand?file=${encodeURIComponent(p.name)}`)} alt="" />
                  <small>{refs.some((r) => r.name === p.label) ? "attached" : p.label}</small>
                </button>
              ))}
            </div>
          )}

          <h4>Kept this month</h4>
          {keptHere.length === 0 ? (
            <p className="pl-hint">Nothing kept yet. A picture you keep below can be reused here.</p>
          ) : (
            <div className="pl-cr-pick-row">
              {keptHere.map((c) => (
                <button
                  key={c.code}
                  type="button"
                  className="pl-cr-pick-one is-code"
                  disabled={Boolean(adding) || refs.some((r) => r.name === c.code)}
                  onClick={() => void attach(c.code, `${api}/${c.code}`)}
                  title={c.title}
                >
                  {/* No thumbnail here on purpose. A kept picture is served
                      no-store — the key does not change when a different draw
                      is kept — so a 64px tile would re-download two megabytes,
                      and five of them queued ahead of the attach made picking
                      one take nine seconds. The picture itself is on this same
                      page, a few inches down. */}
                  <b>{c.code}</b>
                  <small>{refs.some((r) => r.name === c.code) ? "attached" : c.title}</small>
                </button>
              ))}
            </div>
          )}

          {adding ? <p className="pl-hint">Attaching {adding}…</p> : null}
        </div>
      ) : null}

      {brandNote}

      {confirmAll ? (
        <div className="pl-cr-confirm">
          <span>
            Draw {undrawn} picture{undrawn === 1 ? "" : "s"} for {clientName}? Roughly ₹
            {undrawn * RUPEES_EACH}, one after another. You can stop part-way.
            {studio.missing ? (
              <>
                {" "}
                <strong>
                  With no brand picture attached, all {undrawn} will carry an invented logo.
                </strong>
              </>
            ) : (
              ` Riding along: ${refs.map((r) => r.name).join(", ")}.`
            )}
          </span>
          <button type="button" className="pl-btn pl-btn-ghost" onClick={() => setConfirmAll(false)}>
            Cancel
          </button>
          <button type="button" className="pl-btn pl-btn-primary" onClick={() => void drawAll()}>
            Draw them
          </button>
        </div>
      ) : null}

      {fault ? <p className="pl-bad">{fault}</p> : null}

      <div className="pl-cr-list" ref={listRef}>
        {drawable.map((c) => {
          const r = row(c.code);
          const shot = r.shots[0];
          // A kept picture counts as showing: Edit and Delete act on whatever
          // is on screen, and only Keep needs a draw that is not yet saved.
          const showing = Boolean(shot) || c.kept;
          const chars = (prompts[c.code] ?? "").trim().length;
          return (
            <section key={c.code} className="pl-cr-item">
              <header>
                <span className="pl-cr-code">{c.code}</span>
                <b>{c.title}</b>
                <span className="pl-cr-chan">{c.platform}</span>
                {c.kept ? <span className="pl-cr-kept">Kept</span> : null}
              </header>

              <div className="pl-cr-body">
                <div className="pl-cr-say">
                  <label className="pl-cr-prompt">
                    <span>Sent to the image model as it stands — {chars} characters</span>
                    <textarea
                      rows={4}
                      value={prompts[c.code] ?? ""}
                      onChange={(e) => {
                        fit(e.target);
                        setPrompts((p) => ({ ...p, [c.code]: e.target.value }));
                      }}
                    />
                  </label>

                  {c.visual ? (
                    <details className="pl-cr-visual">
                      <summary>What the plan&rsquo;s VISUAL field says</summary>
                      <p>{c.visual}</p>
                    </details>
                  ) : null}

                  <div className="pl-cr-go">
                    <button
                      type="button"
                      className="pl-btn pl-btn-secondary"
                      disabled={r.busy || sweeping || chars === 0 || studio.loading}
                      onClick={() => void draw(c.code)}
                    >
                      {r.busy ? "Drawing…" : studio.loading ? "Wait…" : showing ? "Regenerate" : "Draw"}
                    </button>
                    {shot ? (
                      <button type="button" className="pl-btn pl-btn-primary" disabled={r.keeping || r.busy} onClick={() => void keep(c.code)}>
                        {r.keeping ? "Keeping…" : "Keep"}
                      </button>
                    ) : null}
                    {showing ? (
                      <button
                        type="button"
                        className={`pl-btn pl-btn-ghost${r.editing ? " is-on" : ""}`}
                        disabled={r.busy}
                        onClick={() => setRow(c.code, { editing: !r.editing })}
                      >
                        Edit this image
                      </button>
                    ) : null}
                    {showing ? (
                      <button type="button" className="pl-link pl-link-quiet" disabled={r.busy} onClick={() => void discard(c.code, c.kept)}>
                        Delete
                      </button>
                    ) : null}
                  </div>

                  {r.editing && showing ? (
                    <div className="pl-cr-edit">
                      <label htmlFor={`edit-${c.code}`}>What should change about this picture?</label>
                      <textarea
                        id={`edit-${c.code}`}
                        rows={2}
                        autoFocus
                        placeholder="Plain words, as you would say them: “drop the button along the bottom”, “make the headline Hindi”, “take the stethoscope out”."
                        value={r.instruction}
                        onChange={(e) => setRow(c.code, { instruction: e.target.value })}
                      />
                      <div className="pl-panel-go">
                        <span className="pl-hint">
                          The picture goes back to the image model as a reference, with this instruction
                          and nothing else.
                        </span>
                        <button type="button" className="pl-btn pl-btn-ghost" onClick={() => setRow(c.code, { editing: false })}>
                          Cancel
                        </button>
                        <button type="button" className="pl-btn pl-btn-primary" disabled={r.busy || !r.instruction.trim()} onClick={() => void edit(c.code)}>
                          {r.busy ? "Redrawing…" : "Redraw it"}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {r.error ? <p className="pl-bad">{r.error}</p> : null}
                </div>

                <div className="pl-cr-frame">
                  {shot ? (
                    <figure className="pl-cr-shot">
                      {/* The frame is capped in CSS so a portrait does not tower
                          over its own prompt; this link is full size. */}
                      <a href={shot.url} target="_blank" rel="noreferrer">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={shot.url} alt={`${c.code}: ${c.title}`} />
                      </a>
                      <figcaption>
                        {shot.seconds.toFixed(1)}s · ₹{shot.costInr.toFixed(2)} · {shot.size} · {shot.quality}
                        {refs.length ? ` · ${refs.length} reference${refs.length === 1 ? "" : "s"}` : ""}
                        {shot.edit ? ` · edited: “${shot.edit}”` : ""}
                      </figcaption>
                    </figure>
                  ) : c.kept ? (
                    <figure className="pl-cr-shot">
                      <a href={withBase(`${api}/${c.code}`)} target="_blank" rel="noreferrer">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={withBase(`${api}/${c.code}`)} alt={`${c.code}: ${c.title}`} />
                      </a>
                      <figcaption>Kept earlier. Draw again to replace it.</figcaption>
                    </figure>
                  ) : null}

                  {r.shots.length > 1 ? (
                    <div className="pl-cr-earlier">
                      {r.shots.slice(1).map((s) => (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img key={s.file} src={s.url} alt="" title={`${s.seconds.toFixed(1)}s · ₹${s.costInr.toFixed(2)}`} />
                      ))}
                    </div>
                  ) : null}
                  {!showing && r.shots.length === 0 ? (
                    <p className="pl-cr-blank">{r.busy ? "Drawing…" : "Nothing drawn yet"}</p>
                  ) : null}
                </div>
              </div>
            </section>
          );
        })}
      </div>

      {quiet.length > 0 ? (
        <p className="pl-hint pl-cr-quiet">
          No picture of their own: {quiet.map((c) => c.code).join(", ")} — blogs, website work and
          posts that reuse another asset&rsquo;s image.
        </p>
      ) : null}
    </div>
  );
}
