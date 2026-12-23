/**
 * The only place object keys are built.
 *
 * Keys mirror the old folder layout, so the local driver can map them straight
 * back onto disk:
 *
 *   runs/{runId}/...          (was runs/)
 *   documents/{name}          (was decks/)
 *   brands/{stem}/...         (was brand/)
 *   brands/{file}             (brand/ root files such as the shared look.png)
 *
 * Every part is checked here. A key is a path in the local driver, so an
 * unchecked part would be a way to read any file on the machine.
 */

const RUN_ID = /^\d{8}-\d{6}-[a-z0-9][a-z0-9-]*$/;
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const STEM = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function checkRel(rel: string): string {
  const parts = rel.split("/");
  for (const p of parts) {
    if (!SEGMENT.test(p) || p.includes("..")) {
      throw new Error(`unsafe key segment "${p}" in "${rel}"`);
    }
  }
  return parts.join("/");
}

/** A path inside a run: runKey(id, "images/raw/x.png"). rel "" is the run's prefix. */
export function runKey(runId: string, rel = ""): string {
  if (!RUN_ID.test(runId)) throw new Error(`not a run id: "${runId}"`);
  return rel === "" ? `runs/${runId}/` : `runs/${runId}/${checkRel(rel)}`;
}

export const RUNS_PREFIX = "runs/";

export function documentKey(name: string): string {
  if (!SEGMENT.test(name)) throw new Error(`not a document name: "${name}"`);
  return `documents/${name}`;
}

export const DOCUMENTS_PREFIX = "documents/";

/** A path inside a brand folder: brandKey("axiona", "references/x.png"). rel "" is the prefix. */
export function brandKey(stem: string, rel = ""): string {
  if (!STEM.test(stem)) throw new Error(`not a brand stem: "${stem}"`);
  return rel === "" ? `brands/${stem}/` : `brands/${stem}/${checkRel(rel)}`;
}

/** A file directly under brand/, shared by every client (e.g. look.png). */
export function brandRootKey(file: string): string {
  if (!SEGMENT.test(file)) throw new Error(`not a file name: "${file}"`);
  return `brands/${file}`;
}

export const BRANDS_PREFIX = "brands/";

export function contentTypeOf(key: string): string {
  const ext = key.slice(key.lastIndexOf(".") + 1).toLowerCase();
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "gif":
      return "image/gif";
    case "svg":
      return "image/svg+xml";
    case "pdf":
      return "application/pdf";
    case "json":
      return "application/json";
    case "md":
      return "text/markdown; charset=utf-8";
    case "txt":
      return "text/plain; charset=utf-8";
    default:
      return "application/octet-stream";
  }
}
