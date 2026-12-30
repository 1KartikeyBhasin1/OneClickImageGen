import { admit } from "@/auth/guard.ts";
import {
  addBrandPicture,
  BRAND_KINDS,
  BRAND_MAX_BYTES,
  brandStudio,
  readBrandPicture,
  removeBrandPicture,
  type BrandKind,
} from "@/plans/creatives.ts";
import { isClientKey } from "@/plans/store.ts";

/**
 * The pictures a client's brand already owns: logo, cast, look plate.
 *
 * Here rather than under a month, because brand material belongs to the
 * client and not to January. The creatives panel reads this on open and
 * attaches the first few to every draw, which is how a prompt of four lines
 * still comes back wearing the right logo.
 *
 * POST and DELETE are here too, behind the brief, because until they existed
 * a client with no logo in the store had no way to be given one: "upload the
 * logo" had no destination, and the amber warning on the pictures page was
 * telling people about a gap they could not close. An upload goes into the
 * same folder the GET above lists, so the next draw attaches it without
 * anything else being told it arrived.
 *
 * Brand folders sit outside public/ on purpose — they hold client material,
 * and a static folder would hand the lot to anyone who guessed a filename.
 * So the bytes come through here, and a name off the wire is only served
 * after it has been found in what this client actually has.
 */

export async function GET(
  request: Request,
  { params }: { params: Promise<{ client: string }> },
) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client } = await params;
  if (!isClientKey(client)) return new Response("Not found", { status: 404 });

  const file = new URL(request.url).searchParams.get("file");

  if (!file) {
    try {
      return Response.json(await brandStudio(client));
    } catch (err) {
      // Deliberately not an empty list with a 200. A caller that cannot tell
      // "this client has no logo" from "the lookup broke" will draw a frame
      // with an invented logo either way and say nothing about it, which is
      // the whole failure this endpoint exists to prevent.
      console.error(`[brand] list ${client}:`, err);
      return Response.json({ error: "Could not read this client's brand folder." }, { status: 500 });
    }
  }

  const picture = await readBrandPicture(client, file).catch(() => null);
  if (!picture) return new Response("Not found", { status: 404 });

  return new Response(new Uint8Array(picture.bytes), {
    headers: {
      "content-type": picture.type,
      // Brand material changes rarely and the panel refetches it on every
      // open; an hour spares the store without outliving a logo change.
      "cache-control": "private, max-age=3600",
    },
  });
}

/**
 * Add a picture to this client's brand folder.
 *
 * FormData: `kind` (logo | cast | look | other) and one or more `file`. The
 * kind decides the name, and the name is what the ranking reads, so it is
 * asked for rather than guessed from whatever the phone called the file.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ client: string }> },
) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client } = await params;
  if (!isClientKey(client)) return new Response("Not found", { status: 404 });

  const form = await request.formData().catch(() => null);
  if (!form) return Response.json({ error: "Send the picture as form data." }, { status: 400 });

  const kind = String(form.get("kind") ?? "other");
  if (!(BRAND_KINDS as readonly string[]).includes(kind)) {
    return Response.json({ error: "Pick a kind the ranking understands." }, { status: 400 });
  }

  const files = form.getAll("file").filter((v): v is File => v instanceof File);
  if (files.length === 0) return Response.json({ error: "No picture sent." }, { status: 400 });

  const added: string[] = [];
  for (const file of files) {
    if (file.size > BRAND_MAX_BYTES) {
      return Response.json({ error: `${file.name} is over 10 MB.` }, { status: 400 });
    }
    try {
      const one = await addBrandPicture(
        client,
        kind as BrandKind,
        file.name,
        Buffer.from(await file.arrayBuffer()),
        file.type,
      );
      added.push(one.name);
    } catch (err) {
      console.error(`[brand] add ${client}:`, err);
      const why = err instanceof Error ? err.message : "Could not store that picture.";
      return Response.json({ error: why, added }, { status: 400 });
    }
  }

  // The whole folder back, not just what was added: the caller shows a list
  // and the ranking has reordered it, so a client-side append would lie about
  // which pictures the next draw will actually take.
  return Response.json({ added, ...(await brandStudio(client)) });
}

/** Take one out again: ?file=stem/name.png, as the listing spells it. */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ client: string }> },
) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client } = await params;
  if (!isClientKey(client)) return new Response("Not found", { status: 404 });

  const file = new URL(request.url).searchParams.get("file");
  if (!file) return Response.json({ error: "Name the picture to remove." }, { status: 400 });

  const gone = await removeBrandPicture(client, file).catch((err) => {
    console.error(`[brand] remove ${client}:`, err);
    return false;
  });
  if (!gone) return new Response("Not found", { status: 404 });

  return Response.json({ removed: file, ...(await brandStudio(client)) });
}
