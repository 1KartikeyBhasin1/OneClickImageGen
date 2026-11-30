import path from "node:path";
import { readdir, stat, writeFile } from "node:fs/promises";
import { DECKS_DIR } from "../config.ts";

/**
 * The client documents a run can be made from, and where an upload goes.
 *
 * Only three extensions, and that is not arbitrary: `extractText` reads a text
 * layer, so a scanned deck or a folder of page images has nothing in it to
 * read. The run would fail at extraction with a clear message, but failing here
 * is kinder and costs nothing.
 */
const READABLE = new Set([".pdf", ".txt", ".md"]);

export type Document = {
  /** Filename with extension: `pradhan.txt`. */
  name: string;
  /** Filename without it — the key for briefs, brand assets and verdicts. */
  stem: string;
  /** Path to pass to a run. */
  file: string;
  bytes: number;
  modified: string;
  /** Whether `<stem>.brief.md` sits beside it. */
  brief: boolean;
};

export async function listDocuments(): Promise<Document[]> {
  const names = await readdir(DECKS_DIR).catch(() => [] as string[]);
  const briefs = new Set(
    names.filter((n) => n.endsWith(".brief.md")).map((n) => n.replace(/\.brief\.md$/, "")),
  );

  const docs: Document[] = [];
  for (const name of names) {
    if (name.endsWith(".brief.md")) continue;
    if (!READABLE.has(path.extname(name).toLowerCase())) continue;
    const file = path.join(DECKS_DIR, name);
    const s = await stat(file).catch(() => null);
    if (!s?.isFile()) continue;
    const stem = path.parse(name).name;
    docs.push({
      name,
      stem,
      file,
      bytes: s.size,
      modified: s.mtime.toISOString(),
      brief: briefs.has(stem),
    });
  }
  return docs.sort((a, b) => b.modified.localeCompare(a.modified));
}

/**
 * An uploaded filename, made safe to put on disk.
 *
 * It arrives from a browser, so it is not a path and is not trusted: the
 * basename only, lowercased, with anything that is not a word character, a dash
 * or a dot replaced. The stem is load-bearing elsewhere — brand assets are
 * looked up by it — so it is kept recognisable rather than hashed.
 */
export function safeDocName(given: string): string {
  const base = path.basename(given.replace(/\\/g, "/"));
  const ext = path.extname(base).toLowerCase();
  if (!READABLE.has(ext)) {
    throw new Error(
      `${ext || "that"} is not a document this can read. Use a .pdf, .txt or .md — a ` +
        "scanned deck has no text layer in it to read.",
    );
  }
  const stem =
    path
      .parse(base)
      .name.toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^[-.]+|[-.]+$/g, "")
      .slice(0, 48) || "document";
  return `${stem}${ext}`;
}

export type SaveResult =
  | { ok: true; doc: Document }
  | { ok: false; conflict: true; name: string };

/**
 * Put an uploaded document in `decks/`, where the brief and the brand folder
 * conventions find it.
 *
 * It refuses to overwrite one silently. A client's own source document is not
 * ours to replace because two files happened to share a name, so the caller is
 * told and can say to go ahead.
 */
export async function saveUpload(opts: {
  filename: string;
  data: Buffer;
  replace?: boolean;
}): Promise<SaveResult> {
  const name = safeDocName(opts.filename);
  const file = path.join(DECKS_DIR, name);
  const existing = await stat(file).catch(() => null);
  if (existing && !opts.replace) return { ok: false, conflict: true, name };

  await writeFile(file, opts.data);
  const s = await stat(file);
  const stem = path.parse(name).name;
  const briefs = await readdir(DECKS_DIR).catch(() => [] as string[]);
  return {
    ok: true,
    doc: {
      name,
      stem,
      file,
      bytes: s.size,
      modified: s.mtime.toISOString(),
      brief: briefs.includes(`${stem}.brief.md`),
    },
  };
}

/**
 * Resolve a document the browser named. It must be one of the documents we
 * already list, matched by name — never a path taken on trust.
 */
export async function resolveDocument(name: string): Promise<Document> {
  const docs = await listDocuments();
  const found = docs.find((d) => d.name === name);
  if (!found) {
    throw new Error(
      `no document called "${name}" in ${DECKS_DIR}. Pick one from the list, or upload it.`,
    );
  }
  return found;
}
