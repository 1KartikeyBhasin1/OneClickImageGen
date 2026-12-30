"use client";

import { useEffect, useRef, useState } from "react";

import { plainApi, plainPage } from "./api-path.ts";

/**
 * Prompt box, pickers, one button.
 *
 * The drop target takes both kinds of thing a person drags: words go into the
 * prompt, pictures go underneath it as references. Every drop is handled once,
 * here, with the native insert cancelled — a textarea takes a dragged selection
 * by itself, and left alone it would land twice.
 */

const MODELS = [
  { id: "gpt-image-2.6-sunburst", label: "Sunburst", note: "hero — slower, holds detail" },
  { id: "gpt-image-2.6-flare", label: "Flare", note: "speed tier — cheaper, looser" },
] as const;

const SIZES = [
  { id: "1024x1024", label: "Square 1024" },
  { id: "1024x1536", label: "Portrait 1024×1536" },
  { id: "1536x1024", label: "Landscape 1536×1024" },
] as const;

const QUALITIES = ["low", "medium", "high", "xhigh"] as const;
const MAX_REFS = 4;

type Ref = { id: string; file: File; url: string };

type Shot = {
  file: string;
  model: string;
  size: string;
  quality: string;
  prompt: string;
  path: "generate" | "edit" | "web";
  references: number;
  searches: string[];
  revisedPrompt: string | null;
  costUsd: number;
  costInr: number;
  costApprox: boolean;
  seconds: number;
};

export default function Plain() {
  const [prompt, setPrompt] = useState("");
  const [refs, setRefs] = useState<Ref[]>([]);
  const [model, setModel] = useState<string>(MODELS[0].id);
  const [size, setSize] = useState<string>(SIZES[0].id);
  const [quality, setQuality] = useState<string>("medium");
  const [web, setWeb] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shots, setShots] = useState<Shot[]>([]);
  const [shown, setShown] = useState<Shot | null>(null);
  const [over, setOver] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  // Object URLs are a handle on memory, not a string; let them go.
  useEffect(() => () => refs.forEach((r) => URL.revokeObjectURL(r.url)), [refs]);

  /** Dropped text joins what is already written rather than wiping it. */
  function absorb(text: string) {
    const clean = text.replace(/\r\n/g, "\n").trim();
    if (!clean) return;
    setPrompt((old) => (old.trim() ? `${old.trimEnd()}\n\n${clean}` : clean));
    box.current?.focus();
  }

  function attach(incoming: File[]) {
    setError(null);
    setRefs((old) => {
      const room = MAX_REFS - old.length;
      if (room <= 0) {
        setError(`${MAX_REFS} reference pictures is the limit.`);
        return old;
      }
      if (incoming.length > room) {
        setError(`Only the first ${room} fitted; ${MAX_REFS} is the limit.`);
      }
      const added = incoming.slice(0, room).map((file) => ({
        id: `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        url: URL.createObjectURL(file),
      }));
      return [...old, ...added];
    });
  }

  function detach(id: string) {
    setRefs((old) => {
      const going = old.find((r) => r.id === id);
      if (going) URL.revokeObjectURL(going.url);
      return old.filter((r) => r.id !== id);
    });
  }

  async function onDrop(event: React.DragEvent) {
    event.preventDefault();
    setOver(false);
    setError(null);

    const dropped = Array.from(event.dataTransfer.files ?? []);
    const pictures = dropped.filter((f) => f.type.startsWith("image/"));
    // A .md brief often arrives from Windows with an empty type, so go by name too.
    const words = dropped.filter(
      (f) =>
        f.type.startsWith("text/") ||
        /\.(txt|md|markdown|csv|json|yml|yaml)$/i.test(f.name),
    );

    if (pictures.length) attach(pictures);
    for (const file of words) absorb(await file.text());

    const unknown = dropped.filter((f) => !pictures.includes(f) && !words.includes(f));
    if (unknown.length) {
      setError(`${unknown.map((f) => f.name).join(", ")}: not a picture or a text file.`);
    }
    if (!dropped.length) absorb(event.dataTransfer.getData("text/plain"));
  }

  async function generate() {
    if (!prompt.trim() || busy) return;
    setBusy(true);
    setError(null);

    try {
      const form = new FormData();
      form.set("prompt", prompt);
      form.set("model", model);
      form.set("size", size);
      form.set("quality", quality);
      form.set("web", web ? "on" : "off");
      refs.forEach((r) => form.append("image", r.file, r.file.name));

      const response = await fetch(plainApi(), { method: "POST", body: form });
      const result = (await response.json()) as Shot & { error?: string };

      if (!response.ok) {
        setError(result.error ?? "The render failed and said nothing about why.");
        return;
      }
      setShots((old) => [result, ...old]);
      setShown(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  const picked = MODELS.find((m) => m.id === model);

  return (
    <div className="pb">
      <header className="pb-head">
        <h1>Plain generation</h1>
        <p>
          {web ? (
            <>
              <strong className="pb-warn">Web search is on.</strong> A text model reads your
              prompt, searches, and writes its own prompt for the image model. What it actually
              asked for comes back below the picture.
            </>
          ) : (
            <>
              The prompt below is sent to the image model exactly as you typed it. Nothing reads
              it first, nothing rewrites it. Pictures you attach ride along as references.{" "}
              <a className="pb-link" href={plainPage("plan")}>
                A whole month&rsquo;s plan draws next door.
              </a>
            </>
          )}
        </p>
      </header>

      <div className="pb-grid">
        <section className="pb-panel">
          <label className="pb-label" htmlFor="pb-prompt">
            Prompt
          </label>
          <div
            className={`pb-drop${over ? " is-over" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={onDrop}
          >
            <textarea
              id="pb-prompt"
              ref={box}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) generate();
              }}
              placeholder="Describe the picture. Drop pictures here to have the model look at them, or drop text / a .txt or .md file to fill this box."
              spellCheck={false}
            />

            {refs.length > 0 ? (
              <div className="pb-refs">
                {refs.map((r) => (
                  <figure key={r.id} className="pb-ref">
                    <img src={r.url} alt={r.file.name} />
                    <button
                      type="button"
                      onClick={() => detach(r.id)}
                      aria-label={`Remove ${r.file.name}`}
                    >
                      ×
                    </button>
                    <figcaption>{r.file.name}</figcaption>
                  </figure>
                ))}
              </div>
            ) : null}

            <span className="pb-hint">
              {prompt.length} characters
              {refs.length ? ` · ${refs.length} picture${refs.length > 1 ? "s" : ""} attached` : ""}
              {" · "}
              <button type="button" className="pb-link" onClick={() => picker.current?.click()}>
                attach pictures
              </button>
              {" · Ctrl+Enter to generate"}
            </span>
            <input
              ref={picker}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                attach(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
          </div>

          <div className="pb-controls">
            <div className="pb-field">
              <label htmlFor="pb-llm">LLM</label>
              <select id="pb-llm" defaultValue="openai">
                <option value="openai">OpenAI</option>
                <option value="google" disabled>
                  Google Gemini — needs a key
                </option>
                <option value="anthropic" disabled>
                  Anthropic — no image model
                </option>
              </select>
            </div>

            <div className="pb-field">
              <label htmlFor="pb-model">Model</label>
              <select id="pb-model" value={model} onChange={(e) => setModel(e.target.value)}>
                {MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
              <span className="pb-note">{picked?.note}</span>
            </div>

            <div className="pb-field">
              <label htmlFor="pb-size">Size</label>
              <select id="pb-size" value={size} onChange={(e) => setSize(e.target.value)}>
                {SIZES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="pb-field">
              <label htmlFor="pb-quality">Quality</label>
              <select id="pb-quality" value={quality} onChange={(e) => setQuality(e.target.value)}>
                {QUALITIES.map((q) => (
                  <option key={q} value={q}>
                    {q}
                  </option>
                ))}
              </select>
              <span className="pb-note">higher costs more</span>
            </div>
          </div>

          <label className={`pb-toggle${web ? " is-on" : ""}`}>
            <input type="checkbox" checked={web} onChange={(e) => setWeb(e.target.checked)} />
            <span>
              <strong>Look things up on the web first</strong>
              <em>
                Turns the verbatim guarantee off: a text model searches, then writes the image
                prompt itself. Slower, and billed for the search as well.
              </em>
            </span>
          </label>

          <button className="pb-go" onClick={generate} disabled={busy || !prompt.trim()}>
            {busy ? "Drawing…" : "Generate"}
          </button>

          {error ? <p className="pb-error">{error}</p> : null}
        </section>

        <section className="pb-panel pb-stage">
          {shown ? (
            <>
              <img src={plainApi(shown.file)} alt={shown.prompt} />
              <dl className="pb-facts">
                <div>
                  <dt>Model</dt>
                  <dd>{shown.model}</dd>
                </div>
                <div>
                  <dt>Size</dt>
                  <dd>
                    {shown.size} · {shown.quality}
                  </dd>
                </div>
                <div>
                  <dt>Took</dt>
                  <dd>{shown.seconds.toFixed(1)}s</dd>
                </div>
                <div>
                  <dt>Cost</dt>
                  <dd>
                    {shown.costApprox ? "~" : ""}₹{shown.costInr.toFixed(2)}{" "}
                    <span className="pb-note">(${shown.costUsd.toFixed(3)})</span>
                  </dd>
                </div>
                <div>
                  <dt>Path</dt>
                  <dd>
                    {shown.path === "generate"
                      ? "prompt only, verbatim"
                      : shown.path === "edit"
                        ? `${shown.references} reference${shown.references > 1 ? "s" : ""}, verbatim`
                        : "web search, rewritten"}
                  </dd>
                </div>
              </dl>

              {shown.searches.length ? (
                <div className="pb-told">
                  <h3>It searched for</h3>
                  <ul>
                    {shown.searches.map((q, i) => (
                      <li key={i}>{q}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {shown.revisedPrompt ? (
                <div className="pb-told">
                  <h3>The prompt it actually drew from</h3>
                  <p>{shown.revisedPrompt}</p>
                </div>
              ) : null}

              <a
                className="pb-save"
                href={plainApi(shown.file)}
                download={shown.file}
              >
                Save this PNG
              </a>
              <p className="pb-path">plain-out/{shown.file}</p>
            </>
          ) : (
            <p className="pb-empty">
              {busy
                ? "The model is drawing. A hero render takes the better part of a minute, and the web path longer."
                : "No picture yet."}
            </p>
          )}
        </section>
      </div>

      {shots.length > 1 ? (
        <section className="pb-strip">
          <h2>This session</h2>
          <div className="pb-thumbs">
            {shots.map((shot) => (
              <button
                key={shot.file}
                className={`pb-thumb${shown?.file === shot.file ? " is-shown" : ""}`}
                onClick={() => setShown(shot)}
                title={shot.prompt}
              >
                <img src={plainApi(shot.file)} alt="" />
                <span>
                  {shot.model.split("-").pop()} · {shot.quality}
                  {shot.references ? ` · ${shot.references} ref` : ""}
                  {shot.path === "web" ? " · web" : ""} · {shot.costApprox ? "~" : ""}₹
                  {shot.costInr.toFixed(1)}
                </span>
              </button>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
