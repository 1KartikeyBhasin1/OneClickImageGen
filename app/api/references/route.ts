import { admit } from "@/auth/guard.ts";
import path from "node:path";
import { resolveDocument } from "../../../src/lite/documents.ts";
import { listReferences } from "../../../src/lite/references.ts";

/**
 * What pictures this client already has.
 *
 * Keyed by document, because the document's name is the brand: `konkan.pdf`
 * means `brand/konkan/`, and the picker has to change the moment somebody picks
 * a different document. The list is two things at once — the client's own
 * reference folder, and every frame this brand has already had drawn — because
 * the most useful look reference a client has is usually the last set they
 * approved, and it is already on this machine.
 */
export async function GET(request: Request) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const name = new URL(request.url).searchParams.get("document");
  if (!name) {
    return Response.json({ error: "Say which document." }, { status: 400 });
  }

  // Resolved rather than trusted: this is the same check that decides whether a
  // run may read that document at all.
  const doc = await resolveDocument(name).catch(() => null);
  if (!doc) {
    return Response.json({ error: `No document called ${name}.` }, { status: 404 });
  }

  return Response.json(await listReferences(path.parse(doc.file).name));
}
