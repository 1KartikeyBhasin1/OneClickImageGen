import Link from "next/link";

/**
 * The bar across the top of every page.
 *
 * It has two shapes, because the app has two kinds of page. A section — the
 * plans board, the to-do list, the reports, the image studio — wears the
 * tabs: `<PlansTop active="reports" />`. A room opened off the board, such
 * as a client's pictures or their brief, wears its name instead, with a way
 * back out: `<PlansTop where="Brief" back={{ href: "/", label: "Monthly
 * plans" }} />`. The tabs would be noise in a room, and the browser's own
 * Back button is not a way out when somebody arrived by typing the address.
 *
 * One component rather than two, so the logo, the spacing and the type never
 * drift between the sections and the rooms.
 */
export default function PlansTop({
  active,
  where,
  back,
  children,
}: {
  active?: "plans" | "tasks" | "reports" | "studio";
  where?: string;
  back?: { href: string; label: string };
  children?: React.ReactNode;
}) {
  const tab = (href: string, name: string, on: boolean, short?: string) => (
    <Link href={href} className={on ? "is-on" : undefined} aria-current={on ? "page" : undefined}>
      {short ? (
        <>
          <span className="pl-tab-long">{name}</span>
          <span className="pl-tab-short">{short}</span>
        </>
      ) : (
        name
      )}
    </Link>
  );
  return (
    <header className="pl-top">
      <div className="pl-top-inner">
        <div className="pl-brand">
          <Link className="pl-logo" href="/" aria-label="Prometrix — back to the plans">
            <span className="pl-logo-pro">Pro</span>
            <span className="pl-logo-teal">met</span>
            <span className="pl-logo-bars" aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
            </span>
            <span className="pl-logo-teal">rix</span>
          </Link>
          <span className="pl-brand-sep" aria-hidden="true" />
          {where ? (
            <>
              {back ? (
                <Link className="pl-brand-back" href={back.href}>
                  {back.label}
                </Link>
              ) : null}
              <span className="pl-brand-title">{where}</span>
            </>
          ) : (
            <nav className="pl-tabs" aria-label="Sections">
              {tab("/", "Monthly plans", active === "plans", "Plans")}
              {tab("/tasks", "To-do", active === "tasks")}
              {tab("/reports", "Reports", active === "reports")}
              {tab("/studio", "Image studio", active === "studio", "Studio")}
            </nav>
          )}
        </div>
        {children ? <nav className="pl-nav">{children}</nav> : null}
      </div>
    </header>
  );
}
