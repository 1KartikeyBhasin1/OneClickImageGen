import Link from "next/link";

/**
 * The bar across the top of every plans page.
 *
 * It was written inline in app/page.tsx, which was fine while the board was
 * the only page. The images and brief pages are the board's own rooms rather
 * than somewhere else in the app, so they wear the same bar, and it lives
 * here instead of in three copies that drift apart.
 *
 * `where` names the room. `back` turns the title into a way out: a room has
 * to say how to leave it, and the browser's own Back button is not that when
 * somebody arrived by typing the address.
 */
export default function StudioHeader({
  where,
  back,
  children,
}: {
  where: string;
  back?: { href: string; label: string };
  children?: React.ReactNode;
}) {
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
          {back ? (
            <Link className="pl-brand-back" href={back.href}>
              {back.label}
            </Link>
          ) : null}
          <span className="pl-brand-title">{where}</span>
        </div>
        <nav className="pl-nav">
          {children}
          <Link href="/studio">Image studio</Link>
        </nav>
      </div>
    </header>
  );
}
