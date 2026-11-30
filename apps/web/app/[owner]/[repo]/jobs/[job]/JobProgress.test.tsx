import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TAKING_LONGER } from "@gitinside/worker/progress";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { feedbackHref } from "../../../../../lib/feedback";
import { failureView, type JobView } from "../../../../../lib/jobs";
import type { TurnstileOptions } from "../../../../../lib/turnstile";
import { CHECK_TIMED_OUT_MESSAGE } from "../../../../BotCheck";
import { COPIED_MS, JOB_LINK_COPIED, JOB_LINK_COPY_FAILED, JobProgress } from "./JobProgress";

const push = vi.fn();
const replace = vi.fn();
// One object, like Next.js's own router: the stream's effect depends on it.
const router = { push, replace };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

// Cloudflare's script never loads in tests: a fake `window.turnstile` stands in.
const turnstile = {
  render: vi.fn<(container: HTMLElement, options: TurnstileOptions) => string>(),
  remove: vi.fn<(id: string) => void>(),
};
const { loadTurnstile } = vi.hoisted(() => ({ loadTurnstile: vi.fn() }));
vi.mock("../../../../../lib/turnstile", async (original) => ({
  ...(await original<typeof import("../../../../../lib/turnstile")>()),
  loadTurnstile,
}));
beforeEach(() => {
  turnstile.render.mockReset().mockReturnValue("widget-1");
  turnstile.remove.mockReset();
  loadTurnstile.mockReset().mockResolvedValue(turnstile);
});

const JOB = `analyze-${"d".repeat(32)}`;

/** jsdom has no EventSource; this one is driven by the test. */
class FakeEventSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: FakeEventSource[] = [];
  readyState = FakeEventSource.CONNECTING;
  constructor(readonly url: string) {
    super();
    FakeEventSource.instances.push(this);
  }
  close() {
    this.readyState = FakeEventSource.CLOSED;
  }
  send(view: JobView | string) {
    act(() => {
      this.dispatchEvent(
        new MessageEvent("status", {
          data: typeof view === "string" ? view : JSON.stringify(view),
        }),
      );
    });
  }
  fail(readyState: number) {
    act(() => {
      this.readyState = readyState;
      this.dispatchEvent(new Event("error"));
    });
  }
}

const latest = () => FakeEventSource.instances.at(-1)!;
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  FakeEventSource.instances = [];
  push.mockReset();
  replace.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("fetch", fetchMock);
  window.history.replaceState(null, "", `/acme/shop/jobs/${JOB}`);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = () => render(<JobProgress owner="acme" repo="shop" jobId={JOB} />);

function steps() {
  return screen.getAllByRole("listitem").map((li) => [li.dataset.status, li.textContent]);
}

describe("JobProgress", () => {
  it("listens to the job's event stream and starts at the queue", () => {
    show();
    expect(latest().url).toBe(`/api/jobs/${JOB}/events`);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("acme / shop");
    expect(steps()[0]).toEqual(["current", "In the queueChecking the queue"]);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("0");
  });

  it("shows the queue position (UX.md: '2 ahead of you')", () => {
    show();
    latest().send({ state: "queued", step: "queue", progress: 0, text: "2 ahead of you" });
    expect(steps()[0]).toEqual(["current", "In the queue2 ahead of you"]);
    // The job link's copy status is a second live region; this is the steps' one.
    expect(screen.getAllByRole("status")[0]?.textContent).toBe("2 ahead of you");
  });

  it("marks the stages walked, the current one with the worker's words, the rest ahead", () => {
    show();
    latest().send({ state: "running", step: "analyze", progress: 34, text: "Parsing 1,204 files" });
    expect(steps()).toEqual([
      ["done", "In the queue (done)"],
      ["done", "Downloading (done)"],
      ["done", "Unpacking (done)"],
      ["current", "AnalyzingParsing 1,204 files"],
      ["next", "Saving the diagram"],
    ]);
    const current = screen.getAllByRole("listitem")[3]!;
    expect(current.getAttribute("aria-current")).toBe("step");
    const bar = screen.getByRole("progressbar");
    expect(bar.getAttribute("aria-valuenow")).toBe("34");
    expect(bar.getAttribute("aria-valuetext")).toBe("Analyzing: Parsing 1,204 files");
    expect((bar.firstElementChild as HTMLElement).style.width).toBe("34%");
  });

  it("shows what the analyzer found as it finds it, under the stages (#8)", () => {
    show();
    const running = {
      state: "running",
      step: "analyze",
      progress: 34,
      text: "Parsing files",
    } as const;
    const facts = () =>
      Array.from(document.querySelectorAll(".progress__fact"), (row) => [
        row.querySelector("dt")?.textContent,
        row.querySelector("dd")?.textContent,
      ]);
    // Nothing found yet (or a server from before #8): no section at all.
    latest().send(running);
    expect(screen.queryByRole("region", { name: "Found so far" })).toBeNull();
    latest().send({ ...running, found: [] });
    expect(screen.queryByRole("region", { name: "Found so far" })).toBeNull();

    const services = { key: "services", label: "2 services", text: "api, web" } as const;
    latest().send({ ...running, found: [services] });
    expect(screen.getByRole("region", { name: "Found so far" })).toBeTruthy();
    expect(facts()).toEqual([["2 services", "api, web"]]);
    const first = document.querySelector(".progress__fact dd");

    const routes = { key: "routes", label: "Entry points", text: "12 routes" } as const;
    latest().send({ ...running, step: "upload", progress: 90, found: [services, routes] });
    expect(facts()).toEqual([
      ["2 services", "api, web"],
      ["Entry points", "12 routes"],
    ]);
    // The row already shown stays put (its entrance doesn't replay); only the new one eases in.
    expect(document.querySelector(".progress__fact dd")).toBe(first);
  });

  it("shows the time left under the bar only once the worker estimates it (#8)", () => {
    show();
    const eta = () => document.querySelector(".progress__eta");
    const bar = () => screen.getByRole("progressbar");
    // Its line is there from the start, empty, so nothing moves when the estimate arrives.
    expect(eta()?.textContent).toBe("");
    const running = {
      state: "running",
      step: "analyze",
      progress: 30,
      text: "Listing files",
    } as const;
    latest().send(running);
    expect(eta()?.textContent).toBe("");
    expect(bar().getAttribute("aria-valuetext")).toBe("Analyzing: Listing files");

    latest().send({
      ...running,
      progress: 38,
      text: "Parsing 1,204 files",
      timeLeft: "About 40 s left",
    });
    expect(eta()?.textContent).toBe("About 40 s left");
    expect(bar().getAttribute("aria-valuetext")).toBe(
      "Analyzing: Parsing 1,204 files. About 40 s left",
    );
    latest().send({
      ...running,
      progress: 70,
      text: "Linking function calls",
      timeLeft: TAKING_LONGER,
    });
    expect(eta()?.textContent).toBe("Taking longer than usual");

    // Back in the queue (a retry): no estimate carried over.
    latest().send({ state: "queued", step: "queue", progress: 0, text: "You're next" });
    expect(eta()?.textContent).toBe("");
  });

  it("opens the diagram when it's saved, and stops listening", () => {
    show();
    latest().send({ state: "done" });
    expect(replace).toHaveBeenCalledWith("/acme/shop");
    expect(latest().readyState).toBe(FakeEventSource.CLOSED);
  });

  it("opens the commit's permalink instead when the page names one (a demo pin, ADR-0255)", () => {
    const commit = "e".repeat(40);
    render(<JobProgress owner="acme" repo="shop" jobId={JOB} commit={commit} />);
    latest().send({ state: "done" });
    expect(replace).toHaveBeenCalledWith(`/acme/shop/${commit}`);
  });

  it("keeps a pin's deep link on its permalink (F3)", () => {
    const commit = "e".repeat(40);
    const deepLink = "open=web/&trace=route:api/GET%20/x";
    render(
      <JobProgress owner="acme" repo="shop" jobId={JOB} commit={commit} deepLink={deepLink} />,
    );
    latest().send({ state: "done" });
    expect(replace).toHaveBeenCalledWith(`/acme/shop/${commit}?${deepLink}`);
  });

  it.each([
    [failureView("DOWNLOAD_FAILED"), "Try again"],
    [{ state: "missing", message: "We couldn't find this analysis." } as const, "Analyze again"],
  ])(
    "retries a pin's job by opening its permalink, never the default branch (F1): %j",
    (view, label) => {
      const commit = "e".repeat(40);
      render(<JobProgress owner="acme" repo="shop" jobId={JOB} commit={commit} deepLink="sel=x" />);
      latest().send(view);
      expect(screen.queryByRole("button")).toBeNull();
      const links = screen.getAllByRole("link").filter((a) => a.textContent === label);
      expect(links.map((a) => a.getAttribute("href"))).toEqual([`/acme/shop/${commit}?sel=x`]);
      expect(screen.queryByRole("link", { name: "Open the diagram" })).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("a permanent failure says what happened, offers no retry, and takes focus", () => {
    show();
    latest().send(failureView("LIMIT_FILES"));
    expect(screen.getByRole("alert").textContent).toBe(failureView("LIMIT_FILES").message);
    expect(screen.queryByRole("button")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    expect(screen.getByRole("link", { name: "Analyze another repo" }).getAttribute("href")).toBe(
      "/",
    );
    expect(screen.getByRole("link", { name: "Open on GitHub" }).getAttribute("href")).toBe(
      "https://github.com/acme/shop",
    );
    expect(latest().readyState).toBe(FakeEventSource.CLOSED);
  });

  it("'Try again' re-asks for the repo and restarts the stream for the same job", async () => {
    fetchMock.mockResolvedValue(
      Response.json(
        { status: "queued", jobId: JOB, owner: "acme", repo: "shop", sha: "c".repeat(40) },
        { status: 202 },
      ),
    );
    show();
    latest().send(failureView("DOWNLOAD_FAILED"));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(2));
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ url: "acme/shop" });
    expect(steps()[0]?.[0]).toBe("current");
    expect(push).not.toHaveBeenCalled();
  });

  it("'Analyze again' for a missing job goes wherever the server says", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ status: "done", owner: "acme", repo: "shop", sha: "c".repeat(40) }),
    );
    show();
    latest().send({ state: "missing", message: "We couldn't find this analysis." });
    fireEvent.click(screen.getByRole("button", { name: "Analyze again" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/acme/shop"));
  });

  it("a refused retry says why next to the failure", async () => {
    const message = "You've analyzed 5 repos this hour. Try again in 3 minutes.";
    fetchMock.mockResolvedValue(Response.json({ error: "RATE_LIMITED", message }, { status: 429 }));
    show();
    latest().send(failureView("JOB_STALLED"));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
    expect(screen.getAllByRole("alert")[1]?.textContent).toBe(message);
  });

  it("runs the bot check for 'Try again' when asked, then retries with its token (M5 review R2)", async () => {
    const message = "GitInside is busier than usual, so we're checking that you're a person.";
    fetchMock
      .mockResolvedValueOnce(
        Response.json({ error: "CHALLENGE_REQUIRED", message, siteKey: "0x4AAA" }, { status: 403 }),
      )
      .mockResolvedValueOnce(
        Response.json(
          { status: "queued", jobId: JOB, owner: "acme", repo: "shop", sha: "c".repeat(40) },
          { status: 202 },
        ),
      );
    show();
    latest().send(failureView("DOWNLOAD_FAILED"));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(turnstile.render).toHaveBeenCalledTimes(1));
    const [container, options] = turnstile.render.mock.calls[0]!;
    expect(container).toBe(screen.getByTestId("bot-check"));
    expect(options).toMatchObject({ sitekey: "0x4AAA", action: "analyze" });
    // Said as a status beside the failure, not as a second failure.
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByText(message).getAttribute("role")).toBe("status");
    act(() => options.callback("tok.en"));
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(2));
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      url: "acme/shop",
      turnstileToken: "tok.en",
    });
    expect(turnstile.remove).toHaveBeenCalledWith("widget-1");
  });

  it("a bot check that times out says so next to the failure", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { error: "CHALLENGE_REQUIRED", message: "Checking.", siteKey: "0x4AAA" },
        { status: 403 },
      ),
    );
    show();
    latest().send(failureView("JOB_STALLED"));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(turnstile.render).toHaveBeenCalledTimes(1));
    act(() => turnstile.render.mock.calls[0]![1]["timeout-callback"]());
    expect(screen.getAllByRole("alert")[1]?.textContent).toBe(CHECK_TIMED_OUT_MESSAGE);
    expect(screen.queryByTestId("bot-check")).toBeNull();
    expect(screen.queryByText("Checking.")).toBeNull();
  });

  it("keeps the last progress with a notice while the worker is unreachable", () => {
    show();
    latest().send({ state: "running", step: "download", progress: 0, text: "Downloading" });
    latest().send({ state: "unavailable", message: "Analysis is temporarily unavailable." });
    expect(screen.getByRole("alert").textContent).toBe("Analysis is temporarily unavailable.");
    expect(steps()[1]?.[0]).toBe("current");
    latest().send({ state: "running", step: "extract", progress: 10, text: "Unpacking" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a stream the browser gave up on reads as unavailable; a reconnect doesn't", () => {
    show();
    latest().fail(FakeEventSource.CONNECTING);
    expect(screen.queryByRole("alert")).toBeNull();
    latest().fail(FakeEventSource.CLOSED);
    expect(screen.getByRole("alert").textContent).toBe(
      "Analysis is temporarily unavailable. Already-analyzed repos still work.",
    );
  });

  it("ignores events that aren't views", () => {
    show();
    latest().send("not json");
    latest().send(JSON.stringify({ state: "exploded" }));
    latest().send(JSON.stringify(null));
    expect(steps()[0]).toEqual(["current", "In the queueChecking the queue"]);
  });

  it("says the analysis keeps running if you leave, with the job link to reopen (#8)", () => {
    show();
    expect(screen.getByText(/keeps running if you leave/).textContent).toBe(
      "The analysis keeps running if you leave. Reopen this link any time: it shows the progress, or opens the diagram once it's ready.",
    );
    const link = screen.getByRole("textbox", { name: "Job link" }) as HTMLInputElement;
    expect(link.readOnly).toBe(true);
    expect(link.value).toBe(`${window.location.origin}/acme/shop/jobs/${JOB}`);
  });

  it("the job link leaves out the query and hash", () => {
    window.history.replaceState(null, "", `/acme/shop/jobs/${JOB}?utm=x#top`);
    show();
    const link = screen.getByRole("textbox", { name: "Job link" }) as HTMLInputElement;
    expect(link.value).toBe(`${window.location.origin}/acme/shop/jobs/${JOB}`);
  });

  it("Copy link copies the job link, says so, and goes back after a moment", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    show();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy link" })));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/acme/shop/jobs/${JOB}`);
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
    expect(screen.getByText(JOB_LINK_COPIED).getAttribute("role")).toBe("status");
    await act(() => vi.advanceTimersByTimeAsync(COPIED_MS));
    expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();
    expect(screen.queryByText(JOB_LINK_COPIED)).toBeNull();
  });

  it("a refused copy selects the link and says to copy it by hand", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockRejectedValue(new Error("no"));
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    show();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy link" })));
    expect(screen.getByText(JOB_LINK_COPY_FAILED).getAttribute("role")).toBe("status");
    const link = screen.getByRole("textbox", { name: "Job link" }) as HTMLInputElement;
    expect(document.activeElement).toBe(link);
    expect([link.selectionStart, link.selectionEnd]).toEqual([0, link.value.length]);
    expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();
  });

  it("keeps the job link on screen while the worker is unreachable", () => {
    show();
    latest().send({ state: "unavailable", message: "Analysis is temporarily unavailable." });
    expect(screen.getByRole("textbox", { name: "Job link" })).toBeTruthy();
  });

  it("drops the job link once the analysis has failed: there's nothing to come back to", () => {
    show();
    latest().send(failureView("LIMIT_FILES"));
    expect(screen.queryByRole("textbox", { name: "Job link" })).toBeNull();
    expect(screen.queryByText(/keeps running/)).toBeNull();
  });

  it("a link reopened after the job is gone offers the repo's diagram (#8)", () => {
    show();
    latest().send({ state: "missing", message: "We couldn't find this analysis." });
    expect(screen.getByRole("link", { name: "Open the diagram" }).getAttribute("href")).toBe(
      "/acme/shop",
    );
  });

  it("a failed analysis doesn't offer a diagram it never made", () => {
    show();
    latest().send(failureView("LIMIT_FILES"));
    expect(screen.queryByRole("link", { name: "Open the diagram" })).toBeNull();
  });

  it("offers Report this on a failed analysis, with its code and version but not the repo (M16.2)", () => {
    render(<JobProgress owner="acme" repo="shop" jobId={JOB} analyzerVersion="0.3.26" />);
    latest().send(failureView("LIMIT_FILES"));
    const link = screen.getByRole("link", { name: "Report this (opens in a new tab)" });
    expect(link.getAttribute("href")).toBe(
      feedbackHref({
        analyzerVersion: "0.3.26",
        state: { kind: "job-failed", errorCode: "LIMIT_FILES" },
      }),
    );
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.getAttribute("href")).not.toMatch(/acme|shop/);
  });

  it("offers no Report this while running, or for a job that's gone", () => {
    show();
    expect(screen.queryByRole("link", { name: /Report this/ })).toBeNull();
    latest().send({ state: "missing", message: "We couldn't find this analysis." });
    expect(screen.queryByRole("link", { name: /Report this/ })).toBeNull();
  });

  it("closes the stream when the page goes away", () => {
    const { unmount } = show();
    unmount();
    expect(latest().readyState).toBe(FakeEventSource.CLOSED);
  });
});
