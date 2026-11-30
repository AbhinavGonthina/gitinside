import Link from "next/link";
import { feedbackHref } from "../../../lib/feedback";
import { UNAVAILABLE_MESSAGE } from "../../../lib/messages";
import { NewTabLink } from "../../NewTabLink";

/** The repo on GitHub, or one of its commits. */
export function githubHref(owner: string, repo: string, sha?: string): string {
  const base = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  return sha === undefined ? base : `${base}/tree/${sha}`;
}

/**
 * The repo page when it can't look anything up (no database configured, or it failed):
 * UX.md's words for the worker being down, with the way back, the repo on GitHub, and "Report
 * this" (M16.2). The lookup didn't say whether the repo is public, so the report doesn't name it.
 * `analyzerVersion` is the site's (`ANALYZER_VERSION`), passed in so client pages importing
 * {@link githubHref} from here don't bundle the analyzer's version module.
 */
export function RepoUnavailable({
  owner,
  repo,
  analyzerVersion,
}: {
  owner: string;
  repo: string;
  analyzerVersion: string;
}) {
  const report = feedbackHref({
    repo: { owner, repo, visibility: "unknown" },
    analyzerVersion,
    state: { kind: "unavailable" },
  });
  return (
    <main className="notice">
      <h1 className="notice__title">
        <span className="notice__owner">{owner} /</span> {repo}
      </h1>
      <p className="notice__text">{UNAVAILABLE_MESSAGE}</p>
      <p className="notice__links">
        <Link href="/">Analyze another repo</Link>
        <a href={githubHref(owner, repo)} rel="noopener noreferrer">
          Open on GitHub
        </a>
        <NewTabLink href={report}>Report this</NewTabLink>
      </p>
    </main>
  );
}
