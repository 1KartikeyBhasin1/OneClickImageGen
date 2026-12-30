import { admit } from "@/auth/guard.ts";
import path from "node:path";
import { resolveDocument } from "../../../../src/lite/documents.ts";
import { referenceThumb } from "../../../../src/lite/references.ts";
import { env } from "../../../../src/env.ts";
import { blobStore } from "../../../../src/storage/blob.ts";

/**
 * The pixels behind one reference tile.
 *
 * Brand folders and runs both sit outside `public/`, which is deliberate: they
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

  // Stored tiles go straight from S3: a short-lived link, cached a little less
  // long than it lives so the browser never holds one that has expired.
  const store = await blobStore();
  if (thumb.key) {
    const ttl = env().S3_URL_TTL_SECONDS;
    const url = await store
      .presignGet(thumb.key, { ttl, contentType: "image/webp" })
      .catch(() => null);
    if (url) {
      return new Response(null, {
        status: 302,
        headers: {
          location: url,
          "cache-control": `private, max-age=${Math.max(0, ttl - 30)}`,
        },
      });
    }
  }

  // The local driver has no links to hand out, so the bytes come through here.
  const bytes = thumb.data ?? (thumb.key ? await store.get(thumb.key) : null);
  if (!bytes) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "image/webp",
      // Keyed by source and its modified time, so a tile never changes under
      // the same address.
      "cache-control": "private, max-age=300",
    },
  });
}
