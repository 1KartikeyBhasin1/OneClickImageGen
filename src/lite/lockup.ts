import { readFile } from "node:fs/promises";
import sharp, { type OverlayOptions, type Region, type Sharp } from "sharp";
import { liftInkToWhite, normaliseLogo, toWhite } from "./logo.ts";
import type { Reference } from "./references.ts";
import type { ImageReference } from "../providers/openai-image.ts";

/**
 * The brand lockup is composited, not drawn.
 *
 * Three of the first five frames silently dropped the closing brand line even
 * though the guard proved the words were in the prompt with a stated position
 * and size. The image model simply does not reliably draw the smallest element
 * in a frame, and three rounds of sharper prompt wording did not move it. It
 * also cannot draw a real brand mark at all — anything it produces in the shape
 * of a logo is a forgery of one.
 *
 * So the division of labour is: the image model draws the headline and the
 * support line, which it does beautifully, and the two elements that have to be
 * exactly right every time — the mark and the close line — are placed here, in
 * code, after the render. Pixel-exact, free, and impossible to drop.
 */

/** Everything is a fraction of the final image, so it holds at any aspect. */
const GEOM = {
  marginX: 0.055,
  logoTop: 0.042,
  logoHeight: 0.055,
  closeBottom: 0.045,
  closeSize: 0.026,
} as const;

const LIGHT = "#FFFFFF";
const DARK = "#1A1A18";

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Pick ink that can actually be read off whatever the image model happened to
 * put behind it.
 *
 * This began as a brightness threshold and that was wrong. A dried riverbed in
 * flat noon light measured 127.3 against a cut-off of 128, so the close line
 * came back white on pale clay — a coin flip decided it. The real problem is
 * that at mid-tone *neither* ink reads, so no threshold can be right. Measure
 * the actual contrast ratio instead, and when the best available ink still
 * fails, stop arguing about ink and darken the ground under it.
 */

/** sRGB relative luminance, the real formula, not a gamma-space average. */
function relativeLuminance(r: number, g: number, b: number): number {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

const contrast = (a: number, b: number): number =>
  (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/** WCAG AA for large text. Below this, the line is decoration, not copy. */
const MIN_CONTRAST = 4.5;

/**
 * The mean was the second wrong statistic here, after the threshold.
 *
 * A Kreo split frame put navy on the left of the probe box and white paper on
 * the right. Averaged, that is a mid-tone, so the probe chose dark ink and
 * then painted it onto the navy half, where it vanished. Both halves of the
 * region had plenty of contrast available; the average described neither.
 *
 * So judge per pixel. Count the share of pixels each candidate ink would FAIL
 * against, pick the ink that fails less, and scrim only when even that one
 * fails on enough of the area to matter. A mean cannot see a hard seam; a
 * failure count cannot miss one.
 */
async function inkFor(
  img: Sharp,
  region: Region,
): Promise<{
  ink: string;
  needsScrim: boolean;
  backdropIsDark: boolean;
  failShare: number;
}> {
  const { data, info } = await img
    .clone()
    .extract(region)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const WHITE = relativeLuminance(255, 255, 255);
  const INK = relativeLuminance(0x1a, 0x1a, 0x18);

  let sum = 0;
  let lightFails = 0;
  let darkFails = 0;
  const px = info.width * info.height;
  for (let i = 0; i < data.length; i += info.channels) {
    const Y = relativeLuminance(data[i]!, data[i + 1]!, data[i + 2]!);
    sum += Y;
    if (contrast(Y, WHITE) < MIN_CONTRAST) lightFails++;
    if (contrast(Y, INK) < MIN_CONTRAST) darkFails++;
  }

  const lightShare = lightFails / px;
  const darkShare = darkFails / px;
  const ink = lightShare <= darkShare ? LIGHT : DARK;
  const failShare = Math.min(lightShare, darkShare);

  return {
    ink,
    // A couple of characters in trouble is survivable. A whole word is not,
    // and a word is about a tenth of a close line — which is exactly what a
    // split frame does to it when the line runs past the seam.
    needsScrim: failShare > 0.1,
    backdropIsDark: sum / px < 0.18,
    failShare,
  };
}

/**
 * Where the close line is composited. The creative picks one per frame and
 * keeps that corner quiet, which is the opposite of reserving a strip in every
 * frame: the layout stays free and only the one nominated corner is spoken for.
 *
 * Top-left is deliberately not offered. The brand mark goes there.
 */
export type CloseZone = "bottom-left" | "bottom-right" | "top-right";

export type LockupInput = {
  png: Buffer;
  closeLine: string;
  /** Which corner the creative left room in. Defaults to the old behaviour. */
  closeZone?: CloseZone;
  /** The brand mark, already a finished lockup. Omitted if the brand has none. */
  logo?: Buffer;
  /** A light-ink version, used when the mark would land on a dark backdrop. */
  logoLight?: Buffer;
};

export type LockupResult = { png: Buffer; notes: string[] };

export async function applyLockup(input: LockupInput): Promise<LockupResult> {
  const notes: string[] = [];
  const base = sharp(input.png);
  const meta = await base.metadata();
  const W = meta.width ?? 0;
  const H = meta.height ?? 0;
  if (!W || !H) throw new Error("lockup: could not read the render's size");

  const x = Math.round(W * GEOM.marginX);
  const layers: OverlayOptions[] = [];

  // --- the mark, top left -------------------------------------------------
  if (input.logo || input.logoLight) {
    const logoH = Math.round(H * GEOM.logoHeight);
    const logoY = Math.round(H * GEOM.logoTop);
    const probe = await inkFor(base, {
      left: x,
      top: logoY,
      width: Math.min(Math.round(W * 0.5), W - x),
      height: logoH,
    });

    // A dark-ink mark on a dark scrim is an invisible mark. Prefer the light
    // version when there is one, and say so plainly when there is not.
    const chosen = probe.backdropIsDark
      ? (input.logoLight ?? input.logo)
      : (input.logo ?? input.logoLight);
    if (probe.backdropIsDark && !input.logoLight) {
      notes.push(
        "the mark sits on a dark backdrop and no light version was supplied — " +
          "add brand/logo-light.png if it reads badly",
      );
    }

    const mark = await sharp(chosen!)
      .resize({ height: logoH, fit: "inside", withoutEnlargement: false })
      .png()
      .toBuffer();
    layers.push({ input: mark, left: x, top: logoY });
  } else {
    notes.push("no logo file found — placed the close line only");
  }

  // --- the close line, in the corner the creative nominated ---------------
  const zone: CloseZone = input.closeZone ?? "bottom-left";
  const atTop = zone === "top-right";
  const atRight = zone !== "bottom-left";
  const baseline = atTop
    ? Math.round(H * GEOM.logoTop) + Math.round(H * GEOM.closeSize)
    : Math.round(H * (1 - GEOM.closeBottom));
  // Probe what the GLYPHS cover, not a flat fraction of the width. The old box
  // was 70% of the frame, which in a split composition reaches across the seam
  // into a half the line never touches, and lets that half decide the colour.
  const ADVANCE = 0.62; // mean advance of Arial Black, as a share of em

  const boxAt = (s: number): Region => {
    const w = Math.max(
      s,
      Math.min(Math.round(input.closeLine.length * s * ADVANCE), W - 2 * x),
    );
    const left = atRight ? Math.max(0, W - x - w) : x;
    const top = Math.max(0, baseline - s);
    return {
      left,
      top,
      width: Math.max(1, Math.min(w, W - left)),
      height: Math.max(1, Math.min(Math.round(s * 1.35), H - top)),
    };
  };

  // When the line is too long for the quiet area it was given, SHRINK IT until
  // it fits. The alternative — which this replaced — was to darken the picture
  // under the overhang, and that put a grey smudge across the clean half of a
  // split frame to rescue one word. Make the type fit the picture; do not
  // damage the picture to fit the type. The floor is where small becomes
  // unreadable, and below it the scrim is the honest last resort.
  const FLOOR = 0.019;
  let size = Math.round(H * GEOM.closeSize);
  let box = boxAt(size);
  let probe = await inkFor(base, box);
  if (probe.needsScrim) {
    for (let f = GEOM.closeSize - 0.002; f >= FLOOR; f -= 0.002) {
      const trySize = Math.round(H * f);
      const tryBox = boxAt(trySize);
      const tryProbe = await inkFor(base, tryBox);
      size = trySize;
      box = tryBox;
      probe = tryProbe;
      if (!tryProbe.needsScrim) {
        notes.push(
          `the close line did not fit the quiet part of the ${zone} corner, so ` +
            `it was set ${Math.round((1 - f / GEOM.closeSize) * 100)}% smaller ` +
            "to sit inside it",
        );
        break;
      }
    }
  }
  const ink = probe.needsScrim ? LIGHT : probe.ink;

  // Mid-tone ground: no ink reads on it, so darken the ground. A soft gradient
  // rather than a bar — the same device the house style already uses at the top
  // of every frame, so it reads as part of the photograph and leaves no seam.
  if (probe.needsScrim) {
    // Feathered and confined to the line itself, not a band across the frame.
    // A full-width gradient under a split frame darkens the clean half too,
    // which reads as a printing fault rather than as part of the picture.
    const pad = Math.round(size * 1.15);
    const sx = Math.max(0, box.left - pad);
    const sy = Math.max(0, box.top - pad);
    const sw = Math.min(W - sx, box.width + pad * 2);
    const sh = Math.min(H - sy, box.height + pad * 2);
    const scrim = Buffer.from(
      [
        `<svg xmlns="http://www.w3.org/2000/svg" width="${sw}" height="${sh}">`,
        `<defs><radialGradient id="g" cx="50%" cy="50%" r="52%">`,
        `<stop offset="0%" stop-color="#000" stop-opacity="0.80"/>`,
        `<stop offset="55%" stop-color="#000" stop-opacity="0.62"/>`,
        `<stop offset="100%" stop-color="#000" stop-opacity="0"/>`,
        `</radialGradient></defs>`,
        `<rect width="${sw}" height="${sh}" fill="url(#g)"/></svg>`,
      ].join(""),
    );
    layers.push({ input: scrim, left: sx, top: sy });
    notes.push(
      `${Math.round(probe.failShare * 100)}% of the ${zone} corner gave no ink ` +
        "enough contrast, so a soft scrim was feathered in behind the close line",
    );
  }

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">`,
    `<text x="${atRight ? W - x : x}" y="${baseline}" fill="${ink}"`,
    ` text-anchor="${atRight ? "end" : "start"}"`,
    ` font-family="Arial Black, Arial Bold, Arial, sans-serif"`,
    ` font-weight="700" font-size="${size}" letter-spacing="${(size * 0.01).toFixed(2)}">`,
    escapeXml(input.closeLine),
    `</text></svg>`,
  ].join("");
  layers.push({ input: Buffer.from(svg), left: 0, top: 0 });

  const png = await base.composite(layers).png().toBuffer();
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
    ...assets.references.map((r) => ({
      id: r.handle,
      filename: r.filename,
      data: r.data,
    })),
  ];
}

/** First of these paths that exists. */
async function first(paths: string[]): Promise<Buffer | undefined> {
  for (const p of paths) {
    const b = await maybe(p);
    if (b) return b;
  }
  return undefined;
}

async function maybe(path: string | undefined): Promise<Buffer | undefined> {
  if (!path) return undefined;
  try {
    return await readFile(path);
  } catch {
    return undefined;
  }
}

export async function loadBrandAssets(opts: {
  logo?: string;
  look?: string;
  dir?: string;
  /** The document's stem, which names this client's folder under brand/. */
  brand?: string;
  /** Already resolved by `references.ts`; carried through to the render. */
  references?: Reference[];
}): Promise<BrandAssets> {
  // A mark belongs to one client and must never fall back to the root folder:
  // the first brand's logo would then be stamped onto the second brand's work.
  // The look reference is house art direction, so it is shared, and a client
  // may still override it with one of their own.
  const root = opts.dir ?? "brand";
  const dir = opts.brand ? `${root}/${opts.brand}` : root;
  // Any of the usual export formats, because nobody gets handed a logo.png.
  const stems = ["png", "PNG", "jpg", "jpeg", "webp", "svg"];
  const [rawLogo, rawLight, rawLook] = await Promise.all([
    opts.logo ? maybe(opts.logo) : first(stems.map((e) => `${dir}/logo.${e}`)),
    first(stems.map((e) => `${dir}/logo-light.${e}`)),
    opts.look
      ? maybe(opts.look)
      : first([
          ...stems.map((e) => `${dir}/look.${e}`),
          ...stems.map((e) => `${root}/look.${e}`),
        ]),
  ]);

  const notes: string[] = [];
  let logo: Buffer | undefined;
  let logoLight: Buffer | undefined;

  // The render leg posts references to `images.edit` as PNG and the thinking
  // leg declares a media type for them, so a `look.jpg` picked up by the
  // extension sweep above arrived mislabelled at both. Decode it once here and
  // everything downstream can stop guessing.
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

  return { logo, logoLight, look, references, notes };
}
