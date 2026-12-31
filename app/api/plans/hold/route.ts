import { admit } from "@/auth/guard.ts";
import { setHold } from "@/plans/store.ts";

/**
 * Put a client on hold, or resume them: { client, hold: true, reason } or { client, hold: false }.
 * On hold, nothing is written for them until they are resumed (src/plans/store.ts).
 */
export async function POST(req: Request): Promise<Response> {
  const user = await admit(req);
  if (user instanceof Response) return user;

  try {
    const body = (await req.json().catch(() => ({}))) as { client?: unknown; hold?: unknown; reason?: unknown };
    if (typeof body.client !== "string" || typeof body.hold !== "boolean") {
      return Response.json({ error: "Send a client and hold: true or false." }, { status: 400 });
    }
    const hold = await setHold(
      body.client,
      body.hold ? { reason: typeof body.reason === "string" ? body.reason : "" } : null,
    );
    return Response.json({ client: body.client, hold });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
