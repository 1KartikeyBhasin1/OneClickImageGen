import path from "node:path";
import { readFile, access } from "node:fs/promises";
import sharp from "sharp";
import type { BrandBrief } from "../schemas/brand.ts";
import type { AssetSpec, DeliverablePlan } from "../schemas/campaign.ts";
import { ReferenceKit } from "../schemas/reference.ts";
import { composeCopy, loadBrandFonts, themeFor, type ComposeTheme } from "../compose/typeset.ts";
import { renderImage, type ImageReference } from "../providers/openai-image.ts";
import {
  assertRenderBudget,
  exists,
  loadJson,
  record,
  runDir,
  saveBinary,
  saveJson,
} from "../run/store.ts";
import { assetPath, rawPath } from "./s8-compile.ts";

/**
 * S9 — render.
 *
 * The only stage that spends real money per asset, so it is built to be
 * resumable and interruptible rather than fast. Each asset is independent:
 * budget check, render, composite, save, ledger. A crash on asset 19 leaves
 * the first 18 on disk and a ledger that says exactly what they cost.
 *
 * Concurrency is capped low on purpose. The image API rate-limits, and a
 * failure on a parallel batch of 20 is a failure you have already paid for.
 */

const CONCURRENCY = Number(process.env.RENDER_CONCURRENCY ?? 4);

export type RenderedAsset = {
  specId: string;
  deliverableId: string;
  type: AssetSpec["type"];
  file: string;
  /** The un-composited frame, kept so copy can be re-typeset for free. */
  raw: string;
  aspect: string;
  costUsd: number;
  error: string | null;
  /** Already on disk from an earlier run; nothing was billed for it this time. */
  skipped?: boolean;
};

/**
 * Resolve a spec's wanted references against the kit.
 *
 * S8 writes kinds ("anchor", "product") rather than concrete ids, because at
 * compile time it does not know what the kit actually managed to extract from
 * the deck. Matching on either means a spec stays valid whether the kit has a
 * specific crop or just the kind.
 */
async function resolveRefs(
  runId: string,
  kit: ReferenceKit | null,
  wanted: string[],
): Promise<ImageReference[]> {
  if (!kit) return [];

  const picked = wanted
    .map((w) => kit.entries.find((e) => e.id === w) ?? kit.entries.find((e) => e.kind === w))
    .filter((e): e is NonNullable<typeof e> => e !== undefined);

  const unique = [...new Map(picked.map((e) => [e.id, e])).values()];

  return Promise.all(
    unique.map(async (e) => ({
      id: e.id,
      filename: `${e.id}.png`,
      data: await readFile(path.join(runDir(runId), e.file)),
    })),
  );
}

/**
 * The brand lockup, but only if it will composite cleanly.
 *
 * A logo cropped out of a PDF page is usually opaque — it carries the page's
 * white or coloured background with it. Dropping that onto a photograph puts a
 * rectangle in the corner, so an opaque lockup is skipped rather than shipped.
 */
async function usableLogo(runId: string, kit: ReferenceKit | null): Promise<Buffer | undefined> {
  const entry = kit?.entries.find((e) => e.kind === "logo");
  if (!entry) return undefined;

  try {
    const buf = await readFile(path.join(runDir(runId), entry.file));
    const stats = await sharp(buf).stats();
    return stats.isOpaque ? undefined : buf;
  } catch {
    return undefined;
  }
}

async function mapPool<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;

  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++;
      const item = items[i];
      if (i >= items.length || item === undefined) return;
      results[i] = await fn(item, i);
    }
  });

  await Promise.all(workers);
  return results;
}

async function onDisk(runId: string, rel: string): Promise<boolean> {
  try {
    await access(path.join(runDir(runId), rel));
    return true;
  } catch {
    return false;
  }
}

async function renderOne(opts: {
  runId: string;
  spec: AssetSpec;
  theme: ComposeTheme;
  kit: ReferenceKit | null;
  logo: Buffer | undefined;
  /** Re-render assets that are already on disk. */
  force: boolean;
}): Promise<RenderedAsset> {
  const { spec } = opts;
  const base: Omit<RenderedAsset, "costUsd" | "error"> = {
    specId: spec.id,
    deliverableId: spec.deliverableId,
    type: spec.type,
    file: assetPath(spec),
    raw: rawPath(spec),
    aspect: spec.aspect,
  };

  // Resume rather than re-render. A run interrupted at asset 19 — rate limit,
  // closed tab, Ctrl-C — resumes by re-running the same command, and the 18
  // frames already paid for are left alone.
  //
  // The composite is redone from the saved raw rather than also skipped, so a
  // crash between the two writes repairs itself, and it costs nothing.
  if (!opts.force && (await onDisk(opts.runId, base.raw))) {
    try {
      const raw = await readFile(path.join(runDir(opts.runId), base.raw));
      await saveBinary(
        opts.runId,
        base.file,
        spec.overlay
          ? await composeCopy({
              image: raw,
              overlay: { ...spec.overlay, logo: opts.logo },
              theme: opts.theme,
            })
          : raw,
      );
      return { ...base, costUsd: 0, error: null, skipped: true };
    } catch {
      // Unreadable raw — fall through and pay for it again.
    }
  }

  try {
    // Checked per asset rather than once up front, so a run that is already
    // near the cap stops mid-batch instead of overshooting it by 20 renders.
    await assertRenderBudget(opts.runId);

    const result = await renderImage({
      prompt: spec.prompt,
      aspect: spec.aspect,
      model: spec.model,
      complexity: spec.complexity,
      quality: spec.type === "slide" ? "high" : "xhigh",
      references: await resolveRefs(opts.runId, opts.kit, spec.referenceAssetIds),
    });

    await saveBinary(opts.runId, base.raw, result.png);

    const composed = spec.overlay
      ? await composeCopy({
          image: result.png,
          overlay: { ...spec.overlay, logo: opts.logo },
          theme: opts.theme,
        })
      : result.png;

    await saveBinary(opts.runId, base.file, composed);

    await record(opts.runId, {
      stage: `s9-${spec.type}`,
      kind: "image",
      model: result.model,
      costUsd: result.costUsd,
      detail: `${spec.id} · ${spec.aspect} · ${spec.complexity}`,
    });

    return { ...base, costUsd: result.costUsd, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // A failed asset is recorded and skipped, never thrown: one refused prompt
    // in a batch of 30 should not discard the 29 that were paid for.
    await record(opts.runId, {
      stage: `s9-${spec.type}`,
      kind: "note",
      model: spec.model,
      costUsd: 0,
      detail: `FAILED ${spec.id}: ${message}`,
    });
    return { ...base, costUsd: 0, error: message };
  }
}

export async function renderAll(opts: {
  runId: string;
  brief: BrandBrief;
  specs: AssetSpec[];
  /** Progress callback for the UI's SSE stream. */
  onProgress?: (done: number, total: number, asset: RenderedAsset) => void;
  /** Re-render everything, including assets already on disk. */
  force?: boolean;
}): Promise<RenderedAsset[]> {
  const families = loadBrandFonts();
  const theme = themeFor(opts.brief, families);

  const kit = (await exists(opts.runId, "reference/kit"))
    ? await loadJson(opts.runId, "reference/kit", ReferenceKit)
    : null;
  const logo = await usableLogo(opts.runId, kit);

  let done = 0;
  const assets = await mapPool(opts.specs, CONCURRENCY, async (spec) => {
    const asset = await renderOne({
      runId: opts.runId,
      spec,
      theme,
      kit,
      logo,
      force: opts.force ?? false,
    });
    done += 1;
    opts.onProgress?.(done, opts.specs.length, asset);
    return asset;
  });

  await saveJson(opts.runId, "renders", { assets });

  const failed = assets.filter((a) => a.error !== null);
  const skipped = assets.filter((a) => a.skipped).length;
  await record(opts.runId, {
    stage: "s9-render",
    kind: "note",
    model: "-",
    costUsd: 0,
    detail:
      `${assets.length - failed.length}/${assets.length} rendered` +
      (skipped > 0 ? ` (${skipped} reused from disk)` : "") +
      (families.length > 0 ? ` · fonts: ${families.length} families` : " · OS fallback fonts") +
      (logo ? " · logo composited" : " · no transparent logo in kit") +
      (failed.length > 0 ? ` · FAILED: ${failed.map((f) => f.specId).join(", ")}` : ""),
  });

  return assets;
}

/** Re-typeset copy over frames that are already paid for. Costs nothing. */
export async function recomposeCopy(opts: {
  runId: string;
  brief: BrandBrief;
  specs: AssetSpec[];
}): Promise<number> {
  const theme = themeFor(opts.brief, loadBrandFonts());
  const kit = (await exists(opts.runId, "reference/kit"))
    ? await loadJson(opts.runId, "reference/kit", ReferenceKit)
    : null;
  const logo = await usableLogo(opts.runId, kit);
  let n = 0;

  for (const spec of opts.specs) {
    if (!spec.overlay) continue;
    const raw = path.join(runDir(opts.runId), rawPath(spec));
    let image: Buffer;
    try {
      image = await readFile(raw);
    } catch {
      continue; // never rendered, or rendered before raws were kept
    }
    await saveBinary(
      opts.runId,
      assetPath(spec),
      await composeCopy({ image, overlay: { ...spec.overlay, logo }, theme }),
    );
    n += 1;
  }

  return n;
}

/** Which assets belong to a deliverable — used by the UI's regenerate button. */
export function specsFor(specs: AssetSpec[], deliverableId: string): AssetSpec[] {
  return specs.filter((s) => s.deliverableId === deliverableId);
}

export function renderSummary(plan: DeliverablePlan, specs: AssetSpec[]): string {
  const by = (t: AssetSpec["type"]) => specs.filter((s) => s.type === t).length;
  return (
    `${specs.length} renders: ${by("still")} stills, ` +
    `${by("slide")} slides across ${plan.carousels.length} carousels, ` +
    `${by("keyframe")} key frames across ${plan.reels.length} reels`
  );
}
