"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { authedFetch } from "@/auth/client.ts";
import { withBase } from "@/base-path.ts";

/**
 * A client's brand pictures: what the store has, and a way to put more in.
 *
 * This sits with the brief because it is the same job. The brief is what the
 * writer reads and these are what the image model looks at, and a month's
 * prompts are three lines long on the understanding that both are there. The
 * reading half worked from the start; the writing half did not exist. A client
 * whose folder was empty — kreo, and five others with no folder at all — had
 * nowhere to be given a logo, so every draw went out with an invented one and
 * the only remedy on offer was dragging the file in again each session.
 *
 * Uploads land in the same folder the draw reads, so a logo added here is
 * attached to the next picture without anything else being told about it.
 *
 * The kind is asked for rather than read off the file name. A draw takes only
 * the first few pictures, ranked logo then cast then look, and the rank is
 * read from the name: a folder of "IMG_4821.png" ranks as nothing at all and
 * spends the slots in upload order.
 */

const KINDS = [
  { id: "logo", name: "Logo", hint: "the one thing the model cannot invent" },
  { id: "cast", name: "Cast", hint: "recurring faces, so they stay the same people" },
  { id: "look", name: "Look plate", hint: "palette, type, the house style" },
  { id: "other", name: "Other reference", hint: "anything else worth looking at" },
] as const;

type Kind = (typeof KINDS)[number]["id"];

type Picture = { name: string; label: string; bytes: number };

const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export default function BrandAssets({
  client,
  clientName,
  slots,
}: {
  client: string;
  clientName: string;
  /** How many of these ride along with each draw, so the order is honest. */
  slots: number;
}) {
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [fault, setFault] = useState("");
  const [said, setSaid] = useState("");
  const [kind, setKind] = useState<Kind>("logo");
  const picker = useRef<HTMLInputElement>(null);

  const take = useCallback((body: { pictures: Picture[]; skipped?: string[] }) => {
    setPictures(body.pictures);
    setSkipped(body.skipped ?? []);
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void (async () => {
      const res = await authedFetch(`/api/plans/${client}/brand`).catch(() => null);
      if (!alive) return;
      if (!res?.ok) {
        setFault("Could not read this client's brand folder.");
        return setLoading(false);
      }
      take((await res.json()) as { pictures: Picture[]; skipped?: string[] });
      if (alive) setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [client, take]);

  async function upload(files: File[]) {
    const pics = files.filter((f) => /^image\/(png|jpeg|webp)$/.test(f.type));
    if (pics.length === 0) {
      return setFault("Only PNG, JPEG and WebP pictures can be stored.");
    }

    setFault("");
    setSaid("");
    setBusy(`Storing ${pics.length} picture${pics.length === 1 ? "" : "s"}…`);

    const form = new FormData();
    form.set("kind", kind);
    for (const f of pics) form.append("file", f);

    const res = await authedFetch(`/api/plans/${client}/brand`, { method: "POST", body: form }).catch(
      () => null,
    );
    setBusy("");
    if (!res?.ok) {
      const why = (await res?.json().catch(() => null)) as { error?: string } | null;
      return setFault(why?.error ?? "That upload did not go through.");
    }

    const body = (await res.json()) as { pictures: Picture[]; skipped?: string[]; added: string[] };
    take(body);
    setSaid(`Stored ${body.added.length} picture${body.added.length === 1 ? "" : "s"}.`);
  }

  async function remove(name: string) {
    setFault("");
    setSaid("");
    setBusy(`Removing ${name}…`);
    const res = await authedFetch(`/api/plans/${client}/brand?file=${encodeURIComponent(name)}`, {
      method: "DELETE",
    }).catch(() => null);
    setBusy("");
    if (!res?.ok) return setFault(`Could not remove ${name}.`);
    take((await res.json()) as { pictures: Picture[]; skipped?: string[] });
    setSaid(`Removed ${name}.`);
  }

  const riding = pictures.slice(0, slots);

  return (
    <section className="pl-assets">
      <div className="pl-assets-head">
        <h2>Brand pictures</h2>
        <p>
          {loading
            ? "Reading the brand folder…"
            : pictures.length === 0
              ? `Nothing stored for ${clientName} yet. Until there is, every draw carries a logo the image model invented.`
              : `${pictures.length} stored · the first ${Math.min(slots, pictures.length)} ride along with every draw, in this order.`}
        </p>
      </div>

      {skipped.length > 0 ? (
        <p className="pl-cr-warn">
          This client&rsquo;s studio also names <strong>{skipped.join(", ")}</strong>, which the
          store cannot address, so anything in there was not read. Uploads below go to an
          addressable folder.
        </p>
      ) : null}

      <div
        className="pl-assets-grid"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void upload([...e.dataTransfer.files]);
        }}
      >
        {pictures.map((p, i) => (
          <figure key={p.name} className={`pl-asset${i < slots ? " is-riding" : ""}`}>
            {/* The route serves these behind the same guard as everything else,
                so no brand folder is ever a public directory. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={withBase(
                `/api/plans/${client}/brand?file=${encodeURIComponent(p.name)}&v=${p.bytes}`,
              )}
              alt={p.label}
            />
            <figcaption>
              <b>{p.label}</b>
              <small>
                {p.name.slice(0, p.name.indexOf("/"))} · {size(p.bytes)}
                {i < slots ? " · attached" : ""}
              </small>
            </figcaption>
            <button type="button" className="pl-link" onClick={() => void remove(p.name)}>
              Remove
            </button>
          </figure>
        ))}

        {!loading && pictures.length === 0 ? (
          <p className="pl-assets-empty">Drop a logo here, or pick one below.</p>
        ) : null}
      </div>

      <div className="pl-assets-add">
        <label>
          <span>Kind</span>
          <select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            {KINDS.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name} — {k.hint}
              </option>
            ))}
          </select>
        </label>
        <input
          ref={picker}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          multiple
          hidden
          onChange={(e) => {
            void upload([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
        <button
          type="button"
          className="pl-btn pl-btn-secondary"
          disabled={Boolean(busy)}
          onClick={() => picker.current?.click()}
        >
          {busy || `Add ${KINDS.find((k) => k.id === kind)?.name.toLowerCase()}`}
        </button>
        {riding.length > 0 ? (
          <span className="pl-assets-note">
            Riding along: {riding.map((p) => p.label).join(", ")}.
          </span>
        ) : null}
      </div>

      {fault ? <p className="pl-bad">{fault}</p> : null}
      {said ? <p className="pl-hint">{said}</p> : null}
    </section>
  );
}
