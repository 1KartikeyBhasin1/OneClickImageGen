import Plain from "./Plain.tsx";
import "./plain.css";

export const metadata = { title: "Plain generation" };

/**
 * A spike that stands apart on purpose: everything it needs is in this folder.
 * It borrows nothing from src/ and nothing in src/ knows it exists, so it can
 * be deleted in one `rm -r` once it has shown whatever it was meant to show.
 */
export default function Page() {
  return <Plain />;
}
