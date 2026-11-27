import sharp from "sharp";

/**
 * Brands hand over a logo in whatever form their agency last exported it, and
 * that is usually a flat white or black card with the mark sitting on it. Drop
 * that straight onto a photograph and you get the mark inside a visible square.
 *
 * So the file is normalised once, at load: knock the flat ground out to
 * transparency, trim to the mark itself, and work out whether the mark is dark
 * enough to vanish on a dark scrim. None of it is destructive — the file on
 * disk is untouched.
 */

export type NormalisedLogo = {
  png: Buffer;
  notes: string[];
  /**
   * True when every opaque pixel is the same colour — whatever that colour is.
   * A one-colour teal wordmark is as safe to flip to white as a black one; what
   * is not safe is a mark built from several colours.
   */
  monochrome: boolean;
  /** Mean sRGB relative luminance of the mark's own opaque pixels. */
  luminance: number;
};

function relLum(r: number, g: number, b: number): number {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Below this the edge pixel is ground; above it, mark. Between, it feathers. */
const KEY_NEAR = 34;
const KEY_FAR = 95;

export async function normaliseLogo(file: Buffer): Promise<NormalisedLogo> {
  const notes: string[] = [];
  const { data, info } = await sharp(file)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { width: W, height: H } = info;
  const ch = info.channels; // 4, because of ensureAlpha
  const at = (x: number, y: number) => (y * W + x) * ch;

  // --- does it already carry real transparency? ----------------------------
  let clear = 0;
  for (let i = 3; i < data.length; i += ch) if (data[i]! < 250) clear++;
  const alreadyCut = clear / (W * H) > 0.02;

  if (!alreadyCut) {
    // --- is the border one flat colour? ------------------------------------
    const edge: number[][] = [];
    for (let x = 0; x < W; x++) {
      for (const y of [0, H - 1]) {
        const i = at(x, y);
        edge.push([data[i]!, data[i + 1]!, data[i + 2]!]);
      }
    }
    for (let y = 1; y < H - 1; y++) {
      for (const x of [0, W - 1]) {
        const i = at(x, y);
        edge.push([data[i]!, data[i + 1]!, data[i + 2]!]);
      }
    }
    const mean = [0, 1, 2].map(
      (c) => edge.reduce((s, p) => s + p[c]!, 0) / edge.length,
    );
    const spread = Math.max(
      ...[0, 1, 2].map((c) =>
        Math.sqrt(
          edge.reduce((s, p) => s + (p[c]! - mean[c]!) ** 2, 0) / edge.length,
        ),
      ),
    );

    if (spread > 14) {
      notes.push(
        "the logo has no transparency and its edge is not a flat colour, so it " +
          "was placed as-is — export it as a transparent PNG if it shows a box",
      );
    } else {
      // --- key the flat ground out, feathering the edge ---------------------
      //
      // Fixed distance thresholds do not work here. A dark mark sits ~327 units
      // from a white card, so a pixel only 29% covered already clears a cut-off
      // of 95 and is written fully opaque while still carrying most of the card
      // in its colour. The edge then composites onto a photograph as a pale
      // fringe. Scale instead by how far the mark's own body sits from the
      // ground, which makes alpha mean coverage.
      const [br, bg, bb] = [mean[0]!, mean[1]!, mean[2]!];
      const dist = (i: number) =>
        Math.sqrt(
          (data[i]! - br) ** 2 +
            (data[i + 1]! - bg) ** 2 +
            (data[i + 2]! - bb) ** 2,
        );

      let dMax = 0;
      for (let i = 0; i < data.length; i += ch) {
        const d = dist(i);
        if (d > dMax) dMax = d;
      }
      // The body of the mark: everything well clear of the ground. Its mean
      // distance is the yardstick full coverage is measured against.
      let core = 0;
      let coreN = 0;
      for (let i = 0; i < data.length; i += ch) {
        const d = dist(i);
        if (d > dMax * 0.75) {
          core += d;
          coreN++;
        }
      }
      const full = coreN ? core / coreN : dMax;

      let kept = 0;
      for (let i = 0; i < data.length; i += ch) {
        const d = dist(i);
        let a = full > 0 ? Math.round((d / full) * 255) : 0;
        a = a < 10 ? 0 : a > 255 ? 255 : a;
        data[i + 3] = a;

        // Un-premultiply against the ground just removed, so a half-covered
        // edge pixel carries the mark's true colour at half alpha rather than
        // the mark blended with a card that is no longer there.
        if (a > 0 && a < 255) {
          const f = a / 255;
          for (let c = 0; c < 3; c++) {
            const grd = c === 0 ? br : c === 1 ? bg : bb;
            data[i + c] = Math.max(
              0,
              Math.min(255, Math.round((data[i + c]! - (1 - f) * grd) / f)),
            );
          }
        }
        if (a > 8) kept++;
      }

      if (kept / (W * H) < 0.004) {
        // Keying ate the mark. Better a visible box than nothing at all.
        for (let i = 3; i < data.length; i += ch) data[i] = 255;
        notes.push(
          "removing the logo background would have erased the mark itself, so " +
            "the file was left alone",
        );
      } else {
        const hex =
          "#" +
          [br, bg, bb]
            .map((v) => Math.round(v).toString(16).padStart(2, "0"))
            .join("");
        notes.push(
          `knocked the logo's flat ${hex} background out to transparency`,
        );
      }
    }
  }

  // --- trim to the mark, so placement measures the mark and not its padding -
  let x0 = W;
  let y0 = H;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (data[at(x, y) + 3]! > 8) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  const box =
    x1 >= x0 && y1 >= y0
      ? { left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 }
      : { left: 0, top: 0, width: W, height: H };

  // --- what colour is the mark itself? -------------------------------------
  let lumSum = 0;
  let n = 0;
  const sum = [0, 0, 0];
  const sqSum = [0, 0, 0];
  for (let i = 0; i < data.length; i += ch) {
    if (data[i + 3]! < 200) continue;
    for (let c = 0; c < 3; c++) {
      const v = data[i + c]!;
      sum[c]! += v;
      sqSum[c]! += v * v;
    }
    lumSum += relLum(data[i]!, data[i + 1]!, data[i + 2]!);
    n++;
  }
  const luminance = n ? lumSum / n : 0.5;
  // Spread across the mark's own pixels, not saturation: a flat teal has a
  // spread near zero and recolours cleanly, a two-colour mark does not.
  const spreadOfMark = n
    ? Math.max(
        ...[0, 1, 2].map((c) =>
          Math.sqrt(Math.max(0, sqSum[c]! / n - (sum[c]! / n) ** 2)),
        ),
      )
    : 255;
  const monochrome = spreadOfMark < 18;

  const png = await sharp(data, { raw: { width: W, height: H, channels: 4 } })
    .extract(box)
    .png()
    .toBuffer();

  return { png, notes, monochrome, luminance };
}

/** Dark enough to vanish on a dark scrim. */
const INK_LUM = 0.1;
/** Above this a dark pixel is a brand colour, not ink. */
const INK_CHROMA = 60;

/**
 * Lift a mark's dark *ink* to white and leave its colours alone.
 *
 * Most real logos are a coloured symbol next to a near-black wordmark, and
 * flipping the whole thing to white destroys the symbol. Measured on the
 * Jaladhaara mark: the wordmark's navy sits at chroma 42, the globe inside the
 * droplet at 80-141. Low chroma means ink, which is the part that disappears
 * on a dark frame and the part a brand would set in white anyway.
 */
export async function liftInkToWhite(
  png: Buffer,
): Promise<{ png: Buffer; lifted: number }> {
  const { data, info } = await sharp(png)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let lifted = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    if (data[i + 3]! < 8) continue;
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    if (relLum(r, g, b) >= INK_LUM) continue;
    if (Math.max(r, g, b) - Math.min(r, g, b) >= INK_CHROMA) continue;
    data[i] = 255;
    data[i + 1] = 255;
    data[i + 2] = 255;
    lifted++;
  }
  return {
    png: await sharp(data, {
      raw: { width: info.width, height: info.height, channels: 4 },
    })
      .png()
      .toBuffer(),
    lifted,
  };
}

/**
 * A single-colour mark can be flipped to white for use on a dark scrim without
 * telling a lie about the brand. A multi-colour one cannot, so it is left alone
 * and the caller says so.
 */
export async function toWhite(png: Buffer): Promise<Buffer> {
  const { data, info } = await sharp(png)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  for (let i = 0; i < data.length; i += info.channels) {
    data[i] = 255;
    data[i + 1] = 255;
    data[i + 2] = 255;
  }
  return sharp(data, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .png()
    .toBuffer();
}
