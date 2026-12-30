import { admit } from "@/auth/guard.ts";
import path from "node:path";
import { IMAGES_PAUSED, ImagesPausedError } from "../../../src/config.ts";
import { loadModes } from "../../../src/lite/house.ts";
import { isQuality } from "../../../src/lite/cost.ts";
import { resolveDocument, saveUpload } from "../../../src/lite/documents.ts";
import { saveReference } from "../../../src/lite/references.ts";
import { ART_LIMIT } from "../../../src/lite/pipeline.ts";
import { createRun, executeRun, listRuns, markFailed } from "../../../src/lite/run.ts";

/**
 * Starting a run, and listing the ones already made.
 *
 * A run takes minutes — one Claude call and then a frame at a time, each well
 * over a minute — so POST does not wait for it. It claims a run id, starts the
 * work without awaiting it, and answers immediately with the id. The browser
 * goes to that run's page and watches its status, which means a reload, a
 * closed tab or a `next dev` restart loses the view and not the run.
 */

export async function GET(request: Request) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  return Response.json({ runs: await listRuns() });
}

function bad(message: string, status = 400, extra: object = {}) {
  return Response.json({ error: message, ...extra }, { status });
}

export async function POST(request: Request) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const form = await request.formData().catch(() => null);
  if (!form) return bad("Send the run as form data.");

  // ── the document ──────────────────────────────────────────────────────────
  const upload = form.get("upload");
  const chosen = form.get("document");
  let file: string;

  try {
    if (upload instanceof File && upload.size > 0) {
      const saved = await saveUpload({
        filename: upload.name,
        data: Buffer.from(await upload.arrayBuffer()),
        replace: form.get("replace") === "1",
      });
      if (!saved.ok) {
        return bad(
          `There is already a document called ${saved.name}. Use that one, or say to replace it.`,
          409,
          { conflict: saved.name },
        );
      }
      file = saved.doc.file;
    } else if (typeof chosen === "string" && chosen) {
      file = (await resolveDocument(chosen)).file;
    } else {
      return bad("Choose a document, or upload one.");
    }
  } catch (err) {
    return bad(err instanceof Error ? err.message : String(err));
  }

  // ── what to make of it ────────────────────────────────────────────────────
  const mode = String(form.get("mode") ?? "");
  const modes = await loadModes();
  if (!(mode in modes)) {
    return bad(
      `"${mode}" is not a register. The registers are ${Object.keys(modes).join(", ")}.`,
    );
  }

  const count = Number(form.get("count") ?? 2);
  if (!Number.isInteger(count) || count < 1 || count > 6) {
    return bad("Ask for between one and six frames.");
  }

  const quality = String(form.get("quality") ?? "high");
  if (!isQuality(quality)) return bad(`"${quality}" is not a quality.`);

  const steerRaw = form.get("steer");
  const steer = typeof steerRaw === "string" && steerRaw.trim() ? steerRaw.trim() : undefined;

  // Art direction goes on every frame's prompt, not only to the one call that
  // writes the ideas, so it is length-checked here rather than silently cut:
  // half a note is worse direction than none, and nothing downstream could
  // tell the difference.
  const artRaw = form.get("artNote");
  const artNote =
    typeof artRaw === "string" && artRaw.trim() ? artRaw.trim() : undefined;
  if (artNote && artNote.length > ART_LIMIT) {
    return bad(
      `That art direction is ${artNote.length} characters. It rides on every frame's ` +
        `prompt, so keep it under ${ART_LIMIT} — anything longer is a brief, and the ` +
        `brand's standing brief is the place for it.`,
    );
  }

  // ── the pictures ──────────────────────────────────────────────────────────
  // Two ways in, both ending as `<role>:<source>` handles. Nothing here is
  // trusted: the browser sends names, and `resolveReferences` decides on the
  // run whether a name reaches a file it is allowed to read.
  const stem = path.parse(file).name;
  const references: string[] = [];

  for (const value of form.getAll("references")) {
    if (typeof value !== "string") continue;
    if (!value.startsWith("look:") && !value.startsWith("frame:")) {
      return bad(`"${value}" does not say what kind of reference it is.`);
    }
    // A path from a browser is a way to read any file on the machine, so it is
    // refused by name here rather than quietly dropped on the run, where the
    // only trace would be a note nobody reads.
    if (value.includes(":path/")) {
      return bad("A reference has to be one of the pictures offered, not a path.");
    }
    references.push(value);
  }

  const uploads = (["look", "frame"] as const).flatMap((role) =>
    form
      .getAll(`${role}Upload`)
      .filter((u): u is File => u instanceof File && u.size > 0)
      .map((file) => ({ role, file })),
  );

  // Counted before anything is written: each reference is billed in on every
  // frame of the set, so six on six frames is already most of a dollar before
  // the frames themselves. A refusal should not leave files behind either.
  if (references.length + uploads.length > 6) {
    return bad("Six references is the most a set can carry.");
  }

  try {
    for (const { role, file } of uploads) {
      const card = await saveReference({
        stem,
        filename: file.name,
        data: Buffer.from(await file.arrayBuffer()),
      });
      references.push(`${role}:${card.source}`);
    }
  } catch (err) {
    return bad(err instanceof Error ? err.message : String(err));
  }

  // Paused on this branch: a run that would draw is refused here, before its
  // ideas are paid for, rather than after them when the first render is refused.
  // Ideas-only runs cost no pixels and still go through.
  if (IMAGES_PAUSED && form.get("ideasOnly") !== "1") {
    return bad(new ImagesPausedError().message, 409);
  }

  const runId = await createRun({
    file,
    mode,
    count,
    steer,
    artNote,
    ideasOnly: form.get("ideasOnly") === "1",
    quality,
    references,
  }, user.email || user.id);

  // Deliberately not awaited. `executeRun` writes its own failures into
  // its status; the catch is for the unlikely failure of that write itself.
  void executeRun(runId).catch((err: unknown) =>
    markFailed(runId, err instanceof Error ? err.message : String(err)),
  );

  return Response.json({ runId }, { status: 202 });
}
