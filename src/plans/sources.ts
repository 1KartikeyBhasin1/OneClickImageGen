import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { query } from "../db/client.ts";
import { getBrand } from "../db/brands.ts";
import { briefFile } from "../lite/brief.ts";
import { extractText } from "../lite/extract.ts";
import { blobStore } from "../storage/blob.ts";
import { DOCUMENTS_PREFIX, planLibraryKey } from "../storage/keys.ts";
import { listPlans, loadPlan } from "./store.ts";

/**
 * Everything the agency already holds about a client, read before a plan is
 * written: so the writer knows the client, and knows what has been made.
 *
 * Three places:
 *
 *   linked folders   the team's own client folders — in practice
 *                    prometrix-reels/clients/<Client>/: the brand brief, the
 *                    client notes, every reel's notes, old plan PDFs, reports.
 *                    Listed in plan_clients.sources. These are read from the
 *                    machine's own disk, so a server without them skips them.
 *   the library      plans/<client>/library/ in the blob store: anything
 *                    uploaded on the plans page, an old plan PDF above all.
 *   the studio       the image studio's material for the client, if it has
 *                    any: the brand document (blob store), standing brief and
 *                    verdicts (brands table), the ideas and lines its runs
 *                    already made (run checkpoints).
 *
 * And from it, what has already been made, which the writer is told not to
 * make again: the reels and videos found in the folders, and every earlier
 * plan's headline, week themes and asset titles.
 *
 * Read fresh for every plan: the folders change as the team works. Bounded,
 * so a client with years of notes costs a known amount: client notes first,
 * then plans, then the newest past work, then reports.
 */

export type Sources = {
  /** Folders to read, relative to the project or absolute. */
  folders: string[];
  /** The image studio's names for this client: documents/<stem>.pdf, runs of that stem. */
  studio: string[];
};

type Kind = "notes" | "plan" | "past-work" | "report" | "document";

export type LibraryFile = {
  /** Where it came from, for the writer and for the page. */
  label: string;
  kind: Kind;
  chars: number;
  text: string;
};

export type Library = {
  files: LibraryFile[];
  /** Read but left out for room, or unreadable. */
  skipped: string[];
  /** Reels, videos and podcasts already made, from the folder names. */
  made: string[];
  /** What the image studio has already made for this client. */
  studio: string[];
};

/** About 40k tokens: the whole of most clients' folders, and a known cost. */
const BUDGET = 160_000;
const PER_FILE = 24_000;
const TEXT = /\.(md|txt)$/i;
const SKIP_DIRS = /^(working files|_apps|node_modules|\.git|frames|takes|renders|audio|video|images?)$/i;
const MADE_DIR = /\b(reel|video|podcast|explainer|carousel|campaign)\b/i;
const ORDER: Kind[] = ["notes", "plan", "past-work", "document", "report"];

export async function readSources(client: string): Promise<Sources> {
  const r = await query<{ sources: Partial<Sources> | null }>(
    `SELECT sources FROM plan_clients WHERE key = $1`,
    [client],
  );
  const raw = r.rows[0]?.sources;
  if (!raw) return { folders: [], studio: [client] };
  return {
    folders: (raw.folders ?? []).filter((f) => typeof f === "string" && f.trim()),
    studio: (raw.studio ?? [client]).filter((s) => typeof s === "string" && s.trim()),
  };
}

export async function saveSources(client: string, s: Sources): Promise<void> {
  const clean: Sources = {
    folders: [...new Set(s.folders.map((f) => f.trim()).filter(Boolean))],
    studio: [...new Set(s.studio.map((f) => f.trim()).filter(Boolean))],
  };
  await query(
    `INSERT INTO plan_clients (key, sources) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET sources = EXCLUDED.sources`,
    [client, JSON.stringify(clean)],
  );
}

/** A name safe to keep in the library. */
export function safeLibraryName(name: string): string | null {
  const base = path.basename(name).replace(/[^\w.\- ()&,]+/g, "_").trim();
  if (!base || base.startsWith(".") || !/\.(pdf|md|txt)$/i.test(base)) return null;
  return base;
}

export async function addToLibrary(client: string, name: string, bytes: Buffer): Promise<string> {
  const safe = safeLibraryName(name);
  if (!safe) throw new Error("Only PDF, .md and .txt files can be added.");
  const ext = path.extname(safe).toLowerCase();
  await (await blobStore()).put(planLibraryKey(client, safe), bytes, {
    contentType: ext === ".pdf" ? "application/pdf" : "text/plain; charset=utf-8",
  });
  return safe;
}

export async function removeFromLibrary(client: string, name: string): Promise<void> {
  const safe = safeLibraryName(name);
  if (!safe) throw new Error("No such file.");
  const store = await blobStore();
  const key = planLibraryKey(client, safe);
  if (!(await store.exists(key))) throw new Error("No such file.");
  await store.delete(key);
}

export async function listLibrary(client: string): Promise<string[]> {
  const prefix = planLibraryKey(client);
  const objects = await (await blobStore()).list(prefix).catch(() => []);
  return objects
    .map((o) => o.key.slice(prefix.length))
    .filter((n) => !n.includes("/") && safeLibraryName(n) === n)
    .sort();
}

function kindOf(rel: string, isPdf: boolean): Kind {
  const lower = rel.toLowerCase();
  const name = path.basename(lower);
  if (isPdf && /plan/.test(name)) return "plan";
  if (/(^|\/)reports?( |\/|-)/.test(lower) || /report/.test(name)) return "report";
  if (/(^|\/)_notes\//.test(lower) && !/^index\.md$/.test(name)) {
    // The per-reel notes under _notes are past work; the client file is knowledge.
    return /client|brand|brief|style|read ?me/.test(name) ? "notes" : "past-work";
  }
  if (!lower.includes("/")) return isPdf ? "document" : "notes";
  if (/brief|brand|client|read ?me|website|audit/.test(name)) return "notes";
  return "past-work";
}

/** The bytes behind a source, wherever it lives. */
export async function readSourceBytes(src: SourceRef): Promise<Buffer> {
  if ("text" in src) return Buffer.from(src.text, "utf8");
  if ("blob" in src) {
    const data = await (await blobStore()).get(src.blob);
    if (!data) throw new Error(`nothing stored at ${src.blob}`);
    return data;
  }
  return readFile(src.disk);
}

async function readOne(f: SourceFile): Promise<string> {
  if ("text" in f.src) return f.src.text;
  const bytes = await readSourceBytes(f.src);
  if (/\.pdf$/i.test(f.label)) return (await extractText("source.pdf", bytes)).text;
  return bytes.toString("utf8");
}

async function walk(
  root: string,
  dir: string,
  out: { file: string; rel: string }[],
  made: string[],
): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    const full = path.join(dir, e.name);
    const rel = path.relative(root, full).split(path.sep).join("/");
    if (e.isDirectory()) {
      if (SKIP_DIRS.test(e.name)) continue;
      if (MADE_DIR.test(e.name)) made.push(rel);
      await walk(root, full, out, made);
    } else if (TEXT.test(e.name) || /\.pdf$/i.test(e.name)) {
      out.push({ file: full, rel });
    }
  }
}

/** Where a source really is: a path on this machine, a blob key, or text from the database. */
export type SourceRef = { disk: string } | { blob: string } | { text: string };

/** One file the writer may read, and where it really is. */
export type SourceFile = {
  /** What the page and the writer call it: "TCT/Week - 6-13 dec/….pdf", "uploaded/…", "studio/…". */
  label: string;
  /** Where it is. Never sent to the browser. */
  src: SourceRef;
  kind?: Kind;
};

/** The image studio's files for a client (document, brief, verdicts), and the ideas its runs made. */
async function studioSources(stems: string[]): Promise<{ files: SourceFile[]; made: string[] }> {
  const files: SourceFile[] = [];
  const made: string[] = [];
  if (!stems.length) return { files, made };
  const docs = await (await blobStore()).list(DOCUMENTS_PREFIX).catch(() => []);
  for (const stem of stems) {
    const doc = docs
      .map((o) => o.key.slice(DOCUMENTS_PREFIX.length))
      .find((n) => !n.includes("/") && path.parse(n).name === stem && /\.(pdf|md|txt)$/i.test(n) && !n.endsWith(".brief.md"));
    if (doc) files.push({ label: `studio/${doc}`, src: { blob: `${DOCUMENTS_PREFIX}${doc}` }, kind: "notes" });
    const brand = await getBrand(stem).catch(() => null);
    if (brand?.briefMd?.trim()) {
      files.push({ label: `studio/${briefFile(doc ?? stem)}`, src: { text: brand.briefMd }, kind: "notes" });
    }
    if (brand?.feedbackMd?.trim()) {
      files.push({ label: `studio/verdicts/${stem}.md`, src: { text: brand.feedbackMd }, kind: "notes" });
    }
    const runs = await query<{ data: unknown }>(
      `SELECT c.data FROM runs r
         JOIN run_checkpoints c ON c.run_id = r.id AND c.name = 'lite-campaign'
        WHERE r.stem = $1
        ORDER BY r.started_at DESC LIMIT 25`,
      [stem],
    ).catch(() => ({ rows: [] as { data: unknown }[] }));
    for (const row of runs.rows) {
      const c = (row.data ?? {}) as {
        bigIdea?: string;
        creatives?: { headline?: string; line?: string; subject?: string }[];
      };
      if (c.bigIdea) made.push(`studio idea: ${c.bigIdea}`);
      for (const cr of c.creatives ?? []) {
        const line = cr.headline ?? cr.line;
        if (line) made.push(`studio frame: ${line}${cr.subject ? ` (${cr.subject})` : ""}`);
      }
    }
  }
  return { files, made: [...new Set(made)] };
}

/**
 * Every file in a client's sources, without reading any of them: the linked
 * folders, the uploads, the studio's. This list is also the whole of what the
 * page may open — a label not in it is not served.
 */
export async function sourceFiles(
  client: string,
): Promise<{ files: SourceFile[]; made: string[]; studioMade: string[]; skipped: string[] }> {
  const sources = await readSources(client);
  const files: SourceFile[] = [];
  const made: string[] = [];
  const skipped: string[] = [];
  for (const folder of sources.folders) {
    const root = path.resolve(folder);
    const ok = await stat(root).then((s) => s.isDirectory()).catch(() => false);
    if (!ok) {
      skipped.push(`${folder} (folder not found)`);
      continue;
    }
    const found: { file: string; rel: string }[] = [];
    const dirs: string[] = [];
    await walk(root, root, found, dirs);
    const name = path.basename(root);
    for (const f of found) {
      files.push({ label: `${name}/${f.rel}`, src: { disk: f.file }, kind: kindOf(f.rel, /\.pdf$/i.test(f.file)) });
    }
    made.push(...dirs.map((d) => `${name}/${d}`));
  }
  for (const n of await listLibrary(client)) {
    const pdf = /\.pdf$/i.test(n);
    files.push({
      label: `uploaded/${n}`,
      src: { blob: planLibraryKey(client, n) },
      kind: pdf ? (/plan/i.test(n) ? "plan" : "document") : kindOf(n, false),
    });
  }
  const studio = await studioSources(sources.studio);
  files.push(...studio.files);
  return { files, made: [...new Set(made)].sort(), studioMade: studio.made, skipped };
}

/** The source behind a label, if it is one of this client's sources. */
export async function resolveSourceFile(client: string, label: string): Promise<SourceFile | undefined> {
  const { files } = await sourceFiles(client);
  return files.find((f) => f.label === label);
}

export async function collectLibrary(client: string): Promise<Library> {
  const found = await sourceFiles(client);
  const skipped = [...found.skipped];

  const read: LibraryFile[] = [];
  for (const f of found.files) {
    try {
      let text = (await readOne(f)).trim();
      if (!text) {
        skipped.push(`${f.label} (no text: a scan or an image)`);
        continue;
      }
      if (text.length > PER_FILE) text = `${text.slice(0, PER_FILE)}\n[… cut: ${text.length - PER_FILE} more characters]`;
      read.push({ label: f.label, kind: f.kind ?? "past-work", chars: text.length, text });
    } catch {
      skipped.push(`${f.label} (unreadable)`);
    }
  }

  // Within the budget: knowledge first, then plans, then the newest past
  // work (week folders sort by name, and the newest is what must not recur).
  read.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || b.label.localeCompare(a.label));
  const files: LibraryFile[] = [];
  let used = 0;
  for (const f of read) {
    if (used + f.chars > BUDGET) {
      skipped.push(`${f.label} (left out for room)`);
      continue;
    }
    files.push(f);
    used += f.chars;
  }
  return { files, skipped, made: found.made, studio: found.studioMade };
}

/** Every earlier plan's ideas, in a line each: what the next one must not reuse. */
export async function pastPlanIdeas(client: string, except: string): Promise<string[]> {
  const out: string[] = [];
  for (const key of await listPlans(client)) {
    if (key === except) continue;
    try {
      const p = await loadPlan(client, key);
      out.push(`${key} headline: ${p.creative.headline}`);
      p.weeks.forEach((w, i) => w.theme && out.push(`${key} week ${i + 1}: ${w.theme}`));
      for (const a of p.assets) out.push(`${key} ${a.code} ${a.label}: ${a.title}`);
    } catch {
      // An unreadable plan is reported on the page, not here.
    }
  }
  return out;
}

/** Squash a title so a reworded copy of the same line still matches. */
function ideaKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * Every idea from a plan version the account lead rejected: its headline,
 * week themes and asset titles, with the reason given. Rejected versions are
 * rows of plan_rejections, each with the reason it was sent back.
 *
 * An idea that is still in a current plan is left out: a rewrite keeps what
 * a reason did not touch ("captions too long" keeps the idea), so it was not
 * turned down. When a month is being rewritten, its newest rejected version
 * is left out too: the rewrite reads that one whole, with its reason.
 */
export async function turnedDownIdeas(client: string, rewriting?: string): Promise<string[]> {
  const r = await query<{ plan: string; reason: string; doc: unknown }>(
    `SELECT plan, reason, doc FROM plan_rejections WHERE client = $1 ORDER BY at, id`,
    [client],
  );
  const rows = r.rows;
  if (!rows.length) return [];
  if (rewriting) {
    let newest = -1;
    rows.forEach((x, i) => x.plan === rewriting && (newest = i));
    if (newest >= 0) rows.splice(newest, 1);
  }

  const kept = new Set<string>();
  for (const key of await listPlans(client)) {
    try {
      const p = await loadPlan(client, key);
      kept.add(ideaKey(p.creative.headline));
      for (const w of p.weeks) if (w.theme) kept.add(ideaKey(w.theme));
      for (const a of p.assets) kept.add(ideaKey(a.title));
    } catch {
      // An unreadable plan is reported on the page, not here.
    }
  }

  const out: string[] = [];
  for (const row of rows) {
    const month = row.plan;
    const p = (row.doc ?? {}) as {
      creative?: { headline?: string };
      weeks?: { theme?: string | null }[];
      assets?: { code?: string; title?: string }[];
    };
    const why = row.reason ? ` (rejected: "${row.reason}")` : " (rejected)";
    const fresh = (t?: string | null): t is string => !!t && !kept.has(ideaKey(t));
    if (fresh(p.creative?.headline)) out.push(`${month} headline: ${p.creative!.headline}${why}`);
    (p.weeks ?? []).forEach((w, i) => fresh(w.theme) && out.push(`${month} week ${i + 1}: ${w.theme}${why}`));
    for (const a of p.assets ?? []) if (fresh(a.title)) out.push(`${month} ${a.code ?? ""}: ${a.title}${why}`);
  }
  return [...new Set(out)];
}

/** The library and the already-made list, as the writer reads them. */
export async function libraryForPrompt(
  client: string,
  month: string,
  rewriting?: boolean,
): Promise<string | undefined> {
  const [lib, ideas, turnedDown] = await Promise.all([
    collectLibrary(client),
    pastPlanIdeas(client, month),
    turnedDownIdeas(client, rewriting ? month : undefined),
  ]);
  const parts: string[] = [];
  if (lib.files.length) {
    parts.push(
      `<client-library>\nThe agency's own files on this client: briefs and notes on who they are, ` +
        `earlier plans, the notes on every piece already made, reports. Know the client from these. ` +
        `Facts stated in the client's notes and briefs are confirmed; figures in a report are results, ` +
        `not claims to put in a post unless the notes say they may be used.\n\n` +
        lib.files.map((f) => `<file path="${f.label}" kind="${f.kind}">\n${f.text}\n</file>`).join("\n\n") +
        `\n</client-library>`,
    );
  }
  const made = [
    ...lib.made.map((m) => `made: ${m}`),
    ...lib.studio,
    ...ideas.map((i) => `planned: ${i}`),
  ];
  if (made.length) {
    parts.push(
      `<already-made>\nWhat has already been made or planned for this client. Do not repeat any of it: ` +
        `not the idea, not the hook, not the headline reworded, not the same reel with a new title. ` +
        `A running series continues and a recurring format recurs, with new content each time.\n\n` +
        made.map((m) => `- ${m}`).join("\n") +
        `\n</already-made>`,
    );
  }
  if (turnedDown.length) {
    parts.push(
      `<turned-down>\nIdeas from plan versions the account lead rejected. None of them comes back, ` +
        `in this month or any later one: not the idea, not the angle, not the headline or theme reworded, ` +
        `not the same post under a new title. Treat each as a no from the person the plans are written for.\n\n` +
        turnedDown.map((m) => `- ${m}`).join("\n") +
        `\n</turned-down>`,
    );
  }
  return parts.length ? parts.join("\n\n") : undefined;
}
