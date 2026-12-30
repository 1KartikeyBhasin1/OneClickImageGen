import PlanDraw from "./PlanDraw.tsx";
import "../plain.css";
import "./plan.css";

/**
 * The other half of the spike: /plain draws one prompt you typed, /plain/plan
 * draws the prompts a month's plan already carries.
 *
 * Still part of the same self-contained folder — it borrows nothing from src/
 * and shares only the route handler next door, so the whole experiment is
 * still one `rm -r app/plain` away from gone.
 */
export const metadata = { title: "Draw a plan" };

export default function Page() {
  return <PlanDraw />;
}
