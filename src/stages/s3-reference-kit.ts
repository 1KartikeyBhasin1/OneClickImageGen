import { pdf } from "pdf-to-img";
import sharp from "sharp";
import { MODELS } from "../config.ts";
import type { BrandBrief } from "../schemas/brand.ts";
import {
  BoxFindings,
  type RefKind,
  type ReferenceEntry,
  type ReferenceKit,
} from "../schemas/reference.ts";
import { imageBlock, structured } from "../providers/anthropic.ts";
import { renderImage } from "../providers/openai-image.ts";
import { assertRenderBudget, record, runDir, saveBinary, saveJson } from "../run/store.ts";
import path from "node:path";
import { readFile } from "node:fs/promises";

/**
 * S3 — build the reference kit.
 *
 * Runs on the paid side of the gate, because it spends one render on the style
 * anchor. Everything else here is extraction, not generation.
 *
 * The flow is: rasterise only the pages S2 flagged, ask vision for a bounding
 * box around each wanted asset, crop it out with sharp, and generate one style
 * anchor frame that fixes the grade and lighting for the whole campaign.
 *
 * Why vision for the boxes rather than a layout parser: a brand deck's logo is
 * frequently a flattened image inside a larger composition, so there is no
 * object to extract — the only reliable way to find it is to look at the page.
 */

/** Rasterise at 2x so a crop of a small logo is still usable as a reference. */
const PAGE_SCALE = 2;

/** Pad every crop outward — vision boxes clip tight, and a clipped logo is worse than a loose one. */
const PAD = 0.02;

const BOX_SYSTEM = `You locate things on a page of a brand deck and report where they are.

For each requested item, return a bounding box normalised to the image: x0, y0, x1, y1 each between 0 and 1, origin at the TOP-LEFT, x across and y down.

Rules that matter:
- Box the item itself, generously rather than tightly. Include the whole lockup for a logo (wordmark plus any mark, plus a little clear space) and the whole garment or object for a product. A crop that cuts off an edge is useless; a crop with some background is fine.
- For a full-bleed photograph, the box is the photograph's visible extent — often very close to the whole page.
- If the item is not on this page, or you cannot pick it out with confidence, set \`found: false\` and say what you see instead. A wrong box is much more expensive than an honest miss, because it will be used as a brand reference on every render.
- \`note\` should say what you actually boxed, so a human can check it quickly.

Answer only through the provided schema.`;

export async function buildReferenceKit(opts: {
  runId: string;
  brief: BrandBrief;
  /** Defaults to the copy S1 parked in the run folder. */
  pdfPath?: string;
}): Promise<ReferenceKit> {
  const source = opts.pdfPath ?? path.join(runDir(opts.runId), "source.pdf");
  // "other" has no role in the kit, and the predicate narrows the kind so the
  // hint can be used directly as a ReferenceEntry kind below.
  type UsableHint = BrandBrief["assetHints"][number] & { kind: RefKind };
  const hints = opts.brief.assetHints.filter((h): h is UsableHint => h.kind !== "other");
  const entries: ReferenceEntry[] = [];

  if (hints.length > 0) {
    const doc = await pdf(await readFile(source), { scale: PAGE_SCALE });

    // Group by page: one vision call per page, however many items it holds.
    const byPage = new Map<number, typeof hints>();
    for (const h of hints) {
      if (h.page < 1 || h.page > doc.length) continue; // S2 misread the page number
      byPage.set(h.page, [...(byPage.get(h.page) ?? []), h]);
    }

    let visionCost = 0;

    for (const [page, wanted] of byPage) {
      const pagePng = await doc.getPage(page);
      const meta = await sharp(pagePng).metadata();
      const pw = meta.width ?? 0;
      const ph = meta.height ?? 0;

      const { data, usage } = await structured({
        schema: BoxFindings,
        model: MODELS.thinking,
        effort: "low",
        maxTokens: 4_000,
        system: [{ text: BOX_SYSTEM }],
        content: [
          imageBlock(pagePng),
          {
            type: "text",
            text:
              `This is page ${page} of the deck. Locate these items:\n\n` +
              wanted.map((h, i) => `${i}. [${h.kind}] ${h.describe}`).join("\n"),
          },
        ],
      });
      visionCost += usage.costUsd;

      for (const f of data.findings) {
        const hint = wanted[f.index];
        if (!hint || !f.found || !f.box) continue;

        const left = Math.max(0, Math.round((f.box.x0 - PAD) * pw));
        const top = Math.max(0, Math.round((f.box.y0 - PAD) * ph));
        const width = Math.min(pw - left, Math.round((f.box.x1 - f.box.x0 + PAD * 2) * pw));
        const height = Math.min(ph - top, Math.round((f.box.y1 - f.box.y0 + PAD * 2) * ph));
        if (width < 32 || height < 32) continue; // degenerate box

        const id = `${hint.kind}-${page}-${f.index}`;
        const file = `reference/${id}.png`;
        const crop = await sharp(pagePng).extract({ left, top, width, height }).png().toBuffer();
        await saveBinary(opts.runId, file, crop);

        entries.push({
          id,
          kind: hint.kind,
          file,
          describe: hint.describe,
          sourcePage: page,
          needsReview: true,
          note: f.note,
        });
      }
    }

    await doc.destroy();

    await record(opts.runId, {
      stage: "s3-reference-kit",
      kind: "claude",
      model: MODELS.thinking,
      costUsd: visionCost,
      detail: `located ${entries.length}/${hints.length} assets across ${byPage.size} pages`,
    });
  }

  // The style anchor: one generated frame that fixes the grade, the light and
  // the palette, so every later render has something to match rather than
  // re-inventing the house look from adjectives.
  const anchor = await renderStyleAnchor(opts);
  entries.push(anchor);

  const kit: ReferenceKit = { entries };
  await saveJson(opts.runId, "reference/kit", kit);
  return kit;
}

async function renderStyleAnchor(opts: {
  runId: string;
  brief: BrandBrief;
}): Promise<ReferenceEntry> {
  await assertRenderBudget(opts.runId);
  const { visual } = opts.brief;

  const palette = visual.palette.map((p) => `${p.hex} (${p.role})`).join(", ");
  const prompt = [
    `A single establishing frame that defines a house photographic style. ${visual.imageryStyle}`,
    palette ? `The palette is strictly: ${palette}. No colours outside it.` : "",
    visual.doNot.length > 0 ? `Absolutely avoid: ${visual.doNot.join("; ")}.` : "",
    "No text, no words, no letters, no logos, no signage anywhere in the frame.",
  ]
    .filter(Boolean)
    .join(" ");

  const result = await renderImage({
    prompt,
    aspect: "4:5",
    model: MODELS.imageHero,
    complexity: "high",
    quality: "high",
    raw: true,
  });

  const file = "reference/style-anchor.png";
  await saveBinary(opts.runId, file, result.png);
  await record(opts.runId, {
    stage: "s3-style-anchor",
    kind: "image",
    model: result.model,
    costUsd: result.costUsd,
    detail: "style anchor",
  });

  return {
    id: "anchor",
    kind: "anchor",
    file,
    describe: `Generated style anchor: ${visual.imageryStyle}`,
    sourcePage: null,
    needsReview: true,
    note: null,
  };
}

/** Load the kit's files as upload-ready buffers, newest-first by relevance. */
export async function loadReferences(
  runId: string,
  kit: ReferenceKit,
  kinds: ReferenceEntry["kind"][],
): Promise<{ id: string; filename: string; data: Buffer }[]> {
  const picked = kinds
    .map((k) => kit.entries.find((e) => e.kind === k))
    .filter((e): e is ReferenceEntry => e !== undefined);

  return Promise.all(
    picked.map(async (e) => ({
      id: e.id,
      filename: `${e.id}.png`,
      data: await readFile(path.join(runDir(runId), e.file)),
    })),
  );
}
