import Link from "next/link";
import { DOCS_PAGES, REPO_HREF } from "../lib/docs";
import { feedbackHref } from "../lib/feedback";
import { NewTabLink } from "./NewTabLink";

/**
 * The quiet bottom row of the landing and docs pages (M9.4a): the docs, the code on GitHub,
 * then Feedback (M16.2), the blank feedback form in a new tab. Never on a repo's diagram page,
 * where the canvas fills the window.
 */
export function SiteFooter() {
  return (
    <footer className="site-footer">
      <nav aria-label="About GitInside">
        <ul className="site-footer__links">
          {DOCS_PAGES.map((page) => (
            <li key={page.href}>
              <Link href={page.href}>{page.title}</Link>
            </li>
          ))}
          <li>
            <a href={REPO_HREF}>Source on GitHub</a>
          </li>
          <li>
            <NewTabLink href={feedbackHref()}>Feedback</NewTabLink>
          </li>
        </ul>
      </nav>
    </footer>
  );
}
