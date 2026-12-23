"use client";

import { withBase } from "@/base-path.ts";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { authedFetch, isAuthStop } from "@/auth/client.ts";
import type { Register } from "@/lite/house.ts";
import type { Document } from "@/lite/documents.ts";
import type { Quality } from "@/lite/pipeline.ts";
import { inrAt } from "@/lite/money.ts";
import type {
  ReferenceCard,
  ReferenceLibrary,
  ReferenceRole,
} from "@/lite/references.ts";
import type { Brief } from "@/lite/brief.ts";
import { when } from "./when.ts";

/**
 * The order form.
 *
 * The one decision this screen exists to make clear is the last one: ideas, or
 * ideas and pictures. The thinking costs about two cents and the pictures cost
 * twenty times that, so both are priced, side by side, with the arithmetic done
 * live as the count, the quality and the references change. Nothing here hides
 * a spend behind a default.
 *
 * Prices arrive as props, in dollars, and are shown in rupees: both providers
 * bill in dollars, so that is what the arithmetic is done in and what the
 * ledger keeps. `LITE_BUDGET_USD` and `USD_INR_RATE` are both server variables,
 * so a client component that read them itself would quietly show everyone a
 * budget of $1 at a rate nobody set.
 */

/** An upload waiting to go with the run, previewed from the browser's own copy. */
type Pending = {
  id: string;
  file: File;
  role: ReferenceRole;
  preview: string;
};

export default function NewRun(props: {
  registers: Register[];
  documents: Document[];
  qualityCost: Record<Quality, number>;
  thinking: number;
  budget: number;
  /** What one reference adds to a frame, and to the thinking. */
  referenceCost: number;
  referenceThinking: number;
  /** Rupees to the dollar, read on the server and handed down. */
  rate: number;
  /** How long the art note may be, from the pipeline that appends it. */
  artLimit: number;
}) {
  const router = useRouter();
  const first = props.documents[0];
  const [doc, setDoc] = useState<string>(first?.name ?? "");
  const [upload, setUpload] = useState<File | null>(null);
  const [register, setRegister] = useState<string>(
    props.registers[0]?.name ?? "",
  );
  const [count, setCount] = useState(2);
  const [steer, setSteer] = useState("");
  const [artNote, setArtNote] = useState("");
  const [draw, setDraw] = useState(false);
  const [quality, setQuality] = useState<Quality>("high");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clash, setClash] = useState<string | null>(null);
  const fileField = useRef<HTMLInputElement>(null);

  // ── the pictures ──────────────────────────────────────────────────────────
  const [library, setLibrary] = useState<ReferenceLibrary | null>(null);
  /** Source → the role it was picked in. One source, one job. */
  const [picked, setPicked] = useState<Record<string, ReferenceRole>>({});
  const [pending, setPending] = useState<Pending[]>([]);
  const lookField = useRef<HTMLInputElement>(null);
  const frameField = useRef<HTMLInputElement>(null);

  // ── the brief ────────────────────────────────────────────────────
  /** Whose brief is open, if any: a document name. */
  const [briefFor, setBriefFor] = useState<string | null>(null);
  const [brief, setBrief] = useState<Brief | null>(null);
  /**
   * Edits not yet saved, kept per document.
   *
   * So that closing the panel is never the thing that loses a paragraph: the
   * draft is still there when it is opened again, and only a save or a reload
   * clears it.
   */
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [briefBusy, setBriefBusy] = useState<"loading" | "saving" | null>(null);
  const [briefError, setBriefError] = useState<string | null>(null);

  useEffect(() => {
    if (!briefFor) return;
    let alive = true;
    setBriefBusy("loading");
    setBriefError(null);
    void authedFetch(`/api/brief?document=${encodeURIComponent(briefFor)}`)
      .then((r) => (r.ok ? (r.json() as Promise<Brief>) : null))
      .catch((err: unknown) => {
        // Signed out: the browser is already leaving, so say nothing.
        if (isAuthStop(err)) alive = false;
        return null;
      })
      .then((b) => {
        if (!alive) return;
        setBriefBusy(null);
        if (b) setBrief(b);
        else setBriefError("That brief could not be read.");
      });
    return () => {
      alive = false;
    };
  }, [briefFor]);

  // The library belongs to the document, because the document's name is the
  // brand: pick a different one and these are somebody else's pictures.
  useEffect(() => {
    if (upload || !doc) {
      setLibrary(null);
      setPicked({});
      return;
    }
    let alive = true;
    setPicked({});
    void authedFetch(`/api/references?document=${encodeURIComponent(doc)}`)
      .then((r) => (r.ok ? (r.json() as Promise<ReferenceLibrary>) : null))
      .catch((err: unknown) => {
        if (isAuthStop(err)) alive = false;
        return null;
      })
      .then((lib) => {
        if (alive) setLibrary(lib);
      });
    return () => {
      alive = false;
    };
  }, [doc, upload]);

  function toggle(source: string, role: ReferenceRole) {
    setPicked((prior) => {
      const next = { ...prior };
      if (next[source] === role) delete next[source];
      else next[source] = role;
      return next;
    });
  }

  function addPending(files: FileList | null, role: ReferenceRole) {
    if (!files) return;
    setPending((prior) => [
      ...prior,
      ...Array.from(files).map((file) => ({
        id: `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        role,
        preview: URL.createObjectURL(file),
      })),
    ]);
  }

  function dropPending(id: string) {
    setPending((prior) => {
      const gone = prior.find((p) => p.id === id);
      if (gone) URL.revokeObjectURL(gone.preview);
      return prior.filter((p) => p.id !== id);
    });
  }

  const chosen = Object.entries(picked);
  // The standing look reference and this brand's cast are both applied whether
  // or not anything is picked here, so both are counted: the price of a frame
  // starts as high as the brand's own standing attachments.
  const attached =
    chosen.length +
    pending.length +
    (library?.standingLook ? 1 : 0) +
    (library?.standingCast ? 1 : 0);
  const inFrame =
    chosen.filter(([, role]) => role === "frame").length +
    pending.filter((p) => p.role === "frame").length;

  const each =
    (props.qualityCost[quality] ?? 0.05) + attached * props.referenceCost;
  const thinking = props.thinking + attached * props.referenceThinking;
  const estimate = thinking + (draw ? count * each : 0);
  const tooMuch = draw && estimate > props.budget;
  const source = upload ? upload.name : doc;
  const tooMany = chosen.length + pending.length > 6;
  /** Every price on this screen goes through here, at the server's rate. */
  const money = (usd: number) => inrAt(usd, props.rate);

  const briefDoc = props.documents.find((d) => d.name === briefFor) ?? null;
  const onDisk = brief?.document === briefFor ? brief : null;
  const briefBody = drafts[briefFor ?? ""] ?? onDisk?.text ?? "";
  const briefDirty = onDisk !== null && briefBody !== onDisk.text;

  /**
   * Write the brief back, or clear it.
   *
   * The picker's "has a brief" is server-rendered, so a save asks the page to
   * re-read it rather than patching the list in place — the list is a fact about
   * a folder, and the folder just changed.
   */
  async function saveBrief() {
    if (!briefFor) return;
    setBriefBusy("saving");
    setBriefError(null);
    try {
      const res = await authedFetch("/api/brief", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ document: briefFor, text: briefBody }),
      });
      const body = (await res.json()) as Brief & { error?: string };
      if (!res.ok) throw new Error(body.error ?? "The brief would not save.");
      setBrief(body);
      setDrafts((prior) => {
        const next = { ...prior };
        delete next[briefFor];
        return next;
      });
      router.refresh();
    } catch (err) {
      if (isAuthStop(err)) return;
      setBriefError(err instanceof Error ? err.message : String(err));
    } finally {
      setBriefBusy(null);
    }
  }

  async function start(replace = false) {
    if (!source) {
      setError("Choose a document, or upload one.");
      return;
    }
    setBusy(true);
    setError(null);
    setClash(null);

    const body = new FormData();
    if (upload) body.set("upload", upload);
    else body.set("document", doc);
    if (replace) body.set("replace", "1");
    body.set("mode", register);
    body.set("count", String(count));
    body.set("quality", quality);
    body.set("ideasOnly", draw ? "0" : "1");
    if (steer.trim()) body.set("steer", steer.trim());
    if (artNote.trim()) body.set("artNote", artNote.trim());
    for (const [src, role] of chosen) body.append("references", `${role}:${src}`);
    // Kept in this client's reference folder on the way through, so the next
    // run for this brand is offered them without another upload.
    for (const p of pending) body.append(`${p.role}Upload`, p.file);

    const res = await authedFetch("/api/runs", { method: "POST", body });
    const data = (await res.json().catch(() => ({}))) as {
      runId?: string;
      error?: string;
      conflict?: string;
    };

    if (res.ok && data.runId) {
      router.push(`/runs/${data.runId}`);
      return;
    }
    setBusy(false);
    if (res.status === 409 && data.conflict) setClash(data.conflict);
    else setError(data.error ?? "The run would not start.");
  }

  function tiles(cards: ReferenceCard[]) {
    return (
      <div className="tiles">
        {cards.map((c) => (
          <figure
            key={c.source}
            className="tile"
            data-role={picked[c.source] ?? "none"}
          >
            {/* The brand folder and the runs folder both sit outside public/,
                so these come through a route that checks what it is opening. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={withBase(`/api/references/thumb?document=${encodeURIComponent(doc)}&source=${encodeURIComponent(c.source)}`)}
              alt={c.label}
              loading="lazy"
            />
            <figcaption>{c.label}</figcaption>
            <span className="tile-roles">
              <button
                type="button"
                className="tiny"
                data-on={picked[c.source] === "look"}
                onClick={() => toggle(c.source, "look")}
              >
                Look
              </button>
              <button
                type="button"
                className="tiny"
                data-on={picked[c.source] === "frame"}
                onClick={() => toggle(c.source, "frame")}
              >
                In frame
              </button>
            </span>
          </figure>
        ))}
      </div>
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
    >
      <fieldset>
        <legend>The document</legend>
        <p className="hint">
          Whatever this brand has already written down: a deck, a one-pager,
          pasted notes. A brief filed beside it is read too, and so is anything
          in <code>brand/</code> under the same name. Double-click a document to
          read or rewrite its brief.
        </p>

        {props.documents.length > 0 ? (
          <div className="choices">
            {props.documents.map((d) => (
              <div
                key={d.name}
                className="choice-row"
                data-selected={!upload && doc === d.name}
              >
                {/* Double-click is the gesture; the button beside it is the
                    same thing for anybody not using a mouse. */}
                <label
                  className="choice"
                  onDoubleClick={() => setBriefFor(d.name)}
                >
                  <input
                    type="radio"
                    name="document"
                    checked={!upload && doc === d.name}
                    onChange={() => {
                      setDoc(d.name);
                      setUpload(null);
                      if (fileField.current) fileField.current.value = "";
                    }}
                  />
                  <span>
                    <span className="choice-name">{d.stem}</span>{" "}
                    <span className="choice-meta">
                      {d.name.split(".").pop()} ·{" "}
                      {Math.max(1, Math.round(d.bytes / 1024))} KB
                    </span>
                  </span>
                </label>
                <button
                  type="button"
                  className="tiny choice-brief"
                  data-on={d.brief}
                  aria-expanded={briefFor === d.name}
                  onClick={() =>
                    setBriefFor(briefFor === d.name ? null : d.name)
                  }
                >
                  {d.brief ? "brief" : "add a brief"}
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="empty">
            No documents yet. Upload one and it is kept for next time.
          </p>
        )}


        {briefFor && briefDoc ? (
          <div className="brief">
            <div className="brief-head">
              <span className="brief-title">
                The brief for <strong>{briefDoc.stem}</strong>
              </span>
              <code>{onDisk?.filename ?? `${briefDoc.stem}.brief.md`}</code>
              <span className="brief-state">
                {briefBusy === "loading"
                  ? "reading"
                  : briefBusy === "saving"
                    ? "saving"
                    : briefDirty
                      ? "unsaved"
                      : onDisk?.modified
                        ? `saved ${when(onDisk.modified)}`
                        : "nothing filed yet"}
              </span>
              <button
                type="button"
                className="tiny"
                onClick={() => setBriefFor(null)}
              >
                close
              </button>
            </div>

            <textarea
              className="brief-text"
              rows={14}
              value={briefBody}
              spellCheck
              placeholder={
                "Who the work is for, which problems to lead on, what to ask the reader to do. " +
                "Anything you would otherwise retype into the one-off steer on every run.\n\n" +
                "Markdown, and it is read as direction rather than as facts: where it implies a " +
                "claim the document cannot support, the run puts that in the gaps instead of " +
                "making it up."
              }
              onChange={(e) => {
                const text = e.currentTarget.value;
                setDrafts((prior) => ({ ...prior, [briefFor]: text }));
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") setBriefFor(null);
              }}
            />

            <div className="brief-foot">
              <button
                type="button"
                className="quiet"
                disabled={!briefDirty || briefBusy !== null}
                onClick={() => void saveBrief()}
              >
                {briefBusy === "saving"
                  ? "Saving"
                  : briefBody.trim() === "" && onDisk?.exists
                    ? "Remove the brief"
                    : "Save the brief"}
              </button>
              <p className="note">
                Read with the document on every run for this brand. It outranks
                the document on who the work is for and what to ask of them; the
                document still wins on facts.
              </p>
            </div>

            {briefError ? <div className="alarm">{briefError}</div> : null}
          </div>
        ) : null}

        <div className="row" style={{ marginTop: 18 }}>
          <label className="field" style={{ flex: "1 1 300px" }}>
            <span>
              {props.documents.length > 0 ? "Or upload one" : "Upload one"}
            </span>
            <input
              ref={fileField}
              type="file"
              accept=".pdf,.txt,.md"
              onChange={(e) => setUpload(e.currentTarget.files?.[0] ?? null)}
            />
          </label>
        </div>
      </fieldset>

      <fieldset>
        <legend>The register</legend>
        <p className="hint">
          How the work is allowed to talk. These are files in{" "}
          <code>house/modes/</code>; add one there and it turns up here.
        </p>
        <div className="choices">
          {props.registers.map((r) => (
            <label
              key={r.name}
              className="choice"
              data-selected={register === r.name}
            >
              <input
                type="radio"
                name="mode"
                checked={register === r.name}
                onChange={() => setRegister(r.name)}
              />
              <span>
                <span className="choice-name">{r.name}</span>
                <span className="choice-note">{r.blurb}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend>Pictures to work from</legend>
        <p className="hint">
          Two different jobs, and picking the wrong one spoils a set.{" "}
          <strong>Look</strong> means read its grade, its contrast and how it
          crops, and leave its subject alone. <strong>In frame</strong> means
          this thing is in the picture — a pack, a product, a place — reproduced
          as it is rather than redrawn from memory.
        </p>

        {library?.standingLook ? (
          <p className="note">
            This brand already has a standing look reference in{" "}
            <code>brand/{library.stem}/</code>. Every frame inherits it without
            being asked; anything picked here is on top of that.
          </p>
        ) : null}

        {library?.standingCast ? (
          <p className="note">
            This brand has characters in <code>brand/{library.stem}/cast.png</code>.
            They are attached to every frame so that a frame using them draws
            them right — which frames use them is a decision for the work, not
            a rule.
          </p>
        ) : null}

        {library && library.brand.length > 0 ? (
          <>
            <p className="label">This brand&rsquo;s pictures</p>
            {tiles(library.brand)}
          </>
        ) : null}

        {library && library.priorWork.length > 0 ? (
          <>
            <p className="label">Frames already drawn for this brand</p>
            {tiles(library.priorWork)}
          </>
        ) : null}

        {library && library.brand.length === 0 && library.priorWork.length === 0 ? (
          <p className="empty">
            Nothing on file for this brand yet. Anything added below is kept in{" "}
            <code>brand/{library.stem}/references/</code> and offered on every
            run after this one.
          </p>
        ) : null}

        {upload ? (
          <p className="note">
            A new document has no pictures on file yet. Add them below and they
            are kept under its name.
          </p>
        ) : null}

        {pending.length > 0 ? (
          <div className="tiles">
            {pending.map((p) => (
              <figure key={p.id} className="tile" data-role={p.role}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={p.preview} alt={p.file.name} />
                <figcaption>{p.file.name}</figcaption>
                <span className="tile-roles">
                  <button
                    type="button"
                    className="tiny"
                    data-on={p.role === "look"}
                    onClick={() =>
                      setPending((prior) =>
                        prior.map((q) =>
                          q.id === p.id ? { ...q, role: "look" } : q,
                        ),
                      )
                    }
                  >
                    Look
                  </button>
                  <button
                    type="button"
                    className="tiny"
                    data-on={p.role === "frame"}
                    onClick={() =>
                      setPending((prior) =>
                        prior.map((q) =>
                          q.id === p.id ? { ...q, role: "frame" } : q,
                        ),
                      )
                    }
                  >
                    In frame
                  </button>
                  <button
                    type="button"
                    className="tiny"
                    onClick={() => dropPending(p.id)}
                  >
                    Drop
                  </button>
                </span>
              </figure>
            ))}
          </div>
        ) : null}

        <div className="row" style={{ marginTop: 18 }}>
          <label className="field" style={{ flex: "1 1 240px" }}>
            <span>Add a look to match</span>
            <input
              ref={lookField}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              onChange={(e) => {
                addPending(e.currentTarget.files, "look");
                e.currentTarget.value = "";
              }}
            />
          </label>
          <label className="field" style={{ flex: "1 1 240px" }}>
            <span>Add something that must be in frame</span>
            <input
              ref={frameField}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              onChange={(e) => {
                addPending(e.currentTarget.files, "frame");
                e.currentTarget.value = "";
              }}
            />
          </label>
        </div>

        {attached > 0 ? (
          <p className="note" style={{ marginTop: 14 }}>
            {attached} {attached === 1 ? "picture" : "pictures"} on every frame
            {inFrame > 0
              ? `, ${inFrame} of which ${inFrame === 1 ? "has" : "have"} to appear in it`
              : ""}
            . Each one is sent with every render and billed in at about{" "}
            {money(props.referenceCost)} a frame, so this set is {money(each)} a
            frame rather than {money(props.qualityCost[quality] ?? 0.05)}.
          </p>
        ) : null}

        {tooMany ? (
          <div className="alarm">
            Six references is the most a set can carry. Beyond that they argue
            with each other and the frame stops being about any of them.
          </div>
        ) : null}
      </fieldset>

      <fieldset>
        <legend>The set</legend>
        <div className="row">
          <label className="field">
            <span>Frames</span>
            <input
              type="number"
              min={1}
              max={6}
              value={count}
              onChange={(e) =>
                setCount(
                  Math.min(6, Math.max(1, Number(e.currentTarget.value) || 1)),
                )
              }
            />
          </label>
          <label className="field" style={{ flex: "1 1 320px" }}>
            <span>Anything to steer it (optional)</span>
            <textarea
              value={steer}
              onChange={(e) => setSteer(e.currentTarget.value)}
              placeholder="A launch, a season, a line they want in there, something to keep away from."
            />
          </label>
        </div>

        {/* The one above is read by the writer and spent there. This one is
            attached to every render as well, which is the only way a note
            about the picture reaches the model that draws it. */}
        <label className="field" style={{ marginTop: 14 }}>
          <span>What the picture shows, and how it looks (optional)</span>
          <textarea
            value={artNote}
            rows={4}
            maxLength={props.artLimit}
            onChange={(e) => setArtNote(e.currentTarget.value)}
            placeholder={
              "The bottle on a wet marble counter, overcast light from the left, shot from just above. " +
              "Cooler than the deck's palette. Nobody in frame."
            }
          />
          <span className="hint">
            Goes into the prompt for every frame, word for word, and outranks
            the scene the writer invents where the two disagree. Where the type
            sits is the picture's business — say what the frame should look
            like and it will compose the words into it. What those words say is
            not its to change; ask for copy in the box above instead.
            {artNote.trim().length > 0 ? (
              <>
                {" "}
                {artNote.trim().length} of {props.artLimit} characters.
              </>
            ) : null}
          </span>
        </label>
      </fieldset>

      <fieldset>
        <legend>What comes back</legend>
        <p className="hint">
          The thinking is the half that cannot be repeated — ask again and you
          get different ideas — so it happens either way, and the pictures wait
          for a second yes. The run page can draw them later from the prompts it
          keeps, with the same pictures attached.
        </p>
        <div className="outcomes">
          <label className="outcome" data-selected={!draw}>
            <span className="outcome-head">
              <input
                type="radio"
                name="outcome"
                checked={!draw}
                onChange={() => setDraw(false)}
              />
              <span className="outcome-title">Ideas and prompts</span>
              <span className="outcome-price">~{money(thinking)}</span>
            </span>
            <p>
              The idea, the line, the copy for every frame, and the full image
              prompt for each. Nothing is drawn.
            </p>
          </label>

          <label className="outcome" data-selected={draw}>
            <span className="outcome-head">
              <input
                type="radio"
                name="outcome"
                checked={draw}
                onChange={() => setDraw(true)}
              />
              <span className="outcome-title">Ideas and frames</span>
              <span className="outcome-price">~{money(estimate)}</span>
            </span>
            <p>
              All of that, then {count} {count === 1 ? "picture" : "pictures"}{" "}
              at {money(each)} each, type set by the image model.
            </p>
          </label>
        </div>

        {/* Outside the panels: a select nested in a label belonging to a radio
            fights the label for the click. */}
        {draw ? (
          <div className="row" style={{ marginTop: 16 }}>
            <label className="field">
              <span>Quality</span>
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
            <p className="note" style={{ flex: "1 1 240px" }}>
              High by default: the image model is drawing the lettering, and
              legibility is the first thing the cheaper tiers give up.
            </p>
          </div>
        ) : null}
      </fieldset>

      <div className="actions">
        <button type="submit" disabled={busy || tooMuch || tooMany || !source}>
          {busy
            ? "Starting"
            : draw
              ? `Write and draw (~${money(estimate)})`
              : `Write the ideas (~${money(estimate)})`}
        </button>
        <p className="note">
          {tooMuch
            ? `That is over the ${money(props.budget)} budget for one run. Fewer frames, fewer references, a cheaper quality, or raise LITE_BUDGET_INR.`
            : source
              ? `${source} · ${register} · ${count} ${count === 1 ? "frame" : "frames"}` +
                (attached > 0
                  ? ` · ${attached} ${attached === 1 ? "picture" : "pictures"} attached`
                  : "")
              : "Pick a document to begin."}
        </p>
      </div>

      {clash ? (
        <div className="alarm">
          There is already a document called <strong>{clash}</strong>. Using the
          one on disk keeps its brief and costs nothing; replacing it overwrites
          the file for every run after this one.
          <div className="row" style={{ gap: 10, marginTop: 10 }}>
            <button
              type="button"
              className="quiet"
              onClick={() => {
                setUpload(null);
                if (fileField.current) fileField.current.value = "";
                setDoc(clash);
                setClash(null);
              }}
            >
              Use the one on disk
            </button>
            <button
              type="button"
              className="quiet"
              onClick={() => void start(true)}
            >
              Replace it
            </button>
          </div>
        </div>
      ) : null}

      {error ? <div className="alarm">{error}</div> : null}
    </form>
  );
}
