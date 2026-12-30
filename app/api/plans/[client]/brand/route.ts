import { admit } from "@/auth/guard.ts";
import { brandStudio, readBrandPicture } from "@/plans/creatives.ts";
import { isClientKey } from "@/plans/store.ts";

/**
 * The pictures a client's brand already owns: logo, cast, look plate.
 *
 * Here rather than under a month, because brand material belongs to the
 * client and not to January. The creatives panel reads this on open and
 * attaches the first few to every draw, which is how a prompt of four lines
 * still comes back wearing the right logo.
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
