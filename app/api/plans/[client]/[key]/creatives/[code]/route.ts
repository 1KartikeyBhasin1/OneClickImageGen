import { admit } from "@/auth/guard.ts";
import { dropCreative, keepCreative, readCreative } from "@/plans/creatives.ts";
import { isClientKey, isPlanKey } from "@/plans/store.ts";

/**
 * One asset's kept creative: read it, keep a draw, or throw it away.
 *
 * PUT takes the PNG's own bytes rather than the name of a file in plain-out/.
 * The board already holds the picture it is looking at, so it can hand it
 * over directly — and /plain stays a folder this side of the app knows
 * nothing about, which is the only reason it is still safe to delete.
 */

/** A drawn PNG is a megabyte or three; this is a cap, not a target. */
const MAX_BYTES = 16 * 1024 * 1024;

type Ctx = { params: Promise<{ client: string; key: string; code: string }> };

export async function GET(request: Request, { params }: Ctx) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client, key, code } = await params;
  if (!isClientKey(client) || !isPlanKey(key)) return new Response("Not found", { status: 404 });

  try {
    const png = await readCreative(client, key, code);
    if (!png) return new Response("Not found", { status: 404 });
    return new Response(new Uint8Array(png), {
      headers: {
        "content-type": "image/png",
        // The key never changes when a different draw is kept, so a cached
        // copy would show the picture that was replaced.
        "cache-control": "no-store",
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

export async function PUT(request: Request, { params }: Ctx) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client, key, code } = await params;
  if (!isClientKey(client) || !isPlanKey(key)) {
    return Response.json({ error: "No such plan." }, { status: 404 });
  }

  const body = await request.arrayBuffer().catch(() => null);
  if (!body || body.byteLength === 0) {
    return Response.json({ error: "No picture in that request." }, { status: 400 });
  }
  if (body.byteLength > MAX_BYTES) {
    return Response.json({ error: "That picture is too large to keep." }, { status: 413 });
  }

  const png = Buffer.from(body);
  // A PNG and nothing else: these bytes are served back to a browser later.
  if (png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
    return Response.json({ error: "That is not a PNG." }, { status: 400 });
  }

  try {
    const blob = await keepCreative(client, key, code, png);
    return Response.json({ kept: true, blob });
  } catch (err) {
    console.error(`[creatives] keep ${client} ${key} ${code}:`, err);
    return Response.json(
      { error: err instanceof Error ? err.message : "Could not keep that picture." },
      { status: 500 },
    );
  }
}

export async function DELETE(request: Request, { params }: Ctx) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client, key, code } = await params;
  if (!isClientKey(client) || !isPlanKey(key)) {
    return Response.json({ error: "No such plan." }, { status: 404 });
  }

  try {
    await dropCreative(client, key, code);
    return Response.json({ kept: false });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Could not remove that picture." },
      { status: 500 },
    );
  }
}
