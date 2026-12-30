import { admit } from "@/auth/guard.ts";
import { readCreatives, writePrompts } from "@/plans/creatives.ts";
import { isClientKey, isPlanKey, PlanNotFoundError } from "@/plans/store.ts";

/**
 * The pictures a month's plan asks for.
 *
 * GET reads what is there: each asset, its four-line prompt if one has been
 * written, whether a draw has been kept against it, and the brand pictures
 * those prompts assume will be attached. The last of those is not a
 * convenience: a prompt is short because the brand rides along, so the thing
 * that hands out prompts hands out the material they rely on, and no caller
 * can take one without the other. POST writes the prompts — one Claude call
 * for the whole month — and is the only thing here that spends money.
 *
 * Drawing is not done here and must not be. The board sends the prompt to
 * /plain itself, the bare route that hands a prompt to the image model
 * untouched; putting a draw behind this route would be one more place a
 * prompt could be rewritten on the way, which is the thing being tested.
 */
export const maxDuration = 300;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ client: string; key: string }> },
) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client, key } = await params;
  if (!isClientKey(client) || !isPlanKey(key)) {
    return Response.json({ error: "No such plan." }, { status: 404 });
  }

  try {
    return Response.json(await readCreatives(client, key));
  } catch (err) {
    return fault(client, key, err);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ client: string; key: string }> },
) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client, key } = await params;
  if (!isClientKey(client) || !isPlanKey(key)) {
    return Response.json({ error: "No such plan." }, { status: 404 });
  }

  try {
    return Response.json(await writePrompts(client, key));
  } catch (err) {
    return fault(client, key, err);
  }
}

function fault(client: string, key: string, err: unknown): Response {
  if (err instanceof PlanNotFoundError) {
    return Response.json({ error: err.message }, { status: 404 });
  }
  console.error(`[creatives] ${client} ${key}:`, err);
  return Response.json(
    { error: err instanceof Error ? err.message : "Could not read the plan." },
    { status: 500 },
  );
}
