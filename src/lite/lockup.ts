import { readFile } from "node:fs/promises";
import sharp, { type Region, type Sharp } from "sharp";
import { liftInkToWhite, normaliseLogo, toWhite } from "./logo.ts";
import type { Reference } from "./references.ts";
import type { ImageReference } from "../providers/openai-image.ts";
import { blobStore } from "../storage/blob.ts";
import { brandKey, brandRootKey } from "../storage/keys.ts";

/**
 * The brand mark is composited, not drawn. Nothing else is.
 *
 * An image model cannot draw a real brand mark — whatever it produces in the
 * shape of a logo is a forgery of one — so a supplied mark is placed here, in
 * code, after the render.
 *
 * The closing brand line used to be placed here too, because three of the
 * first five frames dropped it when it was merely asked for in the prompt.
 * That cure was worse than the disease. A line set at a fixed size in a
 * nominated corner knows nothing about the picture it lands on, so it collided
 * with the support line the model had composed, and nothing in the UI could
 * move it — the one element guaranteed to be present was also the one element
 * nobody could art-direct. Type the model draws is type the model has composed
 * around. The words belong to the render now; this file places only the thing
 * the render genuinely cannot make.
 */

/** Everything is a fraction of the final image, so it holds at any aspect. */
const GEOM = {
  marginX: 0.055,
  logoTop: 0.042,
  logoHeight: 0.055,
} as const;

/**
 * Is the mark about to land on something dark?
 *
 * All that is asked of the picture now is this one bit: a dark mark on a dark
 * ground is an invisible mark, and the brand usually supplies a light version
 * for exactly that case. The elaborate per-pixel contrast test that used to
 * live here — counting the share of pixels each candidate ink would fail
 * against, so a split frame could not average itself into the wrong answer —
 * went with the close line it was built for. A mark is placed, never recoloured
 * against its ground, so a mean is enough to choose between two supplied files.
 */

/** sRGB relative luminance, the real formula, not a gamma-space average. */
function relativeLuminance(r: number, g: number, b: number): number {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

async function backdropIsDark(img: Sharp, region: Region): Promise<boolean> {
  const { data, info } = await img
    .clone()
    .extract(region)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  let sum = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    sum += relativeLuminance(data[i]!, data[i + 1]!, data[i + 2]!);
  }
  return sum / (info.width * info.height) < 0.18;
}

export type LockupInput = {
  png: Buffer;
  /** The brand mark, already a finished lockup. Omitted if the brand has none. */
  logo?: Buffer;
  /** A light-ink version, used when the mark would land on a dark backdrop. */
  logoLight?: Buffer;
};

export type LockupResult = { png: Buffer; notes: string[] };

export async function applyLockup(input: LockupInput): Promise<LockupResult> {
  // No mark, nothing to place. The render is already the finished frame, so it
  // is handed back untouched rather than re-encoded for the sake of symmetry.
  if (!input.logo && !input.logoLight) return { png: input.png, notes: [] };

  const notes: string[] = [];
  const base = sharp(input.png);
  const meta = await base.metadata();
  const W = meta.width ?? 0;
  const H = meta.height ?? 0;
  if (!W || !H) throw new Error("lockup: could not read the render's size");

  const x = Math.round(W * GEOM.marginX);
  const logoH = Math.round(H * GEOM.logoHeight);
  const logoY = Math.round(H * GEOM.logoTop);
  const dark = await backdropIsDark(base, {
    left: x,
    top: logoY,
    width: Math.min(Math.round(W * 0.5), W - x),
    height: logoH,
  });

  // A dark-ink mark on a dark backdrop is an invisible mark. Prefer the light
  // version when there is one, and say so plainly when there is not.
  const chosen = dark
    ? (input.logoLight ?? input.logo)
    : (input.logo ?? input.logoLight);
  if (dark && !input.logoLight) {
    notes.push(
      "the mark sits on a dark backdrop and no light version was supplied — " +
        "add brand/logo-light.png if it reads badly",
    );
  }

  const mark = await sharp(chosen!)
    .resize({ height: logoH, fit: "inside", withoutEnlargement: false })
    .png()
    .toBuffer();

  const png = await base
    .composite([{ input: mark, left: x, top: logoY }])
    .png()
    .toBuffer();
  return { png, notes };
}

/**
 * Brand assets live in a `brand/` folder beside the deck, by convention, so a
 * run picks them up without being told. A missing file is not an error — the
 * pipeline still produces frames, it just says what it could not place.
 */
export type BrandAssets = {
  logo?: Buffer;
  logoLight?: Buffer;
  /**
   * The standing look reference: `brand/<stem>/look.png`, or the house one.
   * Applied to every render for this client without being asked for, which is
   * the point of it — and why the price of a frame starts one reference high.
   */
  look?: Buffer;
  /**
   * This brand's cast: `brand/<stem>/cast.png`, a sheet of the characters the
   * client's work is built around. Attached to every frame of every run for
   * this client, like the mark, because a mascot that is only sometimes the
   * right mascot is not a mascot.
   *
   * It is a `frame` reference, not a `look` one — these are things that get
   * drawn, and drawn exactly — but it is never a demand that they be in the
   * picture. Which frames use the cast, and what they are doing in them, is
   * the client's brief and the director's decision. Never falls back to the
   * root folder: one brand's characters in another brand's work is worse than
   * no characters.
   */
  cast?: Buffer;
  /**
   * Pictures this run was handed, each knowing whether it is a register to
   * read or a thing that has to be in the frame. See `references.ts`.
   */
  references: Reference[];
  /** What had to be done to the supplied files, said once per run. */
  notes: string[];
};

/** Every reference this run sends to the image model, the standing look first. */
export function allReferences(assets: BrandAssets): ImageReference[] {
  return [
    ...(assets.look
      ? [{ id: "look", filename: "look.png", data: assets.look }]
      : []),
    ...(assets.cast
      ? [{ id: "cast", filename: "cast.png", data: assets.cast }]
      : []),
    ...assets.references.map((r) => ({
      id: r.handle,
      filename: r.filename,
      data: r.data,
    })),
  ];
}

/**
 * First of these blob keys that exists. `present`, when given, is a listing
 * of the folder already taken, so a miss costs nothing instead of a request.
 */
async function firstBlob(
  keys: string[],
  present?: Set<string>,
): Promise<Buffer | undefined> {
  const store = await blobStore();
  for (const k of keys) {
    if (present && !present.has(k)) continue;
    const b = await store.get(k).catch(() => null);
    if (b) return b;
  }
  return undefined;
}

/** brandKey, or null for a stem that cannot name a folder. */
function safeBrandKey(stem: string, rel: string): string | null {
  try {
    return brandKey(stem, rel);
  } catch {
    return null;
  }
}

/**
 * A file named on the command line. Only the CLI passes `logo`/`look` paths,
 * and it already runs as whoever typed them; every server path goes through
 * the brand blobs instead.
 */
async function maybeFile(file: string | undefined): Promise<Buffer | undefined> {
  if (!file) return undefined;
  try {
    return await readFile(file);
  } catch {
    return undefined;
  }
}

export async function loadBrandAssets(opts: {
  /** CLI only: a logo file on disk, in place of the brand's own. */
  logo?: string;
  /** CLI only: a look file on disk, in place of the brand's own. */
  look?: string;
  /** The document's stem, which names this client's folder under brands/. */
  brand?: string;
  /** Already resolved by `references.ts`; carried through to the render. */
  references?: Reference[];
}): Promise<BrandAssets> {
  // A mark belongs to one client and must never fall back to the root folder:
  // the first brand's logo would then be stamped onto the second brand's work.
  // The look reference is house art direction, so it is shared, and a client
  // may still override it with one of their own. With no brand at all (old
  // CLI use) the root folder stands in for the client folder, as it always did.
  // Any of the usual export formats, because nobody gets handed a logo.png.
  const stems = ["png", "PNG", "jpg", "jpeg", "webp", "svg"];
  const stem = opts.brand;
  const inBrand = (name: string): string[] =>
    stems.flatMap((e) => {
      const k = stem ? safeBrandKey(stem, `${name}.${e}`) : brandRootKey(`${name}.${e}`);
      return k ? [k] : [];
    });
  // One listing of the client's folder answers every "is there a logo.jpg?"
  // at once; the shared root is only probed for the house look.
  const prefix = stem ? safeBrandKey(stem, "") : null;
  const present = prefix
    ? new Set((await (await blobStore()).list(prefix).catch(() => [])).map((o) => o.key))
    : undefined;
  const [rawLogo, rawLight, rawLook, rawCast] = await Promise.all([
    opts.logo ? maybeFile(opts.logo) : firstBlob(inBrand("logo"), present),
    firstBlob(inBrand("logo-light"), present),
    opts.look
      ? maybeFile(opts.look)
      : (async () =>
          (await firstBlob(inBrand("look"), present)) ??
          (stem ? await firstBlob(stems.map((e) => brandRootKey(`look.${e}`))) : undefined))(),
    stem ? firstBlob(inBrand("cast"), present) : undefined,
  ]);

  const notes: string[] = [];
  let logo: Buffer | undefined;
  let logoLight: Buffer | undefined;

  // The render leg posts references to `images.edit` as PNG and the thinking
  // leg declares a media type for them, so a `look.jpg` picked up by the
  // extension sweep above arrived mislabelled at both. Decode it once here and
  // everything downstream can stop guessing.
  const cast = rawCast
    ? await sharp(rawCast)
        .resize({ width: 1536, height: 1536, fit: "inside", withoutEnlargement: true })
        .png()
        .toBuffer()
        .catch(() => {
          notes.push("the cast sheet could not be read as an image; ignored");
          return undefined;
        })
    : undefined;
  if (cast) notes.push("this brand's cast is attached to every frame");

  const look = rawLook
    ? await sharp(rawLook)
        .resize({ width: 1536, height: 1536, fit: "inside", withoutEnlargement: true })
        .png()
        .toBuffer()
        .catch(() => {
          notes.push("the look reference could not be read as an image; ignored");
          return undefined;
        })
    : undefined;

  if (rawLogo) {
    const n = await normaliseLogo(rawLogo);
    logo = n.png;
    notes.push(...n.notes);

    if (rawLight) {
      const l = await normaliseLogo(rawLight);
      logoLight = l.png;
      notes.push(...l.notes);
    } else if (n.luminance < 0.3) {
      // The mark will land on a dark scrim and disappear. If it is one colour,
      // white is that same mark, so derive it rather than nag for a file.
      if (n.monochrome) {
        logoLight = await toWhite(n.png);
        notes.push(
          "the mark is dark and single-colour, so a white version was derived " +
            "for dark backdrops",
        );
      } else {
        // A coloured symbol beside a near-black wordmark is the usual shape of
        // a logo. Whitening all of it would wreck the symbol, so lift only the
        // ink and leave the brand's colours where they are.
        const lift = await liftInkToWhite(n.png);
        if (lift.lifted > 0) {
          logoLight = lift.png;
          notes.push(
            "the mark is dark and multi-colour, so its dark lettering was " +
              "lifted to white for dark backdrops and its colours left intact",
          );
        } else {
          notes.push(
            "the mark is dark and multi-colour, so it was left as-is — add " +
              "brand/logo-light.png if it reads badly on a dark frame",
          );
        }
      }
    }
  }

  const references = opts.references ?? [];
  for (const r of references) {
    notes.push(
      r.role === "frame"
        ? `${r.label} has to appear in every frame`
        : `${r.label} is being read for its look, not its subject`,
    );
  }

  return { logo, logoLight, look, cast, references, notes };
}
