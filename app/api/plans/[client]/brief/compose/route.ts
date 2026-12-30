import { admit } from "@/auth/guard.ts";
import { getBrand } from "@/db/brands.ts";
import { BRIEF_LIMIT } from "@/lite/brief.ts";
import { composeBrief, MAX_LINKS, NOTE_LIMIT } from "@/plans/brief-writer.ts";
import { readSources } from "@/plans/sources.ts";
import { isClientKey, listPlans, loadPlan, readClientInfo } from "@/plans/store.ts";

/**
 * Write or edit one studio folder's brief with Claude.
 *
 * A sibling of ../route.ts rather than a POST on it, because this one is not
 * a write: nothing here touches brands.brief_md. It answers with markdown,
 * which lands in the editor's draft, and a person presses Save — the same
 * Save as if they had typed it. That keeps one route responsible for storing
 * a brief and makes "the AI wrote over my brief" impossible without a human
 * click in between.
 *
 * The stem is checked against what the client already names, exactly as the
 * PUT does: a name off the wire must never reach a brand row it was not
 * listed under.
 */

export const maxDuration = 300;

type Params = { params: Promise<{ client: string }> };

export async function POST(request: Request, { params }: Params) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client } = await params;
  if (!isClientKey(client)) return new Response("Not found", { status: 404 });

  const body = (await request.json().catch(() => null)) as {
    stem?: unknown;
    mode?: unknown;
    instruction?: unknown;
    links?: unknown;
    current?: unknown;
  } | null;

  if (typeof body?.stem !== "string") {
    return Response.json({ error: "Send the studio folder to write for." }, { status: 400 });
  }
  const mode = body.mode === "revise" ? "revise" : "write";
  const instruction = typeof body.instruction === "string" ? body.instruction : "";
  if (instruction.length > NOTE_LIMIT) {
    return Response.json(
      { error: `That note is longer than the brief should be: ${NOTE_LIMIT} characters at most.` },
      { status: 400 },
    );
  }

  const links = Array.isArray(body.links)
    ? body.links.filter((l): l is string => typeof l === "string").map((l) => l.trim()).filter(Boolean)
    : [];
  if (links.length > MAX_LINKS) {
    return Response.json(
      { error: `${MAX_LINKS} links at most. More than that is a research project, not a brief.` },
      { status: 400 },
    );
  }

  const onWire = typeof body.current === "string" ? body.current : "";
  if (onWire.length > BRIEF_LIMIT) {
    return Response.json({ error: "That brief is already over the limit." }, { status: 400 });
  }

  const { studio } = await readSources(client);
  if (!studio.includes(body.stem)) {
    return Response.json({ error: "That is not one of this client's studio folders." }, { status: 404 });
  }

  if (mode === "write" && links.length === 0 && !instruction.trim()) {
    return Response.json(
      { error: "Paste some links, or say what the brief should be." },
      { status: 400 },
    );
  }

  // The editor sends what is on screen, unsaved edits included — revising a
  // brief you are looking at is the point. Only when it sends nothing do we
  // fall back to the stored one.
  const stored = (await getBrand(body.stem).catch(() => null))?.briefMd ?? "";
  const current = onWire || stored;

  if (mode === "revise" && !current.trim()) {
    return Response.json(
      { error: "There is no brief to edit yet. Write one first." },
      { status: 400 },
    );
  }

  // The client's own name, resolved the way every other page here resolves it:
  // plan_clients.name is null for most of them, so the newest plan document
  // is the better source. The name goes into the prompt, so it is read from
  // the database rather than taken off the wire.
  const [info, keys] = await Promise.all([
    readClientInfo(client).catch(() => undefined),
    listPlans(client).catch(() => [] as string[]),
  ]);
  const last = keys[keys.length - 1];
  const latest = last ? await loadPlan(client, last).catch(() => null) : null;
  const clientName = latest?.client.name ?? info?.name ?? client;

  try {
    const { markdown, pages, usage } = await composeBrief({
      client,
      clientName,
      stem: body.stem,
      mode,
      instruction,
      links,
      current,
    });
    return Response.json(
      { stem: body.stem, mode, markdown, pages, costUsd: Number(usage.costUsd.toFixed(4)) },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "The write failed." },
      { status: 502 },
    );
  }
}
