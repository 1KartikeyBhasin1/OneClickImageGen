import { archiveClient, isClientKey, listArchived, restoreClient } from "@/plans/store.ts";

/**
 * Clients who have left, kept whole in plans/_archived/ (see store.ts).
 *
 *   GET   the archived clients
 *   POST  { client, action: "archive" | "restore" } — move a client's folder
 *         into the archive, or back onto the page
 *
 * Free: nothing here calls a model, and nothing is deleted.
 */

export async function GET() {
  return Response.json({ archived: await listArchived() });
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { client?: unknown; action?: unknown } | null;
  const client = typeof body?.client === "string" ? body.client : "";
  const action = body?.action;
  if (!isClientKey(client)) return Response.json({ error: "Which client?" }, { status: 400 });
  if (action !== "archive" && action !== "restore") {
    return Response.json({ error: 'action is "archive" or "restore".' }, { status: 400 });
  }
  try {
    if (action === "archive") await archiveClient(client);
    else await restoreClient(client);
    return Response.json({ client, action });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
