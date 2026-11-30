import path from "node:path";
import { readFile, stat, unlink, writeFile } from "node:fs/promises";
import { resolveDocument, type Document } from "./documents.ts";

/**
 * The standing brief for one brand: `decks/<stem>.brief.md`.
 *
 * The document is the brand's own reference material and changes rarely. The
 * brief is the client's current direction — who the work is for, which problems
 * to lead on, what to ask the reader to do — and changes whenever they send a
 * new one. Keeping them in separate files means a change of direction never
 * means editing the client's own source document, and it is why this is a file
 * on disk rather than a field in a run: the next run reads it too.
 *
 * Both the reader for a run and the editor in the UI come through here, so
 * there is one answer to where a brief lives.
 */

/** A brief is direction, not a second deck. Past this, something is wrong. */
export const BRIEF_LIMIT = 20_000;

export type Brief = {
  /** The document it belongs to: `pradhan.txt`. */
  document: string;
  /** The file, for showing: `pradhan.brief.md`. */
  filename: string;
  text: string;
  exists: boolean;
  /** When it was last written, or null if it has never been. */
  modified: string | null;
};

/** Where the brief for a document sits — beside it, under the same stem. */
export function briefFile(doc: string): string {
  return path.join(path.dirname(doc), `${path.parse(doc).name}.brief.md`);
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
    const t = (await readFile(briefFile(doc), "utf8")).trim();
    return t || undefined;
  } catch {
    return undefined;
  }
}

/** The brief for a document the browser named, for reading or editing. */
export async function readBrief(name: string): Promise<Brief> {
  const doc = await resolveDocument(name);
  const file = briefFile(doc.file);
  const [text, s] = await Promise.all([
    readFile(file, "utf8").catch(() => ""),
    stat(file).catch(() => null),
  ]);
  return {
    document: doc.name,
    filename: path.basename(file),
    text,
    exists: s !== null,
    modified: s ? s.mtime.toISOString() : null,
  };
}

/**
 * Write the brief, or remove it when the text is cleared.
 *
 * Clearing deletes the file rather than leaving an empty one, because "has a
 * brief" is a fact the picker shows and a run's prompt branches on; a blank
 * file that still counted as a brief would be a lie in both places.
 */
export async function writeBrief(opts: {
  document: string;
  text: string;
}): Promise<{ brief: Brief; doc: Document }> {
  const doc = await resolveDocument(opts.document);
  const file = briefFile(doc.file);
  const text = opts.text.replace(/\r\n/g, "\n");

  if (text.length > BRIEF_LIMIT) {
    throw new Error(
      `That brief is ${Math.round(text.length / 1000)}KB. A brief is the ` +
        "direction, not a second deck — keep it under 20KB and put the " +
        "material in the document.",
    );
  }

  if (text.trim() === "") {
    await unlink(file).catch(() => {});
  } else {
    await writeFile(file, text.endsWith("\n") ? text : `${text}\n`, "utf8");
  }

  return { brief: await readBrief(doc.name), doc };
}
