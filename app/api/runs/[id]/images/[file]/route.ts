import { admit } from "@/auth/guard.ts";
import {
  presignRunFile,
  readRunBinary,
  runFileExists,
} from "../../../../../../src/run/store.ts";
import { isRunId } from "../../../../../../src/lite/run.ts";

/**
 * Serve a drawn frame.
 *
 * Frames hold client brand material, so they are never public: the route
 * checks who is asking and what they are asking for, then hands the browser a
 * short-lived signed link to the object in S3 (or, with the local storage
 * driver, the bytes themselves).
 *
 * Both halves of the path come off a URL, so neither is trusted: the run id has
 * to look like one of ours, and the filename has to be a frame slug and a
 * `.png`. Nothing else resolves.
 *
 * No caching, of the redirect either. `recompose` and tweaks rewrite these
 * files in place at the same key, and the page's `?v=` stamp starts again at 0
 * on every load — so a cached redirect would show the old lockup after a
 * reload, which is exactly the thing you were trying to look at the change in.
 * The signed link itself is unique per request, so S3's copy is always fresh.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; file: string }> },
) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { id, file } = await params;
  if (!isRunId(id) || !/^[a-z0-9][a-z0-9-]*\.png$/.test(file)) {
    return new Response("Not found", { status: 404 });
  }

  const rel = `images/${file}`;
  if (!(await runFileExists(id, rel))) {
    return new Response("Not found", { status: 404 });
  }

  const url = await presignRunFile(id, rel);
  if (url) {
    return new Response(null, {
      status: 302,
      headers: { location: url, "cache-control": "no-store" },
    });
  }

  const png = await readRunBinary(id, rel);
  if (!png) return new Response("Not found", { status: 404 });

  return new Response(new Uint8Array(png), {
    headers: {
      "content-type": "image/png",
      "cache-control": "no-store",
    },
  });
}
