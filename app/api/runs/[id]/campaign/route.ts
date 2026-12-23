import { admit } from "@/auth/guard.ts";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { runDir } from "../../../../../src/run/store.ts";
import { isRunId } from "../../../../../src/lite/run.ts";

/**
 * The campaign document itself, as written to disk.
 *
 * `campaign.md` is the deliverable — the thing that gets read, pasted from and
 * sent on — so it is downloadable rather than only viewable. The page shows the
 * same content; this is the copy you keep.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { id } = await params;
  if (!isRunId(id)) return new Response("Not found", { status: 404 });

  const md = await readFile(path.join(runDir(id), "campaign.md"), "utf8").catch(
    () => null,
  );
  if (md === null) {
    return new Response("This run has no campaign document yet.", {
      status: 404,
    });
  }

  return new Response(md, {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "content-disposition": `attachment; filename="${id}.md"`,
      "cache-control": "no-store",
    },
  });
}
