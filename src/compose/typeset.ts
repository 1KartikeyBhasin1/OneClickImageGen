import { GlobalFonts, createCanvas, loadImage, type SKRSContext2D } from "@napi-rs/canvas";
import { existsSync } from "node:fs";
import path from "node:path";
import type { BrandBrief } from "../schemas/brand.ts";

/**
 * Copy compositing.
 *
 * All campaign text is typeset here, in code, over a finished render — never
 * generated into pixels. Three reasons, in order of how much they matter:
 *
 *  1. Image models still mangle type. A headline rendered into the image comes
 *     back with a dropped letter or an invented ligature often enough that you
 *     cannot ship it, and you only find out after paying for the render.
 *  2. It has to be the brand's actual typeface at an exact size, not an
 *     approximation of it.
 *  3. Copy changes are then free. Rewording a headline re-runs a canvas draw
 *     instead of a render, which is the difference between a cent and a dollar
 *     per revision — and it keeps the image identical, so a copy change can't
 *     silently alter the art.
 *
 * Text is measured with a real font engine rather than estimated from character
 * counts, so wrapping is correct for the actual typeface.
 */

const FONT_DIR = process.env.FONT_DIR ?? "fonts";

export type ComposeTheme = {
  /** Family stack for headlines. */
  display: string;
  /** Family stack for body and CTA. */
  body: string;
  /** Scrim and CTA text colour. */
  dark: string;
  /** Headline and body colour over the scrim. */
  light: string;
  /** CTA pill fill. */
  accent: string;
};

/**
 * Register any font files the user dropped into ./fonts.
 *
 * Brand typefaces are licensed, so they can't ship with the repo — this is the
 * hook for adding them. Without them the stack falls back to whatever the OS
 * has, which is fine for layout review and wrong for final delivery, so the
 * return value says which families actually resolved.
 */
export function loadBrandFonts(dir: string = FONT_DIR): string[] {
  if (!existsSync(dir)) return [];
  // Diffed against what was already there, because GlobalFonts.families lists
  // every font installed on the machine — a couple of hundred on Windows. Only
  // the families this folder contributed are the brand's.
  const before = new Set(GlobalFonts.families.map((f) => f.family));
  GlobalFonts.loadFontsFromDir(path.resolve(dir));
  return GlobalFonts.families.map((f) => f.family).filter((f) => !before.has(f));
}

function quoted(family: string): string {
  return /[^A-Za-z0-9-]/.test(family) ? `"${family}"` : family;
}

/** Build the theme from the brief, falling back where the brief is silent. */
export function themeFor(brief: BrandBrief, available: string[] = []): ComposeTheme {
  const pick = (role: string): string | null =>
    brief.visual.typography.find((t) => t.role.toLowerCase().includes(role))?.family ?? null;

  const has = (family: string | null): boolean =>
    family !== null && (available.includes(family) || GlobalFonts.has(family));

  const stack = (primary: string | null, fallback: string): string =>
    [has(primary) ? quoted(primary!) : null, fallback].filter(Boolean).join(", ");

  const colour = (role: string, fallback: string): string =>
    brief.visual.palette.find((p) => p.role.toLowerCase().includes(role))?.hex ?? fallback;

  return {
    display: stack(pick("display") ?? pick("headline"), 'Georgia, "Segoe UI", sans-serif'),
    body: stack(pick("body"), '"Segoe UI", Helvetica, Arial, sans-serif'),
    dark: colour("primary", "#14181B"),
    light: colour("background", "#F4F1EC"),
    accent: colour("accent", "#C3502E"),
  };
}

type Line = { text: string; width: number };

function wrap(ctx: SKRSContext2D, text: string, maxWidth: number): Line[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: Line[] = [];
  let current = "";

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth || !current) {
      current = candidate;
    } else {
      lines.push({ text: current, width: ctx.measureText(current).width });
      current = word;
    }
  }
  if (current) lines.push({ text: current, width: ctx.measureText(current).width });
  return lines;
}

function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h;
  const n = Number.parseInt(full.slice(0, 6), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}

export type Overlay = {
  /**
   * Optional brand lockup, drawn top-left. Only supplied when it has real
   * transparency — a logo crop with a baked-in white background composites as
   * a white box, which looks worse than no logo at all, so the caller checks
   * before passing it.
   */
  logo?: Buffer;
  headline: string | null;
  subhead: string | null;
  cta: string | null;
};

/**
 * Draw the copy over a rendered image and return a new PNG.
 *
 * Layout is bottom-anchored with a scrim, measured from the bottom up, so a
 * headline that wraps to three lines pushes upward instead of overflowing the
 * frame. Everything scales off the image width, so the same spec composes
 * correctly at 1024x1280 and at 1536x864.
 */
export async function composeCopy(opts: {
  image: Buffer;
  overlay: Overlay;
  theme: ComposeTheme;
}): Promise<Buffer> {
  const { overlay, theme } = opts;
  if (!overlay.headline && !overlay.subhead && !overlay.cta && !overlay.logo) return opts.image;

  const img = await loadImage(opts.image);
  const W = img.width;
  const H = img.height;

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0, W, H);

  const margin = Math.round(W * 0.07);
  const maxWidth = W - margin * 2;

  let headSize = Math.round(W / 11.5);
  const subSize = Math.round(W / 27);
  const ctaSize = Math.round(W / 32);

  ctx.textBaseline = "alphabetic";

  // Measure first, draw second: the scrim height depends on how tall the text
  // block turns out, and the text block depends on wrapping.
  // Fit the headline to two lines by shrinking it, rather than letting a third
  // line push the block (and the scrim with it) up over the picture. The floor
  // is the point where shrinking costs more than the extra line does.
  const wrapHead = () => {
    ctx.font = `600 ${headSize}px ${theme.display}`;
    return overlay.headline ? wrap(ctx, overlay.headline, maxWidth) : [];
  };
  let headLines = wrapHead();
  const minHead = Math.round(W / 16);
  while (headLines.length > 2 && headSize > minHead) {
    headSize = Math.round(headSize * 0.92);
    headLines = wrapHead();
  }
  ctx.font = `400 ${subSize}px ${theme.body}`;
  const subLines = overlay.subhead ? wrap(ctx, overlay.subhead, maxWidth) : [];

  const headLH = headSize * 1.08;
  const subLH = subSize * 1.4;
  const ctaH = overlay.cta ? Math.round(ctaSize * 2.6) : 0;

  // Both gaps are baseline-to-baseline (or baseline-to-edge), so each one has
  // to clear the descenders above it AND the ascenders below it before any
  // breathing room is left. A gap expressed in one type size alone looks
  // correct in the arithmetic and collides on the page.
  const gapHeadSub = headLines.length && subLines.length ? headSize * 0.28 + subSize * 1.2 : 0;
  const gapSubCta = ctaH && (subLines.length || headLines.length) ? subSize * 1.5 : 0;

  const blockH =
    headLines.length * headLH + gapHeadSub + subLines.length * subLH + gapSubCta + ctaH;

  // Scrim: starts well above the text and ramps to near-opaque at the bottom,
  // so copy stays legible over a render we haven't seen yet.
  const scrimTop = Math.max(0, H - blockH - margin * 2.1);
  const scrim = ctx.createLinearGradient(0, scrimTop, 0, H);
  scrim.addColorStop(0, hexToRgba(theme.dark, 0));
  scrim.addColorStop(0.55, hexToRgba(theme.dark, 0.62));
  scrim.addColorStop(1, hexToRgba(theme.dark, 0.92));
  ctx.fillStyle = scrim;
  ctx.fillRect(0, scrimTop, W, H - scrimTop);

  if (overlay.logo) {
    const logo = await loadImage(overlay.logo);
    const lw = Math.round(W * 0.15);
    const lh = Math.round((logo.height / logo.width) * lw);
    // A shadow rather than a plate: the lockup has to read over a frame we
    // have not seen, and a shadow does that without boxing it in.
    ctx.shadowColor = hexToRgba(theme.dark, 0.45);
    ctx.shadowBlur = Math.round(W * 0.02);
    ctx.drawImage(logo, margin, margin, lw, lh);
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
  }

  let y = H - margin;

  if (overlay.cta) {
    ctx.font = `600 ${ctaSize}px ${theme.body}`;
    const label = overlay.cta.toUpperCase();
    const padX = Math.round(ctaSize * 1.1);
    const pillW = Math.min(maxWidth, ctx.measureText(label).width + padX * 2);
    const pillH = ctaH;
    const pillY = y - pillH;
    const r = Math.round(pillH / 2);

    ctx.fillStyle = theme.accent;
    ctx.beginPath();
    ctx.roundRect(margin, pillY, pillW, pillH, r);
    ctx.fill();

    ctx.fillStyle = theme.light;
    ctx.textAlign = "center";
    ctx.fillText(label, margin + pillW / 2, pillY + pillH / 2 + ctaSize * 0.36);
    ctx.textAlign = "left";

    y = pillY - gapSubCta;
  }

  if (subLines.length > 0) {
    ctx.font = `400 ${subSize}px ${theme.body}`;
    ctx.fillStyle = hexToRgba(theme.light, 0.88);
    for (let i = subLines.length - 1; i >= 0; i--) {
      ctx.fillText(subLines[i]!.text, margin, y);
      y -= subLH;
    }
    y -= gapHeadSub - subLH;
  }

  if (headLines.length > 0) {
    ctx.font = `600 ${headSize}px ${theme.display}`;
    ctx.fillStyle = theme.light;
    for (let i = headLines.length - 1; i >= 0; i--) {
      ctx.fillText(headLines[i]!.text, margin, y);
      y -= headLH;
    }
  }

  return canvas.encode("png");
}
