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
 *   plans/{client}/...        (was plans/: PDFs and uploaded library files)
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

const CLIENT = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PLAN_KEY = /^\d{4}-\d{2}(-\d{2})?$/;
/** Library names come from uploads: spaces, brackets, & and commas allowed, no slashes. */
const LIBRARY_NAME = /^[\w\-()&, ][\w.\-()&, ]{0,199}$/;

/** A client's prefix in the plans flow: plans/{client}/. */
export function planClientPrefix(client: string): string {
  if (!CLIENT.test(client)) throw new Error(`not a client key: "${client}"`);
  return `plans/${client}/`;
}

/** A plan's rendered PDF: plans/{client}/{key}.pdf. */
export function planPdfKey(client: string, key: string): string {
  if (!PLAN_KEY.test(key)) throw new Error(`not a plan key: "${key}"`);
  return `${planClientPrefix(client)}${key}.pdf`;
}

/** A file uploaded to a client's library: plans/{client}/library/{name}. */
export function planLibraryKey(client: string, name = ""): string {
  if (name === "") return `${planClientPrefix(client)}library/`;
  if (!LIBRARY_NAME.test(name) || name.includes("..")) {
    throw new Error(`not a library file name: "${name}"`);
  }
  return `${planClientPrefix(client)}library/${name}`;
}

/** Asset codes are short and uppercase: "M1", "W4", "G12". */
const ASSET_CODE = /^[A-Z][A-Z0-9]{0,7}$/;

/**
 * A creative kept against one asset: plans/{client}/{key}/creatives/{code}.png
 *
 * Under the plan's own key rather than beside the PDF, so a month's pictures
 * are one prefix: listing them is how the board knows which assets are done,
 * and removing a client still takes them with it.
 */
export function planCreativeKey(client: string, key: string, code: string): string {
  if (!PLAN_KEY.test(key)) throw new Error(`not a plan key: "${key}"`);
  if (!ASSET_CODE.test(code)) throw new Error(`not an asset code: "${code}"`);
  return `${planClientPrefix(client)}${key}/creatives/${code}.png`;
}

/** Every creative kept for one plan: plans/{client}/{key}/creatives/. */
export function planCreativesPrefix(client: string, key: string): string {
  if (!PLAN_KEY.test(key)) throw new Error(`not a plan key: "${key}"`);
  return `${planClientPrefix(client)}${key}/creatives/`;
}

export const PLANS_PREFIX = "plans/";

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
