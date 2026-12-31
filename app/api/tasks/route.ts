import { admit } from "@/auth/guard.ts";
import { isMonthKey } from "@/plans/dates.ts";
import { isClientKey } from "@/plans/store.ts";
import { updateTask } from "@/plans/tasks.ts";

/**
 * Tick a task off, untick it, or move it: { client, month, id, done?, due? }.
 * due: "YYYY-MM-DD" moves it, null puts it back on the plan's date.
 */
export async function POST(request: Request) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const body = (await request.json().catch(() => null)) as {
    client?: unknown;
    month?: unknown;
    id?: unknown;
    done?: unknown;
    due?: unknown;
  } | null;
  const client = typeof body?.client === "string" ? body.client : "";
  const month = typeof body?.month === "string" ? body.month : "";
  const id = typeof body?.id === "string" ? body.id : "";
  if (!isClientKey(client) || !isMonthKey(month) || !id) {
    return Response.json({ error: "client, month and id are required." }, { status: 400 });
  }
  const patch: { done?: boolean; due?: string | null } = {};
  if (typeof body?.done === "boolean") patch.done = body.done;
  if (body?.due === null || typeof body?.due === "string") patch.due = body.due as string | null;
  try {
    return Response.json(await updateTask(client, month, id, patch));
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
