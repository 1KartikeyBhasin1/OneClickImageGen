import { admit } from "../../../src/auth/guard.ts";

/**
 * Who is signed in. The browser asks this before it shows anything, so a
 * refusal sends it back to Prometrix before a single run is listed.
 */
export async function GET(request: Request) {
  const user = await admit(request);
  if (user instanceof Response) return user;
  return Response.json(user, { headers: { "cache-control": "no-store" } });
}
