import { before, test } from "node:test";

// Each base below may still hold a value the guarded `baseUrl` can't, so its request stays
// unresolved rather than guessing which value it sends.
let unguarded = "";
let checked = "";
let twice = "";
let between = "";
let warned = "";
export let exported = "";

declare function touch(): void;
declare function port(): number;

function getUnguarded() {
  return unguarded;
}

function getChecked() {
  if (checked === undefined) throw new Error("not started");
  return checked;
}

function getTwice() {
  if (!twice) throw new Error("not started");
  return twice;
}

function getBetween() {
  if (!between) throw new Error("not started");
  touch();
  return between;
}

function getWarned() {
  if (!warned) console.warn("not started");
  return warned;
}

function getExported() {
  if (!exported) throw new Error("not started");
  return exported;
}

before(() => {
  unguarded = `http://127.0.0.1:${port()}`;
  checked = `http://127.0.0.1:${port()}`;
  twice = `http://127.0.0.1:${port()}`;
  between = `http://127.0.0.1:${port()}`;
  warned = `http://127.0.0.1:${port()}`;
  exported = `http://127.0.0.1:${port()}`;
});

export function moveTwice() {
  twice = "http://127.0.0.1:9";
}

test("controls", async () => {
  await fetch(`${getUnguarded()}/api/health`);
  await fetch(`${getChecked()}/api/health`);
  await fetch(`${getTwice()}/api/health`);
  await fetch(`${getBetween()}/api/health`);
  await fetch(`${getWarned()}/api/health`);
  await fetch(`${getExported()}/api/health`);
});
