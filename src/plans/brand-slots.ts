/**
 * How many pictures ride along with one draw, and how many of those the
 * brand's own material may take.
 *
 * Here, on its own, with no imports, because three places have to agree about
 * it and two of them are the browser: the panel that attaches the pictures,
 * the brief page that says which ones will be attached, and the writer's brief
 * — which tells the image model's prompt-writer what it may leave out, and is
 * wrong the moment it names a picture the draw will not carry.
 *
 * Reference pictures are billed as input pixels, so the door is only so wide.
 * It was three brand pictures and four in total, which was narrower than the
 * material: a client with a logo, two cast plates and a look plate sent three
 * of the four, and the fourth was held open for a hand-drop. Six and eight
 * carry every client's folder as it stands, and still leave two slots for
 * something dropped in for one picture only.
 *
 * /plain keeps its own copy of MAX_REFS on purpose — that route owes nothing
 * to src/ and validates its own form — so the two move together by hand.
 */

/** /plain's ceiling on reference pictures in one request. */
export const MAX_REFS = 8;

/**
 * How many of those slots the brand's own pictures may take on open.
 *
 * They go in front of anything dropped by hand: the logo is the one thing the
 * image model cannot invent and cannot be told, and a draw without it comes
 * back wearing a plausible logo that is not the client's.
 */
export const BRAND_SLOTS = 6;
