import { admit } from "@/auth/guard.ts";
import { getBrand, setBrief } from "@/db/brands.ts";
import { BRIEF_LIMIT } from "@/lite/brief.ts";
import { brandStem } from "@/plans/creatives.ts";
import { isClientKey, listClients } from "@/plans/store.ts";
import { readSources } from "@/plans/sources.ts";

/**
 * The standing briefs behind one client, for reading and editing.
 *
 * A brief is stored per studio stem (brands.brief_md), and a client names
 * their stems in plan_clients.sources.studio — usually one, sometimes two.
 * This route is keyed by the client rather than the stem because that is how
 * everyone here thinks about it: you edit "the Caring Touch brief", not
 * "caringtouch". A client with no stem has nowhere to keep one, and says so
 * rather than inventing a folder.
 *
 * The existing /api/brief does the same job keyed by document name, and goes
 * through resolveDocument — so it only reaches brands that already have a
 * file in documents/. Several clients have a brief and no document. Hence
 * this one, which asks the client what its stems are and trusts nothing off
 * the wire: a stem is only written if the client already named it.
 *
 * POST is how a client gets its first stem. A new client has none, and until
 * now that was a dead end on screen: no folder, so no brief, so nothing to
 * write with — which is exactly the moment somebody is onboarding and has the
 * client's website in their hand.
 */

type Params = { params: Promise<{ client: string }> };

export async function GET(request: Request, { params }: Params) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client } = await params;
  if (!isClientKey(client)) return new Response("Not found", { status: 404 });

  return Response.json(await briefsOf(client), { headers: { "cache-control": "no-store" } });
}

/** Every brief this client keeps, one per studio folder it names. */
async function briefsOf(client: string) {
  const { studio } = await readSources(client);
  const briefs = await Promise.all(
    studio.map(async (stem) => {
      const brand = await getBrand(stem).catch(() => null);
      return {
        stem,
        text: brand?.briefMd ?? "",
        updatedAt: brand?.briefUpdatedAt ?? null,
        updatedBy: brand?.briefUpdatedBy ?? null,
        feedback: brand?.feedbackMd ?? "",
      };
    }),
  );
  return { briefs, limit: BRIEF_LIMIT };
}

/**
 * Give this client a studio folder, so it has somewhere to keep a brief.
 *
 * The same folder brandStem() makes when the first logo is uploaded, and by
 * the same rule — named after the client's own key — so onboarding from the
 * brief and onboarding from a picture cannot end up with two folders for one
 * client. Nothing is written into the folder here: it is a name in
 * plan_clients.sources.studio, and the brief that follows is a separate Save.
 *
 * Refused for a client that does not exist, rather than quietly inserting the
 * row: a typo in the URL must not become a client.
 */
export async function POST(request: Request, { params }: Params) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client } = await params;
  if (!isClientKey(client)) return new Response("Not found", { status: 404 });
  if (!(await listClients()).includes(client)) {
    return new Response("Not found", { status: 404 });
  }

  let stem: string;
  try {
    stem = await brandStem(client);
  } catch {
    return Response.json(
      { error: `"${client}" cannot be used as a folder name. Name one under Sources instead.` },
      { status: 400 },
    );
  }

  return Response.json({ stem, ...(await briefsOf(client)) }, { headers: { "cache-control": "no-store" } });
}

export async function PUT(request: Request, { params }: Params) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client } = await params;
  if (!isClientKey(client)) return new Response("Not found", { status: 404 });

  const body = (await request.json().catch(() => null)) as {
    stem?: unknown;
    text?: unknown;
  } | null;

  if (typeof body?.stem !== "string" || typeof body.text !== "string") {
    return Response.json({ error: "Send a stem and the brief's text." }, { status: 400 });
  }
  if (body.text.length > BRIEF_LIMIT) {
    return Response.json(
      { error: `A brief is direction, not a second deck: ${BRIEF_LIMIT} characters at most.` },
      { status: 400 },
    );
  }

  // The stem is checked against what this client already names, never parsed
  // and trusted: a name off the wire must not reach a brand row it was not
  // listed under.
  const { studio } = await readSources(client);
  if (!studio.includes(body.stem)) {
    return Response.json({ error: "That is not one of this client's studio folders." }, { status: 404 });
  }

  await setBrief(body.stem, body.text, user.id || undefined);
  const brand = await getBrand(body.stem);
  return Response.json({
    stem: body.stem,
    text: brand?.briefMd ?? "",
    updatedAt: brand?.briefUpdatedAt ?? null,
    updatedBy: brand?.briefUpdatedBy ?? null,
  });
}
