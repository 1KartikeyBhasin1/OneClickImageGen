import { admit } from "@/auth/guard.ts";
import { isMonthKey } from "@/plans/dates.ts";
import { earlierScope, readScope, saveScope } from "@/plans/scope.ts";
import { isClientKey, listClients } from "@/plans/store.ts";

/**
 * One client's scope for one month: the counts a week, the Google Business
 * Profile and the website with it, and special work (see scope.ts).
 *
 *   GET  ?month=2027-01  the month's saved scope, or null; and the latest
 *                        earlier one, for the editor to start from
 *   PUT  { month, scope } save it. A scope that asks for nothing beyond the
 *                        usual removes the month's file.
 *
 * Free: nothing here calls a model. The scope is used the next time the
 * month is written or rewritten.
 */

async function known(client: string): Promise<boolean> {
  return isClientKey(client) && (await listClients()).includes(client);
}

export async function GET(request: Request, { params }: { params: Promise<{ client: string }> }) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client } = await params;
  if (!(await known(client))) return Response.json({ error: "No such client." }, { status: 404 });
  const month = new URL(request.url).searchParams.get("month") ?? "";
  if (!isMonthKey(month)) return Response.json({ error: "month is YYYY-MM." }, { status: 400 });
  const [scope, earlier] = await Promise.all([readScope(client, month), earlierScope(client, month)]);
  return Response.json({ scope: scope ?? null, earlier: earlier ?? null });
}

export async function PUT(request: Request, { params }: { params: Promise<{ client: string }> }) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client } = await params;
  if (!(await known(client))) return Response.json({ error: "No such client." }, { status: 404 });
  const body = (await request.json().catch(() => null)) as { month?: unknown; scope?: unknown } | null;
  const month = typeof body?.month === "string" ? body.month : "";
  if (!isMonthKey(month)) return Response.json({ error: "month is YYYY-MM." }, { status: 400 });
  const scope = await saveScope(client, month, body?.scope);
  return Response.json({ scope: scope ?? null });
}
