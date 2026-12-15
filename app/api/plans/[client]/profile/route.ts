import { profileIsFilled, profileTemplate, readProfile, saveProfile } from "@/plans/profile.ts";
import { isClientKey, listClients, listPlans, loadPlan } from "@/plans/store.ts";

/**
 * A client's profile: who they are, read by every plan written for them.
 *
 * GET gives the saved profile, or a starting one filled from their latest
 * plan when none has been saved (`saved: false`); PUT saves it. Free: no
 * model is involved.
 */

async function known(client: string): Promise<boolean> {
  return isClientKey(client) && (await listClients()).includes(client);
}

export async function GET(_request: Request, { params }: { params: Promise<{ client: string }> }) {
  const { client } = await params;
  if (!(await known(client))) return Response.json({ error: "No such client." }, { status: 404 });
  const saved = await readProfile(client);
  if (saved) return Response.json({ text: saved, saved: true, filled: profileIsFilled(saved) });
  const keys = await listPlans(client);
  const latest = keys.length ? await loadPlan(client, keys[keys.length - 1]!).catch(() => undefined) : undefined;
  return Response.json({ text: profileTemplate(latest, client), saved: false, filled: false });
}

export async function PUT(request: Request, { params }: { params: Promise<{ client: string }> }) {
  const { client } = await params;
  if (!(await known(client))) return Response.json({ error: "No such client." }, { status: 404 });
  const body = (await request.json().catch(() => null)) as { text?: unknown } | null;
  if (typeof body?.text !== "string") return Response.json({ error: "text is required." }, { status: 400 });
  const text = body.text.slice(0, 40_000);
  await saveProfile(client, text);
  return Response.json({ saved: true, filled: profileIsFilled(text) });
}
