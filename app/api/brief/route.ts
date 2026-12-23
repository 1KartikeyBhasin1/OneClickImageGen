import { admit } from "@/auth/guard.ts";
import { readBrief, writeBrief } from "../../../src/lite/brief.ts";

/**
 * Read and write one brand's standing brief.
 *
 * The brief is the one thing in a run that a person is expected to keep
 * rewriting. It is stored per brand in the database (`brands.brief_md`) and
 * edited here, next to the document it belongs to and before the run that
 * will read it. The signed-in user is recorded as its author.
 *
 * The document is named, never pathed: `readBrief` and `writeBrief` both go
 * through `resolveDocument`, so the only briefs reachable from a browser are
 * the ones for a document this studio already stores.
 */
export async function GET(request: Request) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const name = new URL(request.url).searchParams.get("document");
  if (!name) {
    return Response.json({ error: "Say which document." }, { status: 400 });
  }

  const brief = await readBrief(name).catch(() => null);
  if (!brief) {
    return Response.json(
      { error: `No document called ${name}.` },
      { status: 404 },
    );
  }
  return Response.json(brief);
}

export async function PUT(request: Request) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const body = (await request.json().catch(() => null)) as {
    document?: unknown;
    text?: unknown;
  } | null;

  if (typeof body?.document !== "string" || typeof body.text !== "string") {
    return Response.json(
      { error: "Send a document name and the brief's text." },
      { status: 400 },
    );
  }

  try {
    const { brief } = await writeBrief({
      document: body.document,
      text: body.text,
      by: user.id || undefined,
    });
    return Response.json(brief);
  } catch (err) {
    // Two different failures, and the person editing cannot tell them apart
    // from a status code: an unknown document and a brief over the size limit
    // both come back as the sentence the module wrote.
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: message }, { status: 400 });
  }
}
