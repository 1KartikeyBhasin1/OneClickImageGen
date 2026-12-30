import path from "node:path";
import { blobStore } from "../storage/blob.ts";
import { contentTypeOf, documentKey, DOCUMENTS_PREFIX } from "../storage/keys.ts";
import { stemsWithBrief } from "../db/brands.ts";

/**
 * The client documents a run can be made from, and where an upload goes.
 *
 * Documents are blobs under `documents/{name}` (S3, or the old folder for the
 * local driver). Standing briefs no longer sit beside them as files: they live
 * in `brands.brief_md`, so whether a document "has a brief" is a database fact.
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
  /**
   * The blob key to pass to a run: `documents/pradhan.txt`. `extractText`
   * reads it through the blob store; `path.parse(file).name` is still the stem.
   */
  file: string;
  bytes: number;
  modified: string;
  /** Whether this brand has a standing brief in the database. */
  brief: boolean;
};

function nameOf(key: string): string {
  return key.slice(DOCUMENTS_PREFIX.length);
}

function isReadableName(name: string): boolean {
  if (!name || name.includes("/")) return false;
  if (name.endsWith(".brief.md")) return false;
  return READABLE.has(path.extname(name).toLowerCase());
}

async function briefStems(): Promise<Set<string>> {
  return new Set(await stemsWithBrief().catch(() => [] as string[]));
}

export async function listDocuments(): Promise<Document[]> {
  const store = await blobStore();
  const [objects, briefs] = await Promise.all([
    store.list(DOCUMENTS_PREFIX).catch(() => []),
    briefStems(),
  ]);

  const docs: Document[] = [];
  for (const o of objects) {
    const name = nameOf(o.key);
    if (!isReadableName(name)) continue;
    const stem = path.parse(name).name;
    docs.push({
      name,
      stem,
      file: o.key,
      bytes: o.size,
      modified: o.modified.toISOString(),
      brief: briefs.has(stem),
    });
  }
  return docs.sort((a, b) => b.modified.localeCompare(a.modified));
}

/**
 * An uploaded filename, made safe to store.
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
 * Store an uploaded document under `documents/`, where the brief and the brand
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
  const key = documentKey(name);
  const store = await blobStore();
  if (!opts.replace && (await store.exists(key))) {
    return { ok: false, conflict: true, name };
  }

  await store.put(key, opts.data, { contentType: contentTypeOf(key) });
  const info = await store.head(key);
  const stem = path.parse(name).name;
  const briefs = await briefStems();
  return {
    ok: true,
    doc: {
      name,
      stem,
      file: key,
      bytes: info?.size ?? opts.data.length,
      modified: (info?.modified ?? new Date()).toISOString(),
      brief: briefs.has(stem),
    },
  };
}

/**
 * Resolve a document the browser named. It must be a document we store,
 * matched by name — never a path taken on trust.
 */
export async function resolveDocument(name: string): Promise<Document> {
  const missing = () =>
    new Error(`no document called "${name}". Pick one from the list, or upload it.`);
  if (!isReadableName(name)) throw missing();
  let key: string;
  try {
    key = documentKey(name);
  } catch {
    throw missing();
  }
  const store = await blobStore();
  const info = await store.head(key);
  if (!info) throw missing();
  const stem = path.parse(name).name;
  const briefs = await briefStems();
  return {
    name,
    stem,
    file: key,
    bytes: info.size,
    modified: info.modified.toISOString(),
    brief: briefs.has(stem),
  };
}
