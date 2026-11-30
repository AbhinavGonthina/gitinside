import type { Frame, Page } from "playwright";

// A browser check: each `evaluate` body runs in the page the script opened, whose origin
// only the command line gives, so a relative request there can't be matched to a route.

export function inPage(page: Page) {
  return page.evaluate(async () => {
    const res = await fetch("/api/catalog");
    return res.json();
  });
}

export function inHandle(page: Page) {
  return page.evaluateHandle(() => fetch("api/catalog"));
}

export function inFrame(frame: Frame) {
  return frame.evaluate(async function () {
    return (await fetch(`${location.origin}/api/catalog`)).json();
  });
}

export function nested(page: Page) {
  return page?.evaluate((() => {
    const load = () => fetch("/api/catalog");
    return load();
  }) as () => Promise<Response>);
}

// Controls: each request below is matched to the route.

// The page's own host is spelled out, so the URL says where it goes.
export function loopbackInPage(page: Page) {
  return page.evaluate(() => fetch("http://localhost:8787/api/catalog"));
}

// A callback of another method runs in the script.
export function mapped(ids: string[]) {
  return Promise.all(ids.map(() => fetch("/api/catalog")));
}

// A function that isn't `evaluate`'s first argument runs in the script.
const steps = {
  evaluate(label: string, run: () => Promise<Response>) {
    console.log(label);
    return run();
  },
};
export function stepped() {
  return steps.evaluate("catalog", () => fetch("/api/catalog"));
}

// A plain function named `evaluate` isn't a page's method.
function evaluate<T>(run: () => T): T {
  return run();
}
export function local() {
  return evaluate(() => fetch("/api/catalog"));
}
