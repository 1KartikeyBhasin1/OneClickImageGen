"use client";

/**
 * The brand material a four-line prompt leaves out, fetched once per client.
 *
 * Every prompt this app writes is deliberately short: the logo, the palette,
 * the cast and the house look are not described, because a reference picture
 * carries them better than a sentence can. That only holds while the picture
 * is actually attached. It was not — both draw surfaces started with an empty
 * reference strip and waited for someone to drag a file in, so the usual case
 * was a confident frame wearing a logo the image model had invented. The
 * failure was silent: nothing on either screen said a thing was missing.
 *
 * So the attaching lives here, once, instead of in each screen. A new draw
 * surface gets it by calling this hook, and `missing` is what it must not
 * ignore: a client with nothing in the studio, which is a gap in the material
 * rather than a bug, and has to be said out loud before anyone spends money.
 *
 * `get` is passed in rather than imported because the two callers authenticate
 * differently — the board signs its requests, the /plain bench rides the
 * cookie and owes nothing to src/. The hook holds it in a ref, so a caller
 * need not memoise.
 */

import { useEffect, useRef, useState } from "react";

export type BrandPicture = { name: string; label: string };

/** A picture downloaded and ready to post, with the object URL to revoke. */
export type Plate = { name: string; file: File; url: string };

export type Studio = {
  /** What the client has, whether or not it fitted in the slots. */
  pictures: BrandPicture[];
  /** Downloaded, in rank order: logo first, then cast, then look. */
  plate: Plate[];
  /** Still fetching; a draw started now would go out without the brand. */
  loading: boolean;
  /** No client named yet, so nothing could be looked up. */
  unnamed: boolean;
  /** The lookup itself failed. Not the same as having no logo. */
  broken: boolean;
  /** Studio folders this store cannot address, so they were not even read. */
  skipped: string[];
  /** The client has no brand picture at all. Say so where Draw is. */
  missing: boolean;
  /** One line for the screen, or "" when there is nothing to report. */
  said: string;
};

const EMPTY: BrandPicture[] = [];

export function useBrandPlate(
  client: string,
  get: (path: string) => Promise<Response | null>,
  slots: number,
): Studio {
  const [pictures, setPictures] = useState<BrandPicture[]>(EMPTY);
  const [plate, setPlate] = useState<Plate[]>([]);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [broken, setBroken] = useState(false);
  const [loading, setLoading] = useState(true);
  const fetcher = useRef(get);
  fetcher.current = get;

  useEffect(() => {
    let alive = true;
    const made: string[] = [];
    setPictures(EMPTY);
    setPlate([]);
    setSkipped([]);
    setBroken(false);
    if (!client) {
      setLoading(false);
      return;
    }
    setLoading(true);

    void (async () => {
      const call = (path: string) => fetcher.current(path).catch(() => null);
      const res = await call(`/api/plans/${client}/brand`);
      if (!alive) return;
      if (!res?.ok) {
        setBroken(true);
        return setLoading(false);
      }

      const body = (await res.json()) as { pictures: BrandPicture[]; skipped?: string[] };
      if (!alive) return;
      const found = body.pictures;
      setPictures(found);
      setSkipped(body.skipped ?? []);

      const taken: Plate[] = [];
      for (const p of found.slice(0, slots)) {
        const one = await call(`/api/plans/${client}/brand?file=${encodeURIComponent(p.name)}`);
        if (!alive) break;
        if (!one?.ok) continue;
        const blob = await one.blob();
        const url = URL.createObjectURL(blob);
        made.push(url);
        taken.push({
          name: p.label,
          file: new File([blob], p.name.replace(/\//g, "-"), { type: blob.type }),
          url,
        });
      }
      if (!alive) return;
      setPlate(taken);
      setLoading(false);
    })();

    return () => {
      alive = false;
      made.forEach(URL.revokeObjectURL);
    };
  }, [client, slots]);

  const unnamed = !client;
  const missing = !unnamed && !loading && (broken || pictures.length === 0);

  // The one sentence every draw surface shows. Each case reads differently on
  // purpose: an empty studio is a gap somebody can fill, an unreadable one is
  // a fault, and the two want different answers from whoever is looking.
  const why = broken
    ? "The lookup for this client’s brand folder failed, so nothing could be attached."
    : skipped.length > 0 && pictures.length === 0
      ? `This client’s studio names ${skipped.join(", ")}, which the store cannot address, so nothing could be read.`
      : unnamed
        ? "No client named, so no brand picture could be fetched."
        : "No logo, cast or look plate for this client in the studio.";

  return {
    pictures,
    plate,
    loading,
    unnamed,
    broken,
    skipped,
    missing,
    said:
      unnamed || missing
        ? `${why} These prompts are short because the brand is meant to ride along as a picture ` +
          "— with none, the image model will invent a logo and cast strangers."
        : loading
          ? "Fetching this client’s brand pictures…"
          : skipped.length > 0
            ? `${pictures.length} brand picture${pictures.length === 1 ? "" : "s"} attached; ${skipped.join(", ")} could not be read.`
            : pictures.length > slots
              ? `${Math.min(slots, pictures.length)} of ${pictures.length} brand pictures attached — the API takes ${slots}.`
              : "",
  };
}
