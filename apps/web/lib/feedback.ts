import { REPO_HREF } from "./docs";
import { parseRepoPath } from "./repoUrl";

/**
 * Feedback links (M16.2, ADR-0328): a GitHub issue form in this repo, so there's nothing new to
 * store or moderate on the site. The footer's "Feedback" opens it blank; a repo page's "Report
 * this" prefills what the page knows that's safe to make public: a public repo's GitHub URL, the
 * analyzer version, and which failure it showed. Never a token, a cookie, a failure's message, or
 * a private repo's owner or name: for a private repo the page field says only {@link PRIVATE_REPO},
 * and a page that can't tell names no repo at all. The visitor sees the form before filing it.
 */

/** The issue form's file in `.github/ISSUE_TEMPLATE/`. */
export const FEEDBACK_TEMPLATE = "feedback.yml";

/** The label the form puts on each issue. */
export const FEEDBACK_LABEL = "feedback";

/** The form's field IDs; GitHub prefills a field from the query parameter of its ID. */
export const FEEDBACK_FIELDS = {
  what: "what",
  page: "page",
  version: "version",
  screenshot: "screenshot",
} as const;

/** What the page field says for a private repo, instead of its name. */
export const PRIVATE_REPO = "a private repo";

/** The longest link {@link feedbackHref} returns; GitHub and browsers take far longer ones. */
export const MAX_FEEDBACK_URL = 1024;

/** A release version, as `ANALYZER_VERSION` is written, at most 32 characters. */
const VERSION = /^(?=.{1,32}$)\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]*)?$/;

/** An error code as the worker writes them (`LIMIT_FILES`), at most 64 characters. */
const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/**
 * The repo a page is about. `unknown` when the page can't tell whether it's public (the lookup
 * failed, or a progress page, which doesn't look the repo up): then it isn't named.
 */
export interface ReportedRepo {
  owner: string;
  repo: string;
  visibility: "public" | "private" | "unknown";
}

/** Which failure the page showed, said in the form's first line in our own fixed words. */
export type ReportedState =
  | { kind: "unavailable" }
  | { kind: "graph-failed" }
  | { kind: "job-failed"; errorCode: string };

/** What a "Report this" link prefills; nothing for the footer's "Feedback". */
export interface Report {
  repo?: ReportedRepo;
  /** The analyzer version this site runs (`ANALYZER_VERSION`). */
  analyzerVersion?: string;
  state?: ReportedState;
}

/** The page field: a public repo's GitHub URL, {@link PRIVATE_REPO}, or nothing. */
function pageOf(repo: ReportedRepo | undefined): string | undefined {
  if (repo === undefined || repo.visibility === "unknown") return undefined;
  if (repo.visibility === "private") return PRIVATE_REPO;
  const ref = parseRepoPath(repo.owner, repo.repo);
  return ref === null ? undefined : `https://github.com/${ref.owner}/${ref.repo}`;
}

/** The what-happened field's first line, then a blank line for the visitor's own words. */
function whatOf(state: ReportedState | undefined): string | undefined {
  if (state === undefined) return undefined;
  const line =
    state.kind === "unavailable"
      ? "The repo page said GitInside was temporarily unavailable."
      : state.kind === "graph-failed"
        ? "The diagram didn't load."
        : ERROR_CODE.test(state.errorCode)
          ? `The analysis failed (${state.errorCode}).`
          : "The analysis failed.";
  return `${line}\n\n`;
}

/**
 * The feedback form's link, prefilled from `report` (see the module comment). Every value is
 * checked against a fixed shape (GitHub's name rules, a version, an error code) and encoded, so
 * none can add a field or carry anything else; a value that doesn't fit is left out. Those
 * shapes cap each value's length, so the link is at most {@link MAX_FEEDBACK_URL} characters
 * (the test fills every field to its cap).
 */
export function feedbackHref(report: Report = {}): string {
  const url = new URL(`${REPO_HREF}/issues/new`);
  url.searchParams.set("template", FEEDBACK_TEMPLATE);
  const values: [string, string | undefined][] = [
    [FEEDBACK_FIELDS.page, pageOf(report.repo)],
    [
      FEEDBACK_FIELDS.version,
      report.analyzerVersion !== undefined && VERSION.test(report.analyzerVersion)
        ? report.analyzerVersion
        : undefined,
    ],
    [FEEDBACK_FIELDS.what, whatOf(report.state)],
  ];
  for (const [field, value] of values) if (value !== undefined) url.searchParams.set(field, value);
  return url.href;
}
