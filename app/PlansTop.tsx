import Link from "next/link";

/** The bar across the top of every page: the logo, and Monthly plans · To-do · Reports · Image studio. */
export default function PlansTop({ active }: { active: "plans" | "tasks" | "reports" | "studio" }) {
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
          <span className="pl-logo" role="img" aria-label="Prometrix">
            <span className="pl-logo-pro">Pro</span>
            <span className="pl-logo-teal">met</span>
            <span className="pl-logo-bars" aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
            </span>
            <span className="pl-logo-teal">rix</span>
          </span>
          <span className="pl-brand-sep" aria-hidden="true" />
          <nav className="pl-tabs" aria-label="Sections">
            {tab("/", "Monthly plans", active === "plans", "Plans")}
            {tab("/tasks", "To-do", active === "tasks")}
            {tab("/reports", "Reports", active === "reports")}
            {tab("/studio", "Image studio", active === "studio", "Studio")}
          </nav>
        </div>
      </div>
    </header>
  );
}
