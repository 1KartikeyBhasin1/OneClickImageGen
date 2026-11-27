import { readFile } from "node:fs/promises";
import sharp, { type OverlayOptions, type Region, type Sharp } from "sharp";
import { liftInkToWhite, normaliseLogo, toWhite } from "./logo.ts";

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

async function inkFor(
  img: Sharp,
  region: Region,
): Promise<{ ink: string; needsScrim: boolean; backdropIsDark: boolean }> {
  const { data, info } = await img
    .clone()
    .extract(region)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  let sum = 0;
  const px = info.width * info.height;
  for (let i = 0; i < data.length; i += info.channels) {
    sum += relativeLuminance(data[i]!, data[i + 1]!, data[i + 2]!);
  }
  const Y = sum / px;

  const light = contrast(Y, relativeLuminance(255, 255, 255));
  const dark = contrast(Y, relativeLuminance(0x1a, 0x1a, 0x18));
  const ink = light >= dark ? LIGHT : DARK;

  return {
    ink,
    needsScrim: Math.max(light, dark) < MIN_CONTRAST,
    backdropIsDark: Y < 0.18,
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
  const size = Math.round(H * GEOM.closeSize);
  const baseline = atTop
    ? Math.round(H * GEOM.logoTop) + size
    : Math.round(H * (1 - GEOM.closeBottom));
  const boxW = Math.min(Math.round(W * 0.7), W - x);
  const probe = await inkFor(base, {
    left: atRight ? Math.max(0, W - x - boxW) : x,
    top: Math.max(0, baseline - size),
    width: boxW,
    height: Math.round(size * 1.4),
  });
  const ink = probe.needsScrim ? LIGHT : probe.ink;

  // Mid-tone ground: no ink reads on it, so darken the ground. A soft gradient
  // rather than a bar — the same device the house style already uses at the top
  // of every frame, so it reads as part of the photograph and leaves no seam.
  if (probe.needsScrim) {
    const band = Math.round(H * 0.17);
    const scrim = Buffer.from(
      [
        `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${band}">`,
        `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">`,
        `<stop offset="0%" stop-color="#000" stop-opacity="${atTop ? 0.62 : 0}"/>`,
        `<stop offset="100%" stop-color="#000" stop-opacity="${atTop ? 0 : 0.62}"/>`,
        `</linearGradient></defs>`,
        `<rect width="${W}" height="${band}" fill="url(#g)"/></svg>`,
      ].join(""),
    );
    layers.push({ input: scrim, left: 0, top: atTop ? 0 : H - band });
    notes.push(
      `the ${zone} corner was mid-tone, so a soft gradient was added behind ` +
        "the close line to keep it legible",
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
  /** A finished creative whose look every render should inherit. */
  look?: Buffer;
  /** What had to be done to the supplied files, said once per run. */
  notes: string[];
};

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
}): Promise<BrandAssets> {
  // A mark belongs to one client and must never fall back to the root folder:
  // the first brand's logo would then be stamped onto the second brand's work.
  // The look reference is house art direction, so it is shared, and a client
  // may still override it with one of their own.
  const root = opts.dir ?? "brand";
  const dir = opts.brand ? `${root}/${opts.brand}` : root;
  // Any of the usual export formats, because nobody gets handed a logo.png.
  const stems = ["png", "PNG", "jpg", "jpeg", "webp", "svg"];
  const [rawLogo, rawLight, look] = await Promise.all([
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

  return { logo, logoLight, look, notes };
}
