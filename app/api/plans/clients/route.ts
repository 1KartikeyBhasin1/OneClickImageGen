import { admit } from "@/auth/guard.ts";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { DECKS_DIR } from "@/config.ts";
import { readSources, saveSources } from "@/plans/sources.ts";
import { createClient, deleteClient, isClientKey, listClients } from "@/plans/store.ts";

/**
 * Adding a client from the plans page.
 *
 *   GET   what can be linked and is not yet: client folders in the reels repo,
 *         and the image studio's documents — the form offers them
 *   POST  { name, descriptor, folders, studio } — make the client's folder,
 *         with their name and line in client.json and their links in
 *         sources.json. Their first plan is written from those files.
 *   DELETE ?client=<key> — a client who has left: their folder in plans/ is
 *         deleted for good (see deleteClient).
 *
 * Free: nothing here calls a model.
 */

/** Where the team keeps a folder per client, as sources.json links them. */
const REELS_CLIENTS = process.env.REELS_CLIENTS ?? "../prometrix-reels/clients";

async function linkedAlready(): Promise<{ folders: Set<string>; studio: Set<string> }> {
  const all = await Promise.all((await listClients()).map(readSources));
  const norm = (f: string) => path.resolve(f).toLowerCase();
  return {
    folders: new Set(all.flatMap((s) => s.folders.map(norm))),
    studio: new Set(all.flatMap((s) => s.studio.map((x) => x.toLowerCase()))),
  };
}

export async function GET(request: Request) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const linked = await linkedAlready();
  const dirs = await readdir(REELS_CLIENTS, { withFileTypes: true }).catch(() => []);
  const folders = dirs
    .filter((d) => d.isDirectory() && !d.name.startsWith(".") && !d.name.startsWith("_"))
    .map((d) => path.posix.join(REELS_CLIENTS.replace(/\\/g, "/"), d.name))
    .filter((f) => !linked.folders.has(path.resolve(f).toLowerCase()))
    .sort((a, b) => a.localeCompare(b));
  const decks = await readdir(DECKS_DIR).catch(() => [] as string[]);
  const studio = [
    ...new Set(
      decks
        .filter((n) => /\.(pdf|md|txt)$/i.test(n) && !n.endsWith(".brief.md"))
        .map((n) => path.parse(n).name),
    ),
  ]
    .filter((s) => !linked.studio.has(s.toLowerCase()))
    .sort((a, b) => a.localeCompare(b));
  return Response.json({ folders, studio });
}

export async function POST(request: Request) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const body = (await request.json().catch(() => null)) as {
    name?: unknown;
    descriptor?: unknown;
    folders?: unknown;
    studio?: unknown;
  } | null;
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  try {
    const key = await createClient(text(body?.name), text(body?.descriptor));
    await saveSources(key, { folders: list(body?.folders), studio: list(body?.studio) });
    return Response.json({ key });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const client = new URL(request.url).searchParams.get("client") ?? "";
  if (!isClientKey(client)) return Response.json({ error: "Which client?" }, { status: 400 });
  try {
    await deleteClient(client);
    return Response.json({ deleted: client });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
