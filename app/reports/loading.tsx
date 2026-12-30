import Skeleton from "../Skeleton.tsx";

/** Shown while the page loads: its shape in grey, never a "Loading" line in a corner. */
export default function Loading() {
  return <Skeleton kind="reports" />;
}
