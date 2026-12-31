import path from "node:path";
import { extractText } from "./extract.ts";
import { loadBrandAssets } from "./lockup.ts";
import { loadVerdicts } from "./verdicts.ts";
import { briefText } from "./brief.ts";
import { resolveReferences } from "./references.ts";
import { LITE_BUDGET, overBudget, perImageCost } from "./cost.ts";
import { inr } from "./money.ts";
import {
  liteCampaign,
  liteMarkdown,
  liteRender,
  withWords,
  type LiteCampaign,
  type Mode,
  type Quality,
} from "./pipeline.ts";
import {
  initRun,
  isRunId,
  listRunFiles,
  listRunIds,
  loadJsonRaw,
  newRunId,
  readRunText,
  runCost,
  saveJson,
  saveText,
  stemFromRunId,
} from "../run/store.ts";
import { query } from "../db/client.ts";

/**
 * One run, driven from anywhere.
 *
 * The CLI used to hold the whole order of operations in its argument-parsing
 * script: load the brand assets, extract, ask for the ideas, check the budget,
 * render, write the document. The web UI needs exactly that order, and a second
 * copy of it would have drifted from the first within a week — so it moved
 * here, and `scripts/lite.ts` and the API routes are both callers.
 *
 * Two things the split has to respect:
 *
 *   - A run takes minutes, so the thing that starts it cannot be the thing that
 *     waits for it. `createRun` claims a run id and returns; `executeRun` does
 *     the work. A browser gets its id in a few milliseconds and watches.
 *   - Progress has to survive the process. A `next dev` restart, a crash, a
 *     closed tab: the run's phase is in the database (the "status"
 *     checkpoint), not in a Map in memory, so whatever is watching can pick the thread back up.
 */

export type Phase =
  | "queued"
  | "extracting"
  | "thinking"
  | "rendering"
  | "done"
  | "failed";

export type RunRequest = {
  /** Path to the source document, as given. */
  file: string;
  /** Its basename, which is what the campaign document records. */
  source: string;
  /** The document's name without extension: the key for briefs, brand assets and verdicts. */
  stem: string;
  mode: Mode;
  count: number;
  steer?: string;
  /**
   * Art direction for the pictures: what has to be in the frame, and how it
   * should look. Where `steer` is spent on the one call that writes the ideas,
   * this is attached to every render as well — see `artBlock` in pipeline.ts.
   * Kept in the request, like the references, so a set drawn tomorrow is drawn
   * to the direction the ideas were written to.
   */
  artNote?: string;
  /** Stop after the thinking: copy and image prompts, no pixels. */
  ideasOnly: boolean;
  quality: Quality;
  logo?: string;
  look?: string;
  /**
   * Pictures handed to this run, as `<role>:<source>` handles — see
   * `references.ts`. Kept in the request rather than resolved and forgotten,
   * so a set drawn tomorrow uses the references the ideas were written with.
   */
  references: string[];
  /**
   * Whether `path/<anywhere on disk>` handles in `references` may be read.
   * True only for a run started from the CLI, which is already running as
   * whoever typed it; a path that arrived over HTTP is a way to read any file
   * on the machine and stays refused. Kept on the request because a run is
   * resolved again when it is rendered or re-rendered a day later, and the
   * references it was written with have to survive that.
   */
  fromCli?: boolean;
};

/**
 * The run's own progress file. Written by us, read by us — the UI polls it, and
 * the CLI leaves it behind as a record of how a run ended.
 */
export type RunStatus = {
  runId: string;
  request: RunRequest;
  phase: Phase;
  detail: string;
  startedAt: string;
  updatedAt: string;
  /** Set when the phase is "failed": the sentence to show the person. */
  error?: string;
  /** Said out loud when a run was asked for pixels and could not have them. */
  budgetNote?: string;
  /** Asset fallbacks, missing logos, short documents: things worth seeing. */
  notes: string[];
};

export type RunEvent =
  | { kind: "phase"; phase: Phase; detail: string }
  | { kind: "note"; text: string }
  | { kind: "extracted"; chars: number; from: string }
  | { kind: "campaign"; campaign: LiteCampaign }
  | { kind: "spend"; label: string; usd: number }
  | { kind: "rendering"; count: number; estimate: number }
  | { kind: "rendered"; saved: string[]; failed: string[] };

/** Where a caller takes its own output from. The CLI prints; the UI ignores it. */
export type Reporter = (e: RunEvent) => void;

// ── status in the database ────────────────────────────────────────────────────────────

export async function readStatus(runId: string): Promise<RunStatus | null> {
  try {
    return ((await loadJsonRaw(runId, "status")) as RunStatus | null) ?? null;
  } catch {
    return null;
  }
}

async function writeStatus(
  runId: string,
  patch: Partial<RunStatus>,
): Promise<RunStatus> {
  const prior = await readStatus(runId);
  if (!prior) throw new Error(`run ${runId} has no status`);
  const next: RunStatus = {
    ...prior,
    ...patch,
    notes: patch.notes ?? prior.notes,
    updatedAt: new Date().toISOString(),
  };
  await saveJson(runId, "status", next);
  return next;
}

/**
 * Write a failure onto a run nobody is waiting for any more.
 *
 * The route that starts a run answers the browser before the work finishes, so
 * by the time something breaks there is no request left to throw to: the status
 * file is the only place a failure can be reported from. Swallows its own
 * errors for the same reason — there is nowhere left to report them either.
 */
export async function markFailed(runId: string, message: string): Promise<void> {
  await writeStatus(runId, {
    phase: "failed",
    detail: "the run stopped",
    error: message,
  }).catch(() => {});
}

// ── starting a run ────────────────────────────────────────────────────────────

/**
 * Claim a run id, make its folder, and record what was asked for. Cheap and
 * immediate: nothing here calls a model or reads the document.
 */
export async function createRun(
  req: Omit<RunRequest, "source" | "stem">,
  createdBy?: string,
): Promise<string> {
  const stem = path.parse(req.file).name;
  const runId = newRunId(`${stem}-lite`);
  await initRun(runId, createdBy);
  const now = new Date().toISOString();
  const status: RunStatus = {
    runId,
    request: { ...req, source: path.basename(req.file), stem },
    phase: "queued",
    detail: "waiting to start",
    startedAt: now,
    updatedAt: now,
    notes: [],
  };
  await saveJson(runId, "status", status);
  return runId;
}

/**
 * Do the run that `createRun` wrote down. Never throws: a failure lands in
 * its status as a sentence, because the only thing watching may be a browser
 * polling that file.
 */
export async function executeRun(
  runId: string,
  report: Reporter = () => {},
): Promise<void> {
  const status = await readStatus(runId);
  if (!status) throw new Error(`run ${runId} has no status`);
  const req = status.request;
  const notes: string[] = [];

  const phase = async (p: Phase, detail: string) => {
    report({ kind: "phase", phase: p, detail });
    await writeStatus(runId, { phase: p, detail, notes });
  };
  const note = async (text: string) => {
    notes.push(text);
    report({ kind: "note", text });
  };

  try {
    // A supplied brand mark is composited after the render rather than drawn,
    // because an image model cannot draw a real mark. Every word in the frame
    // is drawn. A missing logo file costs you the mark, not the run.
    // Resolved before anything is paid for: a handle that no longer points at
    // a file becomes a note here, where it is cheap, rather than a failure
    // halfway through a set of renders.
    const { refs, notes } = await resolveReferences({
      stem: req.stem,
      handles: req.references,
      allowPaths: req.fromCli,
    });
    for (const n of notes) await note(n);

    const assets = await loadBrandAssets({
      logo: req.logo,
      look: req.look,
      brand: req.stem,
      references: refs,
    });
    for (const n of assets.notes) await note(n);

    // What every frame carries: the standing look and this brand's cast, plus
    // whatever was picked. Each one is billed on every frame of the set.
    const attached =
      refs.length + (assets.look ? 1 : 0) + (assets.cast ? 1 : 0);

    await phase("extracting", `reading ${req.source}`);
    const { text, kind } = await extractText(req.file);
    if (text.trim().length < 200) {
      // A scanned deck has no text layer at all. Better to say so than to send
      // three words to the model and bill for a confident guess.
      throw new Error(
        `Only ${text.trim().length} characters came out of ${req.source}. If it is a ` +
          "scanned or image-only document there is no text layer to read — paste the " +
          "content into a .txt and use that, or use the full pipeline, which reads " +
          "pages as images.",
      );
    }
    await saveText(runId, "source.txt", text);
    report({ kind: "extracted", chars: text.length, from: kind });

    const brief = await briefText(req.file);
    if (brief) await note(`standing brief read · ${brief.length} chars`);

    await phase(
      "thinking",
      `one Claude call: brief, idea and ${req.count} image prompts`,
    );
    const campaign = await liteCampaign({
      runId,
      source: req.source,
      text,
      count: req.count,
      mode: req.mode,
      brief,
      verdicts: await loadVerdicts(req.stem),
      // The same reference the renders inherit their look from. The creative
      // director sees it first, so the ideas are made knowing what this client
      // has already published rather than discovering it at render time.
      look: assets.look,
      // Characters change what the ideas are, not only how they are drawn, so
      // the director meets them before writing rather than at render time.
      cast: assets.cast,
      // The pack shot changes what the ideas are, not just how they are drawn:
      // "build a frame around this bottle" is a brief, not a render setting.
      references: refs,
      steer: req.steer,
      artNote: req.artNote,
      // Whether a corner of every frame is spoken for. With no mark on disk
      // nothing is composited at all, and the layout is wholly the model's.
      hasMark: Boolean(assets.logo || assets.logoLight),
    });
    report({ kind: "campaign", campaign });

    const afterText = await runCost(runId);
    report({ kind: "spend", label: "text", usd: afterText.total });

    let saved: string[] = [];
    let failed: string[] = [];
    let budgetNote: string | undefined;

    if (req.ideasOnly) {
      await phase("rendering", "ideas only: nothing to draw");
    } else {
      const over = overBudget({
        spent: afterText.total,
        count: req.count,
        quality: req.quality,
        references: attached,
      });
      if (over) {
        // The thinking is paid for and cannot be repeated — asking again gives
        // different ideas — so a budget stop keeps it and says why no pixels
        // followed. The prompts stay on disk and can be rendered later.
        budgetNote = over;
        await note(over);
        await phase("rendering", "stopped short of the renders: over budget");
      } else {
        const each = perImageCost(req.quality, attached);
        report({
          kind: "rendering",
          count: campaign.creatives.length,
          estimate: campaign.creatives.length * each,
        });
        await phase(
          "rendering",
          `drawing ${campaign.creatives.length} frames (~${inr(campaign.creatives.length * each)})`,
        );
        ({ saved, failed } = await liteRender({
          runId,
          campaign,
          quality: req.quality,
          assets,
          artNote: req.artNote,
        }));
        report({ kind: "rendered", saved, failed });
        for (const f of failed) await note(f);
      }
    }

    // Nothing was drawn, and nothing was meant to be: the document says so once
    // at the top rather than reporting every frame as a failure.
    const nothingDrawn = req.ideasOnly || Boolean(budgetNote);
    await liteMarkdown({
      runId,
      campaign,
      source: req.source,
      saved,
      mode: req.mode,
      ideasOnly: nothingDrawn,
      references: refs,
      artNote: req.artNote,
    });

    await writeStatus(runId, {
      phase: "done",
      detail: nothingDrawn
        ? `${campaign.creatives.length} ideas with image prompts, nothing drawn`
        : `${saved.length} of ${campaign.creatives.length} frames drawn`,
      notes,
      budgetNote,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await writeStatus(runId, {
      phase: "failed",
      detail: "the run stopped",
      error: message,
      notes,
    });
    report({ kind: "note", text: message });
  }
}

// ── rendering a campaign that already exists ──────────────────────────────────

export async function loadCampaign(runId: string): Promise<LiteCampaign> {
  // Read through `withWords`, so a run made before the copy was freed of its
  // headline-and-support-line shape still opens, tweaks and re-renders.
  const raw = await loadJsonRaw(runId, "lite-campaign");
  if (raw === null) throw new Error(`${runId} has no campaign yet`);
  // Runs made before the writer recorded the ideas it threw away have no
  // `rejected` list; read them as an empty one so they still open.
  const c = raw as LiteCampaign;
  return withWords({ ...c, rejected: c.rejected ?? [] });
}

/** Which frames of a run are on disk. The honest answer to "is it drawn yet". */
export async function renderedFrames(runId: string): Promise<string[]> {
  const files = await listRunFiles(runId, "images").catch(() => [] as string[]);
  return files.filter((f) => f.endsWith(".png")).map((f) => f.replace(/\.png$/, ""));
}

/**
 * Draw the prompts a run already wrote.
 *
 * This is what makes the ideas-only path worth having. The text leg is the
 * expensive, non-repeatable half: ask for the ideas again and you get different
 * ones, so "render the two I just read" was impossible without paying to
 * re-roll and hoping. The campaign is already on disk in full, prompts
 * included, so this reads it back and goes straight to pixels — no model call,
 * no new run folder, no chance of rendering something other than what was
 * approved.
 */
export async function renderExisting(opts: {
  runId: string;
  quality: Quality;
  /** Render frames that already exist, and pay for them twice. */
  again?: boolean;
  /**
   * Draw only these frames, by slug, and leave the rest of the set alone.
   *
   * One wrong word in one frame used to mean redrawing the whole set and
   * hoping the other four came back as good — so the cheap fix was to not fix
   * it. Naming a frame is itself the explicit ask that `again` exists for, so
   * `--only` does not additionally need `--again`.
   */
  only?: string[];
  logo?: string;
  look?: string;
  /**
   * Art direction for this draw. Given, it replaces whatever the run was
   * started with — the prompts are on disk and unchanged, so this is the one
   * thing you can still change about the picture without paying to think
   * again. Omitted, the run's own direction is read back off its request, so a
   * set drawn a day later is drawn to what the ideas were written to.
   */
  artNote?: string;
  report?: Reporter;
}): Promise<{ saved: string[]; failed: string[] }> {
  const report = opts.report ?? (() => {});
  const { runId } = opts;
  const campaign = await loadCampaign(runId);
  const status = await readStatus(runId);
  const stem = stemFromRunId(runId);
  const artNote = opts.artNote?.trim() || status?.request.artNote;

  // The references the ideas were written with, read back off the run rather
  // than asked for again. A frame built around a pack shot is wrong without it,
  // and the person clicking "draw these" a day later is not being asked to
  // remember which pictures yesterday's ideas assumed.
  const { refs, notes } = await resolveReferences({
    stem,
    handles: status?.request.references ?? [],
    allowPaths: status?.request.fromCli,
  });
  for (const n of notes) report({ kind: "note", text: n });

  const assets = await loadBrandAssets({
    logo: opts.logo,
    look: opts.look,
    brand: stem,
    references: refs,
  });
  for (const n of assets.notes) report({ kind: "note", text: n });
  const attached = refs.length + (assets.look ? 1 : 0) + (assets.cast ? 1 : 0);

  // Rendering a run that already has frames is paying twice for the same
  // pictures. It is a legitimate thing to want — a failed frame, a changed
  // prompt — so it is allowed, but only when it is asked for by name.
  const only = opts.only?.length ? new Set(opts.only) : null;
  if (only) {
    const known = new Set(campaign.creatives.map((c) => c.id));
    const unknown = [...only].filter((slug) => !known.has(slug));
    if (unknown.length > 0) {
      throw new Error(
        `${runId} has no frame called ${unknown.join(", ")}. It has: ` +
          [...known].join(", "),
      );
    }
  }
  const drawing = only
    ? campaign.creatives.filter((c) => only.has(c.id))
    : campaign.creatives;

  // Frames being left alone are already drawn and stay drawn; they are not
  // what the guard below is about, and they have to go back into the document
  // at the end or re-rendering one frame would unlink the other four.
  const untouched = only
    ? (await renderedFrames(runId))
        .filter((slug) => !only.has(slug))
        .map((slug) => `images/${slug}.png`)
    : [];

  const done = (await renderedFrames(runId)).filter(
    (slug) => !only || only.has(slug),
  );
  if (done.length > 0 && !opts.again && !only) {
    throw new Error(
      `${runId} already has ${done.length} drawn frame(s). Rendering again would bill ` +
        "for the same pictures. Ask for it again explicitly if that is what you want, " +
        "or change one frame with a tweak instead.",
    );
  }

  const spent = await runCost(runId);
  const n = drawing.length;
  const each = perImageCost(opts.quality, attached);
  const over = overBudget({
    spent: spent.total,
    count: n,
    quality: opts.quality,
    references: attached,
  });
  if (over) throw new Error(over);

  if (status) {
    await writeStatus(runId, {
      phase: "rendering",
      detail: `drawing ${n} approved frames (~${inr(n * each)})`,
      // Direction given at the draw replaces what the run recorded, so the run
      // page shows what these frames were actually drawn to rather than what
      // was asked for yesterday.
      ...(artNote !== status.request.artNote
        ? { request: { ...status.request, artNote } }
        : {}),
    });
  }
  report({ kind: "rendering", count: n, estimate: n * each });

  let saved: string[] = [];
  let failed: string[] = [];
  try {
    ({ saved, failed } = await liteRender({
      runId,
      campaign: { ...campaign, creatives: drawing },
      quality: opts.quality,
      assets,
      artNote,
    }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (status) {
      await writeStatus(runId, {
        phase: "failed",
        detail: "the renders stopped",
        error: message,
      });
    }
    throw err;
  }
  report({ kind: "rendered", saved, failed });

  // Rewrite campaign.md so it links the frames instead of saying none were
  // drawn. The saved campaign holds the creatives but not the run's own
  // provenance line, so the document filename and the register come back off
  // the `_From x.pdf · N creatives · <register>` line already written. Nothing
  // to persist, nothing to pass twice.
  const priorMd =
    (await readRunText(runId, "campaign.md").catch(() => null)) ?? "";
  const prov = /_From (.+?) [^ ]+ \d+ creatives [^ ]+ (\S+) register/.exec(priorMd);
  await liteMarkdown({
    runId,
    campaign,
    source: prov?.[1] ?? status?.request.source ?? `${stemFromRunId(runId)}.pdf`,
    saved: [...untouched, ...saved],
    mode: prov?.[2] ?? status?.request.mode ?? "conceptual",
    references: refs,
    artNote,
  });

  if (status) {
    await writeStatus(runId, {
      phase: "done",
      detail: `${saved.length} of ${n} frames drawn`,
      budgetNote: undefined,
    });
  }
  return { saved, failed };
}

// ── listing what has been made ────────────────────────────────────────────────

export type RunSummary = {
  runId: string;
  stem: string;
  phase: Phase;
  detail: string;
  source: string;
  mode: string;
  ideasOnly: boolean;
  creatives: number;
  images: number;
  bigIdea?: string;
  tagline?: string;
  brand?: string;
  costUsd: number;
  updatedAt: string;
  /**
   * In progress, but nothing has touched it for a while. A `next dev` restart
   * kills a run mid-flight and there is no way to tell that from a slow render,
   * so the UI says "stalled?" rather than lying in either direction.
   */
  stale: boolean;
};

const STALE_AFTER_MS = 6 * 60 * 1000;

/**
 * Every lite run, newest first. The run id starts with a sortable timestamp,
 * so the sort is the id.
 */
export async function listRuns(limit = 40): Promise<RunSummary[]> {
  // One query for state and cost, then the frame listings in parallel. Doing
  // it run by run costs several round trips each to a remote DB and S3.
  const r = await query<{
    id: string;
    updated_at: Date;
    status: RunStatus | null;
    creatives: number | null;
    big_idea: string | null;
    tagline: string | null;
    brand: string | null;
    has_campaign: boolean;
    cost: number | null;
  }>(
    `SELECT r.id, r.updated_at, s.data AS status,
            jsonb_array_length(c.data->'creatives') AS creatives,
            c.data->>'bigIdea' AS big_idea,
            c.data->>'tagline' AS tagline,
            c.data->'brand'->>'name' AS brand,
            (c.run_id IS NOT NULL) AS has_campaign,
            (SELECT SUM(cost_usd) FROM ledger l
              WHERE l.run_id = r.id AND l.kind IN ('claude', 'image')) AS cost
       FROM runs r
       LEFT JOIN run_checkpoints s ON s.run_id = r.id AND s.name = 'status'
       LEFT JOIN run_checkpoints c ON c.run_id = r.id AND c.name = 'lite-campaign'
      WHERE s.run_id IS NOT NULL OR c.run_id IS NOT NULL
      ORDER BY r.id DESC
      LIMIT $1`,
    [limit],
  );
  const frames = await Promise.all(r.rows.map((row) => renderedFrames(row.id)));
  return r.rows.map((row, i) =>
    toSummary({
      runId: row.id,
      status: row.status,
      campaign: row.has_campaign
        ? {
            creatives: row.creatives ?? 0,
            bigIdea: row.big_idea ?? undefined,
            tagline: row.tagline ?? undefined,
            brand: row.brand ?? undefined,
          }
        : null,
      images: frames[i]?.length ?? 0,
      costUsd: Number(row.cost ?? 0),
      rowUpdatedAt: row.updated_at.toISOString(),
    }),
  );
}

export async function summarise(runId: string): Promise<RunSummary | null> {
  const status = await readStatus(runId);
  const campaign = await loadCampaign(runId).catch(() => null);
  // A run with neither is not a lite run: an older full-pipeline run, or a
  // fixture. Nothing to show.
  if (!status && !campaign) return null;
  const [images, cost, rowUpdated] = await Promise.all([
    renderedFrames(runId),
    runCost(runId),
    status ? Promise.resolve("") : rowUpdatedAt(runId),
  ]);
  return toSummary({
    runId,
    status,
    campaign: campaign
      ? {
          creatives: campaign.creatives.length,
          bigIdea: campaign.bigIdea,
          tagline: campaign.tagline,
          brand: campaign.brand.name,
        }
      : null,
    images: images.length,
    costUsd: cost.total,
    rowUpdatedAt: rowUpdated,
  });
}

function toSummary(x: {
  runId: string;
  status: RunStatus | null;
  campaign: { creatives: number; bigIdea?: string; tagline?: string; brand?: string } | null;
  images: number;
  costUsd: number;
  rowUpdatedAt: string;
}): RunSummary {
  const { runId, status, campaign, images } = x;
  const updatedAt = status?.updatedAt ?? x.rowUpdatedAt;
  const running =
    status?.phase === "queued" ||
    status?.phase === "extracting" ||
    status?.phase === "thinking" ||
    status?.phase === "rendering";
  return {
    runId,
    stem: status?.request.stem ?? stemFromRunId(runId),
    phase: status?.phase ?? (campaign ? "done" : "failed"),
    detail: status?.detail ?? (campaign ? "made before runs kept a status" : ""),
    source: status?.request.source ?? "",
    mode: status?.request.mode ?? "",
    ideasOnly: status?.request.ideasOnly ?? images === 0,
    creatives: campaign?.creatives ?? 0,
    images,
    bigIdea: campaign?.bigIdea,
    tagline: campaign?.tagline,
    brand: campaign?.brand,
    costUsd: x.costUsd,
    updatedAt,
    stale: running && Date.now() - Date.parse(updatedAt) > STALE_AFTER_MS,
  };
}

/** The runs row's own clock, for a run that never wrote a status. */
async function rowUpdatedAt(runId: string): Promise<string> {
  const r = await query<{ updated_at: Date | null }>(
    `SELECT updated_at FROM runs WHERE id = $1`,
    [runId],
  ).catch(() => null);
  return (r?.rows[0]?.updated_at ?? new Date(0)).toISOString();
}

// Both of these moved to the store, which is where run ids are made: the
// reference module needs them and cannot import this one without a cycle.
// Re-exported because every route already asks this module for them.
export { isRunId, stemFromRunId };

export { LITE_BUDGET };
