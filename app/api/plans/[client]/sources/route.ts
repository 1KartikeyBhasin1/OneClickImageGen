import { admit } from "@/auth/guard.ts";
import {
  addToLibrary,
  collectLibrary,
  listLibrary,
  readSources,
  removeFromLibrary,
  saveSources,
} from "@/plans/sources.ts";
import { isClientKey, listClients } from "@/plans/store.ts";

/**
 * What the plan writer reads about a client, besides the
 * earlier plans (see sources.ts).
 *
 *   GET     the linked folders and studio names, the uploaded files, and
 *           what reading them all yields: files, size, left out, made
 *   PUT     { folders, studio } — change what is linked
 *   POST    multipart, field "file" — add an old plan or a document
 *   DELETE  ?name= — remove an uploaded file
 *
 * Free: nothing here calls a model.
 */

async function known(client: string): Promise<boolean> {
  return isClientKey(client) && (await listClients()).includes(client);
}

const NOT_FOUND = () => Response.json({ error: "No such client." }, { status: 404 });

export async function GET(request: Request, { params }: { params: Promise<{ client: string }> }) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client } = await params;
  if (!(await known(client))) return NOT_FOUND();
  const [sources, uploaded, lib] = await Promise.all([readSources(client), listLibrary(client), collectLibrary(client)]);
  return Response.json({
    ...sources,
    uploaded,
    files: lib.files.map(({ label, kind, chars }) => ({ label, kind, chars })),
    chars: lib.files.reduce((s, f) => s + f.chars, 0),
    skipped: lib.skipped,
    made: lib.made,
    studioMade: lib.studio,
  });
}

export async function PUT(request: Request, { params }: { params: Promise<{ client: string }> }) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client } = await params;
  if (!(await known(client))) return NOT_FOUND();
  const body = (await request.json().catch(() => null)) as { folders?: unknown; studio?: unknown } | null;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  await saveSources(client, { folders: list(body?.folders), studio: list(body?.studio) });
  return Response.json({ saved: true });
}

export async function POST(request: Request, { params }: { params: Promise<{ client: string }> }) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client } = await params;
  if (!(await known(client))) return NOT_FOUND();
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return Response.json({ error: "Attach a file." }, { status: 400 });
  if (file.size > 25 * 1024 * 1024) return Response.json({ error: "Files up to 25 MB." }, { status: 400 });
  try {
    const name = await addToLibrary(client, file.name, Buffer.from(await file.arrayBuffer()));
    return Response.json({ name });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ client: string }> }) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client } = await params;
  if (!(await known(client))) return NOT_FOUND();
  const name = new URL(request.url).searchParams.get("name") ?? "";
  try {
    await removeFromLibrary(client, name);
    return Response.json({ removed: name });
  } catch {
    return Response.json({ error: "No such file." }, { status: 404 });
  }
}
