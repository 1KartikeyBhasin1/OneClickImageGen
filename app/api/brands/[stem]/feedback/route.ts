import { admit } from "@/auth/guard.ts";
import { getBrand, setFeedback } from "../../../../../src/db/brands.ts";

/**
 * Read and replace one brand's verdicts text (`brands.feedback_md`) — what the
 * account team thought of past work, which later runs read back. Marking a
 * frame appends to it; this is for editing it by hand.
 */

const STEM = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const LIMIT = 200_000;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ stem: string }> },
) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { stem } = await params;
  if (!STEM.test(stem)) {
    return Response.json({ error: "That is not a brand." }, { status: 400 });
  }
  const brand = await getBrand(stem);
  return Response.json({ stem, feedbackMd: brand?.feedbackMd ?? "" });
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ stem: string }> },
) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { stem } = await params;
  if (!STEM.test(stem)) {
    return Response.json({ error: "That is not a brand." }, { status: 400 });
  }
  const body = (await request.json().catch(() => null)) as { feedbackMd?: unknown } | null;
  if (typeof body?.feedbackMd !== "string") {
    return Response.json({ error: "Send the feedback text as feedbackMd." }, { status: 400 });
  }
  const text = body.feedbackMd.replace(/\r\n/g, "\n");
  if (text.length > LIMIT) {
    return Response.json({ error: "That feedback is too long." }, { status: 400 });
  }
  await setFeedback(stem, text.trim() === "" ? null : text);
  return Response.json({ stem, feedbackMd: text.trim() === "" ? "" : text });
}
