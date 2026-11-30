/**
 * How long ago, in words.
 *
 * Shared because the same dates are read on the server (the run list) and in
 * the browser (a brief that was saved a minute ago), and two spellings of
 * "yesterday" in one screen would look like two different facts.
 */
/** Dates on a working list are read as "how long ago", so say that. */
export function when(iso: string): string {
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (!Number.isFinite(mins)) return "";
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}
