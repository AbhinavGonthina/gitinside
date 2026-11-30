// @vitest-environment node
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { REPO_HREF } from "./docs";
import {
  FEEDBACK_FIELDS,
  FEEDBACK_LABEL,
  FEEDBACK_TEMPLATE,
  feedbackHref,
  MAX_FEEDBACK_URL,
  PRIVATE_REPO,
} from "./feedback";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const TEMPLATES = join(ROOT, ".github/ISSUE_TEMPLATE");

/** The prefilled fields of an issue-form link, by field ID. */
function fields(href: string): Record<string, string> {
  const url = new URL(href);
  expect(`${url.origin}${url.pathname}`).toBe(`${REPO_HREF}/issues/new`);
  expect(url.searchParams.get("template")).toBe(FEEDBACK_TEMPLATE);
  const out: Record<string, string> = {};
  for (const [key, value] of url.searchParams) if (key !== "template") out[key] = value;
  return out;
}

describe("feedbackHref (M16.2)", () => {
  it("opens the blank feedback form with nothing filled in", () => {
    expect(fields(feedbackHref())).toEqual({});
  });

  it("names a public repo by its GitHub URL, with the version and what the page showed", () => {
    const href = feedbackHref({
      repo: { owner: "acme", repo: "shop.web", visibility: "public" },
      analyzerVersion: "0.3.26",
      state: { kind: "job-failed", errorCode: "LIMIT_FILES" },
    });
    expect(fields(href)).toEqual({
      [FEEDBACK_FIELDS.page]: "https://github.com/acme/shop.web",
      [FEEDBACK_FIELDS.version]: "0.3.26",
      [FEEDBACK_FIELDS.what]: "The analysis failed (LIMIT_FILES).\n\n",
    });
  });

  it("says only 'a private repo' for a private one: no owner, no name", () => {
    const href = feedbackHref({
      repo: { owner: "acme", repo: "billing-service", visibility: "private" },
      analyzerVersion: "0.3.26",
      state: { kind: "graph-failed" },
    });
    expect(fields(href)).toEqual({
      [FEEDBACK_FIELDS.page]: PRIVATE_REPO,
      [FEEDBACK_FIELDS.version]: "0.3.26",
      [FEEDBACK_FIELDS.what]: "The diagram didn't load.\n\n",
    });
    expect(href).not.toMatch(/acme|billing/);
  });

  it("names no repo when the page can't tell whether it's public", () => {
    const href = feedbackHref({
      repo: { owner: "acme", repo: "maybe-secret", visibility: "unknown" },
      state: { kind: "unavailable" },
    });
    expect(fields(href)).toEqual({
      [FEEDBACK_FIELDS.what]: "The repo page said GitInside was temporarily unavailable.\n\n",
    });
    expect(href).not.toMatch(/acme|maybe-secret/);
  });

  it("leaves out names GitHub wouldn't allow, and values that aren't a version or an error code", () => {
    const href = feedbackHref({
      repo: { owner: "a&b=c", repo: "x y", visibility: "public" },
      analyzerVersion: "0.3.26&template=evil",
      state: { kind: "job-failed", errorCode: "x\nTOKEN=ghp_123" },
    });
    expect(fields(href)).toEqual({ [FEEDBACK_FIELDS.what]: "The analysis failed.\n\n" });
    expect(href).not.toMatch(/evil|ghp_/);
  });

  it("encodes what it fills in, so a value can't add or change a field", () => {
    const href = feedbackHref({
      repo: { owner: "acme", repo: "a.b-c_d", visibility: "public" },
      analyzerVersion: "1.0.0-rc.1+build.5",
    });
    expect(href).toContain("1.0.0-rc.1%2Bbuild.5");
    expect(fields(href)[FEEDBACK_FIELDS.version]).toBe("1.0.0-rc.1+build.5");
  });

  it("stays under the length cap with the longest names GitHub allows", () => {
    const owner = `a${"-b".repeat(19)}`;
    const repo = "r".repeat(100);
    const href = feedbackHref({
      repo: { owner, repo, visibility: "public" },
      analyzerVersion: `1.2.3-${"x".repeat(26)}`,
      state: { kind: "job-failed", errorCode: `E${"_".repeat(63)}` },
    });
    expect(fields(href)[FEEDBACK_FIELDS.page]).toBe(`https://github.com/${owner}/${repo}`);
    expect(fields(href)[FEEDBACK_FIELDS.version]).toBe(`1.2.3-${"x".repeat(26)}`);
    expect(href.length).toBeLessThanOrEqual(MAX_FEEDBACK_URL);
  });

  it("refuses a version or error code past its own length cap", () => {
    const href = feedbackHref({
      analyzerVersion: `1.2.3-${"x".repeat(27)}`,
      state: { kind: "job-failed", errorCode: `E${"_".repeat(64)}` },
    });
    expect(fields(href)).toEqual({ [FEEDBACK_FIELDS.what]: "The analysis failed.\n\n" });
  });
});

describe("the feedback issue form", () => {
  const form = readFileSync(join(TEMPLATES, FEEDBACK_TEMPLATE), "utf8");

  it("has a field for every ID the links fill in", () => {
    const ids = [...form.matchAll(/^\s+id: (\S+)$/gm)].map((m) => m[1]);
    for (const id of Object.values(FEEDBACK_FIELDS)) expect(ids).toContain(id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("labels the issue `feedback`, needs only what happened, and warns it's public", () => {
    expect(form).toMatch(new RegExp(`^labels: \\["${FEEDBACK_LABEL}"\\]$`, "m"));
    const required = [...form.matchAll(/id: (\S+)[\s\S]*?(?=\n {2}- type:|$)/g)]
      .filter((m) => /required: true/.test(m[0]))
      .map((m) => m[1]);
    expect(required).toEqual([FEEDBACK_FIELDS.what]);
    expect(form).toMatch(/public/);
    expect(form).toContain(PRIVATE_REPO);
  });

  it("keeps blank issues open beside it", () => {
    const config = readFileSync(join(TEMPLATES, "config.yml"), "utf8");
    expect(config).toMatch(/^blank_issues_enabled: true$/m);
  });
});
