import { admit } from "@/auth/guard.ts";
import path from "node:path";
import { readSourceBytes, resolveSourceFile } from "@/plans/sources.ts";
import { isClientKey, listClients } from "@/plans/store.ts";

/**
 * Open one of a client's source files, as the Sources panel lists it:
 * `?label=TCT/Week - 6-13 dec/Ask Your Age reel/Ask Your Age reel - notes.md`.
 *
 * The label is looked up in that client's own source list, never turned into
 * a path, so nothing outside the linked folders, the uploads and the studio's
 * files for that client can be read through here.
 */

const TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".md": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

export async function GET(request: Request, { params }: { params: Promise<{ client: string }> }) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client } = await params;
  if (!isClientKey(client) || !(await listClients()).includes(client)) {
    return new Response("No such client.", { status: 404 });
  }
  const label = new URL(request.url).searchParams.get("label") ?? "";
  const source = label ? await resolveSourceFile(client, label) : undefined;
  if (!source) return new Response("Not one of this client's sources.", { status: 404 });

  const type = TYPES[path.extname(source.label).toLowerCase()] ?? "application/octet-stream";
  try {
    const bytes = await readSourceBytes(source.src);
    const name = path.posix.basename(source.label);
    return new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": type,
        "content-disposition": `inline; filename="${name.replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    return new Response("Could not read the file.", { status: 404 });
  }
}
