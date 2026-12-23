import path from "node:path";
import { getBrand, setBrief } from "../db/brands.ts";
import { resolveDocument, type Document } from "./documents.ts";

/**
 * The standing brief for one brand: `brands.brief_md`, keyed by the document's
 * stem (it used to be `decks/<stem>.brief.md`).
 *
 * The document is the brand's own reference material and changes rarely. The
 * brief is the client's current direction — who the work is for, which problems
 * to lead on, what to ask the reader to do — and changes whenever they send a
 * new one. Keeping them apart means a change of direction never means editing
 * the client's own source document, and it is why this is stored per brand
 * rather than as a field in a run: the next run reads it too.
 *
 * Both the reader for a run and the editor in the UI come through here, so
 * there is one answer to where a brief lives.
 */

/** A brief is direction, not a second deck. Past this, something is wrong. */
export const BRIEF_LIMIT = 20_000;

export type Brief = {
  /** The document it belongs to: `pradhan.txt`. */
  document: string;
  /** A label, for showing: `pradhan.brief.md`. */
  filename: string;
  text: string;
  exists: boolean;
  /** When it was last written, or null if it has never been. */
  modified: string | null;
};

/**
 * The brief's display name for a document — `pradhan.brief.md`. Nothing is
 * stored under it any more; it is kept so the UI can still label the brief.
 */
export function briefFile(doc: string): string {
  return `${path.parse(doc).name}.brief.md`;
}

/**
 * The brief's text for a run, or undefined when there is none.
 *
 * Whitespace counts as none: an empty file is somebody having cleared it, not a
 * brief that says nothing, and an empty `<client-brief>` block in the prompt
 * would be worse than no block at all.
 */
export async function briefText(doc: string): Promise<string | undefined> {
  try {
    const t = ((await getBrand(path.parse(doc).name))?.briefMd ?? "").trim();
    return t || undefined;
  } catch {
    return undefined;
  }
}

/** The brief for a document the browser named, for reading or editing. */
export async function readBrief(name: string): Promise<Brief> {
  const doc = await resolveDocument(name);
  const brand = await getBrand(doc.stem);
  const text = brand?.briefMd ?? "";
  const exists = text.trim() !== "";
  return {
    document: doc.name,
    filename: briefFile(doc.name),
    text,
    exists,
    modified: exists ? brand?.briefUpdatedAt ?? null : null,
  };
}

/**
 * Write the brief, or remove it when the text is cleared.
 *
 * Clearing stores null rather than an empty string, because "has a brief" is
 * a fact the picker shows and a run's prompt branches on; a blank brief that
 * still counted as one would be a lie in both places.
 *
 * `by` is the signed-in user's id, recorded as the brief's author.
 */
export async function writeBrief(opts: {
  document: string;
  text: string;
  by?: string;
}): Promise<{ brief: Brief; doc: Document }> {
  const doc = await resolveDocument(opts.document);
  const text = opts.text.replace(/\r\n/g, "\n");

  if (text.length > BRIEF_LIMIT) {
    throw new Error(
      `That brief is ${Math.round(text.length / 1000)}KB. A brief is the ` +
        "direction, not a second deck — keep it under 20KB and put the " +
        "material in the document.",
    );
  }

  await setBrief(
    doc.stem,
    text.trim() === "" ? null : text.endsWith("\n") ? text : `${text}\n`,
    opts.by || undefined,
  );

  return { brief: await readBrief(doc.name), doc: { ...doc, brief: text.trim() !== "" } };
}
