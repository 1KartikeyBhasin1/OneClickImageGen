import { admit } from "@/auth/guard.ts";
import path from "node:path";
import { resolveDocument } from "../../../../src/lite/documents.ts";
import { referenceThumb } from "../../../../src/lite/references.ts";

/**
 * The pixels behind one reference tile.
 *
 * `brand/` and `runs/` both sit outside `public/`, which is deliberate: they
 * hold client material, and a static folder would hand the lot to anyone who
 * guessed a filename. So the picker's thumbnails come through here, where the
 * document names the only brand folder this request may read from and the
 * source is validated before anything is opened.
 */
export async function GET(request: Request) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const params = new URL(request.url).searchParams;
  const name = params.get("document");
  const source = params.get("source");
  if (!name || !source) return new Response("Not found", { status: 404 });

  const doc = await resolveDocument(name).catch(() => null);
  if (!doc) return new Response("Not found", { status: 404 });

  const thumb = await referenceThumb({
    stem: path.parse(doc.file).name,
    source,
  }).catch(() => null);
  if (!thumb) return new Response("Not found", { status: 404 });

  return new Response(new Uint8Array(thumb), {
    headers: {
      "content-type": "image/webp",
      // Keyed by source, and a source is never rewritten in place: an upload
      // that clashes gets a suffix rather than replacing what is there.
      "cache-control": "private, max-age=300",
    },
  });
}
