import { admit } from "@/auth/guard.ts";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { runDir } from "../../../../../../src/run/store.ts";
import { isRunId } from "../../../../../../src/lite/run.ts";

/**
 * Serve a drawn frame.
 *
 * `runs/` is deliberately outside `public/` — it holds client brand material
 * and is kept out of the repo — so the frames are served by a route that checks
 * what it is being asked for rather than by the static handler.
 *
 * Both halves of the path come off a URL, so neither is trusted: the run id has
 * to look like one of ours, and the filename has to be a frame slug and a
 * `.png`. Nothing else resolves.
 *
 * No caching. `recompose` rewrites these files in place at the same name, and a
 * cached copy of the old lockup is exactly the thing you were trying to look at
 * the change in.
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

  const png = await readFile(path.join(runDir(id), "images", file)).catch(
    () => null,
  );
  if (!png) return new Response("Not found", { status: 404 });

  return new Response(new Uint8Array(png), {
    headers: {
      "content-type": "image/png",
      "cache-control": "no-store",
    },
  });
}
