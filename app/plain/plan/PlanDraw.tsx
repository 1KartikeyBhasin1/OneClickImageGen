"use client";

import { useEffect, useRef, useState } from "react";
import { plainApi, plainPage } from "../api-path.ts";

/**
 * A month's plan, one picture at a time.
 *
 * The planner already writes every asset its own four-line imagePrompt. This
 * page does nothing to it: it lists the prompts the plan came with and sends
 * the one you pick to the same route /plain uses, character for character.
 * The prompt stays editable because judging a prompt means changing a word and
 * drawing again, but nothing here rewrites one on its own.
 *
 * Reference pictures are set once and ride along with every draw — the brand
 * plate is what turns four lines into a finished post, and re-attaching it per
 * asset would be the only tedious part of a twelve-asset month.
 */

const MODELS = [
  { id: "gpt-image-2.6-sunburst", label: "Sunburst", note: "hero — slower, holds detail" },
  { id: "gpt-image-2.6-flare", label: "Flare", note: "speed tier — cheaper, looser" },
] as const;

const SIZES = [
  { id: "1024x1536", label: "Portrait 1024×1536" },
  { id: "1024x1024", label: "Square 1024" },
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
  revisedPrompt: string | null;
  costUsd: number;
  costInr: number;
  costApprox: boolean;
  seconds: number;
};

type Field = { label: string; text: string };

type Asset = {
  code: string;
  label: string;
  title: string;
  platform: string;
  imagePrompt: string | null;
  fields: Field[];
};

type Plan = {
  name: string;
  period: string;
  headline: string;
  assets: Asset[];
};

type Row = { busy: boolean; error: string | null; shots: Shot[] };

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/**
 * Forgiving on purpose. Plans are written by a model against a schema that has
 * grown a field at a time, and a plan stored before imagePrompt existed should
 * still open here and simply show nothing to draw.
 */
function readPlan(raw: unknown): Plan {
  if (!raw || typeof raw !== "object") throw new Error("That is not a plan — the file held no object.");
  const p = raw as Record<string, unknown>;
  const list = p.assets;
  if (!Array.isArray(list) || !list.length) {
    throw new Error("That JSON has no assets array, so it is not a plan this page can read.");
  }

  const client = (p.client ?? {}) as Record<string, unknown>;
  const period = (p.period ?? {}) as Record<string, unknown>;
  const creative = (p.creative ?? {}) as Record<string, unknown>;

  const assets: Asset[] = list.map((item, i) => {
    const a = (item ?? {}) as Record<string, unknown>;
    const fields = Array.isArray(a.fields)
      ? (a.fields as unknown[])
          .map((f) => (f ?? {}) as Record<string, unknown>)
          .filter((f) => str(f.label) || str(f.text))
          .map((f) => ({ label: str(f.label), text: str(f.text) }))
      : [];
    return {
      code: str(a.code) || `#${i + 1}`,
      label: str(a.label),
      title: str(a.title),
      platform: str(a.platform),
      imagePrompt: typeof a.imagePrompt === "string" && a.imagePrompt.trim() ? a.imagePrompt : null,
      fields,
    };
  });

  return {
    name: str(client.name) || "Unnamed client",
    period: [str(period.start), str(period.end)].filter(Boolean).join(" \u2013 "),
    headline: str(creative.headline),
    assets,
  };
}

export default function PlanDraw() {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [source, setSource] = useState("");
  const [prompts, setPrompts] = useState<Record<string, string>>({});
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [refs, setRefs] = useState<Ref[]>([]);
  const [model, setModel] = useState<string>(MODELS[0].id);
  const [size, setSize] = useState<string>(SIZES[0].id);
  const [quality, setQuality] = useState<string>("medium");
  const [fault, setFault] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [sweeping, setSweeping] = useState(false);
  const stop = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  const planPicker = useRef<HTMLInputElement>(null);

  useEffect(() => () => refs.forEach((r) => URL.revokeObjectURL(r.url)), [refs]);

  function open(text: string) {
    setFault(null);
    try {
      const read = readPlan(JSON.parse(text));
      setPlan(read);
      setPrompts(
        Object.fromEntries(
          read.assets.filter((a) => a.imagePrompt).map((a) => [a.code, a.imagePrompt as string]),
        ),
      );
      setRows({});
      setSource("");
    } catch (cause) {
      setFault(
        cause instanceof SyntaxError
          ? "That file is not valid JSON."
          : cause instanceof Error
            ? cause.message
            : String(cause),
      );
    }
  }

  function attach(incoming: File[]) {
    setRefs((old) => {
      const room = MAX_REFS - old.length;
      if (room <= 0) return old;
      return [
        ...old,
        ...incoming.slice(0, room).map((file) => ({
          id: `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 8)}`,
          file,
          url: URL.createObjectURL(file),
        })),
      ];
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
    const dropped = Array.from(event.dataTransfer.files ?? []);
    const pictures = dropped.filter((f) => f.type.startsWith("image/"));
    const json = dropped.find((f) => /\.json$/i.test(f.name) || f.type === "application/json");
    if (pictures.length) attach(pictures);
    if (json) open(await json.text());
    else if (!dropped.length) {
      const text = event.dataTransfer.getData("text/plain");
      if (text.trim()) open(text);
    } else if (!pictures.length) {
      setFault(`${dropped.map((f) => f.name).join(", ")}: not a plan JSON or a picture.`);
    }
  }

  const mark = (code: string, patch: Partial<Row>) =>
    setRows((old) => ({
      ...old,
      [code]: { busy: false, error: null, shots: [], ...old[code], ...patch },
    }));

  /** One asset, one draw. Returns false if it failed, so a sweep can stop. */
  async function draw(code: string): Promise<boolean> {
    const prompt = (prompts[code] ?? "").trim();
    if (!prompt) return false;
    mark(code, { busy: true, error: null });

    try {
      const form = new FormData();
      form.set("prompt", prompt);
      form.set("model", model);
      form.set("size", size);
      form.set("quality", quality);
      form.set("web", "off");
      refs.forEach((r) => form.append("image", r.file, r.file.name));

      const response = await fetch(plainApi(), { method: "POST", body: form });
      const result = (await response.json()) as Shot & { error?: string };
      if (!response.ok) {
        mark(code, { busy: false, error: result.error ?? "The render failed and said nothing about why." });
        return false;
      }
      setRows((old) => {
        const row = old[code] ?? { busy: false, error: null, shots: [] };
        return { ...old, [code]: { busy: false, error: null, shots: [result, ...row.shots] } };
      });
      return true;
    } catch (cause) {
      mark(code, { busy: false, error: cause instanceof Error ? cause.message : String(cause) });
      return false;
    }
  }

  /**
   * The whole month, in order, one at a time. Sequential because the route
   * draws one picture per call and a dozen at once is a dozen ways to be rate
   * limited; it also means the first failure can halt the spend.
   */
  async function sweep() {
    if (!plan || sweeping) return;
    stop.current = false;
    setSweeping(true);
    try {
      for (const asset of plan.assets) {
        if (stop.current) break;
        if (!prompts[asset.code]?.trim()) continue;
        if (rows[asset.code]?.shots.length) continue;
        const ok = await draw(asset.code);
        if (!ok) break;
      }
    } finally {
      setSweeping(false);
      stop.current = false;
    }
  }

  const drawable = plan?.assets.filter((a) => prompts[a.code]?.trim()) ?? [];
  const quiet = plan?.assets.filter((a) => !prompts[a.code]?.trim()) ?? [];
  const drawn = Object.values(rows).flatMap((r) => r.shots);
  const spent = drawn.reduce((sum, s) => sum + s.costInr, 0);
  const picked = MODELS.find((m) => m.id === model);
  const anyBusy = Object.values(rows).some((r) => r.busy);

  return (
    <div className="pb pb-plan">
      <header className="pb-head">
        <h1>Draw a plan</h1>
        <p>
          Open the month the planner wrote and each asset arrives with its own prompt already on
          it &mdash; three or four lines, written when the plan was. Press Draw and that prompt
          goes to the image model exactly as it stands. Nothing on this page reads it first, and
          nothing adds to it.{" "}
          <a className="pb-link" href={plainPage()}>
            One-off prompts are next door.
          </a>
        </p>
      </header>

      <div
        className={`pb-panel pd-source${over ? " is-over" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        {plan ? (
          <div className="pd-open">
            <div>
              <h2>
                {plan.name}
                {plan.period ? <span className="pb-note"> &middot; {plan.period}</span> : null}
              </h2>
              {plan.headline ? <p className="pd-line">&ldquo;{plan.headline}&rdquo;</p> : null}
              <p className="pb-note">
                {plan.assets.length} assets &middot; {drawable.length} with a picture of their own
                {drawn.length ? ` \u00b7 ${drawn.length} drawn \u00b7 \u20b9${spent.toFixed(2)} spent` : ""}
              </p>
            </div>
            <div className="pd-open-acts">
              <button
                type="button"
                className="pb-go pd-sweep"
                onClick={sweeping ? () => (stop.current = true) : sweep}
                disabled={anyBusy && !sweeping}
              >
                {sweeping ? "Stop after this one" : "Draw the undrawn"}
              </button>
              <button type="button" className="pb-link" onClick={() => setPlan(null)}>
                close this plan
              </button>
            </div>
          </div>
        ) : (
          <>
            <label className="pb-label" htmlFor="pd-json">
              The plan
            </label>
            <div className="pb-drop">
              <textarea
                id="pd-json"
                value={source}
                onChange={(e) => setSource(e.target.value)}
                placeholder="Drop the plan's JSON here, or paste it in."
                spellCheck={false}
              />
              <span className="pb-hint">
                Drop a .json file anywhere on this panel, or{" "}
                <button type="button" className="pb-link" onClick={() => planPicker.current?.click()}>
                  pick one
                </button>
                . Pictures dropped here become references for every draw.
              </span>
            </div>
            <button
              type="button"
              className="pb-go"
              onClick={() => open(source)}
              disabled={!source.trim()}
            >
              Open this plan
            </button>
            <input
              ref={planPicker}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) open(await file.text());
              }}
            />
          </>
        )}
        {fault ? <p className="pb-error">{fault}</p> : null}
      </div>

      <div className="pb-panel pd-settings">
        <div className="pb-controls">
          <div className="pb-field">
            <label htmlFor="pd-model">Model</label>
            <select id="pd-model" value={model} onChange={(e) => setModel(e.target.value)}>
              {MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
            <span className="pb-note">{picked?.note}</span>
          </div>
          <div className="pb-field">
            <label htmlFor="pd-size">Size</label>
            <select id="pd-size" value={size} onChange={(e) => setSize(e.target.value)}>
              {SIZES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
            <span className="pb-note">no 4:5; portrait is the closest</span>
          </div>
          <div className="pb-field">
            <label htmlFor="pd-quality">Quality</label>
            <select id="pd-quality" value={quality} onChange={(e) => setQuality(e.target.value)}>
              {QUALITIES.map((q) => (
                <option key={q} value={q}>
                  {q}
                </option>
              ))}
            </select>
            <span className="pb-note">higher costs more</span>
          </div>
          <div className="pb-field">
            <span className="pd-field-label">References</span>
            <button type="button" className="pb-link" onClick={() => picker.current?.click()}>
              attach pictures
            </button>
            <span className="pb-note">
              {refs.length
                ? `${refs.length} on every draw`
                : "the brand plate goes here \u2014 four lines alone draw a bare frame"}
            </span>
          </div>
        </div>
        {refs.length ? (
          <div className="pb-refs">
            {refs.map((r) => (
              <figure key={r.id} className="pb-ref">
                <img src={r.url} alt={r.file.name} />
                <button type="button" onClick={() => detach(r.id)} aria-label={`Remove ${r.file.name}`}>
                  &times;
                </button>
                <figcaption>{r.file.name}</figcaption>
              </figure>
            ))}
          </div>
        ) : null}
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

      {plan ? (
        <>
          {drawable.map((asset) => {
            const row = rows[asset.code] ?? { busy: false, error: null, shots: [] };
            const shot = row.shots[0];
            const visual = asset.fields.find((f) => f.label.toUpperCase() === "VISUAL");
            const prompt = prompts[asset.code] ?? "";
            return (
              <section key={asset.code} className="pb-panel pd-asset">
                <div className="pd-asset-head">
                  <h3>
                    <span className="pd-code">{asset.code}</span> {asset.title}
                  </h3>
                  <p className="pb-note">{[asset.label, asset.platform].filter(Boolean).join(" \u00b7 ")}</p>
                </div>

                <div className="pd-body">
                  <div>
                    <label className="pb-label" htmlFor={`pd-p-${asset.code}`}>
                      Its prompt
                    </label>
                    <div className="pb-drop">
                      <textarea
                        id={`pd-p-${asset.code}`}
                        value={prompt}
                        onChange={(e) => setPrompts((old) => ({ ...old, [asset.code]: e.target.value }))}
                        spellCheck={false}
                      />
                      <span className="pb-hint">
                        {prompt.length} characters
                        {prompt !== asset.imagePrompt ? " \u00b7 edited, the plan still says otherwise" : ""}
                      </span>
                    </div>

                    {visual ? (
                      <details className="pd-visual">
                        <summary>What the plan agreed with the designer</summary>
                        <p>{visual.text}</p>
                      </details>
                    ) : null}

                    <button
                      type="button"
                      className="pb-go"
                      onClick={() => draw(asset.code)}
                      disabled={row.busy || sweeping || !prompt.trim()}
                    >
                      {row.busy ? "Drawing\u2026" : shot ? "Draw it again" : "Draw"}
                    </button>
                    {row.error ? <p className="pb-error">{row.error}</p> : null}
                  </div>

                  <div className="pd-shot">
                    {shot ? (
                      <>
                        <a href={plainApi(shot.file)} target="_blank" rel="noreferrer">
                          <img src={plainApi(shot.file)} alt={shot.prompt} />
                        </a>
                        <p className="pb-note">
                          {shot.seconds.toFixed(1)}s &middot; {shot.costApprox ? "~" : ""}
                          &#8377;{shot.costInr.toFixed(2)} &middot; {shot.quality} &middot;{" "}
                          {shot.references
                            ? `${shot.references} reference${shot.references > 1 ? "s" : ""}`
                            : "no reference"}
                        </p>
                        <p className="pb-path">plain-out/{shot.file}</p>
                        {row.shots.length > 1 ? (
                          <div className="pd-earlier">
                            {row.shots.slice(1).map((old) => (
                              <a key={old.file} href={plainApi(old.file)} target="_blank" rel="noreferrer">
                                <img src={plainApi(old.file)} alt="" />
                              </a>
                            ))}
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <p className="pb-empty">
                        {row.busy ? "Drawing. A hero render takes most of a minute." : "Not drawn."}
                      </p>
                    )}
                  </div>
                </div>
              </section>
            );
          })}

          {quiet.length ? (
            <section className="pb-panel pd-quiet">
              <h3>No picture of their own</h3>
              <ul>
                {quiet.map((a) => (
                  <li key={a.code}>
                    <span className="pd-code">{a.code}</span> {a.title}
                    <span className="pb-note"> &middot; {[a.label, a.platform].filter(Boolean).join(" \u00b7 ")}</span>
                  </li>
                ))}
              </ul>
              <p className="pb-note">
                A blog, a website task, an audit or a post that reuses another asset&rsquo;s image
                gets no prompt from the planner, so there is nothing here to send.
              </p>
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
