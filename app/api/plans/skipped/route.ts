import { admit } from "@/auth/guard.ts";
import { setSkipped } from "@/plans/store.ts";

/** Save which clients a month's batch leaves out: { month: "2027-01", clients: ["kreo-health"] }. */
export async function POST(req: Request): Promise<Response> {
  const user = await admit(req);
  if (user instanceof Response) return user;

  try {
    const body = (await req.json().catch(() => ({}))) as { month?: unknown; clients?: unknown };
    if (typeof body.month !== "string" || !Array.isArray(body.clients)) {
      return Response.json({ error: "Send a month and a list of clients." }, { status: 400 });
    }
    const clients = await setSkipped(
      body.month,
      body.clients.filter((c): c is string => typeof c === "string"),
    );
    return Response.json({ month: body.month, clients });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
