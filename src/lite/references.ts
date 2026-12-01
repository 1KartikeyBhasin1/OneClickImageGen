import path from "node:path";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { BRAND_DIR, RUNS_DIR } from "../config.ts";
import { isRunId, runDir, slugify, stemFromRunId } from "../run/store.ts";

/**
 * Pictures handed to the work.
 *
 * There are two entirely different reasons to hand a creative team an image,
 * and conflating them is how a reference ruins a set:
 *
 *   - **look** — this is the register. Read its grade, its contrast, its type
 *     weight, how it crops. Do not copy what is in it. The first version of
 *     this feature had only this role, and every frame drifted back to the
 *     reference's own scene until the prompt was told, in as many words, that
 *     the scene described in the prompt is the scene.
 *   - **frame** — this thing is in the picture. A pack shot, a product, a
 *     building, a device. Its shape, proportions, colour and labelling are
 *     facts, not suggestions, and a frame that redraws it from memory is wrong
 *     even when it is beautiful.
 *
 * So the role travels with the reference, through the thinking, through the
 * render and into `status.json`, which is what lets a set drawn tomorrow use
 * the same references as the ideas written today.
 *
 * Where they live: `brand/<stem>/references/` for this client's library, which
 * is read back on every later run, and any frame this brand has already had
 * drawn, which can be pointed at in place. Both are addressed by handle rather
 * than by path, because the browser supplies them and a path from a browser is
 * a way to read any file on the machine.
 */

export type ReferenceRole = "look" | "frame";

/** Resolved and ready to send: PNG, bounded, with its role attached. */
export type Reference = {
  handle: string;
  role: ReferenceRole;
  /** What the image model receives it as, and what the prompt calls it. */
  filename: string;
  /** What a person calls it. */
  label: string;
  /** Where it came from, for the campaign document. */
  origin: string;
  data: Buffer;
};

/** One pickable image, without the pixels. What the UI lists. */
export type ReferenceCard = {
  /** Pass this back with a role to use it: `brand/pack.png`, `run/<id>/<slug>`. */
  source: string;
  label: string;
  from: "brand" | "run";
  modified: string;
};

export type ReferenceLibrary = {
  stem: string;
  /** This client's own reference folder. */
  brand: ReferenceCard[];
  /** Frames already drawn for this brand, newest first. */
  priorWork: ReferenceCard[];
  /**
   * Whether `brand/<stem>/look.png` (or the house one) is already in place.
   * It is applied to every render whether or not anything is picked here, so
   * the price of a frame starts one reference higher than it looks.
   */
  standingLook: boolean;
  /**
   * Whether `brand/<stem>/cast.png` is in place — this client's characters,
   * attached to every frame the way the mark is composited onto every frame.
   * Listed here for the same reason as the look: it is on the bill before
   * anything is picked.
   */
  standingCast: boolean;
};

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const LOOK_EXT = ["png", "PNG", "jpg", "jpeg", "webp"];

/** No slashes, no dots-dots, one image extension. Anything else is not a name. */
const SAFE_FILE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SAFE_SLUG = /^[a-z0-9][a-z0-9-]*$/;

function referenceDir(stem: string): string {
  return path.join(BRAND_DIR, stem, "references");
}

/** Strip a filename down to something that cannot mean anywhere but here. */
export function safeImageName(given: string): string {
  const ext = path.extname(given).toLowerCase();
  const base = path.basename(given, path.extname(given));
  const clean = slugify(base) || "reference";
  return `${clean}${IMAGE_EXT.has(ext) ? ext : ".png"}`;
}

// ── what is available ─────────────────────────────────────────────────────────

export async function listReferences(stem: string): Promise<ReferenceLibrary> {
  return {
    stem,
    brand: await brandReferences(stem),
    priorWork: await priorFrames(stem),
    standingLook: await hasStandingLook(stem),
    standingCast: await hasStandingCast(stem),
  };
}

async function brandReferences(stem: string): Promise<ReferenceCard[]> {
  const dir = referenceDir(stem);
  const names = await readdir(dir).catch(() => [] as string[]);
  const cards: ReferenceCard[] = [];
  for (const name of names) {
    if (!IMAGE_EXT.has(path.extname(name).toLowerCase())) continue;
    const s = await stat(path.join(dir, name)).catch(() => null);
    if (!s?.isFile()) continue;
    cards.push({
      source: `brand/${name}`,
      label: name,
      from: "brand",
      modified: s.mtime.toISOString(),
    });
  }
  return cards.sort((a, b) => b.modified.localeCompare(a.modified));
}

/**
 * Frames this brand has already had drawn.
 *
 * The most useful look reference a client has is usually the last set they
 * approved, and it is already on this machine. Pointing at it costs nothing and
 * saves exporting a file to upload it back.
 */
async function priorFrames(stem: string, limit = 24): Promise<ReferenceCard[]> {
  const entries = await readdir(RUNS_DIR, { withFileTypes: true }).catch(
    () => [],
  );
  const runs = entries
    .filter((e) => e.isDirectory() && isRunId(e.name) && stemFromRunId(e.name) === stem)
    .map((e) => e.name)
    .sort()
    .reverse();

  const cards: ReferenceCard[] = [];
  for (const runId of runs) {
    if (cards.length >= limit) break;
    const dir = path.join(runDir(runId), "images");
    const files = await readdir(dir).catch(() => [] as string[]);
    for (const f of files.filter((f) => f.endsWith(".png"))) {
      if (cards.length >= limit) break;
      const slug = f.replace(/\.png$/, "");
      const s = await stat(path.join(dir, f)).catch(() => null);
      cards.push({
        source: `run/${runId}/${slug}`,
        label: slug,
        from: "run",
        modified: s?.mtime.toISOString() ?? "",
      });
    }
  }
  return cards;
}

/**
 * Whether this brand has a look reference that applies without being asked.
 *
 * Exported because the run page prices a later draw, and a frame that inherits
 * the standing look is paying for one reference before anything is picked.
 */
export async function hasStandingLook(stem: string): Promise<boolean> {
  const candidates = [
    ...LOOK_EXT.map((e) => path.join(BRAND_DIR, stem, `look.${e}`)),
    ...LOOK_EXT.map((e) => path.join(BRAND_DIR, `look.${e}`)),
  ];
  for (const c of candidates) {
    if (await stat(c).then((s) => s.isFile()).catch(() => false)) return true;
  }
  return false;
}

/** Whether this brand has characters that ride on every frame. */
export async function hasStandingCast(stem: string): Promise<boolean> {
  for (const e of LOOK_EXT) {
    const file = path.join(BRAND_DIR, stem, `cast.${e}`);
    if (await stat(file).then((s) => s.isFile()).catch(() => false)) return true;
  }
  return false;
}

// ── adding to the library ─────────────────────────────────────────────────────

/**
 * Keep an uploaded image in this client's reference folder.
 *
 * It is kept rather than used once: a pack shot is a fact about the product and
 * will be wanted by every run after this one. The name is reduced to something
 * that cannot mean anywhere but that folder, and a clash is answered with a
 * suffix instead of an overwrite — a file somebody uploaded last month is not
 * ours to replace because today's upload happens to share its name.
 */
export async function saveReference(opts: {
  stem: string;
  filename: string;
  data: Buffer;
}): Promise<ReferenceCard> {
  const dir = referenceDir(opts.stem);
  await mkdir(dir, { recursive: true });

  const wanted = safeImageName(opts.filename);
  const ext = path.extname(wanted);
  const base = path.basename(wanted, ext);
  let name = wanted;
  for (let n = 2; n < 100; n++) {
    const taken = await stat(path.join(dir, name))
      .then(() => true)
      .catch(() => false);
    if (!taken) break;
    name = `${base}-${n}${ext}`;
  }

  // Verified by decoding it, not by trusting the extension: an upload is
  // whatever the browser sent, and the render leg has to be able to read it.
  // The decoder's own message names a buffer rather than a file, which is no
  // use to somebody who just picked the wrong thing out of a folder.
  const meta = await sharp(opts.data)
    .metadata()
    .catch(() => null);
  if (!meta?.width || !meta.height) {
    throw new Error(`${opts.filename} is not an image this can read.`);
  }

  await writeFile(path.join(dir, name), opts.data);
  return {
    source: `brand/${name}`,
    label: name,
    from: "brand",
    modified: new Date().toISOString(),
  };
}

// ── turning handles into pixels ───────────────────────────────────────────────

/**
 * A reference as it is asked for: `<role>:<source>`.
 *
 *   look:brand/launch-2025.png     a file in this client's reference folder
 *   frame:brand/bottle-500ml.png   the same folder, but it has to be in frame
 *   look:run/20261127-121912-konkan-lite/second-scooter-zyro-porch
 *   frame:path/anywhere/on/disk.png  CLI only — see `allowPaths`
 */
function parse(handle: string): { role: ReferenceRole; source: string } | null {
  const at = handle.indexOf(":");
  if (at < 0) return null;
  const role = handle.slice(0, at);
  const source = handle.slice(at + 1);
  if (role !== "look" && role !== "frame") return null;
  return { role, source };
}

async function fileFor(
  stem: string,
  source: string,
  allowPaths: boolean,
): Promise<{ file: string; label: string } | null> {
  if (source.startsWith("brand/")) {
    const name = source.slice("brand/".length);
    if (!SAFE_FILE.test(name) || !IMAGE_EXT.has(path.extname(name).toLowerCase())) {
      return null;
    }
    return { file: path.join(referenceDir(stem), name), label: name };
  }

  if (source.startsWith("run/")) {
    const [runId, slug, ...rest] = source.slice("run/".length).split("/");
    if (rest.length > 0 || !runId || !slug) return null;
    if (!isRunId(runId) || !SAFE_SLUG.test(slug)) return null;
    return {
      file: path.join(runDir(runId), "images", `${slug}.png`),
      label: `${slug} · drawn ${runId.slice(0, 8)}`,
    };
  }

  // Only ever reached from the CLI, which is already running as whoever typed
  // it. A path that arrived over HTTP is refused here, not sanitised: there is
  // no version of "../../.ssh/id_rsa" worth repairing.
  if (allowPaths && source.startsWith("path/")) {
    const file = source.slice("path/".length);
    return { file, label: path.basename(file) };
  }

  return null;
}

/**
 * Read, normalise and label every reference a run asked for.
 *
 * Normalising matters more than it sounds: the render leg posts these to
 * `images.edit` as PNG, so a JPEG passed through untouched arrives mislabelled,
 * and a 12-megapixel phone photo is billed as input tokens on every frame of
 * the set. Both are fixed here, once, before anything is paid for.
 *
 * A reference that cannot be read is a note, not a failure. Losing a whole set
 * because a file was renamed is a worse outcome than a frame drawn without its
 * pack shot, and the note says exactly which one went missing.
 */
export async function resolveReferences(opts: {
  stem: string;
  handles: string[];
  /** Accept `path/...` handles. True only for the CLI. */
  allowPaths?: boolean;
}): Promise<{ refs: Reference[]; notes: string[] }> {
  const refs: Reference[] = [];
  const notes: string[] = [];
  const counts: Record<ReferenceRole, number> = { look: 0, frame: 0 };

  for (const handle of opts.handles) {
    const parsed = parse(handle);
    if (!parsed) {
      notes.push(`"${handle}" is not a reference this understands; ignored`);
      continue;
    }
    const found = await fileFor(opts.stem, parsed.source, opts.allowPaths ?? false);
    if (!found) {
      notes.push(`"${parsed.source}" is not a reference this can reach; ignored`);
      continue;
    }
    const raw = await readFile(found.file).catch(() => null);
    if (!raw) {
      notes.push(`reference ${found.label} is gone from disk; drawn without it`);
      continue;
    }

    const data = await sharp(raw)
      .resize({ width: 1536, height: 1536, fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer()
      .catch(() => null);
    if (!data) {
      notes.push(`reference ${found.label} could not be read as an image; ignored`);
      continue;
    }

    counts[parsed.role] += 1;
    refs.push({
      handle,
      role: parsed.role,
      filename: `${parsed.role}-${counts[parsed.role]}-${slugify(found.label)}.png`,
      label: found.label,
      origin: found.file.replace(/\\/g, "/"),
      data,
    });
  }

  return { refs, notes };
}

/**
 * One reference, small enough to put in a tile.
 *
 * Routed through `resolveReferences` on purpose: the picker in the browser asks
 * for these by name, and that function is where a name is decided to be a file
 * this is allowed to open. A second path to the bytes would be a second place
 * to get that wrong.
 */
export async function referenceThumb(opts: {
  stem: string;
  source: string;
}): Promise<Buffer | null> {
  const { refs } = await resolveReferences({
    stem: opts.stem,
    handles: [`look:${opts.source}`],
  });
  const first = refs[0];
  if (!first) return null;
  // WebP, not PNG: a 420px PNG of a photographed frame came back at 270 KB,
  // and the picker shows two dozen of them at once.
  return sharp(first.data)
    .resize({ width: 420, height: 420, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 78 })
    .toBuffer();
}

/** The same picture, small enough to think with rather than to draw from. */
export async function forThinking(data: Buffer): Promise<Buffer> {
  return sharp(data)
    .resize({ width: 768, height: 768, fit: "inside", withoutEnlargement: true })
    .png()
    .toBuffer();
}

/**
 * Handles for a CLI invocation, where references arrive as paths.
 * Repeatable on both flags, because a set can need the product and the register.
 */
export function handlesFromPaths(opts: {
  look?: string[];
  frame?: string[];
}): string[] {
  return [
    ...(opts.look ?? []).map((p) => `look:path/${p.replace(/\\/g, "/")}`),
    ...(opts.frame ?? []).map((p) => `frame:path/${p.replace(/\\/g, "/")}`),
  ];
}
